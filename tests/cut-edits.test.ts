import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
if (
  !process.env.MIGRATION_DATABASE_URL ||
  process.env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.MIGRATION_DATABASE_URL).hostname,
  )
)
  throw Error('Las pruebas requieren PostgreSQL local.');
process.env.NODE_ENV = 'test';
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');
const { issueSession } = await import('../apps/api/src/security.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID(),
  cutId = randomUUID(),
  otherCut = randomUUID();
let server: ReturnType<typeof app.listen>,
  base: string,
  tokens: Record<string, string> = {},
  ids: Record<string, string> = {};
async function call(method: string, path: string, token: string, body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}
// Corte de Ana: vendió $1,000, $300 con tarjeta y contó $700 (sin diferencia).
const edit = (changes: Record<string, unknown> = {}) => ({
  branch_id: branch,
  operation_id: randomUUID(),
  cut_id: cutId,
  register_number: 1,
  sales_cents: '100000',
  card_cents: '30000',
  declared_cents: '70000',
  note: '',
  reason: 'El cajero capturó mal la tarjeta',
  ...changes,
});
const treasury = async () =>
  (
    await db.query(
      `SELECT kind,cash_cents::text,bank_cents::text,note FROM treasury_entries
       WHERE branch_id=$1 ORDER BY occurred_at,kind`,
      [branch],
    )
  ).rows;
const cutRow = async () =>
  (await db.query('SELECT * FROM cuts WHERE branch_id=$1 AND id=$2', [branch, cutId])).rows[0];

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,2),($3,$4,1)', [
    branch,
    'Cortes corregidos',
    other,
    'Otra sucursal',
  ]);
  for (const [key, role, home, name] of [
    ['admin', 'admin', branch, 'Beto Admin'],
    ['employee', 'employee', branch, 'Ana Cajera'],
    ['otherAdmin', 'admin', other, 'Otro Admin'],
    ['owner', 'superadmin', null, 'Dueño'],
  ] as [string, string, string | null, string][]) {
    const u = (
      await db.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `${key}-${randomUUID().slice(0, 8)}`, name, role, home],
      )
    ).rows[0];
    ids[key] = u.id;
    tokens[key] = (await issueSession(u)).access_token;
  }
  for (const [target, id, user] of [
    [branch, cutId, ids.employee],
    [other, otherCut, ids.otherAdmin],
  ]) {
    await db.query(
      `INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,
         declared_cents,expected_cents,difference_cents,occurred_at,note)
       VALUES($1,$2,$3,1,'2026-12-10','Tarde',100000,30000,70000,70000,0,'2026-12-11T03:00:00Z','')`,
      [target, id, user],
    );
    await db.query(
      `INSERT INTO treasury_entries(branch_id,id,source_id,kind,cash_cents,bank_cents,note,actor_user_id,occurred_at)
       VALUES($1,gen_random_uuid(),$2,'cut',70000,30000,'Corte de ventas',$3,'2026-12-11T03:00:00Z')`,
      [target, id, user],
    );
  }
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  // Other test files expect the seed's owner to be the only active one.
  await db.query('UPDATE users SET active=false,deleted_at=now() WHERE id=$1', [ids.owner]);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  await db.end();
});

test('un empleado no puede corregir cortes ni ver sus correcciones', async () => {
  const r = await call('POST', '/cuts/edit', tokens.employee, edit({ card_cents: '0' }));
  a.equal(r.status, 403);
  const h = await call('GET', `/cuts/${cutId}/edits?branch_id=${branch}`, tokens.employee);
  a.equal(h.status, 403);
  a.equal((await cutRow()).card_cents, '30000');
});

test('el administrador corrige el corte: queda el historial, Caja general cuadra y se avisa', async () => {
  // En realidad la tarjeta fue $250 y el efectivo contado $740: esperado $750, faltan $10.
  const body = edit({ card_cents: '25000', declared_cents: '74000', note: 'Revisado' });
  const r = await call('POST', '/cuts/edit', tokens.admin, body);
  a.equal(r.status, 201, JSON.stringify(r.body));
  const cut = await cutRow();
  a.equal(cut.card_cents, '25000');
  a.equal(cut.declared_cents, '74000');
  a.equal(cut.expected_cents, '75000');
  a.equal(cut.difference_cents, '-1000');
  a.equal(cut.note, 'Revisado');
  a.ok(cut.edited_at);
  // El movimiento original del corte no cambia; la corrección entra aparte por la diferencia.
  const entries = await treasury();
  a.equal(entries.length, 2);
  a.deepEqual(entries[0], {
    kind: 'cut',
    cash_cents: '70000',
    bank_cents: '30000',
    note: 'Corte de ventas',
  });
  a.equal(entries[1].kind, 'cut_edit');
  a.equal(entries[1].cash_cents, '4000');
  a.equal(entries[1].bank_cents, '-5000');
  a.match(entries[1].note, /Corrección del corte de Ana Cajera \(tarde 10\/12\)/);
  const cash = entries.reduce((s, e) => s + BigInt(e.cash_cents), 0n),
    bank = entries.reduce((s, e) => s + BigInt(e.bank_cents), 0n);
  a.equal(cash.toString(), cut.declared_cents);
  a.equal(bank.toString(), cut.card_cents);
  // Historial con los valores de antes y después, quién y por qué.
  const h = await call('GET', `/cuts/${cutId}/edits?branch_id=${branch}`, tokens.admin);
  a.equal(h.status, 200);
  a.equal(h.body.items.length, 1);
  const [e] = h.body.items;
  a.equal(e.actor, 'Beto Admin');
  a.equal(e.reason, 'El cajero capturó mal la tarjeta');
  a.equal(e.before.card_cents, '30000');
  a.equal(e.after.card_cents, '25000');
  a.equal(e.before.difference_cents, '0');
  a.equal(e.after.difference_cents, '-1000');
  // El superadministrador recibe la notificación.
  const alert = (
    await db.query("SELECT * FROM alert_log WHERE branch_id=$1 AND kind='cut_edited'", [branch])
  ).rows;
  a.equal(alert.length, 1);
  a.equal(alert[0].user_id, ids.admin);
  a.equal(alert[0].business_date.toISOString().slice(0, 10), '2026-12-10');
  a.match(alert[0].message, /^Beto Admin modificó el corte de Ana Cajera \(tarde, 10\/12\)/);
  a.match(alert[0].message, /tarjeta \$300\.00 → \$250\.00/);
  a.match(alert[0].message, /efectivo contado \$700\.00 → \$740\.00/);
  a.match(alert[0].message, /Motivo: El cajero capturó mal la tarjeta$/);
  const n = await call('GET', `/alerts?branch_id=${branch}&group=edits`, tokens.owner);
  a.equal(n.status, 200);
  a.equal(n.body.summary.edits, 1);
  a.equal(n.body.items.length, 1);
  a.equal(n.body.items[0].kind, 'cut_edited');
  // Queda en la auditoría con el detalle legible.
  const audit = (
    await db.query("SELECT * FROM audit_events WHERE branch_id=$1 AND action='cut.edit'", [branch])
  ).rows;
  a.equal(audit.length, 1);
  a.equal(audit[0].actor_user_id, ids.admin);
  const detail = Object.fromEntries(audit[0].payload.detail.map((d: any) => [d.label, d.value]));
  a.equal(detail.Empleado, 'Ana Cajera');
  a.equal(detail.Tarjeta, '$300.00 → $250.00');
  a.equal(detail.Motivo, 'El cajero capturó mal la tarjeta');
  // Reintentar la misma operación no duplica nada.
  const again = await call('POST', '/cuts/edit', tokens.admin, body);
  a.equal(again.status, 201);
  a.equal((await treasury()).length, 2);
  a.equal(
    (await db.query('SELECT count(*)::int n FROM cut_edits WHERE branch_id=$1', [branch])).rows[0]
      .n,
    1,
  );
});

test('una corrección sin cambios o sin motivo se rechaza', async () => {
  const same = await call(
    'POST',
    '/cuts/edit',
    tokens.admin,
    edit({ card_cents: '25000', declared_cents: '74000', note: 'Revisado' }),
  );
  a.equal(same.status, 400);
  a.equal(same.body.code, 'NO_CHANGES');
  const noReason = await call('POST', '/cuts/edit', tokens.admin, edit({ reason: ' ' }));
  a.equal(noReason.status, 400);
  const bad = await call('POST', '/cuts/edit', tokens.admin, edit({ card_cents: '200000' }));
  a.equal(bad.status, 400);
  a.equal((await cutRow()).card_cents, '25000');
});

test('el superadministrador también corrige; una diferencia grande genera su aviso', async () => {
  // Contado $600 con esperado $750: faltan $150.
  const r = await call(
    'POST',
    '/cuts/edit',
    tokens.owner,
    edit({ card_cents: '25000', declared_cents: '60000', note: 'Revisado', register_number: 2 }),
  );
  a.equal(r.status, 201, JSON.stringify(r.body));
  const cut = await cutRow();
  a.equal(cut.register_number, 2);
  a.equal(cut.difference_cents, '-15000');
  const kinds = (
    await db.query(
      'SELECT kind,user_id,message FROM alert_log WHERE branch_id=$1 ORDER BY created_at',
      [branch],
    )
  ).rows;
  a.deepEqual(
    kinds.map((k) => k.kind),
    ['cut_edited', 'cut_difference', 'cut_edited'],
  );
  a.equal(kinds[1].user_id, ids.employee);
  a.match(kinds[2].message, /^Dueño modificó el corte de Ana Cajera/);
  a.match(kinds[2].message, /caja 1 → 2/);
  const entries = await treasury();
  a.equal(entries.length, 3);
  a.equal(entries[2].cash_cents, '-14000');
  a.equal(entries[2].bank_cents, '0');
  const h = await call('GET', `/cuts/${cutId}/edits?branch_id=${branch}`, tokens.owner);
  a.equal(h.body.items.length, 2);
  a.equal(h.body.items[1].actor, 'Dueño');
});

test('cada sucursal solo corrige sus propios cortes', async () => {
  // Un administrador de otra sucursal no puede elegir esta sucursal…
  const r = await call(
    'POST',
    '/cuts/edit',
    tokens.otherAdmin,
    edit({ card_cents: '0', declared_cents: '100000' }),
  );
  a.equal(r.status, 403);
  // …ni alcanzar desde la suya un corte de esta, ni esta uno de la otra.
  const mine = await call('POST', '/cuts/edit', tokens.otherAdmin, {
    ...edit({ card_cents: '0', declared_cents: '100000' }),
    branch_id: other,
  });
  a.equal(mine.status, 404);
  const theirs = await call(
    'POST',
    '/cuts/edit',
    tokens.admin,
    edit({ cut_id: otherCut, card_cents: '0', declared_cents: '100000' }),
  );
  a.equal(theirs.status, 404);
  a.equal(
    (await db.query('SELECT card_cents::text FROM cuts WHERE id=$1', [otherCut])).rows[0]
      .card_cents,
    '30000',
  );
});
