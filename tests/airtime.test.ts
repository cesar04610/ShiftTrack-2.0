import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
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
process.env.AIRTIME_PROVIDER = 'simulated';
process.env.AIRTIME_SIMULATED_DELAY_MS = '0';
process.env.AIRTIME_RETRY_MS = '0';
process.env.AIRTIME_STATUS_DELAY_MS = '0';
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');
const { issueSession } = await import('../apps/api/src/security.js');
const { resolvePendingAirtime } = await import('../apps/api/src/airtime/service.js');
const { airtimeProvider } = await import('../apps/api/src/airtime/provider.js');
const { sivetelCall } = await import('../apps/api/src/airtime/sivetel.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID();
let server: ReturnType<typeof app.listen>,
  base: string,
  adminToken: string,
  employeeToken: string,
  idleToken: string,
  otherToken: string,
  employee: any;

async function call(path: string, body?: unknown, token = employeeToken) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const topup = (account: string, extra: Record<string, string> = {}) => ({
  id: randomUUID(),
  product_code: 'TELCEL',
  account,
  amount_cents: '10000',
  payment: 'cash',
  received_cents: '20000',
  ...extra,
});
const attemptsOf = async (id: string) =>
  (
    await call(`/airtime/operations/${id}?branch_id=${branch}`, undefined, adminToken)
  ).body.attempts.map((x: any) => `${x.action}:${x.outcome}`);

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,2),($3,$4,1)', [
    branch,
    'Recargas prueba',
    other,
    'Otra sucursal recargas',
  ]);
  const make = async (role: string, home: string) => {
    const u = (
      await db.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `${role}-${randomUUID().slice(0, 8)}`, `Persona ${role}`, role, home],
      )
    ).rows[0];
    return { user: u, token: (await issueSession(u)).access_token as string };
  };
  adminToken = (await make('admin', branch)).token;
  const e = await make('employee', branch);
  employee = e.user;
  employeeToken = e.token;
  idleToken = (await make('employee', branch)).token;
  otherToken = (await make('admin', other)).token;
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const selected = await call('/registers/select', { register_number: 1 });
  a.equal(selected.status, 200, JSON.stringify(selected.body));
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  await db.end();
});

test('catálogo del modo de prueba: compañías de recarga y servicios', async () => {
  const r = await call(`/airtime/catalog`);
  a.equal(r.status, 200);
  a.equal(r.body.enabled, true);
  a.equal(r.body.test_mode, true);
  a.equal(r.body.provider, 'simulated');
  const codes = r.body.products.map((p: any) => p.code);
  for (const code of ['TELCEL', 'ATT', 'CFE', 'TELMEX', 'TELCEL_PLAN', 'ATT_PLAN'])
    a.ok(codes.includes(code));
});

test('recarga aprobada: folio consecutivo, autorización y repetición sin doble cobro', async () => {
  const body = topup('6141234567');
  const r = await call('/airtime/operations', body);
  a.equal(r.status, 201, JSON.stringify(r.body));
  a.equal(r.body.status, 'approved');
  a.equal(r.body.folio_label, `R-${String(r.body.folio).padStart(6, '0')}`);
  a.ok(r.body.authorization_code);
  a.equal(r.body.total_cents, '10000');
  a.equal(r.body.change_cents, '10000');
  a.equal(r.body.register_number, 1);
  a.equal(r.body.test_mode, true);
  // La respuesta se perdió y el equipo repite: misma operación, mismo folio, sin otro envío.
  const again = await call('/airtime/operations', body);
  a.equal(again.status, 200);
  a.equal(again.body.folio, r.body.folio);
  a.deepEqual(await attemptsOf(body.id), ['send:approved']);
  const conflict = await call('/airtime/operations', { ...body, amount_cents: '20000' });
  a.equal(conflict.status, 409);
  const next = await call('/airtime/operations', topup('6141234568'));
  a.equal(next.body.folio, r.body.folio + 1);
  const audit = (
    await db.query(
      "SELECT payload FROM audit_events WHERE branch_id=$1 AND action='airtime.operation' AND payload->>'id'=$2",
      [branch, body.id],
    )
  ).rows[0].payload;
  a.equal(audit.account, '••••••4567');
  a.equal(audit.status, 'approved');
});

test('validación: monto de la compañía, número, pago y caja seleccionada', async () => {
  const bad = async (body: any, code: string, token = employeeToken) => {
    const r = await call('/airtime/operations', body, token);
    a.equal(r.body.code, code, JSON.stringify(r.body));
  };
  await bad(topup('6141234567', { amount_cents: '12300' }), 'INVALID_AMOUNT');
  await bad(topup('614123'), 'INVALID_ACCOUNT');
  await bad(topup('6141234567', { received_cents: '5000' }), 'INVALID_AMOUNT');
  await bad(topup('6141234567', { payment: 'card', received_cents: '20000' }), 'INVALID_AMOUNT');
  await bad(topup('6141234567', { product_code: 'NOEXISTE' }), 'NOT_FOUND');
  await bad(topup('6141234567'), 'REGISTER_REQUIRED', idleToken);
  // Nada de lo rechazado consumió folio.
  const { n } = (
    await db.query('SELECT count(*)::int AS n FROM airtime_operations WHERE branch_id=$1', [branch])
  ).rows[0];
  const { last_folio } = (
    await db.query('SELECT last_folio FROM airtime_folios WHERE branch_id=$1', [branch])
  ).rows[0];
  a.equal(Number(last_folio), n);
});

test('rechazo del proveedor: queda rechazada con su mensaje y no cuenta en el corte', async () => {
  const r = await call('/airtime/operations', topup('6140000000'));
  a.equal(r.body.status, 'rejected');
  a.match(r.body.message, /no es válido/);
  a.equal(r.body.authorization_code, null);
});

test('sin respuesta del proveedor: verifica antes de reenviar', async () => {
  // El envío se aplicó pero no llegó la respuesta: la consulta lo confirma, sin segundo envío.
  const confirmed = await call('/airtime/operations', topup('6141231111'));
  a.equal(confirmed.body.status, 'approved');
  a.deepEqual(await attemptsOf(confirmed.body.id), ['send:unknown', 'status:approved']);
  // El proveedor no la tiene: se reenvía una sola vez.
  const resent = await call('/airtime/operations', topup('6141232222'));
  a.equal(resent.body.status, 'approved');
  a.deepEqual(await attemptsOf(resent.body.id), [
    'send:unknown',
    'status:not_found',
    'send:approved',
  ]);
  // No salió: se reintenta sin consultar.
  const retried = await call('/airtime/operations', topup('6141233333'));
  a.equal(retried.body.status, 'approved');
  a.deepEqual(await attemptsOf(retried.body.id), ['send:not_sent', 'send:approved']);
});

test('en verificación: el cajero y el worker vuelven a consultar sin reenviar', async () => {
  const r = await call('/airtime/operations', topup('6141234444'));
  a.equal(r.body.status, 'pending');
  const checked = await call(`/airtime/operations/${r.body.id}/check`, {});
  a.equal(checked.body.status, 'pending');
  await db.query(
    "UPDATE airtime_operations SET created_at=now()-interval '2 minutes' WHERE id=$1",
    [r.body.id],
  );
  a.ok((await resolvePendingAirtime()) >= 1);
  const sends = (await attemptsOf(r.body.id)).filter((x: string) => x.startsWith('send'));
  a.deepEqual(sends, ['send:unknown']);
  // Otro empleado no la ve; otra sucursal tampoco.
  a.equal((await call(`/airtime/operations/${r.body.id}`, undefined, idleToken)).status, 404);
  a.equal(
    (await call(`/airtime/operations/${r.body.id}?branch_id=${other}`, undefined, otherToken))
      .status,
    404,
  );
});

test('una operación vieja que el proveedor no tiene se da por no aplicada, sin reenviarla', async () => {
  const body = topup('6141232222');
  const id = body.id;
  // Simula una operación que quedó guardada sin enviarse y se verifica mucho después.
  await db.query(
    `INSERT INTO airtime_operations(branch_id,id,folio,user_id,register_number,kind,provider,test_mode,product_code,product_name,account,
       amount_cents,fee_cents,total_cents,payment,received_cents,change_cents,status,created_at)
     VALUES($1,$2,9000,$3,1,'topup','simulated',true,'TELCEL','Telcel','6141232222',10000,0,10000,'cash',10000,0,'pending',now()-interval '1 hour')`,
    [branch, id, employee.id],
  );
  await db.query(
    "INSERT INTO airtime_attempts(branch_id,operation_id,attempt,action,outcome,started_at) VALUES($1,$2,1,'send','unknown',now())",
    [branch, id],
  );
  await db.query('UPDATE airtime_operations SET attempts=1 WHERE id=$1', [id]);
  const r = await call(`/airtime/operations/${id}/check`, {});
  a.equal(r.body.status, 'rejected');
  a.match(r.body.message, /no se aplicó/);
  a.deepEqual(await attemptsOf(id), ['send:unknown', 'status:not_found']);
});

test('pago de servicio: consulta de adeudo y comisión al cliente', async () => {
  process.env.AIRTIME_BILL_FEE = '10';
  try {
    const lookup = await call('/airtime/bill-lookup', {
      product_code: 'CFE',
      account: '123456789012',
    });
    a.equal(lookup.status, 200);
    a.ok(Number(lookup.body.amount_cents) >= 10_000);
    const r = await call('/airtime/operations', {
      id: randomUUID(),
      product_code: 'CFE',
      account: '1234 5678 9012',
      amount_cents: lookup.body.amount_cents,
      payment: 'card',
      received_cents: String(Number(lookup.body.amount_cents) + 1000),
    });
    a.equal(r.status, 201, JSON.stringify(r.body));
    a.equal(r.body.kind, 'bill');
    a.equal(r.body.account, '123456789012');
    a.equal(r.body.fee_cents, '1000');
    a.equal(r.body.status, 'approved');
    const telmex = await call('/airtime/bill-lookup', {
      product_code: 'TELCEL_PLAN',
      account: '6141234567',
    });
    a.equal(telmex.body.code, 'NOT_SUPPORTED');
  } finally {
    delete process.env.AIRTIME_BILL_FEE;
  }
});

test('listas: el empleado ve las suyas, el administrador las del día y el snapshot las lleva', async () => {
  const mine = await call('/airtime/operations');
  a.ok(mine.body.operations.length >= 5);
  a.ok(mine.body.operations.every((o: any) => o.user_id === employee.id));
  a.equal((await call('/airtime/operations?date=2026-01-01')).status, 403);
  const today = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
  const day = await call(
    `/airtime/operations?branch_id=${branch}&date=${today}`,
    undefined,
    adminToken,
  );
  a.equal(day.status, 200);
  const snapshot = await call('/snapshot');
  a.ok(snapshot.body.airtime.some((o: any) => o.status === 'approved'));
  a.ok(snapshot.body.airtime.some((o: any) => o.status === 'pending'));
  const balance = await call(`/airtime/balance?branch_id=${branch}`, undefined, adminToken);
  a.equal(balance.body.test_mode, true);
  a.equal((await call('/airtime/balance')).status, 403);
});

test('proveedor apagado o sin credenciales: las pantallas lo dicen y no se cobra', async () => {
  process.env.AIRTIME_PROVIDER = 'off';
  try {
    const catalog = await call('/airtime/catalog');
    a.equal(catalog.body.enabled, false);
    const r = await call('/airtime/operations', topup('6141234567'));
    a.equal(r.status, 503);
    a.equal(r.body.code, 'AIRTIME_DISABLED');
    process.env.AIRTIME_PROVIDER = 'sivetel';
    const state = airtimeProvider();
    a.equal(state.enabled, false);
    a.match((state as any).reason, /SIVETEL_API_URL/);
    a.doesNotMatch((state as any).reason, /http/);
  } finally {
    process.env.AIRTIME_PROVIDER = 'simulated';
  }
});

test('adaptador Sivetel: distingue «no salió» de «sin respuesta» para los reintentos', async () => {
  const hang = createServer(() => {});
  hang.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => hang.once('listening', resolve));
  const saved = { ...process.env };
  try {
    process.env.SIVETEL_USER = 'usuario-prueba';
    process.env.SIVETEL_PASSWORD = 'clave-prueba';
    process.env.SIVETEL_API_URL = `http://127.0.0.1:${(hang.address() as any).port}/api`;
    const timeout = await sivetelCall('/estado', undefined, 200);
    a.equal(timeout.ok, false);
    a.equal((timeout as any).outcome.outcome, 'unknown');
    hang.close();
    await new Promise((r) => setTimeout(r, 50));
    const refused = await sivetelCall('/estado', undefined, 200);
    a.equal((refused as any).outcome.outcome, 'not_sent');
    process.env.AIRTIME_PROVIDER = 'sivetel';
    const catalog = await call('/airtime/catalog');
    a.equal(catalog.body.enabled, false);
    a.match(catalog.body.reason, /Sivetel/);
    a.doesNotMatch(JSON.stringify(catalog.body), /clave-prueba/);
  } finally {
    for (const k of ['SIVETEL_USER', 'SIVETEL_PASSWORD', 'SIVETEL_API_URL']) delete process.env[k];
    Object.assign(process.env, { AIRTIME_PROVIDER: saved.AIRTIME_PROVIDER });
    hang.close();
  }
});
