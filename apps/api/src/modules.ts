import { writeAudit } from './audit-detail.js';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type pg from 'pg';
import { identity, deviceIdentity, digest } from './security.js';
import { cutChanges, cutDifferenceAlert, cutEditedAlert, type CutValues } from './alerts.js';
import { admin, context, owner, transaction, pool } from './db.js';
import {
  assert,
  cents,
  cutAmounts,
  localTime,
  shiftBusinessDate,
  shiftLabel,
  type User,
} from '../../../packages/domain/index.js';
export const modules = express.Router();
async function member(db: pg.PoolClient, branch: string, id: string) {
  assert(
    (
      await db.query(
        "SELECT id FROM users WHERE id=$1 AND (branch_id=$2 OR role='superadmin') AND active",
        [id, branch],
      )
    ).rowCount,
    'NOT_FOUND',
    'Empleado no encontrado.',
    404,
  );
}
async function audit(db: pg.PoolClient, b: string, u: User, action: string, payload: unknown) {
  await writeAudit(db, b, u.id, action, payload as Record<string, unknown>);
}
modules.post('/schedules/clone', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  const p = z.object({ source_date: z.iso.date(), target_date: z.iso.date() }).parse(req.body);
  const source = new Date(`${p.source_date}T00:00:00Z`),
    target = new Date(`${p.target_date}T00:00:00Z`),
    diff = Math.round((+target - +source) / 86400000);
  assert(Math.abs(diff) >= 7, 'INVALID_DATES', 'La semana de destino debe ser distinta.', 400);
  const result = await transaction(b.id, async (db) => {
    // Two copies at once would not see each other's turns.
    await db.query('SELECT id FROM branches WHERE id=$1 FOR UPDATE', [b.id]);
    const rows = (
      await db.query(
        'SELECT s.* FROM schedules s JOIN users u ON u.id=s.user_id WHERE business_date >= $1::date AND business_date < $1::date+7 AND u.active',
        [p.source_date],
      )
    ).rows;
    let inserted = 0;
    for (const r of rows)
      inserted +=
        (
          await db.query(
            `INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time${'position' in r ? ',position' : ''}) SELECT branch_id,$2,user_id,business_date+$3::integer,start_time,end_time${'position' in r ? ',position' : ''} FROM schedules s WHERE id=$1
             AND NOT EXISTS(SELECT 1 FROM schedules o WHERE o.user_id=s.user_id AND o.business_date=s.business_date+$3::integer
               AND o.start_time<s.end_time AND o.end_time>s.start_time)
             ON CONFLICT(branch_id,user_id,business_date,start_time) DO NOTHING`,
            [r.id, randomUUID(), diff],
          )
        ).rowCount || 0;
    await audit(db, b.id, user, 'schedules.clone', { ...p, inserted });
    return { count: inserted, skipped: rows.length - inserted };
  });
  res.json(result);
});
modules.post('/shortages/:id/resolve', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const b = await context(user, req.body.branch_id);
  await transaction(b.id, async (db) => {
    assert(
      (
        await db.query('UPDATE shortages SET resolved=true WHERE id=$1 RETURNING id', [
          z.uuid().parse(req.params.id),
        ])
      ).rowCount,
      'NOT_FOUND',
      'Faltante no encontrado.',
      404,
    );
    await audit(db, b.id, user, 'shortage.resolve', { id: req.params.id });
  });
  res.json({ ok: true });
});
modules.post('/users/:id/update', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const id = z.uuid().parse(req.params.id),
    b = await context(user, req.body.branch_id);
  const p = z.object({ name: z.string().trim().min(1).max(100) }).parse(req.body);
  const target = (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
  assert(target, 'NOT_FOUND', 'Cuenta no encontrada.', 404);
  assert(
    user.role === 'superadmin' || (target.role === 'employee' && target.branch_id === b.id),
    'FORBIDDEN',
    'No puedes editar esta cuenta.',
    403,
  );
  await transaction(b.id, async (db) => {
    await db.query('UPDATE users SET name=$2 WHERE id=$1', [id, p.name]);
    await audit(db, b.id, user, 'user.update', { id });
  });
  res.json({ ok: true });
});
modules.post('/suppliers/:id/update', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  const p = z
    .object({
      company: z.string().trim().min(1).max(200),
      contact: z.string().max(500).default(''),
      representative: z.string().max(200).default(''),
      phone: z.string().max(100).default(''),
      product_type: z.string().max(200).default(''),
      active: z.boolean(),
    })
    .parse(req.body);
  await transaction(b.id, async (db) => {
    assert(
      (
        await db.query(
          'UPDATE suppliers SET company=$2,contact=$3,active=$4,representative=$5,phone=$6,product_type=$7 WHERE id=$1 RETURNING id',
          [
            z.uuid().parse(req.params.id),
            p.company,
            p.contact,
            p.active,
            p.representative,
            p.phone,
            p.product_type,
          ],
        )
      ).rowCount,
      'NOT_FOUND',
      'Proveedor no encontrado.',
      404,
    );
    await audit(db, b.id, user, 'supplier.update', { id: req.params.id });
  });
  res.json({ ok: true });
});
modules.post('/supplier-corrections/prepare', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  const result = await transaction(b.id, async (db) => {
    const current = (await db.query('SELECT * FROM branches WHERE id=$1 FOR UPDATE', [b.id]))
      .rows[0];
    if (!current.pause_token) {
      current.pause_token = randomUUID();
      await db.query('UPDATE branches SET pause_token=$2,pause_ack=false WHERE id=$1', [
        b.id,
        current.pause_token,
      ]);
      await audit(db, b.id, user, 'supplier.pause.request', { pause_token: current.pause_token });
    }
    return { pause_token: current.pause_token, ready: current.pause_ack };
  });
  res.json(result);
});
modules.get('/devices/state', async (req, res) => {
  const d = await deviceIdentity(req.headers.authorization);
  const b = (
    await pool.query(
      'SELECT id,pause_token,pause_ack,version,device_seq,assignment_epoch,device_id FROM branches WHERE id=$1',
      [d.branch_id],
    )
  ).rows[0];
  const supplierAccess = await transaction(
    d.branch_id,
    async (db) =>
      (
        await db.query('SELECT 1 FROM register_leases WHERE device_id=$1 AND register_number=$2', [
          d.id,
          (await db.query('SELECT supplier_register FROM branches WHERE id=$1', [d.branch_id]))
            .rows[0].supplier_register,
        ])
      ).rowCount,
  );
  res.json({ ...b, supplier_access: !!supplierAccess });
});
modules.post('/devices/pause-ack', async (req, res) => {
  const d = await deviceIdentity(req.headers.authorization),
    p = z
      .object({
        pause_token: z.uuid(),
        version: z.string().regex(/^\d+$/),
        device_seq: z.string().regex(/^\d+$/),
      })
      .parse(req.body);
  await transaction(d.branch_id, async (db) => {
    const b = (await db.query('SELECT * FROM branches WHERE id=$1 FOR UPDATE', [d.branch_id]))
      .rows[0];
    const supplierAccess = (
      await db.query('SELECT 1 FROM register_leases WHERE device_id=$1 AND register_number=$2', [
        d.id,
        b.supplier_register,
      ])
    ).rowCount;
    assert(
      (b.device_id === d.id || !!supplierAccess) &&
        b.pause_token === p.pause_token &&
        b.version === p.version &&
        b.device_seq === p.device_seq,
      'VERSION_CONFLICT',
      'El equipo aún debe sincronizar su secuencia.',
    );
    await db.query('UPDATE branches SET pause_ack=true WHERE id=$1', [b.id]);
  });
  res.json({ ok: true });
});
modules.post('/supplier-corrections', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  const p = z
    .object({
      ticket_id: z.uuid(),
      type: z.enum(['documentary', 'refund']),
      amount_cents: z.string(),
      reason: z.string().trim().min(3).max(1000),
      pause_token: z.uuid(),
    })
    .parse(req.body);
  const amount = cents(p.amount_cents);
  assert(amount > 0n, 'INVALID_AMOUNT', 'El importe debe ser positivo.', 400);
  await transaction(b.id, async (db) => {
    const branch = (await db.query('SELECT * FROM branches WHERE id=$1 FOR UPDATE', [b.id]))
      .rows[0];
    assert(
      branch.pause_ack && branch.pause_token === p.pause_token,
      'DEVICE_NOT_READY',
      'El equipo designado debe detener capturas y confirmar todos sus pendientes.',
    );
    const ticket = (
      await db.query(
        'SELECT t.*,s.closed_at FROM tickets t JOIN supplier_shifts s ON s.branch_id=t.branch_id AND s.id=t.shift_id WHERE t.id=$1',
        [p.ticket_id],
      )
    ).rows[0];
    assert(
      ticket && ticket.closed_at && !ticket.voided,
      'NOT_FOUND',
      'Selecciona un pago de un turno cerrado.',
      404,
    );
    const corrected = BigInt(
      (
        await db.query(
          'SELECT coalesce(sum(amount_cents),0)::text amount FROM supplier_corrections WHERE ticket_id=$1',
          [p.ticket_id],
        )
      ).rows[0].amount,
    );
    assert(
      corrected + amount <= BigInt(ticket.amount_cents),
      'INVALID_AMOUNT',
      'La corrección supera el importe pendiente del pago.',
      400,
    );
    const id = randomUUID(),
      supplier = p.type === 'refund' ? amount : 0n;
    await db.query(
      'INSERT INTO supplier_corrections(branch_id,id,ticket_id,type,amount_cents,treasury_effect_cents,supplier_cash_effect_cents,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8)',
      [b.id, id, p.ticket_id, p.type, amount.toString(), supplier.toString(), p.reason, user.id],
    );
    await db.query(
      'INSERT INTO treasury_entries(branch_id,id,source_id,kind,cash_cents,note,actor_user_id) VALUES($1,$2,$2,$3,$4,$5,$6)',
      [b.id, id, 'supplier_correction', amount.toString(), p.reason, user.id],
    );
    await db.query(
      'UPDATE branches SET balance_cents=balance_cents+$2,version=version+1,pause_token=NULL,pause_ack=false WHERE id=$1',
      [b.id, supplier.toString()],
    );
    await audit(db, b.id, user, 'supplier.correction', { id, ...p });
  });
  res.json({ ok: true });
});
modules.post('/supplier-corrections/cancel', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  await transaction(b.id, async (db) => {
    await db.query('UPDATE branches SET pause_token=NULL,pause_ack=false WHERE id=$1', [b.id]);
    await audit(db, b.id, user, 'supplier.pause.cancel', {});
  });
  res.json({ ok: true });
});
modules.post('/expense-categories', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  await transaction(b.id, async (db) => {
    await db.query('INSERT INTO expense_categories(branch_id,id,name) VALUES($1,$2,$3)', [
      b.id,
      randomUUID(),
      z.string().trim().min(1).max(100).parse(req.body.name),
    ]);
  });
  res.status(201).json({ ok: true });
});
// An administrator captures a cut the employee forgot, for a shift that already happened.
modules.post('/cuts/manual', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  const p = z
    .object({
      operation_id: z.uuid(),
      user_id: z.uuid(),
      business_date: z.iso.date(),
      label: z.enum(['Mañana', 'Tarde']),
      register_number: z.coerce.number().int().min(1).max(b.register_count),
      sales_cents: z.string(),
      card_cents: z.string(),
      declared_cents: z.string(),
      note: z.string().trim().max(500).default(''),
    })
    .parse(req.body);
  assert(
    p.business_date <= localTime(new Date(), b.timezone).date,
    'INVALID_DATE',
    'El corte no puede ser de una fecha futura.',
    400,
  );
  const amounts = cutAmounts(p.sales_cents, p.card_cents, p.declared_cents);
  await transaction(b.id, async (db) => {
    await db.query('SELECT id FROM branches WHERE id=$1 FOR UPDATE', [b.id]);
    const hash = digest(JSON.stringify({ actor: user.id, ...p }));
    const existing = (
      await db.query('SELECT * FROM processed_operations WHERE id=$1', [p.operation_id])
    ).rows[0];
    if (existing) {
      assert(
        existing.request_hash === hash,
        'VERSION_CONFLICT',
        'Identificador reutilizado con otro corte.',
      );
      return;
    }
    await member(db, b.id, p.user_id);
    const employee = (await db.query('SELECT name FROM users WHERE id=$1', [p.user_id])).rows[0];
    assert(
      !(
        await db.query('SELECT 1 FROM cuts WHERE user_id=$1 AND business_date=$2 AND label=$3', [
          p.user_id,
          p.business_date,
          p.label,
        ])
      ).rowCount,
      'DUPLICATE_BUSINESS_RECORD',
      `${employee.name} ya tiene corte del turno de ${p.label.toLowerCase()} de ese día.`,
    );
    // Tie the cut to the entry of that shift when there is one, as an employee's own cut would be.
    const clock = (
      await db.query(
        `SELECT c.* FROM clock_records c WHERE c.user_id=$1
           AND c.clock_in BETWEEN ($2::date AT TIME ZONE $3) AND (($2::date+2) AT TIME ZONE $3)
           AND NOT EXISTS(SELECT 1 FROM cuts x WHERE x.clock_record_id=c.id)
         ORDER BY c.clock_in`,
        [p.user_id, p.business_date, b.timezone],
      )
    ).rows.find(
      (c) =>
        shiftBusinessDate(c.clock_in, b.timezone) === p.business_date &&
        shiftLabel(c.clock_in, b.timezone) === p.label,
    );
    const schedule = (
      await db.query(
        `SELECT id FROM schedules WHERE user_id=$1 AND business_date=$2
           AND (start_time<time '15:00')=$3 ORDER BY start_time LIMIT 1`,
        [p.user_id, p.business_date, p.label === 'Mañana'],
      )
    ).rows[0];
    // Dated inside the shift, never later than now, so it cannot shadow a later shift's cut.
    const occurred = (
      await db.query(
        `SELECT least(now(), coalesce($1::timestamptz,
           ($2::date + (CASE WHEN $3 THEN time '14:59' ELSE time '23:59' END)) AT TIME ZONE $4)) AS at`,
        [clock?.clock_out || null, p.business_date, p.label === 'Mañana', b.timezone],
      )
    ).rows[0].at;
    const id = p.operation_id,
      note = [`Capturado por ${user.name}`, p.note].filter(Boolean).join(' · ');
    await db.query(
      `INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,declared_cents,expected_cents,difference_cents,occurred_at,schedule_id,clock_record_id,note)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        b.id,
        id,
        p.user_id,
        p.register_number,
        p.business_date,
        p.label,
        p.sales_cents,
        p.card_cents,
        p.declared_cents,
        amounts.expected,
        amounts.difference,
        occurred,
        schedule?.id || null,
        clock?.id || null,
        note,
      ],
    );
    await db.query(
      'INSERT INTO treasury_entries(branch_id,id,source_id,kind,cash_cents,bank_cents,note,actor_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        b.id,
        randomUUID(),
        id,
        'cut',
        cents(p.declared_cents).toString(),
        cents(p.card_cents).toString(),
        'Corte de ventas capturado por administración',
        user.id,
      ],
    );
    await cutDifferenceAlert(db, b.id, {
      id,
      userId: p.user_id,
      date: p.business_date,
      label: p.label,
      difference: amounts.difference,
      at: new Date(occurred).toISOString(),
    });
    await audit(db, b.id, user, 'cut.manual', { id, ...p });
    await db.query('INSERT INTO processed_operations VALUES($1,$2,$3,$4)', [
      b.id,
      id,
      hash,
      { operation_id: id, status: 'confirmed' },
    ]);
  });
  res.status(201).json({ ok: true });
});
// An administrator or the owner corrects a saved cut. The cut keeps the corrected values, the edit
// is kept with the values before and after, Caja general gets the difference as a new entry, and
// the owner is notified.
modules.post('/cuts/edit', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.body.branch_id);
  const p = z
    .object({
      operation_id: z.uuid(),
      cut_id: z.uuid(),
      // The register after the store's ones is the virtual register of administrators.
      register_number: z.coerce
        .number()
        .int()
        .min(1)
        .max(b.register_count + 1),
      sales_cents: z.string(),
      card_cents: z.string(),
      declared_cents: z.string(),
      note: z.string().trim().max(500).default(''),
      reason: z.string().trim().min(3, 'Escribe el motivo de la corrección.').max(300),
    })
    .parse(req.body);
  const amounts = cutAmounts(p.sales_cents, p.card_cents, p.declared_cents);
  await transaction(b.id, async (db) => {
    await db.query('SELECT id FROM branches WHERE id=$1 FOR UPDATE', [b.id]);
    const hash = digest(JSON.stringify({ actor: user.id, ...p }));
    const existing = (
      await db.query('SELECT * FROM processed_operations WHERE id=$1', [p.operation_id])
    ).rows[0];
    if (existing) {
      assert(
        existing.request_hash === hash,
        'VERSION_CONFLICT',
        'Identificador reutilizado con otra corrección.',
      );
      return;
    }
    const cut = (
      await db.query(
        `SELECT c.*,c.business_date::text AS date,u.name AS employee
         FROM cuts c JOIN users u ON u.id=c.user_id WHERE c.id=$1 FOR UPDATE OF c`,
        [p.cut_id],
      )
    ).rows[0];
    assert(cut, 'NOT_FOUND', 'Corte no encontrado.', 404);
    const values = (v: any): CutValues => ({
      register_number: Number(v.register_number),
      sales_cents: cents(String(v.sales_cents)).toString(),
      card_cents: cents(String(v.card_cents)).toString(),
      declared_cents: cents(String(v.declared_cents)).toString(),
      difference_cents: cents(String(v.difference_cents)).toString(),
      note: v.note ?? '',
    });
    const before = values(cut),
      after = values({ ...p, difference_cents: amounts.difference });
    const changes = cutChanges(before, after);
    assert(changes.length > 0, 'NO_CHANGES', 'No cambiaste ningún dato del corte.', 400);
    await db.query(
      `UPDATE cuts SET register_number=$2,sales_cents=$3,card_cents=$4,declared_cents=$5,
         expected_cents=$6,difference_cents=$7,note=$8,edited_at=now() WHERE id=$1`,
      [
        cut.id,
        after.register_number,
        after.sales_cents,
        after.card_cents,
        after.declared_cents,
        amounts.expected,
        after.difference_cents,
        after.note,
      ],
    );
    const id = p.operation_id;
    await db.query(
      'INSERT INTO cut_edits(branch_id,id,cut_id,actor_user_id,reason,before,after) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [b.id, id, cut.id, user.id, p.reason, before, after],
    );
    // Caja general keeps the original entry of the cut and receives only what changed.
    const cash = BigInt(after.declared_cents) - BigInt(before.declared_cents),
      bank = BigInt(after.card_cents) - BigInt(before.card_cents);
    if (cash !== 0n || bank !== 0n)
      await db.query(
        'INSERT INTO treasury_entries(branch_id,id,source_id,kind,cash_cents,bank_cents,note,actor_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [
          b.id,
          randomUUID(),
          id,
          'cut_edit',
          cash.toString(),
          bank.toString(),
          `Corrección del corte de ${cut.employee} (${cut.label.toLowerCase()} ${cut.date.slice(8, 10)}/${cut.date.slice(5, 7)})`,
          user.id,
        ],
      );
    await cutDifferenceAlert(db, b.id, {
      id: cut.id,
      userId: cut.user_id,
      date: cut.date,
      label: cut.label,
      difference: after.difference_cents,
      at: new Date().toISOString(),
    });
    await cutEditedAlert(db, b.id, {
      id,
      actorId: user.id,
      actor: user.name,
      employee: cut.employee,
      date: cut.date,
      label: cut.label,
      changes,
      reason: p.reason,
    });
    await audit(db, b.id, user, 'cut.edit', {
      id: cut.id,
      edit_id: id,
      user_id: cut.user_id,
      business_date: cut.date,
      label: cut.label,
      reason: p.reason,
      before,
      after,
    });
    await db.query('INSERT INTO processed_operations VALUES($1,$2,$3,$4)', [
      b.id,
      id,
      hash,
      { operation_id: id, status: 'confirmed' },
    ]);
  });
  res.status(201).json({ ok: true });
});
// The corrections of one cut, oldest first.
modules.get('/cuts/:id/edits', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.query.branch_id as string, true);
  const id = z.uuid().parse(req.params.id);
  res.json(
    await transaction(b.id, async (db) => ({
      items: (
        await db.query(
          `SELECT e.id,e.reason,e.before,e.after,e.edited_at,u.name AS actor
           FROM cut_edits e JOIN users u ON u.id=e.actor_user_id
           WHERE e.cut_id=$1 ORDER BY e.edited_at,e.id`,
          [id],
        )
      ).rows,
    })),
  );
});
modules.get('/analytics', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, req.query.branch_id as string, true);
  res.json(
    await transaction(b.id, async (db) => ({
      spending: (
        await db.query(`SELECT s.id,s.company,count(t.id)::integer tickets,coalesce(sum(t.amount_cents),0)::text gross_cents,
    (coalesce(sum(t.amount_cents),0)-coalesce((SELECT sum(c.amount_cents) FROM supplier_corrections c JOIN tickets tx ON tx.branch_id=c.branch_id AND tx.id=c.ticket_id WHERE tx.supplier_id=s.id),0))::text net_cents
    FROM suppliers s LEFT JOIN tickets t ON t.branch_id=s.branch_id AND t.supplier_id=s.id AND NOT t.voided GROUP BY s.id,s.company ORDER BY s.company`)
      ).rows,
      baselines: (
        await db.query(`SELECT c.user_id,u.name,c.register_number,extract(dow FROM c.business_date)::integer weekday,count(*)::integer samples,round(avg(c.sales_cents))::text average_cents
    FROM cuts c JOIN users u ON u.id=c.user_id GROUP BY c.user_id,u.name,c.register_number,extract(dow FROM c.business_date) ORDER BY u.name,weekday`)
      ).rows,
      daily: (
        await db.query(
          'SELECT business_date,sum(sales_cents)::text sales_cents,sum(declared_cents)::text declared_cents,sum(card_cents)::text card_cents,sum(difference_cents)::text difference_cents FROM cuts GROUP BY business_date ORDER BY business_date',
        )
      ).rows,
      absences: (
        await db.query(
          `SELECT s.id,s.business_date,s.start_time,s.end_time,u.name FROM schedules s JOIN users u ON u.id=s.user_id
   WHERE NOT EXISTS(SELECT 1 FROM clock_records c WHERE c.user_id=s.user_id AND c.business_date=s.business_date) AND s.business_date<= (now() AT TIME ZONE $1)::date ORDER BY s.business_date DESC`,
          [b.timezone],
        )
      ).rows,
    })),
  );
});
