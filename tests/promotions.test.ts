import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { access, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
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
  other = randomUUID();
let server: ReturnType<typeof app.listen>,
  base: string,
  admin: string,
  employee: string,
  stranger: string;

async function call(path: string, authorization?: string, body?: object) {
  const r = await fetch(`${base}/api/v1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
async function upload(name: string, file: Buffer, who = admin, at = branch) {
  const r = await fetch(
    `${base}/api/v1/promotions/image?${new URLSearchParams({ branch_id: at, name })}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', Authorization: who },
      body: new Uint8Array(file),
    },
  );
  return { status: r.status, body: await r.json() };
}
const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#c00' } })
    .jpeg()
    .toBuffer();
const mine = async () => (await call(`/promotions?branch_id=${branch}`, admin)).body;
// A television that shows its code and is linked by an administrator.
async function television(who = admin, at = branch) {
  const { code, token } = (await call('/screen/start', undefined, {})).body;
  const linked = await call('/promotions/screens', who, {
    branch_id: at,
    code: `${code.slice(0, 3)} ${code.slice(3)}`,
    name: 'Entrada',
  });
  a.equal(linked.status, 201);
  return { code, token, authorization: `Screen ${token}` };
}
const watch = (authorization?: string, at = branch) =>
  call(`/screen/promotions?branch_id=${at}`, authorization);

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,1),($3,$4,1)', [
    branch,
    'Promociones prueba',
    other,
    'Otra promociones',
  ]);
  const person = async (role: string, at: string) => {
    const user = (
      await db.query(
        `INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$2,$3,$4) RETURNING *`,
        [randomUUID(), `promo-${randomUUID().slice(0, 8)}`, role, at],
      )
    ).rows[0];
    return `Bearer ${(await issueSession(user)).access_token}`;
  };
  admin = await person('admin', branch);
  employee = await person('employee', branch);
  stranger = await person('admin', other);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  await db.end();
});

test('el administrador sube, ordena, cambia la duración y elimina; un empleado no', async () => {
  a.equal((await upload('Refrescos', await image(3000, 2000))).status, 201);
  a.equal((await upload('Botanas', await image(600, 400))).status, 201);
  a.equal((await upload('Texto', Buffer.from('no es imagen'))).body.code, 'INVALID_IMAGE');
  const [first, second] = (await mine()).promotions;
  a.deepEqual([first.name, second.name, first.seconds], ['Refrescos', 'Botanas', 10]);
  const shown = await fetch(base + first.image);
  a.match(shown.headers.get('cache-control')!, /immutable/);
  const size = await sharp(Buffer.from(await shown.arrayBuffer())).metadata();
  a.deepEqual([size.format, size.width, size.height], ['webp', 1620, 1080]);

  const order = (ids: string[], who = admin) =>
    call('/promotions/order', who, { branch_id: branch, ids });
  a.equal((await order([second.id, first.id])).status, 200);
  a.equal((await order([second.id])).status, 409);
  a.equal((await order([second.id, second.id])).status, 409);
  a.equal(
    (await call(`/promotions/${second.id}`, admin, { branch_id: branch, seconds: 30 })).status,
    200,
  );
  a.equal(
    (await call(`/promotions/${second.id}`, admin, { branch_id: branch, seconds: 1 })).status,
    400,
  );
  a.deepEqual(
    (await mine()).promotions.map((p: any) => [p.name, p.seconds]),
    [
      ['Botanas', 30],
      ['Refrescos', 10],
    ],
  );

  a.equal((await call(`/promotions?branch_id=${branch}`, employee)).status, 403);
  a.equal((await upload('No', await image(10, 10), employee)).status, 403);
  a.equal((await order([first.id, second.id], employee)).status, 403);
  // Another branch neither sees nor touches them.
  a.equal((await call(`/promotions?branch_id=${branch}`, stranger)).status, 403);
  a.deepEqual((await call('/promotions', stranger)).body.promotions, []);
  a.equal((await call(`/promotions/${first.id}/delete`, stranger, {})).status, 404);

  a.equal((await call(`/promotions/${first.id}/delete`, admin, { branch_id: branch })).status, 200);
  await a.rejects(access(`${mediaDir}/promotions/${branch}/${first.id}.webp`));
  a.equal((await fetch(base + first.image)).status, 404);
  const actions = (
    await db.query('SELECT DISTINCT action FROM audit_events WHERE branch_id=$1 ORDER BY 1', [
      branch,
    ])
  ).rows.map((r) => r.action);
  a.deepEqual(actions, [
    'promotion.create',
    'promotion.delete',
    'promotion.order',
    'promotion.update',
  ]);
});

test('los videos se guardan como llegan, solo MP4 con H.264', async () => {
  const video = await readFile(new URL('./e2e/promocion.mp4', import.meta.url));
  const send = async (path: string, file: Buffer, type: string, who = admin) => {
    const r = await fetch(`${base}/api/v1/promotions/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': type, Authorization: who },
      body: new Uint8Array(file),
    });
    return { status: r.status, body: await r.json() };
  };
  const target = 'video?name=Oferta&seconds=3';
  a.equal((await send(target, video, 'video/mp4', employee)).status, 403);
  const other = Buffer.from(video.toString('latin1').replaceAll('avc1', 'hvc1'), 'latin1');
  a.equal((await send(target, other, 'video/mp4')).body.code, 'INVALID_VIDEO');
  a.equal((await send(target, await image(9, 9), 'video/mp4')).body.code, 'INVALID_VIDEO');
  a.equal((await send(target, video, 'video/quicktime')).body.code, 'INVALID_VIDEO');
  a.equal((await send('video?name=Largo&seconds=61', video, 'video/mp4')).status, 400);
  a.equal((await send(target, Buffer.alloc(16 * 1024 * 1024), 'video/mp4')).status, 413);
  const { id } = (await send(target, video, 'video/mp4')).body;
  const saved = (await mine()).promotions.find((p: any) => p.id === id);
  a.deepEqual([saved.kind, saved.seconds], ['video', 3]);
  const played = await fetch(`${base}${saved.image}/video`);
  a.equal(played.headers.get('content-type'), 'video/mp4');
  a.match(played.headers.get('cache-control')!, /immutable/);
  a.match(played.headers.get('content-security-policy')!, /media-src 'self' blob:/);
  a.ok(video.equals(Buffer.from(await played.arrayBuffer())));
  a.equal((await fetch(`${base}${saved.image}/small`)).status, 404);
  a.equal((await send(`${id}/poster`, await image(480, 270), 'image/jpeg', stranger)).status, 404);
  a.equal((await send(`${id}/poster`, await image(480, 270), 'image/jpeg')).status, 200);
  a.equal((await fetch(`${base}${saved.image}/small`)).status, 200);
  // How long it lasts is not a choice.
  a.equal((await call(`/promotions/${id}`, admin, { seconds: 30 })).status, 404);
  for (let i = 1; i < 10; i++) a.equal((await send(target, video, 'video/mp4')).status, 201);
  a.equal((await send(target, video, 'video/mp4')).body.code, 'TOO_MANY');
  for (const p of (await mine()).promotions)
    if (p.kind === 'video')
      a.equal((await call(`/promotions/${p.id}/delete`, admin, {})).status, 200);
  await a.rejects(access(`${mediaDir}/promotions/${branch}/${id}.mp4`));
});

test('la televisión se vincula con su código y solo ve su sucursal', async () => {
  const { code, token } = (await call('/screen/start', undefined, {})).body;
  a.match(code, /^\d{6}$/);
  const status = async () => (await call('/screen/status', undefined, { token })).body;
  a.equal((await status()).status, 'waiting');
  a.equal((await watch(`Screen ${token}`)).status, 401);
  const link = (who: string, value = code) =>
    call('/promotions/screens', who, { code: value, name: 'Caja' });
  a.equal((await link(employee)).status, 403);
  a.equal((await link(admin, '12')).body.code, 'INVALID_CODE');
  a.equal((await link(admin)).status, 201);
  // A code works once.
  a.equal((await link(stranger)).body.code, 'INVALID_CODE');
  a.deepEqual(await status(), { status: 'linked', branch_id: branch });

  const seen = await watch(`Screen ${token}`);
  a.equal(seen.body.branch, 'Promociones prueba');
  a.deepEqual(seen.body.promotions, (await mine()).promotions);
  a.equal((await watch(`Screen ${token}`, other)).status, 401);
  a.equal((await watch()).status, 401);
  // The key of a television opens nothing else.
  a.equal((await call(`/promotions?branch_id=${branch}`, `Bearer ${token}`)).status, 401);
  const [screen] = (await mine()).screens;
  a.deepEqual([screen.name, screen.online], ['Caja', true]);
  a.equal((await call(`/promotions/screens/${screen.id}/delete`, stranger, {})).status, 404);
  a.equal((await call(`/promotions/screens/${screen.id}/delete`, admin, {})).status, 200);
  a.equal((await watch(`Screen ${token}`)).body.code, 'SCREEN_UNLINKED');
});

test('avisa de los pedidos nuevos solo con su número, hasta que se atienden', async () => {
  const tv = await television();
  const [{ id }] = (await mine()).screens;
  let number = 0;
  const order = async (at = branch, minutes = 0) =>
    (
      await db.query(
        `INSERT INTO delivery_orders(branch_id,id,number,token_hash,courier_token,customer_name,phone,colony,street,house_number,payment,fee_cents,total_cents,created_at)
         VALUES($1,$2,$3,$4,$5,'María Pérez','6140001000','Centro','Calle 5a','12','cash',0,1000,now()-make_interval(mins => $6)) RETURNING id`,
        [at, randomUUID(), ++number, randomUUID(), randomUUID(), minutes],
      )
    ).rows[0].id;
  const attended = await order();
  await order();
  await order(other);
  await order(branch, 11);
  const seen = async () => (await watch(tv.authorization)).body;
  const first = await seen();
  a.deepEqual(first.orders, [1, 2]);
  a.doesNotMatch(JSON.stringify(first), /María|614000|Calle/);
  await db.query("UPDATE delivery_orders SET status='preparing' WHERE id=$1", [attended]);
  a.deepEqual((await seen()).orders, [2]);

  const change = (body: object, who = admin) => call(`/promotions/screens/${id}`, who, body);
  a.equal((await change({ orders: false }, employee)).status, 403);
  a.equal((await change({ orders: false }, stranger)).status, 404);
  a.equal((await change({ orders: false })).status, 200);
  a.deepEqual((await seen()).orders, []);
  a.equal((await seen()).test, null);
  // The test works with the notices off and does not turn them on.
  a.equal((await change({ test: true })).status, 200);
  a.ok((await seen()).test);
  a.deepEqual((await seen()).orders, []);
  a.equal((await mine()).screens[0].orders, false);
});

test('un código vencido no vincula, y una sucursal eliminada apaga sus pantallas', async () => {
  const { code, token } = (await call('/screen/start', undefined, {})).body;
  await db.query(
    "UPDATE promotion_pairings SET expires_at=now()-interval '1 second' WHERE code=$1",
    [code],
  );
  a.equal(
    (await call('/promotions/screens', admin, { code, name: 'Tarde' })).body.code,
    'INVALID_CODE',
  );
  a.equal((await call('/screen/status', undefined, { token })).body.status, 'expired');
  const tv = await television(stranger, other);
  a.equal((await watch(tv.authorization, other)).status, 200);
  await db.query('UPDATE branches SET active=false WHERE id=$1', [other]);
  a.equal((await watch(tv.authorization, other)).status, 401);
});
