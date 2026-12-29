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
  grant: any;

async function call(path: string, token: string, body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
async function importFile(rows: any[]) {
  const file = sicarFile(rows);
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
    a.equal(r.status, 200);
    return r.json();
  };
  const reviewed = await upload('preview');
  await upload('confirm', { operation_id: randomUUID(), preview_hash: reviewed.preview_hash });
  return reviewed.summary;
}
const catalog = async () => {
  const { body } = await call(`/products?branch_id=${branch}`, employeeToken);
  return {
    version: body.version,
    byClave: new Map<string, any[]>(body.products.map((p: any) => [p[1], p])),
  };
};
const blank = {
  clave: '900',
  clave_alterna: '',
  description: 'Producto nuevo',
  price_cents: 1500,
  cost_mills: 10_000,
  bulk: false,
  vat: false,
  ieps: false,
  pack_pieces: 1,
  cost_per_pack: false,
  wholesale: [] as number[][],
  category: '',
  department: '',
};
const create = (product: object, token = adminToken, operation_id = randomUUID()) =>
  call('/products', token, { branch_id: branch, operation_id, product: { ...blank, ...product } });
const read = async (id: string) =>
  (await call(`/products/${id}?branch_id=${branch}`, adminToken)).body;
const edit = (row: any, changes: object, token = adminToken) => {
  const { id, version, active: _active, ...product } = row;
  return call(`/products/${id}`, token, {
    branch_id: branch,
    version,
    product: { ...product, ...changes },
  });
};
const remove = (row: any, token = adminToken) =>
  call(`/products/${row.id}/delete`, token, { branch_id: branch, version: row.version });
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
    'Productos prueba',
    other,
    'Otra sucursal productos',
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
  await importFile([
    sicarRow('7501', '750100', 'Kermato litro', '30.000000'),
    sicarRow('1000', '', 'Aguacate kg', '58.000000', { bulk: true }),
    sicarRow('300', '', 'Galletas', '12.000000'),
    sicarRow('301', '', 'Chicles', '2.000000'),
  ]);
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  await db.end();
});

test('alta: queda en el catálogo de las cajas, no se duplica y rechaza códigos en uso', async () => {
  const before = await catalog(),
    operation = randomUUID();
  const first = await create({ clave_alterna: '9001' }, adminToken, operation);
  a.equal(first.status, 200);
  a.deepEqual((await create({ clave_alterna: '9001' }, adminToken, operation)).body, first.body);
  const now = await catalog();
  a.equal(now.version, before.version + 1);
  a.deepEqual(now.byClave.get('900')!.slice(1), [
    '900',
    '9001',
    'Producto nuevo',
    1500,
    0,
    10_000,
    0,
    0,
    1,
    0,
    [],
    '',
    '',
  ]);
  for (const product of [
    { clave: '900' },
    { clave: '9001' },
    { clave: '750100' },
    { clave: '901', clave_alterna: '7501' },
  ])
    a.equal((await create(product)).body.code, 'PRODUCT_EXISTS');
  a.equal((await create({ clave: '902', price_cents: 0 })).body.code, 'INVALID_PRICE');
  a.equal((await create({ clave: '902', cost_per_pack: true })).status, 400);
  a.equal((await create({ clave: '902', bulk: true, pack_pieces: 6 })).status, 400);
  a.equal((await create({ clave: ' ' })).status, 400);
});

test('permisos: cualquier persona de la sucursal, y nadie de otra', async () => {
  const id = (await catalog()).byClave.get('300')![0],
    row = await read(id);
  for (const token of [otherToken]) {
    a.equal((await call(`/products/${id}?branch_id=${branch}`, token)).status, 403);
    a.equal((await create({ clave: '903' }, token)).status, 403);
    a.equal((await edit(row, { price_cents: 1 }, token)).status, 403);
    a.equal((await remove(row, token)).status, 403);
  }
  // Another branch's administrator, asking through their own branch, does not find it.
  a.equal((await call(`/products/${id}?branch_id=${other}`, otherToken)).status, 404);
  a.equal(
    (await call(`/products/${id}/delete`, otherToken, { branch_id: other, version: row.version }))
      .status,
    404,
  );
  a.equal((await read(id)).price_cents, 1200);
  // A cashier adds, changes and withdraws; the audit log says who.
  const made = await create({ clave: '904', description: 'Del cajero' }, employeeToken);
  a.equal(made.status, 200);
  a.equal((await call(`/products/${made.body.id}?branch_id=${branch}`, employeeToken)).status, 200);
  const changed = await edit(made.body, { price_cents: 1700 }, employeeToken);
  a.equal(changed.body.price_cents, 1700);
  a.equal((await remove(changed.body, employeeToken)).status, 200);
  const log = await db.query(
    "SELECT DISTINCT actor_user_id FROM audit_events WHERE branch_id=$1 AND payload->>'product_id'=$2",
    [branch, made.body.id],
  );
  a.deepEqual(log.rows, [{ actor_user_id: employee.id }]);
  // SICAR's catalog and the sales of the day stay with administrators.
  a.equal(
    (await call(`/products/import?branch_id=${branch}&mode=preview`, employeeToken, {})).status,
    403,
  );
  a.equal((await call(`/sales?branch_id=${branch}&date=2026-01-01`, employeeToken)).status, 403);
});

test('modificar: cambia los datos, avisa si otra persona ya lo cambió y acepta el reintento', async () => {
  const row = await read((await catalog()).byClave.get('300')![0]);
  a.equal((await edit(row, { price_cents: 1400, description: 'Galletas  Marías' })).status, 200);
  a.equal((await catalog()).byClave.get('300')![3], 'Galletas Marías');
  const version = (await catalog()).version;
  // The same change again is a retry; a different one from the old copy is a conflict.
  a.equal((await edit(row, { price_cents: 1400, description: 'Galletas Marías' })).status, 200);
  a.equal((await catalog()).version, version);
  a.equal((await edit(row, { price_cents: 1300 })).body.code, 'VERSION_CONFLICT');
  a.equal((await remove(row)).body.code, 'VERSION_CONFLICT');
  const fresh = await read(row.id);
  a.equal((await edit(fresh, { clave: '1000' })).body.code, 'PRODUCT_EXISTS');
  a.equal((await edit(fresh, { clave_alterna: '750100' })).body.code, 'PRODUCT_EXISTS');
  a.equal((await edit(fresh, { price_cents: 0 })).body.code, 'INVALID_PRICE');
  a.equal((await edit(fresh, { clave: '300B' })).status, 200);
});

test('mayoreo: se guarda por producto, llega a las cajas y valida unidades y precios', async () => {
  const row = await read((await catalog()).byClave.get('900')![0]);
  for (const wholesale of [
    [[1000, 1400]],
    [[2500, 1400]],
    [[6000, 1600]],
    [
      [12000, 1300],
      [6000, 1400],
    ],
    [[6000, 0]],
  ])
    a.equal((await edit(row, { wholesale })).status, 400);
  const wholesale = [
    [6000, 1400],
    [24000, 1250],
  ];
  a.equal((await edit(row, { wholesale })).status, 200);
  a.deepEqual((await catalog()).byClave.get('900')![11], wholesale);
  const version = (await catalog()).version;
  a.equal((await edit(row, { wholesale })).status, 200);
  a.equal((await catalog()).version, version);
  // The normal price cannot be left below the wholesale one.
  a.equal((await edit(await read(row.id), { price_cents: 1300 })).body.code, 'INVALID_PRICE');
});

test('categoría y departamento: se unifica su nombre, la importación la respeta y cambiarla no aparta el producto de SICAR', async () => {
  const cola = await create({
    clave: 'C1',
    description: 'Refresco',
    category: '  Bebidas  frías ',
  });
  a.equal(cola.body.category, 'Bebidas frías');
  const id = (await catalog()).byClave.get('1000')![0];
  a.equal(
    (await edit(await read(id), { category: 'bebidas FRÍAS' })).body.category,
    'Bebidas frías',
  );
  a.equal((await catalog()).byClave.get('1000')![12], 'Bebidas frías');
  a.equal(
    (await db.query('SELECT kept_claves FROM products WHERE id=$1', [id])).rows[0].kept_claves,
    null,
  );
  await edit(await read(cola.body.id), { department: 'Cerveza' });
  a.equal((await edit(await read(id), { department: ' CERVEZA' })).body.department, 'Cerveza');
  a.equal((await catalog()).byClave.get('1000')![13], 'Cerveza');
  a.equal(
    (await db.query('SELECT kept_claves FROM products WHERE id=$1', [id])).rows[0].kept_claves,
    null,
  );
  // An older screen does not send them: they stay.
  const { category: _category, department: _department, ...old } = await read(id);
  a.equal((await edit(old, {})).body.department, 'Cerveza');
  a.equal((await edit(old, {})).body.category, 'Bebidas frías');
  a.equal((await edit(await read(id), { category: 'x'.repeat(61) })).status, 400);
  a.equal((await edit(await read(cola.body.id), { category: 'Sin definir' })).body.category, '');
  await remove(await read(cola.body.id));
});

test('generar clave: propone una libre, sin reutilizar la de un producto eliminado', async () => {
  const next = async () =>
    (await call(`/products/next-code?branch_id=${branch}`, adminToken)).body.clave;
  a.equal(await next(), '1001');
  const made = await create({ clave: '1001', description: 'Temporal' });
  a.equal(await next(), '1002');
  await remove(made.body);
  a.equal(await next(), '1002');
  a.equal((await call(`/products/next-code?branch_id=${branch}`, employeeToken)).status, 200);
});

test('eliminar: deja de venderse, conserva la venta sin Internet pendiente y se puede volver a dar de alta', async () => {
  const row = await read((await catalog()).byClave.get('301')![0]);
  a.equal((await remove(row)).status, 200);
  a.equal((await remove(row)).status, 200);
  a.equal((await catalog()).byClave.has('301'), false);
  a.equal((await call(`/products/${row.id}?branch_id=${branch}`, adminToken)).status, 404);
  // A register without Internet sold it before knowing it was withdrawn.
  await sell(row.id, 2000, 200);
  a.equal(
    (await db.query('SELECT count(*)::int n FROM sale_items WHERE product_id=$1', [row.id])).rows[0]
      .n,
    1,
  );
  const galletas = await read((await catalog()).byClave.get('300B')![0]);
  a.equal((await edit(galletas, { clave: '301' })).body.code, 'PRODUCT_EXISTS');
  const back = await create({ clave: '301', description: 'Chicles menta', price_cents: 250 });
  a.equal(back.body.id, row.id);
  a.equal((await remove(await read(row.id))).status, 200);
});

test('importar de SICAR conserva lo hecho a mano y actualiza lo demás', async () => {
  const summary = await importFile([
    sicarRow('7501', '750100', 'Kermato litro', '31.000000', {
      tiers: ['29.000000', '12.000'],
    }),
    sicarRow('300', '', 'Galletas', '99.000000'),
    sicarRow('301', '', 'Chicles', '99.000000'),
    sicarRow('900', '', 'Otro nombre', '99.000000'),
  ]);
  a.deepEqual(
    [summary.new, summary.changed, summary.unchanged, summary.kept, summary.removed],
    [0, 1, 0, 3, 1],
  );
  const now = await catalog();
  a.deepEqual([...now.byClave.keys()].sort(), ['300B', '7501', '900']);
  a.equal(now.byClave.get('7501')![4], 3100);
  a.deepEqual(now.byClave.get('7501')![11], [[12000, 2900]]);
  a.equal(now.byClave.get('900')![11].length, 2);
  a.equal(now.byClave.get('300B')![4], 1400);
  a.equal(now.byClave.get('900')![4], 1500);
});

test('importar de SICAR respeta la pieza o granel elegido a mano y sigue actualizando el precio', async () => {
  const row = (price: string) => [
    sicarRow('1810', '', 'Tortillas Mazorquin', price, { bulk: true }),
  ];
  const stored = async () =>
    (
      await db.query(
        "SELECT id,bulk,bulk_choice,kept_claves,price_cents::int AS price FROM products WHERE branch_id=$1 AND clave='1810'",
        [branch],
      )
    ).rows[0];
  a.equal((await importFile(row('27.000000'))).unit_doubtful, 1);
  const { id, ...first } = await stored();
  a.deepEqual(first, { bulk: true, bulk_choice: null, kept_claves: null, price: 2700 });
  const {
    id: _,
    active,
    version,
    ...product
  } = (await call(`/products/${id}?branch_id=${branch}`, adminToken)).body;
  const saved = await call(`/products/${id}`, adminToken, {
    branch_id: branch,
    version,
    product: { ...product, bulk: false },
  });
  a.equal(saved.status, 200);
  const summary = await importFile(row('29.000000'));
  a.deepEqual([summary.unit_fixed, summary.unit_doubtful, summary.kept], [1, 0, 0]);
  a.deepEqual(await stored(), {
    id,
    bulk: false,
    bulk_choice: false,
    kept_claves: null,
    price: 2900,
  });
});

test('importar de SICAR trae la categoría solo a los productos que no tienen', async () => {
  const rows = (category: string) => [
    sicarRow('7501', '750100', 'Kermato litro', '31.000000', {
      category: 'BEBIDAS',
      department: 'LIQUIDOS',
    }),
    sicarRow('1000', '', 'Aguacate kg', '60.000000', {
      bulk: true,
      category,
      department: category,
    }),
  ];
  await importFile(rows('FRUTA'));
  const now = await catalog();
  a.deepEqual(now.byClave.get('7501')!.slice(12), ['BEBIDAS', 'LIQUIDOS']);
  a.equal(now.byClave.get('1000')![13], 'Cerveza');
  a.deepEqual([now.byClave.get('1000')![4], now.byClave.get('1000')![12]], [6000, 'Bebidas frías']);
  const again = await importFile(rows('FRUTA'));
  a.deepEqual([again.changed, again.unchanged], [0, 2]);
});

test('auditoría: alta, cambio y baja con su detalle', async () => {
  const events = (
    await db.query(
      "SELECT action,payload FROM audit_events WHERE branch_id=$1 AND action LIKE 'product.%'",
      [branch],
    )
  ).rows;
  const count = (action: string) => events.filter((e) => e.action === action).length;
  a.deepEqual(
    [count('product.create'), count('product.update'), count('product.delete')],
    [5, 9, 5],
  );
  const changed = events
    .filter((e) => e.action === 'product.update')
    .flatMap((e) => e.payload.detail);
  a.ok(changed.some((l: any) => l.value === '— → desde 6 a $14.00 · desde 24 a $12.50'));
  a.ok(changed.some((l: any) => /venta \$12\.00.*→.*venta \$14\.00/.test(l.value)));
});

test('avisos: el dueño se entera de precios cambiados y productos eliminados, no de lo demás', async () => {
  const alerts = async () =>
    (
      await db.query(
        `SELECT kind,user_id,message FROM alert_log
         WHERE branch_id=$1 AND kind IN ('price_changed','product_deleted') ORDER BY created_at`,
        [branch],
      )
    ).rows;
  const start = (await alerts()).length;
  const fresh = async () => (await alerts()).slice(start);
  const made = await create({ clave: 'av1', description: 'Refresco aviso' }, employeeToken);
  a.equal(made.status, 200);
  a.equal((await edit(await read(made.body.id), { category: 'Refrescos' })).status, 200);
  a.deepEqual(await fresh(), []);
  const old = await read(made.body.id);
  a.equal((await edit(old, { price_cents: 1200 }, employeeToken)).status, 200);
  // A retry of the same change does not tell it twice.
  a.equal((await edit(old, { price_cents: 1200 }, employeeToken)).status, 200);
  a.equal((await edit(await read(old.id), { wholesale: [[6000, 1000]] })).status, 200);
  a.equal((await remove(await read(old.id), employeeToken)).status, 200);
  const raised = await fresh();
  a.deepEqual(
    raised.map((r) => r.kind),
    ['price_changed', 'price_changed', 'product_deleted'],
  );
  a.equal(raised[0].user_id, employee.id);
  a.equal(
    raised[0].message,
    `${employee.name} cambió el precio de «Refresco aviso» (av1) $15.00 → $12.00.`,
  );
  a.match(raised[1].message, /\(av1\) precios de mayoreo\.$/);
  a.match(
    raised[2].message,
    /eliminó «Refresco aviso» \(av1\) del catálogo\. Se vendía a \$12\.00\./,
  );

  // What the owner changes is not told to the owner; the filter shows only these notices.
  const owner = (
    await db.query(
      "INSERT INTO users(id,username,name,role) VALUES($1,$2,'Dueño avisos','superadmin') RETURNING *",
      [randomUUID(), `dueno-${randomUUID().slice(0, 8)}`],
    )
  ).rows[0];
  const ownerToken = (await issueSession(owner)).access_token;
  const mine = await create({ clave: 'av2', description: 'Del dueño' });
  a.equal((await edit(await read(mine.body.id), { price_cents: 900 }, ownerToken)).status, 200);
  a.equal((await remove(await read(mine.body.id), ownerToken)).status, 200);
  a.equal((await fresh()).length, 3);
  const list = await call(`/alerts?branch_id=${branch}&group=products`, ownerToken);
  a.equal(list.status, 200);
  a.equal(list.body.total, list.body.summary.products);
  a.equal(list.body.items[0].kind, 'product_deleted');
  a.equal((await call(`/alerts?branch_id=${branch}`, employeeToken)).status, 403);
});
