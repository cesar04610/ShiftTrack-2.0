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
// What the catalog keeps of each product, sent unchanged by a capture of catalog products.
const prices: Record<string, Record<string, unknown>> = {};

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
// A pair is a catalog product with its current prices; an object is sent as it is.
type Item = [string, number] | Record<string, unknown>;
const capture = (id: string, items: Item[], token = employeeToken) =>
  call(`/supplier-tickets/${id}/capture`, token, {
    branch_id: branch,
    items: items.map((i) =>
      Array.isArray(i)
        ? {
            product_id: i[0],
            quantity_milli: i[1],
            ...(prices[i[0]] ?? { cost_mills: 0, price_cents: 100 }),
          }
        : i,
    ),
  });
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
    sicarRow('7505', '', 'Refresco', '20.000000', { vat: true, cost: '10.000' }),
    sicarRow('7506', '', 'Gansito', '20.000000', { vat: true, ieps: true, cost: '10.000' }),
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
  for (const r of (
    await db.query(
      'SELECT id,clave,cost_mills::int,price_cents::int,vat,ieps,pack_pieces,cost_per_pack FROM products WHERE branch_id=$1',
      [branch],
    )
  ).rows) {
    products[r.clave] = r.id;
    prices[r.id] = {
      cost_mills: r.cost_mills,
      price_cents: r.price_cents,
      vat: r.vat,
      ieps: r.ieps,
      pack_pieces: r.pack_pieces,
      cost_per_pack: r.cost_per_pack,
    };
  }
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
      { clave: '7505', cost_mills: 10000 },
      { clave: '7506', cost_mills: 10000 },
    ],
  );
  const catalog = await call(`/products?branch_id=${branch}`, employeeToken);
  a.equal(catalog.body.products.find((p: any[]) => p[1] === '7503')[6], 3333);
  // IVA and IEPS of the product, from the IMPUESTO and IMP IEPS columns of SICAR.
  a.deepEqual(catalog.body.products.find((p: any[]) => p[1] === '7506').slice(7), [
    1,
    1,
    1,
    0,
    [],
    '',
    '',
  ]);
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
    created: 0,
    changed: 0,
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

test('captura: producto nuevo y precios cambiados quedan en el catálogo con su bitácora', async () => {
  const version = async () =>
    Number(
      (await db.query('SELECT version FROM product_catalogs WHERE branch_id=$1', [branch])).rows[0]
        .version,
    );
  const before = await version();
  const id = await ticket(119_000);
  const items = [
    // Bought at $50 with 20% profit: $60.
    {
      clave: '7509999',
      description: 'Takis fuego 70g',
      quantity_milli: 12_000,
      cost_mills: 50_000,
      price_cents: 6_000,
    },
    // The supplier raised the price of the plain chips to $50 → $50 stays, sale goes to $20.
    {
      product_id: products['7501'],
      quantity_milli: 10_000,
      cost_mills: 50_000,
      price_cents: 2_000,
    },
    // The chewing gum was bought cheaper.
    { product_id: products['7503'], quantity_milli: 30_000, cost_mills: 3_000, price_cents: 200 },
  ];
  const saved = await capture(id, items);
  a.equal(saved.status, 200);
  a.deepEqual(
    [saved.body.matched, saved.body.captured_cents, saved.body.created, saved.body.changed],
    [true, '119000', 1, 2],
  );
  a.equal(await version(), before + 1);
  const rows = (
    await db.query(
      'SELECT clave,description,cost_mills::int,price_cents::int,bulk,active FROM products WHERE branch_id=$1 AND clave = ANY($2) ORDER BY clave',
      [branch, ['7501', '7503', '7509999']],
    )
  ).rows;
  a.deepEqual(rows, [
    {
      clave: '7501',
      description: 'Papas sal 45g',
      cost_mills: 50000,
      price_cents: 2000,
      bulk: false,
      active: true,
    },
    {
      clave: '7503',
      description: 'Chicle',
      cost_mills: 3000,
      price_cents: 200,
      bulk: false,
      active: true,
    },
    {
      clave: '7509999',
      description: 'Takis fuego 70g',
      cost_mills: 50000,
      price_cents: 6000,
      bulk: false,
      active: true,
    },
  ]);
  const created = (
    await db.query('SELECT id FROM products WHERE branch_id=$1 AND clave=$2', [branch, '7509999'])
  ).rows[0].id;
  products['7509999'] = created;
  a.equal(await stock('7509999'), '12000');
  // The devices see the new product in the catalog they download.
  const catalog = await call(`/products?branch_id=${branch}`, employeeToken);
  a.deepEqual(catalog.body.products.find((p: any[]) => p[1] === '7509999').slice(3), [
    'Takis fuego 70g',
    6000,
    0,
    50000,
    0,
    0,
    1,
    0,
    [],
    '',
    '',
  ]);
  const audit = (
    await db.query(
      "SELECT payload FROM audit_events WHERE branch_id=$1 AND action='ticket.capture.products'",
      [branch],
    )
  ).rows;
  a.equal(audit.length, 1);
  a.deepEqual(
    audit[0].payload.created.map((c: any) => c.clave),
    ['7509999'],
  );
  a.deepEqual(
    audit[0].payload.changed.map((c: any) => [c.clave, c.before.price_cents, c.after.price_cents]),
    [
      ['7501', '1800', '2000'],
      ['7503', '200', '200'],
    ],
  );
  a.ok(audit[0].payload.detail?.length, 'la bitácora lleva el detalle legible');
  // A retry gets the same result, now that the product exists, and changes nothing more.
  const retry = await capture(id, items);
  a.deepEqual([retry.status, retry.body.matched, retry.body.captured_cents], [200, true, '119000']);
  a.equal(await stock('7509999'), '12000');
  a.equal(await version(), before + 1);
  Object.assign(prices[products['7501']], { cost_mills: 50_000, price_cents: 2_000 });
  Object.assign(prices[products['7503']], { cost_mills: 3_000, price_cents: 200 });
});

test('captura: un código que ya existe, sin precio, repetido o retirado del catálogo', async () => {
  const id = await ticket(5_000);
  const item = (clave: string, extra: Record<string, unknown> = {}) => ({
    clave,
    description: 'Algo',
    quantity_milli: 1_000,
    cost_mills: 50_000,
    price_cents: 6_000,
    ...extra,
  });
  const exists = await capture(id, [item('7502')]);
  a.deepEqual([exists.status, exists.body.code], [409, 'PRODUCT_EXISTS']);
  a.equal((await capture(id, [item('NUEVO-1', { price_cents: 0 })])).body.code, 'INVALID_PRICE');
  a.equal((await capture(id, [item('NUEVO-1'), item('nuevo-1')])).body.code, 'INVALID_CAPTURE');
  a.equal(
    (
      await capture(id, [
        [products['7502'], 1000],
        [products['7502'], 2000],
      ])
    ).body.code,
    'INVALID_CAPTURE',
  );
  // Neither an identifier with a description nor a new product without one.
  a.equal((await capture(id, [{ ...item('X1'), product_id: products['7502'] }])).status, 400);
  a.equal((await capture(id, [{ ...item('X1'), description: undefined }])).status, 400);
  // The alternate code of a product counts as already registered.
  await db.query("UPDATE products SET clave_alterna='ALT-7504' WHERE id=$1", [products['7504']]);
  a.equal((await capture(id, [item('alt-7504')])).body.code, 'PRODUCT_EXISTS');
  // A product an import withdrew comes back with the data of the capture.
  await db.query('UPDATE products SET active=false WHERE id=$1', [products['7504']]);
  const back = await capture(id, [item('7504', { description: 'Regresa', bulk: false })]);
  a.deepEqual([back.status, back.body.matched, back.body.created], [200, true, 1]);
  a.deepEqual(
    (
      await db.query(
        'SELECT id,description,active,price_cents::int FROM products WHERE clave=$1 AND branch_id=$2',
        ['7504', branch],
      )
    ).rows,
    [{ id: products['7504'], description: 'Regresa', active: true, price_cents: 6000 }],
  );
  a.equal(await stock('7504'), '3000');
});

test('captura con IVA e IEPS: cada producto suma los impuestos que lleva', async () => {
  // 10 refrescos (IVA) and 10 gansitos (IVA and IEPS) at $10 before taxes.
  const items: Item[] = [
    [products['7505'], 10_000],
    [products['7506'], 10_000],
  ];
  const plain = await ticket(20_000);
  a.deepEqual((await capture(plain, items)).body.captured_cents, '20000');
  const both = await ticket(24_128);
  const taxed = await call(`/supplier-tickets/${both}/capture`, employeeToken, {
    branch_id: branch,
    with_vat: true,
    with_ieps: true,
    items: items.map((i: any) => ({ product_id: i[0], quantity_milli: i[1], ...prices[i[0]] })),
  });
  // $116 + $100 × 1.08 × 1.16 = $125.28.
  a.deepEqual([taxed.body.matched, taxed.body.captured_cents], [true, '24128']);
  const vatOnly = await ticket(23_200);
  const vat = await call(`/supplier-tickets/${vatOnly}/capture`, employeeToken, {
    branch_id: branch,
    with_vat: true,
    items: items.map((i: any) => ({ product_id: i[0], quantity_milli: i[1], ...prices[i[0]] })),
  });
  a.deepEqual([vat.body.matched, vat.body.captured_cents], [true, '23200']);
  const detail = await call(`/supplier-tickets/${both}/capture?branch_id=${branch}`, adminToken);
  a.deepEqual(
    [detail.body.with_vat, detail.body.with_ieps, detail.body.items.map((i: any) => i.total_mills)],
    [true, true, ['116000', '125280']],
  );
  // The product's taxes can be changed in the capture; the catalog keeps them.
  const changed = await ticket(1_000);
  const off = await call(`/supplier-tickets/${changed}/capture`, employeeToken, {
    branch_id: branch,
    with_vat: true,
    items: [
      {
        product_id: products['7505'],
        quantity_milli: 1_000,
        ...prices[products['7505']],
        vat: false,
      },
    ],
  });
  a.deepEqual([off.body.captured_cents, off.body.changed], ['1000', 1]);
  a.equal(
    (await db.query('SELECT vat FROM products WHERE id=$1', [products['7505']])).rows[0].vat,
    false,
  );
});

test('compra por caja: las cajas entran como piezas y el precio por caja cuadra con el ticket', async () => {
  // Tamix: a box of 24 at $52.06, sold at $4.00 a piece. Two boxes cost $104.12.
  const id = await ticket(10_412);
  const tamix = {
    clave: '7509000',
    description: 'Tamix Picositas',
    quantity_milli: 48_000,
    cost_mills: 52_060,
    price_cents: 400,
    pack_pieces: 24,
    cost_per_pack: true,
    in_boxes: true,
  };
  const saved = await capture(id, [tamix]);
  a.deepEqual([saved.status, saved.body.matched, saved.body.captured_cents], [200, true, '10412']);
  products['7509000'] = (
    await db.query('SELECT id FROM products WHERE branch_id=$1 AND clave=$2', [branch, '7509000'])
  ).rows[0].id;
  a.equal(await stock('7509000'), '48000');
  const catalog = await call(`/products?branch_id=${branch}`, employeeToken);
  a.deepEqual(catalog.body.products.find((p: any[]) => p[1] === '7509000').slice(4), [
    400,
    0,
    52060,
    0,
    0,
    24,
    1,
    [],
    '',
    '',
  ]);
  const detail = await call(`/supplier-tickets/${id}/capture?branch_id=${branch}`, adminToken);
  a.deepEqual(
    [
      detail.body.items[0].in_boxes,
      detail.body.items[0].pack_pieces,
      detail.body.items[0].total_mills,
    ],
    [true, 24, '104120'],
  );
  // Loose pieces of a product bought by the box: 5 pieces at $52.06 / 24.
  const loose = await ticket(1_085);
  const pieces = await capture(loose, [
    {
      product_id: products['7509000'],
      quantity_milli: 5_000,
      cost_mills: 52_060,
      price_cents: 400,
      pack_pieces: 24,
      cost_per_pack: true,
    },
  ]);
  a.deepEqual(
    [pieces.body.matched, pieces.body.captured_cents, pieces.body.changed],
    [true, '1085', 0],
  );
  a.equal(await stock('7509000'), '53000');
  // Price per piece with a box of 12: two boxes are 24 pieces at $25.
  const perPiece = await ticket(60_000);
  const box = await capture(perPiece, [
    {
      product_id: products['7502'],
      quantity_milli: 24_000,
      ...prices[products['7502']],
      pack_pieces: 12,
      in_boxes: true,
    },
  ]);
  a.deepEqual([box.body.captured_cents, box.body.changed], ['60000', 1]);
  // Wrong boxes are refused.
  const bad = await ticket(1_000);
  a.equal(
    (await capture(bad, [{ ...tamix, clave: 'X9', quantity_milli: 30_000 }])).body.code,
    'INVALID_QUANTITY',
  );
  a.equal(
    (await capture(bad, [{ ...tamix, clave: 'X9', pack_pieces: 1, in_boxes: false }])).body.code,
    'INVALID_CAPTURE',
  );
  a.equal(
    (
      await capture(bad, [
        { ...tamix, clave: 'X9', bulk: true, in_boxes: false, quantity_milli: 1_500 },
      ])
    ).body.code,
    'INVALID_CAPTURE',
  );
  a.equal(
    (
      await db.query(
        "SELECT payload FROM audit_events WHERE branch_id=$1 AND action='ticket.capture.products' AND payload->>'ticket_id'=$2",
        [branch, id],
      )
    ).rows[0].payload.detail.some((d: any) => /caja de 24/.test(JSON.stringify(d))),
    true,
  );
});
