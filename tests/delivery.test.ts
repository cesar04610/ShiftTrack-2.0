import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import pg from 'pg';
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
// Clip de mentira: guarda los cobros que se le piden y dice de cada uno lo que indique la prueba.
const clip = {
  down: false,
  checkouts: new Map<string, { status: string; body: any }>(),
  auth: '',
};
const fakeClip = createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  clip.auth = String(req.headers.authorization);
  const answer = (status: number, body: object) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (clip.down) return answer(500, {});
  if (req.method === 'POST') {
    const id = randomUUID();
    clip.checkouts.set(id, { status: 'CHECKOUT_CREATED', body: JSON.parse(raw) });
    return answer(200, {
      payment_request_id: id,
      payment_request_url: `http://127.0.0.1/pagar/${id}`,
      status: 'CHECKOUT_CREATED',
    });
  }
  const id = req.url!.split('/').at(-1)!,
    found = clip.checkouts.get(id);
  if (!found) return answer(404, {});
  answer(200, {
    payment_request_id: id,
    status: found.status,
    amount: found.body.amount,
    currency: 'MXN',
  });
}).listen(0, '127.0.0.1');
await once(fakeClip, 'listening');
process.env.CLIP_API_URL = `http://127.0.0.1:${(fakeClip.address() as any).port}`;
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');
const { expirePickups, sweepPayments } = await import('../apps/api/src/delivery.js');
const { clipOn } = await import('../apps/api/src/clip.js');
const { issueSession, digest } = await import('../apps/api/src/security.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID(),
  slug = `prueba-${randomUUID().slice(0, 8)}`;
let server: ReturnType<typeof app.listen>, base: string;
const tokens: Record<string, string> = {},
  products: Record<string, string> = {};
let cashier: any;

async function call(path: string, body?: unknown, authorization?: string) {
  const r = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
const staff = (path: string, body?: object, who = 'employee') =>
  call(path, body, `Bearer ${tokens[who]}`);
const shop = (path: string, body?: unknown, order?: string) =>
  call(`/public/${slug}${path}`, body, order ? `Order ${order}` : undefined);
const newToken = () => randomBytes(32).toString('base64url');
const settings = {
  enabled: true,
  slug,
  phone: '(614) 123-4567',
  colonies: [
    { name: 'Centro', fee_cents: 2000 },
    { name: 'Las Granjas', fee_cents: 0 },
  ],
  min_order_cents: 3000,
  opens: '00:00',
  closes: '23:59',
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  card: false,
  excluded_words: 'cerveza',
  privacy_notice: 'Solo para entregar tu pedido.',
};
const setup = (patch: object = {}, who = 'admin') =>
  staff('/orders/settings', { branch_id: branch, ...settings, ...patch }, who);
let phones = 0;
const order = (items: Record<string, number>, total: number, patch: object = {}) => ({
  token: newToken(),
  items: Object.entries(items).map(([k, q]) => ({
    product_id: products[k],
    quantity_milli: q * 1000,
  })),
  total_cents: total,
  customer_name: 'María  Pérez',
  phone: `614 000 ${String(1000 + phones++)}`,
  colony: 'Las Granjas',
  street: 'Calle 5a',
  house_number: '12-B',
  reference: 'Portón verde',
  note: '',
  payment: 'cash',
  pays_with_cents: null,
  ...patch,
});
const board = async (who = 'employee') =>
  (await staff(`/orders?branch_id=${branch}`, undefined, who)).body;
const seen = async (id: string) => (await board()).orders.find((o: any) => o.id === id);
const move = (id: string, from: string, status: string, reason = '') =>
  staff(`/orders/${id}/status`, { branch_id: branch, from, status, reason });
const stock = async (key: string) =>
  Number(
    (await staff(`/inventory/stock?branch_id=${branch}&ids=${products[key]}`)).body.stock[0]
      .stock_milli,
  ) / 1000;
async function upload(
  file: Buffer,
  mode: string,
  extra: Record<string, string> = {},
  who = 'admin',
) {
  const query = new URLSearchParams({ branch_id: branch, mode, ...extra });
  const r = await fetch(`${base}/api/v1/products/import?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.ms-excel', Authorization: `Bearer ${tokens[who]}` },
    body: new Uint8Array(file),
  });
  return { status: r.status, body: await r.json() };
}
const withStock = (row: string[], stock: string) => {
  const copy = [...row];
  copy[14] = stock;
  return copy;
};
const file = sicarFile([
  withStock(sicarRow('750100', '', 'LECHE LALA ENTERA 1 LT', '29.000000'), '5.0000'),
  withStock(sicarRow('750101', '', 'CREMA DENTAL COLGATE 100 ML', '42.000000'), '3.7000'),
  withStock(sicarRow('1000', '', 'TORTILLA DE MAIZ KG', '26.000000', { bulk: true }), '12.3450'),
  withStock(sicarRow('750102', '', 'PAN BLANCO BIMBO', '50.000000'), '-4.0000'),
  withStock(
    sicarRow('750103', '', 'TECATE LATA', '22.000000', { category: 'CERVEZAS' }),
    '40.0000',
  ),
  withStock(
    sicarRow('750104', '', 'GALLETAS MARIAS', '18.000000', { tiers: ['15.000000', '6.000'] }),
    'x',
  ),
]);

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,2),($3,$4,1)', [
    branch,
    'Domicilio prueba',
    other,
    'Otra domicilio',
  ]);
  for (const [key, role, home, name] of [
    ['admin', 'admin', branch, 'Admin Domicilio'],
    ['employee', 'employee', branch, 'Cajera Uno'],
    ['other', 'admin', other, 'Admin otra'],
  ]) {
    const u = (
      await db.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `${key}-${randomUUID().slice(0, 8)}`, name, role, home],
      )
    ).rows[0];
    if (key === 'employee') cashier = u;
    tokens[key] = (await issueSession(u)).access_token;
  }
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  fakeClip.close();
  server.close();
  server.closeAllConnections();
  await db.end();
  await pool.end();
});

test('importar existencias de SICAR: opcional, se revisa antes y queda como conteo', async () => {
  // Sin pedirlas, el catálogo no toca el inventario.
  const plain = await upload(file, 'preview');
  a.equal(plain.body.summary.stock, undefined);
  const preview = await upload(file, 'preview', { stock: '1' });
  a.equal(preview.status, 200);
  a.deepEqual(
    [
      preview.body.summary.stock,
      preview.body.summary.stock_available,
      preview.body.summary.stock_negative,
      preview.body.summary.stock_invalid,
    ],
    [5, 4, 1, 1],
  );
  const operation = randomUUID(),
    confirm = () =>
      upload(file, 'confirm', {
        stock: '1',
        operation_id: operation,
        preview_hash: preview.body.preview_hash,
      });
  a.equal((await confirm()).status, 200);
  a.equal((await confirm()).status, 200);
  for (const [key, clave] of Object.entries({
    milk: '750100',
    paste: '750101',
    tortilla: '1000',
    bread: '750102',
    beer: '750103',
    cookies: '750104',
  }))
    products[key] = (
      await db.query('SELECT id FROM products WHERE branch_id=$1 AND clave=$2', [branch, clave])
    ).rows[0].id;
  a.equal(await stock('milk'), 5);
  // Una pieza no se parte y un negativo empieza en cero.
  a.equal(await stock('paste'), 3);
  a.equal(await stock('tortilla'), 12.345);
  a.equal(await stock('bread'), 0);
  a.equal(await stock('cookies'), 0);
  const counts = await db.query(
    'SELECT source,count(*)::int AS n FROM inventory_counts WHERE branch_id=$1 GROUP BY source',
    [branch],
  );
  a.deepEqual(counts.rows, [{ source: 'sicar', n: 5 }]);
  // En la bitácora es un solo movimiento; al seguir un producto se ve el suyo.
  const today = new Date().toISOString().slice(0, 10),
    from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const log = await staff(
    `/inventory/log?branch_id=${branch}&from=${from}&to=${today}`,
    undefined,
    'admin',
  );
  a.deepEqual(
    log.body.entries.map((e: any) => [e.kind, e.change_milli]),
    [['import', '5']],
  );
  const one = await staff(
    `/inventory/log?branch_id=${branch}&from=${from}&to=${today}&product_id=${products.milk}`,
    undefined,
    'admin',
  );
  a.deepEqual(
    one.body.entries.map((e: any) => [e.kind, e.counted_milli]),
    [['count', '5000']],
  );
  a.equal((await upload(file, 'preview', { stock: '1' }, 'employee')).status, 403);
});

test('la tienda no aparece hasta que el administrador la activa con datos completos', async () => {
  a.equal((await shop('')).status, 404);
  a.equal((await setup({}, 'employee')).status, 403);
  a.equal((await setup({}, 'other')).status, 403);
  a.equal((await setup({ colonies: [] })).body.code, 'INCOMPLETE');
  a.equal((await setup({ slug: 'con espacios' })).body.code, 'INVALID_SLUG');
  a.equal((await setup({ opens: '20:00', closes: '08:00' })).body.code, 'INVALID_HOURS');
  a.equal((await setup({ enabled: false })).status, 200);
  a.equal((await shop('')).body.enabled, false);
  a.equal((await shop('/products?q=leche')).status, 404);
  a.equal((await setup()).status, 200);
  a.equal(
    (await staff('/orders/settings', { branch_id: other, ...settings }, 'other')).body.code,
    'SLUG_TAKEN',
  );
  const info = await shop('');
  a.equal(info.body.open, true);
  a.equal(info.body.phone, '6141234567');
  a.equal(info.body.excluded_words, undefined);
  const hidden = await staff(
    '/orders/settings/restricted',
    { branch_id: branch, words: 'cerveza' },
    'admin',
  );
  a.deepEqual(hidden.body, { count: 1, products: ['TECATE LATA'] });
});

test('el cliente pide con sus palabras y ve lo que hay, sin lo restringido', async () => {
  const r = await shop('/interpret', {
    text: 'una leche, 3 cervezas, medio kilo de tortillas y 9 pasta de dientes',
  });
  a.deepEqual(
    r.body.asks.map((x: any) => [
      x.text,
      x.options[0]?.description,
      x.options[0]?.quantity_milli,
      x.options[0]?.available,
    ]),
    [
      ['leche', 'LECHE LALA ENTERA 1 LT', 1000, 'yes'],
      ['cervezas', undefined, undefined, undefined],
      ['tortillas', 'TORTILLA DE MAIZ KG', 500, 'yes'],
      ['pasta de dientes', 'CREMA DENTAL COLGATE 100 ML', 3000, 'yes'],
    ],
  );
  const bread = (await shop('/products?q=pan')).body.products[0];
  a.deepEqual([bread.available, bread.max_milli], ['no', 0]);
  // Nunca contado: se ofrece por confirmar.
  a.equal((await shop('/products?q=galletas')).body.products[0].available, 'ask');
  a.deepEqual(
    (await shop('/quote', { product_ids: [products.beer, products.milk] })).body.products.map(
      (p: any) => p.id,
    ),
    [products.milk],
  );
  // Ni la clave del producto ni su costo salen a la calle.
  a.equal(bread.clave, undefined);
});

test('valida total, mínimo, colonia, teléfono, existencias y artículos restringidos', async () => {
  const code = async (body: object) => (await shop('/orders', body)).body.code;
  a.equal(await code(order({ milk: 2 }, 5000)), 'PRICE_CHANGED');
  a.equal(await code(order({ milk: 1 }, 2900)), 'MINIMUM');
  a.equal(await code(order({ milk: 2 }, 5800, { colony: 'Lejana' })), 'INVALID_COLONY');
  a.equal(await code(order({ milk: 2 }, 5800, { phone: '123' })), 'INVALID_PHONE');
  a.equal(await code(order({ milk: 6 }, 17400)), 'NOT_AVAILABLE');
  a.equal(await code(order({ bread: 1 }, 5000)), 'NOT_AVAILABLE');
  a.equal(await code(order({ beer: 2 }, 4400)), 'NOT_AVAILABLE');
  a.equal(await code(order({ milk: 1.5 }, 4350)), 'INVALID_QUANTITY');
  a.equal(await code(order({ milk: 2 }, 5800, { payment: 'card' })), 'INVALID_PAYMENT');
  a.equal(await code(order({ milk: 2 }, 5800, { pays_with_cents: 5000 })), 'INVALID_PAYMENT');
  for (const location of [
    { latitude: 91, longitude: 0, accuracy_m: 5 },
    { latitude: 28.6, accuracy_m: 5 },
    { latitude: 28.6, longitude: -106, accuracy_m: 5000 },
  ])
    a.equal(await code(order({ milk: 2 }, 5800, { location })), 'VALIDATION_ERROR');
  a.equal((await board()).orders.length, 0);
  await setup({ weekdays: [], enabled: false });
  a.equal((await shop('/orders', order({ milk: 2 }, 5800))).status, 404);
  await setup();
  await staff('/orders/pause', { branch_id: branch, paused: true });
  a.equal(await code(order({ milk: 2 }, 5800)), 'STORE_CLOSED');
  a.equal((await shop('')).body.open, false);
  await staff('/orders/pause', { branch_id: branch, paused: false });
});

test('pedido completo: aparta, se prepara, el repartidor avanza y el cobro es una venta', async () => {
  const body = order({ milk: 2, cookies: 6 }, 16800, {
    colony: 'Centro',
    pays_with_cents: 20000,
    location: { latitude: 28.632995812, longitude: -106.0691, accuracy_m: 11.6 },
  });
  const [sent, again] = [await shop('/orders', body), await shop('/orders', body)];
  a.equal(sent.status, 201);
  // Reenviar el mismo pedido no lo duplica.
  a.equal(again.body.id, sent.body.id);
  a.equal(sent.body.number, 1);
  a.equal(sent.body.customer_name, 'María Pérez');
  // Seis galletas alcanzan mayoreo.
  a.equal(sent.body.items[1].unit_price_cents, 1500);
  a.equal(sent.body.courier_token, undefined);
  const pin = { latitude: 28.632996, longitude: -106.0691, accuracy_m: 12 };
  a.deepEqual(sent.body.location, pin);
  a.deepEqual((await seen(sent.body.id)).location, pin);
  const id = sent.body.id;
  // Apartado: el siguiente cliente solo ve tres leches; la existencia no cambia hasta la venta.
  a.equal((await shop('/products?q=leche')).body.products[0].max_milli, 3000);
  a.equal(await stock('milk'), 5);
  a.equal((await shop('/order', undefined, newToken())).status, 404);
  a.equal((await shop('/order')).status, 404);

  a.equal((await move(id, 'new', 'ready')).status, 409);
  a.equal((await move(id, 'new', 'preparing')).status, 200);
  // Otra cajera con la pantalla vieja.
  a.equal((await move(id, 'new', 'rejected', 'x')).body.code, 'VERSION_CONFLICT');
  a.equal((await shop('/order/cancel', {}, body.token)).status, 409);
  a.equal((await shop('/order', undefined, body.token)).body.status, 'preparing');
  a.equal((await seen(id)).courier_token, null);
  a.equal((await move(id, 'preparing', 'ready')).status, 200);

  const qr = `Courier ${(await seen(id)).courier_token}`,
    courier = (path: string, data?: object) => call(`/public/${slug}/delivery${path}`, data, qr);
  a.equal((await courier('')).body.street, 'Calle 5a');
  a.deepEqual((await courier('')).body.location, pin);
  a.equal((await courier('/status', { status: 'outside' })).status, 409);
  a.equal((await courier('/status', { status: 'on_way' })).body.status, 'on_way');
  a.equal((await courier('/status', { status: 'outside' })).body.status, 'outside');
  a.equal((await shop('/order', undefined, body.token)).body.status, 'outside');
  a.equal((await courier('/status', { status: 'failed' })).body.code, 'REASON_REQUIRED');
  const done = await courier('/status', { status: 'delivered' });
  a.equal(done.body.status, 'delivered');
  // Ya entregado, el QR deja de mostrar la dirección.
  a.equal(done.body.street, undefined);
  a.equal(done.body.location, undefined);
  a.equal((await courier('')).body.phone, undefined);

  const settle = (total = 16800) =>
    staff(`/orders/${id}/settle`, { branch_id: branch, payment: 'cash', total_cents: total });
  a.equal((await settle()).body.code, 'REGISTER_REQUIRED');
  await db.query(
    'INSERT INTO register_leases(branch_id,register_number,session_hash,user_id) VALUES($1,2,$2,$3)',
    [branch, digest(tokens.employee), cashier.id],
  );
  a.equal((await settle(1)).status, 409);
  a.equal((await settle()).status, 200);
  a.equal((await settle()).status, 200);
  const sales = (
    await db.query(
      'SELECT user_id,register_number,total_cents::int,delivery_fee_cents::int FROM sales WHERE branch_id=$1',
      [branch],
    )
  ).rows;
  a.deepEqual(sales, [
    { user_id: cashier.id, register_number: 2, total_cents: 16800, delivery_fee_cents: 2000 },
  ]);
  a.equal(await stock('milk'), 3);
  a.equal(await stock('cookies'), -6);
  // Ya vendido, no se aparta otra vez.
  a.equal((await shop('/products?q=leche')).body.products[0].max_milli, 3000);
  a.equal((await move(id, 'delivered', 'on_way')).status, 409);
  const day = new Date(Date.now() - 11 * 3600_000).toISOString().slice(0, 10);
  const listed = await staff(`/sales?branch_id=${branch}&date=${day}`, undefined, 'admin');
  a.deepEqual(
    listed.body.sales.map((s: any) => [s.order_number, s.delivery_fee_cents]),
    [[1, '2000']],
  );
  const snapshot = await staff(`/snapshot?branch_id=${branch}`);
  a.equal(snapshot.body.sales[0].total_cents, '16800');
  a.equal(snapshot.body.delivery_enabled, true);
});

test('cambios al pedido: el peso no pide permiso; faltantes y sustitutos sí', async () => {
  const body = order({ milk: 2, tortilla: 1 }, 8400);
  const created = (await shop('/orders', body)).body,
    id = created.id;
  // La ubicación es opcional.
  a.equal(created.location, null);
  const edit = async (items: Record<string, number>, extra: object = {}) =>
    staff(`/orders/${id}/items`, {
      branch_id: branch,
      version: (await seen(id)).updated_at,
      items: Object.entries(items).map(([k, q]) => ({
        product_id: products[k],
        quantity_milli: Math.round(q * 1000),
      })),
      ...extra,
    });
  const weighed = await edit({ milk: 2, tortilla: 1.05 });
  a.deepEqual(weighed.body, { total_cents: 8530, needs_approval: false });
  // Editar lo acepta: ya se está preparando.
  a.equal((await seen(id)).status, 'preparing');
  const old = (await seen(id)).updated_at;
  a.deepEqual((await edit({ milk: 1, paste: 1 })).body, {
    total_cents: 9830,
    needs_approval: true,
  });
  a.equal((await edit({ milk: 1 }, { version: old })).status, 409);
  a.equal((await move(id, 'preparing', 'ready')).body.code, 'NEEDS_APPROVAL');
  const view = (await shop('/order', undefined, body.token)).body;
  a.deepEqual(
    view.items.map((i: any) => [i.requested_milli, i.quantity_milli]),
    [
      [2000, 1000],
      [1000, 1050],
      [0, 1000],
    ],
  );
  a.equal((await shop('/order/approve', { version: old }, body.token)).status, 409);
  a.equal(
    (await shop('/order/approve', { version: view.updated_at }, body.token)).body.needs_approval,
    false,
  );
  // Confirmado por teléfono no espera al cliente.
  a.equal((await edit({ paste: 0 }, { confirmed_by_phone: true })).body.needs_approval, false);
  a.equal((await edit({ milk: 0, tortilla: 0 })).body.code, 'EMPTY_ORDER');
  // Si no acepta el cambio, puede cancelar aunque ya se esté preparando.
  await edit({ milk: 0 });
  a.equal((await shop('/order/cancel', {}, body.token)).body.status, 'cancelled');
  a.equal((await shop('/products?q=leche')).body.products[0].max_milli, 3000);
});

test('rechazar pide motivo; bloqueo y límite por teléfono; otra sucursal no ve nada', async () => {
  const phone = '6149990000',
    first = await shop('/orders', order({ tortilla: 2 }, 5200, { phone: '+52 1 614 999 0000' }));
  a.equal(first.body.phone, phone);
  a.equal((await move(first.body.id, 'new', 'rejected')).body.code, 'REASON_REQUIRED');
  a.equal((await move(first.body.id, 'new', 'rejected', 'Sin repartidor')).status, 200);
  for (let i = 0; i < 3; i++)
    a.equal((await shop('/orders', order({ tortilla: 2 }, 5200, { phone }))).status, 201);
  a.equal(
    (await shop('/orders', order({ tortilla: 2 }, 5200, { phone }))).body.code,
    'TOO_MANY_ORDERS',
  );
  await staff('/orders/block', { branch_id: branch, phone, blocked: true });
  a.equal(
    (await shop('/orders', order({ tortilla: 2 }, 5200, { phone }))).body.code,
    'PHONE_BLOCKED',
  );
  a.equal((await seen(first.body.id)).blocked, true);
  a.equal((await staff(`/orders?branch_id=${branch}`, undefined, 'other')).status, 403);
  a.deepEqual((await staff(`/orders?branch_id=${other}`, undefined, 'other')).body.orders, []);
  a.equal((await call(`/orders?branch_id=${branch}`)).status, 401);
  // Apagar los pedidos no deja sin seguimiento a quien ya pidió.
  const last = order({ tortilla: 2 }, 5200);
  a.equal((await shop('/orders', last)).status, 201);
  await setup({ enabled: false });
  a.equal((await shop('/order', undefined, last.token)).status, 200);
  a.equal((await staff(`/snapshot?branch_id=${branch}`)).body.delivery_enabled, true);
  await setup();
});

test('recoger en tienda: sin dirección ni envío, se cobra al entregarlo y no sale a la calle', async () => {
  const milk = await stock('milk'),
    paste = await stock('paste');
  // El mínimo es para llevarlo; recogido se puede pedir una sola cosa.
  const body = order({ paste: 1 }, 4200, { pickup: true, pays_with_cents: 1000 });
  const sent = await shop('/orders', body);
  a.equal(sent.status, 201);
  const o = sent.body;
  // La dirección que mande el teléfono no se guarda.
  a.deepEqual(
    [o.pickup, o.colony, o.street, o.house_number, o.reference, o.location, o.pays_with_cents],
    [true, '', '', '', '', null, null],
  );
  a.deepEqual([o.fee_cents, o.total_cents], [0, 4200]);
  const { colony: _c, street: _s, house_number: _h, ...bare } = order({ tortilla: 2 }, 5200);
  a.equal((await shop('/orders', bare)).body.code, 'VALIDATION_ERROR');
  const short = await shop('/orders', { ...bare, pickup: true });
  a.equal(short.status, 201);
  a.equal((await move(short.body.id, 'new', 'rejected', 'Prueba')).status, 200);

  await move(o.id, 'new', 'preparing');
  a.equal((await move(o.id, 'preparing', 'ready')).status, 200);
  a.equal((await seen(o.id)).pickup, true);
  a.equal((await seen(o.id)).courier_token, null);
  const token = (await db.query('SELECT courier_token FROM delivery_orders WHERE id=$1', [o.id]))
    .rows[0].courier_token;
  a.equal((await call(`/public/${slug}/delivery`, undefined, `Courier ${token}`)).status, 404);
  a.equal((await move(o.id, 'ready', 'on_way')).status, 409);
  a.equal((await move(o.id, 'ready', 'delivered')).status, 409);
  const settle = () =>
    staff(`/orders/${o.id}/settle`, { branch_id: branch, payment: 'card', total_cents: 4200 });
  a.equal((await settle()).status, 200);
  a.equal((await settle()).status, 200);
  const done = (await shop('/order', undefined, body.token)).body;
  a.equal(done.status, 'delivered');
  a.deepEqual(
    done.events.map((e: any) => e.kind),
    ['new', 'preparing', 'ready', 'delivered', 'settled'],
  );
  const sale = await db.query(
    'SELECT s.payment,s.delivery_fee_cents::int AS fee FROM sales s JOIN delivery_orders o ON o.sale_id=s.id WHERE o.id=$1',
    [o.id],
  );
  a.deepEqual(sale.rows, [{ payment: 'card', fee: 0 }]);
  a.deepEqual([await stock('milk'), await stock('paste')], [milk, paste - 1]);
});

test('lo que nadie recogió ni pagó se cancela solo al terminar el día; lo de a domicilio no', async () => {
  const pick = order({ cookies: 1 }, 1800, { pickup: true }),
    late = order({ cookies: 1 }, 1800, { pickup: true }),
    paid = order({ cookies: 1 }, 1800, { pickup: true }),
    home = order({ tortilla: 2 }, 5200);
  const ids: string[] = [];
  for (const o of [pick, late, paid, home]) ids.push((await shop('/orders', o)).body.id);
  await move(ids[2], 'new', 'preparing');
  await move(ids[2], 'preparing', 'ready');
  a.equal(
    (
      await staff(`/orders/${ids[2]}/settle`, {
        branch_id: branch,
        payment: 'cash',
        total_cents: 1800,
      })
    ).status,
    200,
  );
  // Chihuahua, UTC-6: pedidos el 10 de marzo a las 8 p. m. y el 11 a las 12:30 a. m.
  const at = (id: string, when: string) =>
    db.query('UPDATE delivery_orders SET created_at=$2 WHERE id=$1', [id, when]);
  await db.query("UPDATE branches SET timezone='America/Chihuahua' WHERE id=$1", [branch]);
  for (const i of [0, 2, 3]) await at(ids[i], '2026-03-11T02:00:00Z');
  await at(ids[1], '2026-03-11T06:30:00Z');
  const now = async () => {
    const list = (
      await db.query('SELECT id,status FROM delivery_orders WHERE id=ANY($1::uuid[])', [ids])
    ).rows;
    return ids.map((id) => list.find((r) => r.id === id).status);
  };
  await expirePickups(new Date('2026-03-11T10:59:00Z'));
  a.deepEqual(await now(), ['new', 'new', 'delivered', 'new']);
  await expirePickups(new Date('2026-03-11T11:00:00Z'));
  a.deepEqual(await now(), ['cancelled', 'new', 'delivered', 'new']);
  await expirePickups(new Date('2026-03-12T11:00:00Z'));
  a.deepEqual(await now(), ['cancelled', 'cancelled', 'delivered', 'new']);
  const view = (await shop('/order', undefined, pick.token)).body;
  a.match(view.events.at(-1).note, /nadie pasó a recogerlo/);
  a.equal((await seen(ids[0])).events.at(-1).actor, 'system');
});

test('claves de prueba de Clip: no sirven en la tienda real, solo en el entorno de pruebas', () => {
  const on = (key: string, environment?: string, node = 'production') => {
    const before = { ...process.env };
    Object.assign(process.env, { CLIP_API_KEY: key, CLIP_API_SECRET: 'x', NODE_ENV: node });
    if (environment) process.env.RAILWAY_ENVIRONMENT_NAME = environment;
    try {
      return clipOn();
    } finally {
      for (const k of ['CLIP_API_KEY', 'CLIP_API_SECRET', 'NODE_ENV', 'RAILWAY_ENVIRONMENT_NAME'])
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
    }
  };
  a.equal(on('test_abc', 'production'), false);
  a.equal(on('test_abc'), false);
  a.equal(on('test_abc', 'pruebas'), true);
  a.equal(on('abc', 'production'), true);
  a.equal(on('', 'production'), false);
  a.equal(clipOn(), false);
});

test('pago en línea: solo lo que Clip confirma cuenta como pagado, y no se cobra otra vez', async () => {
  // Sin cuenta de Clip no se puede activar ni pedir así.
  a.equal((await setup({ online: true })).body.code, 'INCOMPLETE');
  a.equal(
    (await shop('/orders', order({ paste: 1 }, 4200, { payment: 'online' }))).body.code,
    'INVALID_PAYMENT',
  );
  process.env.CLIP_API_KEY = 'llave';
  process.env.CLIP_API_SECRET = 'secreto';
  a.equal((await shop('')).body.online, false);
  a.equal((await setup({ online: true })).status, 200);
  a.equal((await shop('')).body.online, true);

  const body = order({ paste: 1 }, 4200, { pickup: true, payment: 'online' });
  const sent = (await shop('/orders', body)).body;
  a.deepEqual([sent.payment, sent.pay, sent.paid, sent.paying], ['online', 'now', false, false]);
  const pay = (total_cents = 4200, token = body.token) =>
    shop('/order/pay', { total_cents }, token);
  a.equal((await pay(100)).status, 409);
  a.equal((await shop('/order/pay', { total_cents: 4200 }, newToken())).status, 404);
  const link = await pay();
  a.equal(link.status, 200);
  a.equal(clip.auth, `Basic ${Buffer.from('llave:secreto').toString('base64')}`);
  // Tocar otra vez no abre otro cobro.
  a.equal((await pay()).body.url, link.body.url);
  a.equal(clip.checkouts.size, 1);
  const [[checkout, asked]] = [...clip.checkouts];
  a.deepEqual([asked.body.amount, asked.body.currency], [42, 'MXN']);
  a.doesNotMatch(JSON.stringify(asked.body), /María|614/);

  // Un aviso falso no paga nada: se le pregunta a Clip.
  const notice = () =>
    call(new URL(asked.body.webhook_url).pathname.replace('/api/v1', ''), {
      payment_request_id: checkout,
      status: 'CHECKOUT_COMPLETED',
    });
  a.equal((await notice()).status, 200);
  a.equal((await shop('/order', undefined, body.token)).body.paid, false);
  asked.status = 'CHECKOUT_COMPLETED';
  clip.down = true;
  a.equal((await notice()).status, 503);
  a.equal((await shop('/order', undefined, body.token)).status, 200);
  clip.down = false;
  a.equal((await notice()).status, 200);
  a.equal((await notice()).status, 200);
  const view = (await shop('/order', undefined, body.token)).body;
  a.deepEqual([view.paid, view.pay, view.paying, view.refund_cents], [true, 'no', false, 0]);
  a.equal(view.events.filter((e: any) => e.kind === 'paid').length, 1);
  a.equal((await pay()).status, 409);
  a.equal((await shop('/order/cancel', {}, body.token)).body.code, 'ALREADY_PAID');

  // Pagado no se cancela solo, y se entrega sin cobrarlo.
  await expirePickups(new Date(Date.now() + 3 * 86_400_000));
  a.equal((await seen(sent.id)).status, 'new');
  await move(sent.id, 'new', 'preparing');
  await move(sent.id, 'preparing', 'ready');
  const settle = (payment: string) =>
    staff(`/orders/${sent.id}/settle`, { branch_id: branch, payment, total_cents: 4200 });
  a.equal((await settle('cash')).status, 409);
  a.equal((await settle('online')).status, 200);
  const sale = await db.query(
    'SELECT s.payment FROM sales s JOIN delivery_orders o ON o.sale_id=s.id WHERE o.id=$1',
    [sent.id],
  );
  a.deepEqual(sale.rows, [{ payment: 'online' }]);
  a.equal((await seen(sent.id)).refund_cents, 0);
});

test('pago en línea: lo que ya no corresponde queda por devolver hasta que el administrador lo anota', async () => {
  const start = async (items: Record<string, number>, total: number, patch: object = {}) => {
    const body = order(items, total, { payment: 'online', ...patch }),
      { id } = (await shop('/orders', body)).body;
    return { id, token: body.token };
  };
  const open = async (token: string, total_cents: number) => {
    const { url } = (await shop('/order/pay', { total_cents }, token)).body;
    return clip.checkouts.get(url.split('/').at(-1))!;
  };
  const refund = (id: string, refund_cents: number, who = 'admin') =>
    staff(`/orders/${id}/refunded`, { branch_id: branch, refund_cents }, who);

  // Falta un producto después de pagar: se devuelve la diferencia. Más caro no puede quedar.
  const x = await start({ paste: 1, cookies: 2 }, 7800);
  (await open(x.token, 7800)).status = 'CHECKOUT_COMPLETED';
  await db.query("UPDATE delivery_payments SET checked_at=now()-interval '1 hour'");
  await sweepPayments();
  a.equal((await seen(x.id)).paid, true);
  const edit = async (key: string, quantity: number) =>
    staff(`/orders/${x.id}/items`, {
      branch_id: branch,
      version: (await seen(x.id)).updated_at,
      confirmed_by_phone: true,
      items: [{ product_id: products[key], quantity_milli: quantity * 1000 }],
    });
  a.equal((await edit('cookies', 3)).body.code, 'ALREADY_PAID');
  a.equal((await edit('cookies', 1)).status, 200);
  a.deepEqual([(await seen(x.id)).paid, (await seen(x.id)).refund_cents], [true, 1800]);
  a.equal((await refund(x.id, 1800, 'employee')).status, 403);
  a.equal((await refund(x.id, 1700)).status, 409);
  a.equal((await refund(x.id, 1800)).status, 200);
  a.equal((await seen(x.id)).refund_cents, 0);
  a.equal((await move(x.id, 'preparing', 'cancelled', 'Prueba')).status, 200);
  a.equal((await seen(x.id)).refund_cents, 6000);
  // Sigue a la vista aunque pasen los días.
  await db.query("UPDATE delivery_orders SET updated_at=now()-interval '9 days' WHERE id=$1", [
    x.id,
  ]);
  a.equal((await seen(x.id)).refund_cents, 6000);
  a.equal((await refund(x.id, 6000)).status, 200);

  // Se cobró en la caja y el pago en línea llegó después.
  const y = await start({ cookies: 1 }, 1800, { pickup: true }),
    late = await open(y.token, 1800);
  await move(y.id, 'new', 'preparing');
  await move(y.id, 'preparing', 'ready');
  const settle = (payment: string) =>
    staff(`/orders/${y.id}/settle`, { branch_id: branch, payment, total_cents: 1800 });
  a.equal((await settle('online')).status, 409);
  a.equal((await settle('cash')).status, 200);
  late.status = 'CHECKOUT_COMPLETED';
  await db.query("UPDATE delivery_payments SET checked_at=now()-interval '1 hour'");
  await sweepPayments();
  a.equal((await seen(y.id)).refund_cents, 1800);
  a.equal((await refund(y.id, 1800)).status, 200);

  // Pagó un momento antes de que la caja intentara cobrarle.
  const z = await start({ cookies: 1 }, 1800, { pickup: true }),
    just = await open(z.token, 1800);
  await move(z.id, 'new', 'preparing');
  await move(z.id, 'preparing', 'ready');
  just.status = 'CHECKOUT_COMPLETED';
  a.equal(
    (
      await staff(`/orders/${z.id}/settle`, {
        branch_id: branch,
        payment: 'cash',
        total_cents: 1800,
      })
    ).status,
    409,
  );
  a.equal((await seen(z.id)).paid, true);
  a.equal((await move(z.id, 'ready', 'cancelled', 'Prueba')).status, 200);

  // Lo que se pesa se paga cuando ya tiene su precio exacto.
  const w = await start({ tortilla: 2 }, 5200),
    wView = async () => (await shop('/order', undefined, w.token)).body;
  a.equal((await wView()).pay, 'later');
  a.equal((await shop('/order/pay', { total_cents: 5200 }, w.token)).status, 409);
  await move(w.id, 'new', 'preparing');
  await move(w.id, 'preparing', 'ready');
  a.equal((await wView()).pay, 'now');
  const expired = await open(w.token, 5200);
  expired.status = 'CHECKOUT_EXPIRED';
  a.equal((await shop('/order/pay', { total_cents: 5200 }, w.token)).status, 200);
  a.equal((await wView()).paid, false);
  a.equal((await move(w.id, 'ready', 'cancelled', 'Prueba')).status, 200);
});

test('dos clientes a la vez no se llevan la misma pieza', async () => {
  const results = await Promise.all([1, 2, 3].map(() => shop('/orders', order({ milk: 2 }, 5800))));
  a.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
});
