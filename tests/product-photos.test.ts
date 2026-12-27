import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
import { lightCurve, MODEL_SIDE, readCutout } from '../apps/web/src/photo/cutout.js';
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
const { mediaDir } = await import('../apps/api/src/storage.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID(),
  product = randomUUID(),
  slug = `fotos-${randomUUID().slice(0, 8)}`;
let server: ReturnType<typeof app.listen>, base: string, employee: string, stranger: string;

async function call(path: string, token?: string, body?: object) {
  const r = await fetch(`${base}/api/v1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
async function send(file: Buffer, token = employee, at = branch) {
  const r = await fetch(`${base}/api/v1/products/${product}/photo?branch_id=${at}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` },
    body: new Uint8Array(file),
  });
  return { status: r.status, body: await r.json() };
}
const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#c00' } })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'secreto' } })
    .toBuffer();
const stored = (photo: string) =>
  access(`${mediaDir}/products/${branch}/${photo.split('/').at(-1)}.webp`).then(
    () => true,
    () => false,
  );

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,2),($3,$4,1)', [
    branch,
    'Fotos prueba',
    other,
    'Otra fotos',
  ]);
  const person = async (at: string) => {
    const user = (
      await db.query(
        `INSERT INTO users(id,username,name,role,branch_id)
         VALUES($1,$2,$2,'employee',$3) RETURNING *`,
        [randomUUID(), `fotos-${randomUUID().slice(0, 8)}`, at],
      )
    ).rows[0];
    return (await issueSession(user)).access_token;
  };
  employee = await person(branch);
  stranger = await person(other);
  await db.query(
    `INSERT INTO products(branch_id,id,clave,clave_alterna,description,price_cents,bulk) VALUES($1,$2,'750','','LECHE ENTERA',2900,false)`,
    [branch, product],
  );
  await db.query(
    `INSERT INTO delivery_settings(branch_id,enabled,slug,opens,closes) VALUES($1,true,$2,'00:00','23:59')`,
    [branch, slug],
  );
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  server?.close();
  server?.closeAllConnections();
  await db.end();
  await pool.end();
});

test('foto: se reduce, la ve el cliente, se reemplaza y se quita', async () => {
  const offer = async () =>
    (await call(`/public/${slug}/products?q=leche`)).body.products[0] as { photo: string | null };
  a.equal((await offer()).photo, null);
  const version = (await db.query('SELECT updated_at FROM products WHERE id=$1', [product])).rows[0]
    .updated_at;
  const first = await send(await image(1500, 1000));
  a.equal(first.status, 200);
  a.equal((await offer()).photo, first.body.photo);
  a.deepEqual((await call(`/products/photos?branch_id=${branch}`, employee)).body.photos, {
    [product]: first.body.photo,
  });
  for (const [path, width, height] of [
    [first.body.photo, 700, 467],
    [`${first.body.photo}/small`, 200, 133],
  ]) {
    // Without a session: customers have no account.
    const r = await fetch(base + path);
    a.equal(r.headers.get('content-type'), 'image/webp');
    a.match(r.headers.get('cache-control')!, /immutable/);
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    a.deepEqual([meta.width, meta.height, meta.exif], [width, height, undefined]);
  }
  const second = await send(await image(300, 300));
  a.notEqual(second.body.photo, first.body.photo);
  a.deepEqual([await stored(first.body.photo), await stored(second.body.photo)], [false, true]);
  // A form of the product that was already open can still be saved.
  a.deepEqual(
    (await db.query('SELECT updated_at FROM products WHERE id=$1', [product])).rows[0].updated_at,
    version,
  );
  const removed = await call(`/products/${product}/photo/delete`, employee, { branch_id: branch });
  a.equal(removed.status, 200);
  a.equal((await offer()).photo, null);
  a.equal(await stored(second.body.photo), false);
  a.equal((await fetch(base + second.body.photo)).status, 404);
  const actions = (
    await db.query('SELECT action FROM audit_events WHERE branch_id=$1 ORDER BY received_at', [
      branch,
    ])
  ).rows.map((r) => r.action);
  a.deepEqual(actions, ['product.photo', 'product.photo', 'product.photo.delete']);
});

test('foto: rechaza archivos que no son imagen y a quien no es de la sucursal', async () => {
  a.equal((await send(Buffer.from('hola'))).body.code, 'INVALID_IMAGE');
  const file = await image(50, 50);
  a.notEqual((await send(file, stranger)).status, 200);
  a.equal((await send(file, stranger, other)).status, 404);
  a.equal((await call(`/products/photos?branch_id=${branch}`)).status, 401);
  a.equal((await fetch(`${base}/api/v1/product-photos/${branch}/..%2f..%2fx`)).status, 400);
});

test('recorte: rellena etiquetas, ubica el producto y no propone cortes dudosos', () => {
  const at = (inside: (x: number, y: number) => number) =>
    Float32Array.from({ length: MODEL_SIDE ** 2 }, (_, i) =>
      inside(i % MODEL_SIDE, Math.floor(i / MODEL_SIDE)),
    );
  const within = (x: number, y: number, from: number, to: number) =>
    x >= from && x < to && y >= from && y < to;
  // A square product with a white label that the model took for background.
  const label = readCutout(
    at((x, y) => (within(x, y, 80, 240) && !within(x, y, 140, 180) ? 1 : 0)),
  )!;
  a.equal(label.alpha[160 * MODEL_SIDE + 160], 255);
  a.equal(label.alpha[10 * MODEL_SIDE + 10], 0);
  a.deepEqual(label.box, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
  a.equal(label.reliable, true);
  a.equal(readCutout(at(() => 0)), null);
  a.equal(readCutout(at(() => 1))!.reliable, false);
  a.equal(readCutout(at((x, y) => (within(x, y, 80, 240) ? 0.6 : 0)))!.reliable, false);
});

test('luz: aclara una foto oscura y casi no toca una buena', () => {
  const photo = (from: number, to: number) =>
    Uint8ClampedArray.from({ length: 4000 }, (_, i) => from + ((to - from) * (i >> 2)) / 999);
  const dark = lightCurve(photo(10, 120), () => true),
    good = lightCurve(photo(0, 255), () => true);
  a.ok(dark[65] > 120);
  a.ok(Math.abs(good[128] - 128) < 15);
  a.equal(good[255], 255);
});
