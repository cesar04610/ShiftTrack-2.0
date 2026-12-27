import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { hasColumn, transaction } from './db.js';
import { digest, accountCovers, validateCommand } from './security.js';
import {
  assert,
  cents,
  cutAmounts,
  localTime,
  shiftLabel,
  shiftBusinessDate,
  canonical,
  type Command,
} from '../../../packages/domain/index.js';
import { z } from 'zod';
import { writeAudit } from './audit-detail.js';
import { cutDifferenceAlert, supplierDifferenceAlert } from './alerts.js';
import { recordSale } from './sales.js';
import { clockInOffline, clockOutOffline } from './attendance.js';
export const commandSchema = z
  .object({
    operation_id: z.uuid(),
    schema_version: z.literal(1),
    type: z.enum([
      'supplier.create',
      'supplier.ticket.create',
      'supplier.ticket.void',
      'supplier.balance.add',
      'supplier.shift.open',
      'supplier.shift.close',
      'supplier.shift.reconcile',
      'cut.create',
      'task.complete',
      'shortage.create',
      'sale.create',
      'clock.in',
      'clock.out',
    ]),
    branch_id: z.uuid(),
    device_id: z.uuid(),
    actor_user_id: z.uuid(),
    grant_id: z.uuid(),
    assignment_epoch: z.number().int().positive(),
    device_seq: z.number().int().nonnegative(),
    expected_version: z.string().regex(/^\d+$/),
    occurred_at: z.iso.datetime(),
    depends_on: z.array(z.uuid()).max(20),
    // A sale carries its lines as one JSON text: up to 150 products.
    payload: z.record(z.string(), z.string().max(12000)),
    signature: z.string().max(1024),
  })
  .strict();
const uuid = (v: string) => z.uuid().parse(v);
const required = (v: string) => z.string().trim().min(1).max(2000).parse(v);
async function entry(
  db: pg.PoolClient,
  c: Command,
  kind: string,
  cash: bigint,
  bank = 0n,
  note = '',
) {
  await db.query(
    'INSERT INTO treasury_entries(branch_id,id,source_id,kind,cash_cents,bank_cents,note,actor_user_id,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [
      c.branch_id,
      randomUUID(),
      c.operation_id,
      kind,
      cash.toString(),
      bank.toString(),
      note,
      c.actor_user_id,
      c.occurred_at,
    ],
  );
}
// A retry of a capture that was already confirmed gets its stored result, even if the account
// or branch changed since: the effect happened once and must not be sent to review afterwards.
// Only the exact same signed command, sent from its own device, matches.
async function confirmedResult(c: Command, deviceId: string, hash: string) {
  if (c.device_id !== deviceId) return null;
  return transaction(c.branch_id, async (db) => {
    const row = (
      await db.query('SELECT request_hash,result FROM processed_operations WHERE id=$1', [
        c.operation_id,
      ])
    ).rows[0];
    return row?.request_hash === hash ? row.result : null;
  });
}
export async function processCommand(c: Command, deviceId: string) {
  const prior = await confirmedResult(c, deviceId, digest(canonical(c)));
  if (prior) return prior;
  const granted = await validateCommand(c, deviceId);
  return transaction(c.branch_id, async (db) => {
    // Every command locks its branch: deduplication, stream and financial effects commit together.
    const b = (await db.query('SELECT * FROM branches WHERE id=$1 FOR UPDATE', [c.branch_id]))
      .rows[0];
    assert(b, 'NOT_FOUND', 'Sucursal no encontrada.', 404);
    assert(
      b.active,
      'REQUIRES_ADMIN_REVIEW',
      'La sucursal fue eliminada; conserva la captura para revisión.',
    );
    const hash = digest(canonical(c));
    const existing = (
      await db.query('SELECT * FROM processed_operations WHERE id=$1', [c.operation_id])
    ).rows[0];
    if (existing) {
      assert(
        existing.request_hash === hash,
        'VERSION_CONFLICT',
        'UUID reutilizado con otro contenido.',
      );
      return existing.result;
    }
    const actor = (
      await db.query(
        'SELECT u.*,g.auth_version AS granted_auth_version FROM users u JOIN grants g ON g.user_id=u.id WHERE g.id=$1 FOR SHARE OF u',
        [c.grant_id],
      )
    ).rows[0];
    assert(
      actor &&
        (actor.role === 'superadmin' || actor.branch_id === c.branch_id) &&
        (await accountCovers(db, actor, actor.granted_auth_version, c)),
      'REQUIRES_ADMIN_REVIEW',
      'La identidad cambió durante el envío. Conserva la captura.',
    );
    for (const id of c.depends_on)
      assert(
        (await db.query('SELECT id FROM processed_operations WHERE id=$1', [id])).rowCount,
        'DEPENDENCY_PENDING',
        'Falta confirmar una operación anterior.',
      );
    const supplier = c.type.startsWith('supplier.');
    if (supplier) {
      assert(!b.pause_ack, 'BOX_PAUSED', 'Caja detenida para corrección administrativa.');
      assert(
        (granted.body.register_access
          ? granted.body.register_number === b.supplier_register
          : b.device_id === deviceId) && b.assignment_epoch === c.assignment_epoch,
        'REQUIRES_ADMIN_REVIEW',
        'El equipo o su asignación cambiaron.',
      );
      assert(
        BigInt(c.expected_version) === BigInt(b.version),
        'VERSION_CONFLICT',
        'La versión de caja cambió. Requiere revisión.',
      );
      assert(
        BigInt(c.device_seq) === BigInt(b.device_seq) + 1n,
        'DEPENDENCY_PENDING',
        'Secuencia de caja incompleta.',
      );
      assert(
        b.initialized,
        'OPENING_REQUIRED',
        'El administrador debe registrar los saldos de arranque.',
      );
    }
    const p = c.payload,
      date = localTime(c.occurred_at, b.timezone).date;
    let balance = BigInt(b.balance_cents);
    const active = b.active_shift
      ? (await db.query('SELECT * FROM supplier_shifts WHERE id=$1', [b.active_shift])).rows[0]
      : null;
    if (
      supplier &&
      active &&
      active.business_date.toISOString().slice(0, 10) !== date &&
      c.type !== 'supplier.shift.reconcile'
    )
      throw Object.assign(Error('Cuenta y reconcilia el turno pendiente del día anterior.'), {
        code: 'PREVIOUS_SHIFT_UNCLOSED',
        status: 409,
      });
    if (c.type === 'supplier.create') {
      await db.query(
        'INSERT INTO suppliers(branch_id,id,company,contact,representative,phone,product_type) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          b.id,
          uuid(p.id),
          required(p.company),
          p.contact || '',
          p.representative || '',
          p.phone || '',
          p.product_type || '',
        ],
      );
    } else if (c.type === 'supplier.shift.open') {
      assert(!active, 'SHIFT_OPEN', 'Ya hay un responsable en la caja.');
      assert(
        (p.previous_close_id || null) === (b.last_closed_shift || null),
        'VERSION_CONFLICT',
        'La apertura debe referir al último cierre.',
      );
      await db.query(
        'INSERT INTO supplier_shifts(branch_id,id,actor_user_id,business_date,opened_at,opening_cents,previous_close_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          b.id,
          uuid(p.id),
          c.actor_user_id,
          date,
          c.occurred_at,
          balance.toString(),
          b.last_closed_shift,
        ],
      );
      await db.query('UPDATE branches SET active_shift=$2 WHERE id=$1', [b.id, p.id]);
    } else if (c.type === 'supplier.shift.close' || c.type === 'supplier.shift.reconcile') {
      assert(active, 'NO_SHIFT', 'No hay turno abierto.');
      assert(
        c.type === 'supplier.shift.reconcile' || active.actor_user_id === c.actor_user_id,
        'FORBIDDEN',
        'Solo el responsable cierra su turno.',
        403,
      );
      if (c.type === 'supplier.shift.reconcile')
        assert(
          active.business_date.toISOString().slice(0, 10) < date,
          'FORBIDDEN',
          'Solo reconcilia un turno de un día anterior.',
          403,
        );
      const counted = cents(p.counted_cents);
      assert(counted >= 0n, 'INVALID_AMOUNT', 'El conteo no puede ser negativo.', 400);
      await db.query(
        'UPDATE supplier_shifts SET closed_at=$2,expected_cents=$3,counted_cents=$4,difference_cents=$5 WHERE id=$1',
        [
          active.id,
          c.occurred_at,
          balance.toString(),
          counted.toString(),
          (counted - balance).toString(),
        ],
      );
      await db.query('UPDATE branches SET active_shift=NULL,last_closed_shift=$2 WHERE id=$1', [
        b.id,
        active.id,
      ]);
      await supplierDifferenceAlert(db, b.id, {
        id: active.id,
        userId: active.actor_user_id,
        date: active.business_date.toISOString().slice(0, 10),
        expected: balance,
        counted,
        at: c.occurred_at,
      });
      balance = counted;
    } else if (
      c.type === 'supplier.ticket.create' ||
      c.type === 'supplier.balance.add' ||
      c.type === 'supplier.ticket.void'
    ) {
      assert(
        active?.actor_user_id === c.actor_user_id,
        'FORBIDDEN',
        'Abre tu turno o recibe el relevo primero.',
        403,
      );
      if (c.type === 'supplier.ticket.create') {
        const amount = cents(p.amount_cents);
        assert(amount > 0n, 'INVALID_AMOUNT', 'El importe debe ser positivo.', 400);
        assert(
          (await db.query('SELECT id FROM suppliers WHERE id=$1 AND active', [uuid(p.supplier_id)]))
            .rowCount,
          'NOT_FOUND',
          'Proveedor no encontrado en esta sucursal.',
          404,
        );
        await db.query(
          'INSERT INTO tickets(branch_id,id,supplier_id,shift_id,actor_user_id,amount_cents,note,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [
            b.id,
            uuid(p.id),
            p.supplier_id,
            active.id,
            c.actor_user_id,
            amount.toString(),
            p.note || '',
            c.occurred_at,
          ],
        );
        balance -= amount;
        await entry(db, c, 'supplier_payment', -amount, 0n, p.note || 'Pago a proveedor');
      } else if (c.type === 'supplier.balance.add') {
        const amount = cents(p.amount_cents);
        assert(amount > 0n, 'INVALID_AMOUNT', 'El importe debe ser positivo.', 400);
        balance += amount;
      } else {
        const ticket = (
          await db.query('SELECT * FROM tickets WHERE id=$1 FOR UPDATE', [uuid(p.id)])
        ).rows[0];
        assert(
          ticket &&
            !ticket.voided &&
            ticket.actor_user_id === c.actor_user_id &&
            ticket.shift_id === active.id,
          'FORBIDDEN',
          'No puedes anular este ticket.',
          403,
        );
        assert(
          Date.parse(c.occurred_at) - +ticket.occurred_at >= 0 &&
            Date.parse(c.occurred_at) - +ticket.occurred_at <= 300_000,
          'REQUIRES_ADMIN_REVIEW',
          'La anulación propia vence a los cinco minutos.',
        );
        await db.query('UPDATE tickets SET voided=true,void_reason=$2 WHERE id=$1', [
          ticket.id,
          required(p.reason),
        ]);
        balance += BigInt(ticket.amount_cents);
        await entry(db, c, 'supplier_void', BigInt(ticket.amount_cents), 0n, p.reason);
      }
    } else if (c.type === 'clock.in') {
      await clockInOffline(db, b, actor, uuid(p.id), c.occurred_at);
    } else if (c.type === 'clock.out') {
      await clockOutOffline(db, actor, c.occurred_at);
    } else if (c.type === 'cut.create') {
      // An entry captured without Internet may have joined one the server already had: then its id
      // does not exist here and the cut belongs to the entry in course at that time.
      const entryId =
        p.clock_record_id &&
        (await db.query('SELECT 1 FROM clock_records WHERE id=$1', [uuid(p.clock_record_id)]))
          .rowCount
          ? p.clock_record_id
          : null;
      const clock = (
        await db.query(
          'SELECT * FROM clock_records WHERE user_id=$1 AND clock_in<=$2 AND ($3::uuid IS NULL OR id=$3) ORDER BY clock_in DESC LIMIT 1 FOR UPDATE',
          [c.actor_user_id, c.occurred_at, entryId],
        )
      ).rows[0];
      assert(clock, 'CLOCK_REQUIRED', 'Registra tu entrada antes de guardar el corte.');
      assert(
        !(
          await db.query(
            'SELECT id FROM cuts WHERE user_id=$1 AND clock_record_id IS NULL AND occurred_at>=$2 AND occurred_at<=$3 LIMIT 1',
            [c.actor_user_id, clock.clock_in, c.occurred_at],
          )
        ).rowCount,
        'DUPLICATE_BUSINESS_RECORD',
        'Este registro de entrada ya tiene un corte anterior.',
      );
      const shiftDate = shiftBusinessDate(clock.clock_in, b.timezone);
      const calendar = localTime(clock.clock_in, b.timezone);
      const startTime = `${Math.floor(calendar.minutes / 60)
        .toString()
        .padStart(2, '0')}:${(calendar.minutes % 60).toString().padStart(2, '0')}`;
      const schedule = (
        await db.query(
          'SELECT id FROM schedules WHERE user_id=$1 AND business_date=$2 ORDER BY abs(extract(epoch FROM (start_time-$3::time))) LIMIT 1',
          [c.actor_user_id, calendar.date, startTime],
        )
      ).rows[0];
      const amounts = cutAmounts(p.sales_cents, p.card_cents, p.declared_cents);
      const withNote = await hasColumn(db, 'cuts', 'note');
      await db.query(
        `INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,declared_cents,expected_cents,difference_cents,occurred_at,schedule_id,clock_record_id${withNote ? ',note' : ''}) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14${withNote ? ',$15' : ''})`,
        [
          b.id,
          uuid(p.id),
          c.actor_user_id,
          z.coerce.number().int().positive().parse(p.register_number),
          shiftDate,
          shiftLabel(clock.clock_in, b.timezone),
          p.sales_cents,
          p.card_cents,
          p.declared_cents,
          amounts.expected,
          amounts.difference,
          c.occurred_at,
          schedule?.id || null,
          clock.id,
          ...(withNote
            ? [
                z
                  .string()
                  .trim()
                  .max(500)
                  .parse(p.note ?? ''),
              ]
            : []),
        ],
      );
      await entry(db, c, 'cut', cents(p.declared_cents), cents(p.card_cents), 'Corte de ventas');
      await cutDifferenceAlert(db, b.id, {
        id: uuid(p.id),
        userId: c.actor_user_id,
        date: shiftDate,
        label: shiftLabel(clock.clock_in, b.timezone),
        difference: amounts.difference,
        at: c.occurred_at,
      });
    } else if (c.type === 'task.complete') {
      if (p.media_id)
        assert(
          (
            await db.query(
              'SELECT id FROM media_objects WHERE id=$1 AND task_id=$2 AND actor_user_id=$3',
              [uuid(p.media_id), uuid(p.id), c.actor_user_id],
            )
          ).rowCount,
          'DEPENDENCY_PENDING',
          'La fotografía aún no está confirmada.',
        );
      const task = (
        await db.query(
          'SELECT due_date::text AS due_date FROM tasks WHERE id=$1 AND user_id=$2 AND completed_at IS NULL FOR UPDATE',
          [uuid(p.id), c.actor_user_id],
        )
      ).rows[0];
      assert(task, 'NOT_FOUND', 'Tarea no disponible para este empleado.', 404);
      // A task belongs to its work day (05:00 to 05:00); once that day is over it stays undone.
      assert(
        task.due_date === shiftBusinessDate(c.occurred_at, b.timezone),
        'TASK_EXPIRED',
        'Esta tarea no es del día de hoy y ya no se puede completar.',
      );
      await db.query('UPDATE tasks SET completed_at=$2,note=$3,media_id=$4 WHERE id=$1', [
        uuid(p.id),
        c.occurred_at,
        p.note || '',
        p.media_id || null,
      ]);
    } else if (c.type === 'shortage.create') {
      await db.query(
        'INSERT INTO shortages(branch_id,id,actor_user_id,product,note,occurred_at) VALUES($1,$2,$3,$4,$5,$6)',
        [b.id, uuid(p.id), c.actor_user_id, required(p.product), p.note || '', c.occurred_at],
      );
    } else if (c.type === 'sale.create') await recordSale(db, b, c);
    if (supplier) {
      await db.query(
        'UPDATE branches SET balance_cents=$2,version=version+1,device_seq=$3 WHERE id=$1',
        [b.id, balance.toString(), c.device_seq],
      );
      await db.query('INSERT INTO supplier_events VALUES($1,$2,$3,$4,$5,$6,$7)', [
        b.id,
        c.operation_id,
        c.type,
        c.actor_user_id,
        p.amount_cents || p.counted_cents || null,
        c.occurred_at,
        p,
      ]);
    }
    const result = {
      operation_id: c.operation_id,
      status: 'confirmed',
      balance_cents: balance.toString(),
      version: (BigInt(b.version) + (supplier ? 1n : 0n)).toString(),
    };
    await db.query('INSERT INTO processed_operations VALUES($1,$2,$3,$4)', [
      b.id,
      c.operation_id,
      hash,
      result,
    ]);
    // Sales are their own insert-only record; an audit row per ticket would bury the audit log.
    if (c.type !== 'sale.create')
      await writeAudit(db, b.id, c.actor_user_id, c.type, {
        operation_id: c.operation_id,
        device_id: deviceId,
        occurred_at: c.occurred_at,
        data: p,
      });
    return result;
  });
}
