import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import pg from 'pg';
import { canonical, type Command } from '../packages/domain/index.js';
import { sicarFile, sicarRow } from './xls-fixture.js';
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
const { issueSession, issueGrant } = await import('../apps/api/src/security.js');
const { processCommand } = await import('../apps/api/src/commands.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID(),
  device = randomUUID(),
  pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
let server: ReturnType<typeof app.listen>,
  base: string,
  adminToken: string,
  employeeToken: string,
  otherToken: string,
  employee: any,
  grant: any,
  products: Record<string, string> = {};

async function call(path: string, token: string, body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const stock = async (id: string, token = employeeToken) =>
  (await call(`/inventory/stock?branch_id=${branch}&ids=${id}`, token)).body.stock[0];
const count = (product: string, counted: number, token = employeeToken, operation = randomUUID()) =>
  call('/inventory/counts', token, {
    branch_id: branch,
    operation_id: operation,
    product_id: product,
    counted_milli: counted,
  });
async function sell(product: string, quantity: number, price: number, at = new Date()) {
  const total = Math.floor((quantity * price + 500) / 1000);
  const c: Command = {
    operation_id: randomUUID(),
    schema_version: 1,
    type: 'sale.create',
    branch_id: branch,
    actor_user_id: employee.id,
    device_id: device,
    grant_id: grant.body.grant_id,
    assignment_epoch: 1,
    device_seq: 0,
    expected_version: '0',
    occurred_at: at.toISOString(),
    depends_on: [],
    payload: {
      id: randomUUID(),
      payment: 'card',
      items: JSON.stringify([[product, quantity, price]]),
      total_cents: String(total),
      received_cents: String(total),
      register_number: '1',
    },
  };
  c.signature = sign('sha256', Buffer.from(canonical(c)), {
    key: pair.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  await processCommand(c, device);
}

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,2),($3,$4,1)', [
    branch,
    'Inventario prueba',
    other,
    'Otra sucursal inventario',
  ]);
  for (const [role, home, name] of [
    ['admin', branch, 'Admin Inventario'],
    ['employee', branch, 'Fulanito'],
    ['admin', other, 'Admin otra'],
  ]) {
    const u = (
      await db.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `${role}-${randomUUID().slice(0, 8)}`, name, role, home],
      )
    ).rows[0];
    const issued = await issueSession(u);
    if (home === other) otherToken = issued.access_token;
    else if (role === 'admin') adminToken = issued.access_token;
    else {
      employeeToken = issued.access_token;
      employee = u;
    }
  }
  await db.query('INSERT INTO devices VALUES($1,$2,$3,$4,true)', [
    device,
    branch,
    'Caja de prueba',
    pair.publicKey.export({ format: 'jwk' }),
  ]);
  grant = await issueGrant(employee, device, pair.publicKey.export({ format: 'jwk' }), 1);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const file = sicarFile([
    sicarRow('7501', '', 'Kermato litro', '30.000000'),
    sicarRow('1000', '', 'Aguacate kg', '58.000000', { bulk: true }),
  ]);
  const upload = async (mode: string, extra: Record<string, string> = {}) => {
    const query = new URLSearchParams({ branch_id: branch, mode, ...extra });
    const r = await fetch(`${base}/api/v1/products/import?${query}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/vnd.ms-excel',
        Authorization: `Bearer ${adminToken}`,
      },
      body: new Uint8Array(file),
    });
    return r.json();
  };
  const preview = await upload('preview');
  await upload('confirm', { operation_id: randomUUID(), preview_hash: preview.preview_hash });
  for (const r of (await db.query('SELECT id,clave FROM products WHERE branch_id=$1', [branch]))
    .rows)
    products[r.clave] = r.id;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  await db.end();
});

test('existencia: sin conteo empieza en 0 y las ventas la dejan negativa', async () => {
  const kermato = products['7501'];
  a.deepEqual(await stock(kermato), {
    product_id: kermato,
    stock_milli: '0',
    counted_at: null,
    counted_by: null,
  });
  await sell(kermato, 6000, 3000);
  a.equal((await stock(kermato)).stock_milli, '-6000');
});

test('conteo: fija la existencia, registra quién y cuánto cambió, y las ventas posteriores restan', async () => {
  const kermato = products['7501'];
  const operation = randomUUID();
  const saved = await count(kermato, 20_000, employeeToken, operation);
  a.equal(saved.status, 200);
  a.equal(saved.body.previous_milli, '-6000');
  a.equal(saved.body.stock_milli, '20000');
  a.equal(saved.body.change_milli, '26000');
  a.equal(saved.body.counted_by, 'Fulanito');
  // Repeating the same save (a retry) does not count twice.
  const again = await count(kermato, 20_000, employeeToken, operation);
  a.deepEqual(again.body, saved.body);
  a.equal(
    (await db.query('SELECT count(*)::int n FROM inventory_counts WHERE product_id=$1', [kermato]))
      .rows[0].n,
    1,
  );
  a.equal((await count(kermato, 5_000, employeeToken, operation)).status, 409);
  await sell(kermato, 3000, 3000);
  const now = await stock(kermato);
  a.equal(now.stock_milli, '17000');
  a.equal(now.counted_by, 'Fulanito');
  const offline = new Date();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const fewer = await count(kermato, 7_000, adminToken);
  a.equal(fewer.body.change_milli, '-10000');
  // A sale captured offline before the count, synced after it: it had already left the shelf
  // when the product was counted, so it does not subtract again.
  await sell(kermato, 2000, 3000, offline);
  a.equal((await stock(kermato)).stock_milli, '7000');
});

test('conteo: piezas enteras, granel en gramos, datos inválidos y producto ajeno', async () => {
  const kermato = products['7501'],
    aguacate = products['1000'];
  a.equal((await count(kermato, 1500)).body.code, 'INVALID_QUANTITY');
  const kilos = await count(aguacate, 2_750);
  a.equal(kilos.status, 200);
  a.equal(kilos.body.stock_milli, '2750');
  a.equal((await count(kermato, -1)).status, 400);
  a.equal((await count(randomUUID(), 1000)).status, 404);
  // Another branch's administrator cannot read or count this branch.
  a.equal(
    (await call(`/inventory/stock?branch_id=${branch}&ids=${kermato}`, otherToken)).status,
    403,
  );
  a.equal((await count(kermato, 1000, otherToken)).status, 403);
  a.equal((await call(`/inventory/stock?ids=${kermato}`, otherToken)).body.stock.length, 0);
});

test('bitácora: solo administradores, con persona, producto y cambio', async () => {
  const today = new Date().toISOString().slice(0, 10),
    from = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10),
    to = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  a.equal(
    (await call(`/inventory/log?branch_id=${branch}&from=${today}&to=${today}`, employeeToken))
      .status,
    403,
  );
  const log = await call(`/inventory/log?branch_id=${branch}&from=${from}&to=${to}`, adminToken);
  a.equal(log.status, 200);
  const rows = log.body.entries.map((e: any) => [
    e.user_name,
    e.description,
    e.previous_milli,
    e.counted_milli,
    e.change_milli,
  ]);
  a.deepEqual(rows, [
    ['Fulanito', 'Aguacate kg', '0', '2750', '2750'],
    ['Admin Inventario', 'Kermato litro', '17000', '7000', '-10000'],
    ['Fulanito', 'Kermato litro', '-6000', '20000', '26000'],
  ]);
  const other = await call(`/inventory/log?from=${from}&to=${to}`, otherToken);
  a.equal(other.body.entries.length, 0);
  // The application role cannot delete the log.
  const grants = (
    await db.query(
      "SELECT privilege_type FROM information_schema.role_table_grants WHERE table_name='inventory_counts' AND grantee='shifttrack_app'",
    )
  ).rows.map((r) => r.privilege_type);
  a.ok(grants.includes('INSERT') && !grants.includes('DELETE'));
});
