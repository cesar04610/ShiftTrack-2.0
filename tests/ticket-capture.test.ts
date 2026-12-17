import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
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
const { issueSession } = await import('../apps/api/src/security.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID(),
  supplier = randomUUID(),
  shift = randomUUID();
let server: ReturnType<typeof app.listen>,
  base: string,
  adminToken: string,
  employeeToken: string,
  otherToken: string,
  employee: any;
const products: Record<string, string> = {};

async function call(path: string, token: string, body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
async function ticket(amount: number) {
  const id = randomUUID();
  await db.query(
    'INSERT INTO tickets(branch_id,id,supplier_id,shift_id,actor_user_id,amount_cents,occurred_at) VALUES($1,$2,$3,$4,$5,$6,now())',
    [branch, id, supplier, shift, employee.id, amount],
  );
  return id;
}
const capture = (id: string, items: [string, number][], token = employeeToken) =>
  call(`/supplier-tickets/${id}/capture`, token, { branch_id: branch, items });
const stock = async (clave: string) =>
  (await call(`/inventory/stock?branch_id=${branch}&ids=${products[clave]}`, employeeToken)).body
    .stock[0].stock_milli;
async function photo(id: string, token = employeeToken, color = '#c00') {
  const image = await sharp({
    create: { width: 40, height: 60, channels: 3, background: color },
  })
    .jpeg()
    .toBuffer();
  const response = await fetch(`${base}/api/v1/supplier-tickets/${id}/photo?branch_id=${branch}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` },
    body: new Uint8Array(image),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,3),($3,$4,1)', [
    branch,
    'Tickets prueba',
    other,
    'Otra sucursal tickets',
  ]);
  for (const [role, home, name] of [
    ['admin', branch, 'Admin Tickets'],
    ['employee', branch, 'Cajero proveedores'],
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
  await db.query('INSERT INTO suppliers(branch_id,id,company) VALUES($1,$2,$3)', [
    branch,
    supplier,
    'Sabritas',
  ]);
  await db.query(
    'INSERT INTO supplier_shifts(branch_id,id,actor_user_id,business_date,opened_at,opening_cents) VALUES($1,$2,$3,current_date,now(),0)',
    [branch, shift, employee.id],
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const file = sicarFile([
    sicarRow('7501', '', 'Papas sal 45g', '18.000000', { cost: '50.000' }),
    sicarRow('7502', '', 'Papas limón 45g', '18.000000', { cost: '25.000' }),
    sicarRow('7503', '', 'Chicle', '2.000000', { cost: '3.333' }),
    sicarRow('7504', '', 'Sin costo', '5.000000', { cost: '0' }),
    sicarRow('1000', '', 'Aguacate kg', '58.000000', { bulk: true, cost: '45.000' }),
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

test('catálogo: se importa el precio de compra de SICAR y viaja a los equipos', async () => {
  a.deepEqual(
    (
      await db.query(
        'SELECT clave,cost_mills::int FROM products WHERE branch_id=$1 ORDER BY clave',
        [branch],
      )
    ).rows,
    [
      { clave: '1000', cost_mills: 45000 },
      { clave: '7501', cost_mills: 50000 },
      { clave: '7502', cost_mills: 25000 },
      { clave: '7503', cost_mills: 3333 },
      { clave: '7504', cost_mills: 0 },
    ],
  );
  const catalog = await call(`/products?branch_id=${branch}`, employeeToken);
  a.equal(catalog.body.products.find((p: any[]) => p[1] === '7503')[6], 3333);
});

test('captura: cuadra con el ticket, suma al inventario y no se captura dos veces', async () => {
  const id = await ticket(100_000);
  const items: [string, number][] = [
    [products['7501'], 10_000],
    [products['7502'], 20_000],
  ];
  const saved = await capture(id, items);
  a.equal(saved.status, 200);
  a.deepEqual(saved.body, {
    ticket_id: id,
    matched: true,
    ticket_cents: '100000',
    captured_cents: '100000',
  });
  a.equal(await stock('7501'), '10000');
  a.equal(await stock('7502'), '20000');
  // A retry of the same capture returns it; a different one is refused.
  a.deepEqual((await capture(id, items)).body, saved.body);
  const twice = await capture(id, [[products['7501'], 1000]]);
  a.equal(twice.status, 409);
  a.equal(twice.body.code, 'ALREADY_CAPTURED');
  a.equal(await stock('7501'), '10000');
  const detail = await call(`/supplier-tickets/${id}/capture?branch_id=${branch}`, adminToken);
  a.deepEqual(
    detail.body.items.map((i: any) => [i.description, i.quantity_milli, i.cost_mills]),
    [
      ['Papas sal 45g', '10000', '50000'],
      ['Papas limón 45g', '20000', '25000'],
    ],
  );
  a.equal(detail.body.user_name, 'Cajero proveedores');
});

test('captura: si no cuadra se guarda marcada; tolerancia de 50 centavos por decimales', async () => {
  const short = await ticket(100_000);
  // 988 pesos against a ticket of 1,000: someone left pieces out or a price changed.
  const off = await capture(short, [
    [products['7501'], 10_000],
    [products['7502'], 19_000],
    [products['7503'], 3_000],
    [products['7504'], 2_000],
  ]);
  a.deepEqual([off.body.matched, off.body.captured_cents], [false, '98500']);
  const close = await ticket(10_000);
  // 30 × 3.333 = 99.99 pesos for a ticket of 100.
  const ok = await capture(close, [[products['7503'], 30_000]]);
  a.deepEqual([ok.body.matched, ok.body.captured_cents], [true, '9999']);
  const extras = await call(
    `/supplier-tickets/extras?branch_id=${branch}&ids=${short},${close}`,
    employeeToken,
  );
  a.deepEqual(
    extras.body.captures
      .map((c: any) => [c.ticket_id, c.matched])
      .sort((x: any[], y: any[]) => Number(x[1]) - Number(y[1])),
    [
      [short, false],
      [close, true],
    ],
  );
});

test('captura: granel en kilos, datos inválidos, ticket sin sincronizar, anulado y otra sucursal', async () => {
  const id = await ticket(11_250);
  a.equal((await capture(id, [[products['7501'], 1500]])).body.code, 'INVALID_QUANTITY');
  a.equal((await capture(id, [[randomUUID(), 1000]])).status, 404);
  a.equal((await capture(id, [])).status, 400);
  const pending = await capture(randomUUID(), [[products['7501'], 1000]]);
  a.equal(pending.body.code, 'TICKET_PENDING');
  a.equal((await capture(id, [[products['7501'], 1000]], otherToken)).status, 403);
  const kilos = await capture(id, [[products['1000'], 2_500]]);
  a.deepEqual([kilos.body.matched, kilos.body.captured_cents], [true, '11250']);
  a.equal(await stock('1000'), '2500');
  // Voiding the ticket takes its pieces out of the inventory again.
  await db.query('UPDATE tickets SET voided=true WHERE id=$1', [id]);
  a.equal(await stock('1000'), '0');
  const voided = await ticket(500);
  await db.query('UPDATE tickets SET voided=true WHERE id=$1', [voided]);
  a.equal((await capture(voided, [[products['7501'], 1000]])).body.code, 'TICKET_VOIDED');
});

test('inventario: un conteo después de la captura manda, y la bitácora muestra los tickets', async () => {
  const counted = await call('/inventory/counts', employeeToken, {
    branch_id: branch,
    operation_id: randomUUID(),
    product_id: products['7502'],
    counted_milli: 5_000,
  });
  a.equal(counted.body.previous_milli, '39000');
  await new Promise((resolve) => setTimeout(resolve, 20));
  const id = await ticket(25_000);
  await capture(id, [[products['7502'], 10_000]]);
  a.equal(await stock('7502'), '15000');
  const day = new Date(),
    from = new Date(+day - 2 * 86_400_000).toISOString().slice(0, 10),
    to = new Date(+day + 2 * 86_400_000).toISOString().slice(0, 10);
  const log = await call(
    `/inventory/log?branch_id=${branch}&from=${from}&to=${to}&product_id=${products['7502']}`,
    adminToken,
  );
  a.deepEqual(
    log.body.entries.map((e: any) => [e.kind, e.user_name, e.change_milli, e.supplier]),
    [
      ['receipt', 'Cajero proveedores', '10000', 'Sabritas'],
      ['count', 'Cajero proveedores', '-34000', null],
      ['receipt', 'Cajero proveedores', '19000', 'Sabritas'],
      ['receipt', 'Cajero proveedores', '20000', 'Sabritas'],
    ],
  );
});

test('foto del ticket: se guarda, se reemplaza y la ve la sucursal', async () => {
  const id = await ticket(5_000);
  const first = await photo(id);
  a.equal(first.status, 200);
  const second = await photo(id, employeeToken, '#0c0');
  a.notEqual(second.body.media_id, first.body.media_id);
  const extras = await call(`/supplier-tickets/extras?branch_id=${branch}&ids=${id}`, adminToken);
  a.deepEqual(extras.body.photos, [{ ticket_id: id, media_id: second.body.media_id }]);
  const old = await fetch(
    `${base}/api/v1/media/${first.body.media_id}/content?branch_id=${branch}`,
    { headers: { Authorization: `Bearer ${employeeToken}` } },
  );
  a.equal(old.status, 410);
  const current = await fetch(
    `${base}/api/v1/media/${second.body.media_id}/content?branch_id=${branch}`,
    { headers: { Authorization: `Bearer ${employeeToken}` } },
  );
  a.equal(current.status, 200);
  a.equal(current.headers.get('content-type'), 'image/jpeg');
  a.equal((await photo(randomUUID())).body.code, 'TICKET_PENDING');
  const bad = await fetch(`${base}/api/v1/supplier-tickets/${id}/photo?branch_id=${branch}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${employeeToken}` },
    body: 'no es imagen',
  });
  a.equal(bad.status, 400);
  a.equal((await photo(id, otherToken)).status, 403);
});
