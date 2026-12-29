import { test, before, after, beforeEach } from 'node:test';
import { strict as a } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
if (process.env.NODE_ENV === 'production' || !process.env.MIGRATION_DATABASE_URL)
  throw Error('Las pruebas requieren la base local de desarrollo.');
process.env.NODE_ENV = 'test';
const key = 'clave de prueba para respaldos';
Object.assign(process.env, {
  GOOGLE_CLIENT_ID: 'cliente-prueba',
  GOOGLE_CLIENT_SECRET: 'secreto-prueba',
  BACKUP_ENCRYPTION_KEY: key,
});
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');
const { backupTick, google, KEEP, nextBackup, startBackup } =
  await import('../apps/api/src/backups.js');
const { restoreBackup, seal, unseal, verifyBackup } =
  await import('../apps/api/src/backup-file.js');

const { mediaDir } = await import('../apps/api/src/storage.js');

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const sql = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
let server: ReturnType<typeof app.listen>, base: string, owner: string, dir: string;

// A small Google: tokens, about, and Drive files with resumable uploads.
type Stored = {
  id: string;
  name: string;
  meta: any;
  body: Buffer;
  trashed: boolean;
  n: number;
  at?: string;
};
const fake = {
  files: new Map<string, Stored>(),
  scope: SCOPE,
  tokenError: '',
  cutUploads: 0,
  corrupt: false,
  photoErrors: [] as [number, string][],
  revoked: [] as string[],
  requests: [] as URLSearchParams[],
};
let counter = 0;
const drive = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks),
    url = new URL(req.url!, 'http://x');
  const json = (status: number, value: unknown, headers = {}) =>
    res
      .writeHead(status, { 'Content-Type': 'application/json', ...headers })
      .end(JSON.stringify(value));
  if (url.pathname === '/token') {
    const p = new URLSearchParams(body.toString());
    fake.requests.push(p);
    if (fake.tokenError) return json(400, { error: fake.tokenError });
    return json(200, {
      access_token: 'acceso',
      scope: fake.scope,
      ...(p.get('grant_type') === 'authorization_code' ? { refresh_token: 'permiso-largo' } : {}),
    });
  }
  if (url.pathname === '/revoke') {
    fake.revoked.push(new URLSearchParams(body.toString()).get('token')!);
    return json(200, {});
  }
  if (url.pathname.startsWith('/session/')) {
    const file = fake.files.get(url.pathname.slice(9))!;
    const range = req.headers['content-range']!;
    const total = Number(range.split('/')[1]);
    if (!range.includes('*')) {
      a.equal(Number(/bytes (\d+)-/.exec(range)![1]), file.body.length);
      if (fake.cutUploads > 0) {
        // Keeps the first half and then fails, as a dropped connection would.
        fake.cutUploads--;
        file.body = Buffer.concat([file.body, body.subarray(0, body.length >> 1)]);
        return json(503, {});
      }
      file.body = Buffer.concat([file.body, body]);
    }
    if (file.body.length < total)
      return res
        .writeHead(308, file.body.length ? { Range: `bytes=0-${file.body.length - 1}` } : {})
        .end();
    return json(200, {
      id: file.id,
      size: String(file.body.length),
      md5Checksum: fake.corrupt ? 'otro' : createHash('md5').update(file.body).digest('hex'),
    });
  }
  if (req.headers.authorization !== 'Bearer acceso') return json(401, {});
  if (url.pathname === '/drive/v3/about')
    return json(200, { user: { emailAddress: 'dueno@example.com' } });
  if (req.method === 'POST' && url.searchParams.get('uploadType') === 'multipart') {
    const error = fake.photoErrors.shift();
    if (error) return json(error[0], { error: { errors: [{ reason: error[1] }] } });
    const boundary = `--${/boundary=(.+)$/.exec(req.headers['content-type']!)![1]}`;
    const at = body.indexOf(boundary, 5),
      meta = JSON.parse(body.subarray(body.indexOf('\r\n\r\n') + 4, at).toString()),
      photo = body.subarray(
        body.indexOf('\r\n\r\n', at) + 4,
        body.lastIndexOf(`\r\n${boundary}--`),
      ),
      id = `f${++counter}`;
    fake.files.set(id, {
      id,
      name: meta.name,
      meta,
      body: photo,
      trashed: false,
      n: counter,
      at: new Date().toISOString(),
    });
    return json(200, { id, md5Checksum: createHash('md5').update(photo).digest('hex') });
  }
  if (req.method === 'POST') {
    const meta = JSON.parse(body.toString()),
      id = `f${++counter}`;
    fake.files.set(id, {
      id,
      name: meta.name,
      meta,
      body: Buffer.alloc(0),
      trashed: false,
      n: counter,
      at: new Date().toISOString(),
    });
    return url.pathname.startsWith('/upload/')
      ? json(200, {}, { Location: `${google.api}/session/${id}` })
      : json(200, { id });
  }
  if (url.pathname === '/drive/v3/files') {
    const [, name, value] = /key='([^']+)' and value='([^']+)'/.exec(url.searchParams.get('q')!)!;
    // One by one for the photos, so that reading every page is tested too.
    const found = [...fake.files.values()]
      .filter((f) => f.meta.appProperties?.[name] === value && !f.trashed)
      .sort((x, y) => y.n - x.n)
      .map((f) => ({
        id: f.id,
        appProperties: f.meta.appProperties,
        createdTime: f.at,
      }));
    if (name === 'tipo') {
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      return json(200, {
        files: found.slice(from, from + 1),
        ...(from + 1 < found.length ? { nextPageToken: String(from + 1) } : {}),
      });
    }
    return json(200, { files: found });
  }
  const file = fake.files.get(url.pathname.split('/').at(-1)!);
  if (!file) return json(404, {});
  if (url.searchParams.get('alt') === 'media') return res.end(file.body);
  if (req.method === 'PATCH') {
    const change = JSON.parse(body.toString());
    if (change.trashed) file.trashed = true;
    Object.assign(file.meta.appProperties, change.appProperties);
  }
  return json(200, { id: file.id, trashed: file.trashed });
});

const api = async (path: string, body?: unknown, token = owner) => {
  const r = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as any };
};
const login = async (username: string) =>
  (await api('/auth/login', { username, password: 'ShiftTrack-demo-2026!' }, 'x')).body
    .access_token as string;
async function connect(query: Record<string, string> = { code: 'codigo' }) {
  const { url } = (await api('/backups/google/start', {})).body;
  const asked = new URL(url).searchParams;
  const back = `${base}/api/v1/backups/google/callback?${new URLSearchParams({ state: asked.get('state')!, ...query })}`;
  const r = await fetch(back);
  return { asked, back, status: r.status, html: await r.text() };
}
const backupsInDrive = () =>
  [...fake.files.values()].filter((f) => f.meta.appProperties?.mostrador && !f.trashed);
const photosInDrive = () =>
  [...fake.files.values()].filter((f) => f.meta.appProperties?.tipo && !f.trashed);
const lastRun = async () =>
  (await sql.query('SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT 1')).rows[0];
const settings = async () => (await sql.query('SELECT * FROM backup_settings')).rows[0];
// Moves the connection and its backups to the past.
const age = (days: number) =>
  sql.query(
    `WITH r AS (UPDATE backup_runs SET started_at=started_at-make_interval(days=>${days}),finished_at=finished_at-make_interval(days=>${days}))
     UPDATE backup_settings SET connected_at=connected_at-make_interval(days=>${days})`,
  );

before(async () => {
  await sql.connect();
  dir = await mkdtemp(join(tmpdir(), 'respaldo-prueba-'));
  await new Promise<void>((r) => drive.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(drive.address() as any).port}`;
  Object.assign(google, { token: `${at}/token`, revoke: `${at}/revoke`, api: at });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  owner = await login('cesar');
});
after(async () => {
  await clean();
  await rm(dir, { recursive: true, force: true });
  drive.close();
  await new Promise((r) => server.close(r));
  await sql.end();
  await pool.end();
});
async function clean() {
  await sql.query('DELETE FROM backup_runs');
  await sql.query('DELETE FROM backup_oauth_states');
  await sql.query('UPDATE products SET photo_id=NULL');
  await sql.query("DELETE FROM alert_log WHERE kind='backup_failed'");
  await sql.query(
    "UPDATE backup_settings SET refresh_token=NULL,google_account=NULL,folder_id=NULL,connected_at=NULL,connected_by=NULL,frequency='weekly'",
  );
}
beforeEach(async () => {
  await clean();
  fake.files.clear();
  Object.assign(fake, {
    scope: SCOPE,
    tokenError: '',
    cutUploads: 0,
    corrupt: false,
    photoErrors: [],
  });
});

test('solo el superadministrador ve y maneja los respaldos', async () => {
  const admin = await login('admin');
  for (const [path, body] of [
    ['/backups', undefined],
    ['/backups/run', {}],
    ['/backups/settings', { frequency: 'off' }],
    ['/backups/google/start', {}],
    ['/backups/google/disconnect', {}],
  ] as const)
    a.equal((await api(path, body, admin)).status, 403, path);
  a.equal((await fetch(`${base}/api/v1/backups`)).status, 401);
});

test('conectar guarda el permiso cifrado y no lo muestra; cada autorización sirve una vez', async () => {
  const { asked, back, status, html } = await connect();
  a.equal(status, 200, html);
  a.equal(asked.get('scope'), SCOPE);
  a.equal(asked.get('access_type'), 'offline');
  a.equal(asked.get('redirect_uri'), `${base}/api/v1/backups/google/callback`);
  a.equal(fake.requests.at(-1)!.get('redirect_uri'), asked.get('redirect_uri'));
  const s = await settings();
  a.doesNotMatch(s.refresh_token, /permiso-largo/);
  a.equal(await unseal(s.refresh_token, key), 'permiso-largo');
  const state = (await api('/backups')).body;
  a.equal(state.google_account, 'dueno@example.com');
  a.doesNotMatch(JSON.stringify(state), /permiso-largo|secreto-prueba|refresh_token/);
  a.equal((await fetch(back)).status, 400);
  a.equal(
    (await fetch(`${base}/api/v1/backups/google/callback?state=inventado&code=x`)).status,
    400,
  );
});

test('sin el permiso de guardar archivos, o si se niega, no queda conectado', async () => {
  a.equal((await connect({ error: 'access_denied' })).status, 400);
  fake.scope = 'openid';
  const r = await connect();
  a.equal(r.status, 400);
  a.match(r.html, /casilla/);
  a.equal((await settings()).refresh_token, null);
});

test('un respaldo se restaura completo en una base vacía, con todas las sucursales', async () => {
  // Awkward values: quotes, line breaks, accents, and a second branch.
  const branch = randomUUID();
  await sql.query("INSERT INTO branches(id,name,timezone) VALUES($1,$2,'America/Chihuahua')", [
    branch,
    `Prueba "ñ" \\ 'x'\n{a,b} NULL`,
  ]);
  await connect();
  await backupTick();
  const run = await lastRun();
  a.equal(run.status, 'ok', run.error_message);
  a.equal(run.kind, 'scheduled');
  const [stored] = backupsInDrive();
  a.match(stored.name, /^Mostrador \d{4}-\d\d-\d\d \d{4}\.respaldo$/);
  a.equal(fake.files.get(stored.meta.parents[0])!.name, 'Respaldos Mostrador');
  a.equal(stored.body.includes('cesar'), false);
  const file = join(dir, 'completo.respaldo');
  await writeFile(file, stored.body);

  const name = `restauracion_${process.pid}`;
  const url = new URL(process.env.MIGRATION_DATABASE_URL!);
  url.pathname = `/${name}`;
  await sql.query(`CREATE DATABASE ${name}`);
  const target = new pg.Client({ connectionString: url.href });
  try {
    execFileSync('npx', ['tsx', 'scripts/migrate.ts'], {
      env: { ...process.env, MIGRATION_DATABASE_URL: url.href },
    });
    await target.connect();
    const { skipped } = await restoreBackup(target, file, key);
    a.deepEqual(skipped, {});
    const tables = (
      await sql.query(
        `SELECT tablename AS t FROM pg_tables WHERE schemaname='public' AND NOT tablename=ANY($1)`,
        [
          [
            'schema_migrations',
            'auth_sessions',
            'device_sessions',
            'device_challenges',
            'register_leases',
            'backup_settings',
            'backup_runs',
            'backup_oauth_states',
            'promotion_pairings',
          ],
        ],
      )
    ).rows.map((r) => r.t);
    a.ok(tables.length > 30);
    // Read as the database owner, which sees every branch: nothing may be missing or changed.
    for (const t of tables) {
      const all = `SELECT count(*)::int AS n,md5(coalesce(string_agg(x::text,'|' ORDER BY x::text),'')) AS h FROM "${t}" x`;
      a.deepEqual((await target.query(all)).rows[0], (await sql.query(all)).rows[0], t);
    }
    const keys = "SELECT count(*)::int AS n FROM pg_constraint WHERE contype='f' AND convalidated";
    a.deepEqual((await target.query(keys)).rows, (await sql.query(keys)).rows);
    // Never on top of existing data.
    await a.rejects(restoreBackup(target, file, key), { code: 'BACKUP_NOT_EMPTY' });
  } finally {
    await target.end().catch(() => {});
    await sql.query(`DROP DATABASE ${name}`);
    await sql.query('DELETE FROM audit_events WHERE branch_id=$1', [branch]);
    await sql.query('DELETE FROM branches WHERE id=$1', [branch]);
  }
});

test('con otra clave, dañado o cortado, el respaldo se rechaza', async () => {
  await connect();
  await backupTick();
  const good = backupsInDrive()[0].body,
    file = join(dir, 'malo.respaldo');
  await writeFile(file, good);
  a.ok((await verifyBackup(file, key)).users > 0);
  await a.rejects(verifyBackup(file, 'otra clave distinta y larga'), { code: 'BACKUP_KEY' });
  const damaged = Buffer.from(good);
  damaged[damaged.length - 40] ^= 1;
  await writeFile(file, damaged);
  await a.rejects(verifyBackup(file, key));
  await writeFile(file, good.subarray(0, good.length - 100));
  await a.rejects(verifyBackup(file, key));
  await writeFile(file, 'hola');
  await a.rejects(verifyBackup(file, key), { code: 'BACKUP_INVALID' });
});

test('la frecuencia decide cuándo toca el siguiente y se puede apagar', async () => {
  a.equal(await nextBackup(), null);
  await connect();
  await backupTick();
  await backupTick();
  a.equal(backupsInDrive().length, 1);
  const days = async () => (+(await nextBackup())! - Date.now()) / 86_400_000;
  a.ok((await days()) > 5.9 && (await days()) < 7.3);
  a.equal((await api('/backups/settings', { frequency: 'biweekly' })).status, 200);
  a.ok((await days()) > 13.9 && (await days()) < 15.3);
  await api('/backups/settings', { frequency: 'monthly' });
  a.ok((await days()) > 26.9 && (await days()) < 31.3);
  await age(8);
  await backupTick();
  a.equal(backupsInDrive().length, 1);
  await api('/backups/settings', { frequency: 'weekly' });
  await backupTick();
  a.equal(backupsInDrive().length, 2);
  await api('/backups/settings', { frequency: 'off' });
  a.equal(await nextBackup(), null);
  a.equal((await api('/backups/settings', { frequency: 'diario' })).status, 400);
});

test('conserva los últimos 8 y no toca archivos de otra instalación', async () => {
  await connect();
  fake.files.set('ajeno', {
    id: 'ajeno',
    name: 'otro',
    meta: { appProperties: { mostrador: randomUUID() } },
    body: Buffer.alloc(0),
    trashed: false,
    n: 0,
  });
  for (let i = 0; i < KEEP + 2; i++) await (await startBackup('manual', null))!.done;
  a.equal(backupsInDrive().filter((f) => f.id !== 'ajeno').length, KEEP);
  a.equal(fake.files.get('ajeno')!.trashed, false);
  const newest = (await lastRun()).file_id;
  a.equal(fake.files.get(newest)!.trashed, false);
});

test('dos respaldos no corren a la vez', async () => {
  await connect();
  const first = await startBackup('manual', null);
  await a.rejects(startBackup('manual', null), { code: 'BACKUP_RUNNING' });
  await first!.done;
  a.equal((await lastRun()).status, 'ok');
});

test('un envío interrumpido continúa donde quedó', async () => {
  await connect();
  fake.cutUploads = 1;
  await backupTick();
  a.equal((await lastRun()).status, 'ok');
  const file = join(dir, 'retomado.respaldo');
  await writeFile(file, backupsInDrive()[0].body);
  await verifyBackup(file, key);
  a.ok((await readFile(file)).length > 0);
});

test('si falla, avisa una vez al día, espera para reintentar y no borra los anteriores', async () => {
  await connect();
  await backupTick();
  fake.tokenError = 'invalid_grant';
  await (await startBackup('manual', null))!.done;
  await (await startBackup('manual', null))!.done;
  const run = await lastRun();
  a.equal(run.error_code, 'GOOGLE_RECONNECT');
  const alerts = (await sql.query("SELECT * FROM alert_log WHERE kind='backup_failed'")).rows;
  const branches = (await sql.query('SELECT count(*)::int AS n FROM branches WHERE active'))
    .rows[0];
  a.equal(alerts.length, branches.n);
  a.match(alerts[0].message, /Vuelve a conectar/);
  a.equal(backupsInDrive().length, 1);
  // The scheduled one was due: it waits instead of trying every five minutes.
  await age(8);
  await sql.query(
    "UPDATE backup_runs SET started_at=now(),finished_at=now() WHERE status='failed'",
  );
  const wait = +(await nextBackup())! - Date.now();
  a.ok(wait > 1.9 * 3600_000 && wait < 2.1 * 3600_000);
  await sql.query("DELETE FROM backup_runs WHERE status='failed'");
  fake.tokenError = '';
  fake.corrupt = true;
  await backupTick();
  a.equal((await lastRun()).error_code, 'BACKUP_MISMATCH');
  a.equal(backupsInDrive().length, 1);
});

test('un respaldo cortado por un reinicio queda como fallido y no estorba', async () => {
  await connect();
  await sql.query("INSERT INTO backup_runs(id,kind) VALUES($1,'manual')", [randomUUID()]);
  await (await startBackup('manual', null))!.done;
  const rows = (await sql.query('SELECT status,error_code FROM backup_runs ORDER BY started_at'))
    .rows;
  a.deepEqual(rows, [
    { status: 'failed', error_code: 'BACKUP_INTERRUPTED' },
    { status: 'ok', error_code: null },
  ]);
});

test('sin variables en el servidor dice cuáles faltan; desconectar olvida el permiso', async () => {
  await connect();
  delete process.env.GOOGLE_CLIENT_SECRET;
  process.env.BACKUP_ENCRYPTION_KEY = 'corta';
  try {
    a.deepEqual((await api('/backups')).body.missing, [
      'GOOGLE_CLIENT_SECRET',
      'BACKUP_ENCRYPTION_KEY',
    ]);
    a.equal((await api('/backups/run', {})).body.code, 'BACKUP_NOT_CONFIGURED');
  } finally {
    process.env.GOOGLE_CLIENT_SECRET = 'secreto-prueba';
    process.env.BACKUP_ENCRYPTION_KEY = key;
  }
  a.equal((await api('/backups/google/disconnect', {})).status, 200);
  a.equal((await settings()).refresh_token, null);
  a.equal(fake.revoked.at(-1), 'permiso-largo');
  a.equal((await api('/backups/run', {})).body.code, 'GOOGLE_NOT_CONNECTED');
  a.notEqual(await seal('x', key), await seal('x', key));
});

async function productWithPhoto() {
  const branch = (
    await sql.query('SELECT id,name FROM branches WHERE active ORDER BY name LIMIT 1')
  ).rows[0];
  const product = (
    await sql.query(
      `INSERT INTO products(branch_id,id,clave,description,price_cents)
       VALUES($1,$2,$3,'PRODUCTO CON FOTO',1500) RETURNING id,clave,description`,
      [branch.id, randomUUID(), `FOTO-${randomUUID().slice(0, 8)}`],
    )
  ).rows[0];
  const take = async (color: string) => {
    const r = await fetch(`${base}/api/v1/products/${product.id}/photo?branch_id=${branch.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', Authorization: `Bearer ${owner}` },
      body: await sharp({ create: { width: 300, height: 200, channels: 3, background: color } })
        .png()
        .toBuffer(),
    });
    a.equal(r.status, 200);
    return ((await r.json()) as any).photo.split('/').at(-1) as string;
  };
  return { branch, product, take };
}

test('las fotos de productos se guardan una sola vez, y vuelven al servidor si ahí faltan', async () => {
  const { branch, product, take } = await productWithPhoto();
  const photo = await take('red');
  const file = `${mediaDir}/products/${branch.id}/${photo}.webp`;
  await connect();
  await backupTick();
  let run = await lastRun();
  a.deepEqual([run.status, run.photos_status, run.photos_total], ['ok', 'ok', 1], run.photos_error);
  const [kept] = photosInDrive();
  a.equal(kept.name, `${branch.name} · ${product.clave} · ${product.description}.webp`);
  const folder = fake.files.get(kept.meta.parents[0])!;
  a.equal(folder.name, 'Fotos de productos');
  a.equal(fake.files.get(folder.meta.parents[0])!.name, 'Respaldos Mostrador');
  const original = await readFile(file);
  a.ok(kept.body.equals(original));

  await (await startBackup('manual', null))!.done;
  a.deepEqual(
    photosInDrive().map((f) => f.id),
    [kept.id],
  );
  a.equal([...fake.files.values()].filter((f) => f.name === 'Fotos de productos').length, 1);

  // A new server after recovering the database: another installation, without the photos.
  await sql.query('UPDATE backup_settings SET instance_id=gen_random_uuid()');
  await rm(file);
  await rm(file.replace('.webp', '-small.webp'));
  await (await startBackup('manual', null))!.done;
  a.ok((await readFile(file)).equals(original));
  a.ok((await stat(file.replace('.webp', '-small.webp'))).size > 0);
  a.equal(photosInDrive().length, 1);
});

test('una foto cambiada se conserva mientras algún respaldo guardado la use', async () => {
  const { take } = await productWithPhoto();
  await connect();
  const first = await take('red');
  await backupTick();
  const second = await take('blue');
  for (let i = 0; i < KEEP; i++) await (await startBackup('manual', null))!.done;
  const names = () =>
    photosInDrive()
      .map((f) => f.meta.appProperties.foto)
      .sort();
  a.deepEqual(names(), [first, second].sort());
  // Every backup kept is now later than the change.
  await (await startBackup('manual', null))!.done;
  a.deepEqual(names(), [second]);
});

test('si las fotos fallan, los datos quedan respaldados, avisa y reintenta solo las fotos', async () => {
  const { take } = await productWithPhoto();
  await take('green');
  await connect();
  // A pause asked by Google is waited out.
  fake.photoErrors = [[403, 'userRateLimitExceeded']];
  await backupTick();
  a.equal((await lastRun()).photos_status, 'ok');
  await take('black');
  fake.photoErrors = [[403, 'storageQuotaExceeded']];
  await (await startBackup('manual', null))!.done;
  let run = await lastRun();
  a.equal(run.status, 'ok');
  a.equal(run.photos_status, 'failed');
  a.match(run.photos_error, /espacio/);
  const alerts = (await sql.query("SELECT message FROM alert_log WHERE kind='backup_failed'")).rows;
  a.match(alerts[0].message, /^Los datos sí se respaldaron/);
  const files = backupsInDrive().length;
  await backupTick();
  a.equal((await lastRun()).photos_status, 'failed');
  await sql.query("UPDATE backup_runs SET photos_at=now()-interval '61 minutes'");
  await backupTick();
  run = await lastRun();
  a.deepEqual([run.photos_status, run.photos_total, run.photos_error], ['ok', 1, null]);
  a.equal(backupsInDrive().length, files);
});
