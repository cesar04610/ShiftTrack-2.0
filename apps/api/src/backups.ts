import type pg from 'pg';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { pool, transaction, owner } from './db.js';
import { digest, identity } from './security.js';
import { auditBranches, auditIn, publicBase } from './oauth.js';
import { alertsReady, raise } from './alerts.js';
import { MIN_KEY_LENGTH, seal, unseal, verifyBackup, writeBackup } from './backup-file.js';
import { readPhoto, recoverPhoto } from './product-photos.js';
import { AppError, assert, localTime } from '../../../packages/domain/index.js';

// Automatic backups to the owner's Google Drive. They run inside the API (a single replica) so
// Google's credentials live in one service only. The permission requested (drive.file) reaches
// the files Mostrador creates and nothing else in that Drive.

export const KEEP = 8;
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Respaldos Mostrador';
const LOCK = 70204612;
const CHUNK = 8 * 2 ** 20;
const STATE_MINUTES = 10;
// Addresses of Google; the tests point them to a local server.
export const google = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com',
};
const REQUIRED = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'BACKUP_ENCRYPTION_KEY'] as const;
const setting = (name: (typeof REQUIRED)[number]) => process.env[name]?.trim() || '';
const missing = () =>
  REQUIRED.filter((name) =>
    name === 'BACKUP_ENCRYPTION_KEY' ? setting(name).length < MIN_KEY_LENGTH : !setting(name),
  );
function assertConfigured() {
  const names = missing();
  assert(
    !names.length,
    'BACKUP_NOT_CONFIGURED',
    `Falta configurar en el servidor: ${names.join(', ')}.`,
  );
}

let tableReady = false;
async function ready() {
  tableReady ||= !!(await pool.query("SELECT to_regclass('public.backup_settings') AS t")).rows[0]
    .t;
  return tableReady;
}

// ---------- Google ----------
const reconnect = () =>
  new AppError(
    'GOOGLE_RECONNECT',
    'Google ya no acepta el permiso. Vuelve a conectar Google Drive en Configuración.',
  );
async function call(url: string, init: RequestInit, seconds = 60) {
  try {
    return await fetch(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(seconds * 1000),
    });
  } catch {
    throw new AppError('GOOGLE_UNREACHABLE', 'No se pudo conectar con Google.', 502);
  }
}
async function tokens(params: Record<string, string>) {
  const response = await call(google.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: setting('GOOGLE_CLIENT_ID'),
      client_secret: setting('GOOGLE_CLIENT_SECRET'),
      ...params,
    }),
  });
  const body: any = await response.json().catch(() => ({}));
  if (response.ok && body.access_token) return body;
  if (body.error === 'invalid_grant') throw reconnect();
  if (body.error === 'invalid_client' || body.error === 'unauthorized_client')
    throw new AppError(
      'GOOGLE_CLIENT',
      'Google rechazó GOOGLE_CLIENT_ID o GOOGLE_CLIENT_SECRET. Revisa las variables del servidor.',
    );
  throw new AppError('GOOGLE_ERROR', `Google respondió con un error (${response.status}).`, 502);
}
// The reason Google gives, in words the owner can act on.
async function driveError(response: Response) {
  const body: any = await response.json().catch(() => ({}));
  const reason = body?.error?.errors?.[0]?.reason ?? '';
  if (response.status === 401) return reconnect();
  if (reason === 'storageQuotaExceeded')
    return new AppError('DRIVE_FULL', 'Tu Google Drive no tiene espacio para el respaldo.');
  if (reason === 'accessNotConfigured')
    return new AppError(
      'DRIVE_API_DISABLED',
      'Falta activar Google Drive API en el proyecto de Google Cloud.',
    );
  return new AppError(
    'GOOGLE_ERROR',
    `Google Drive respondió con un error (${response.status}).`,
    502,
  );
}
async function drive(access: string, path: string, init: { method?: string; json?: unknown } = {}) {
  const response = await call(google.api + path, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${access}`,
      ...(init.json ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.json ? JSON.stringify(init.json) : undefined,
  });
  if (!response.ok) throw await driveError(response);
  return (await response.json()) as any;
}
async function folder(access: string, known: string | null) {
  if (known) {
    const response = await call(`${google.api}/drive/v3/files/${known}?fields=id,trashed`, {
      headers: { Authorization: `Bearer ${access}` },
    });
    if (response.ok && !((await response.json()) as any).trashed) return known;
    if (!response.ok && response.status !== 404) throw await driveError(response);
  }
  const created = await drive(access, '/drive/v3/files?fields=id', {
    method: 'POST',
    json: { name: FOLDER, mimeType: 'application/vnd.google-apps.folder' },
  });
  await pool.query('UPDATE backup_settings SET folder_id=$1 WHERE id=1', [created.id]);
  return created.id as string;
}
// Google's resumable upload: in parts, and a part that fails continues from what Google kept.
async function upload(
  access: string,
  path: string,
  size: number,
  metadata: Record<string, unknown>,
) {
  const start = await call(
    `${google.api}/upload/drive/v3/files?uploadType=resumable&fields=id,size,md5Checksum`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'application/octet-stream',
        'X-Upload-Content-Length': String(size),
      },
      body: JSON.stringify(metadata),
    },
  );
  if (!start.ok) throw await driveError(start);
  const session = start.headers.get('location');
  assert(session, 'GOOGLE_ERROR', 'Google Drive no aceptó el archivo.', 502);
  const file = await open(path);
  try {
    let at = 0,
      failures = 0,
      ask = false;
    for (;;) {
      const part = Buffer.alloc(ask ? 0 : Math.min(CHUNK, size - at));
      if (!ask) await file.read(part, 0, part.length, at);
      const response = await call(
        session,
        {
          method: 'PUT',
          headers: {
            'Content-Range': ask
              ? `bytes */${size}`
              : `bytes ${at}-${at + part.length - 1}/${size}`,
          },
          body: part,
        },
        300,
      ).catch(() => null);
      if (response?.ok) return (await response.json()) as any;
      if (response?.status === 308) {
        const kept = /-(\d+)$/.exec(response.headers.get('range') ?? '');
        const next = kept ? Number(kept[1]) + 1 : 0;
        if (next > at) failures = 0;
        else if (!ask) failures++;
        at = next;
        ask = false;
      } else if (!response || response.status >= 500) {
        failures++;
        ask = true;
      } else throw await driveError(response);
      if (failures > 3)
        throw new AppError('GOOGLE_UNREACHABLE', 'Se interrumpió el envío a Google Drive.', 502);
      if (failures) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** failures));
    }
  } finally {
    await file.close();
  }
}
const trash = (access: string, id: string) =>
  drive(access, `/drive/v3/files/${id}?fields=id`, { method: 'PATCH', json: { trashed: true } });
// Old files go to Drive's trash (Google empties it after 30 days), never deleted at once. Returns
// when the oldest backup that is kept was made, once there are as many as are kept.
async function prune(access: string, instance: string): Promise<string | null> {
  const query = new URLSearchParams({
    q: `appProperties has { key='mostrador' and value='${instance}' } and trashed=false`,
    orderBy: 'createdTime desc',
    pageSize: '100',
    fields: 'files(id,createdTime)',
  });
  const { files } = await drive(access, `/drive/v3/files?${query}`);
  for (const old of files.slice(KEEP)) await trash(access, old.id);
  return files[KEEP - 1]?.createdTime ?? null;
}

// ---------- Fotos de productos ----------
// Each photo is a file of its own, readable in Drive: customers already see them without an
// account, so they are not encrypted. Its random id, which changes with every new photo, tells
// whether it is already there; one that has not changed is never sent again.
type Photo = { branch: string; id: string; name: string };
type Kept = {
  id: string;
  appProperties: { foto: string; mostrador_fotos: string; sin_uso?: string };
};
async function photosInUse() {
  const photos = new Map<string, Photo>();
  for (const b of (await pool.query('SELECT id,name FROM branches ORDER BY name')).rows)
    await transaction(b.id, async (db) => {
      for (const p of (
        await db.query(
          'SELECT photo_id,clave,description FROM products WHERE photo_id IS NOT NULL ORDER BY clave',
        )
      ).rows)
        photos.set(p.photo_id, {
          branch: b.id,
          id: p.photo_id,
          name: `${b.name} · ${p.clave} · ${p.description}.webp`,
        });
    });
  return photos;
}
async function photosInDrive(access: string) {
  const kept: Kept[] = [];
  let next: string | undefined;
  do {
    const query = new URLSearchParams({
      q: "appProperties has { key='tipo' and value='foto-producto' } and trashed=false",
      pageSize: '1000',
      fields: 'nextPageToken,files(id,appProperties)',
      ...(next ? { pageToken: next } : {}),
    });
    const page = await drive(access, `/drive/v3/files?${query}`);
    kept.push(...page.files);
    next = page.nextPageToken;
  } while (next);
  return kept;
}
async function photoFolder(access: string, instance: string, parent: string) {
  const mark = `appProperties has { key='mostrador_carpeta' and value='${instance}' }`;
  const query = new URLSearchParams({ q: `${mark} and trashed=false`, fields: 'files(id)' });
  const { files } = await drive(access, `/drive/v3/files?${query}`);
  if (files.length) return files[0].id as string;
  const created = await drive(access, '/drive/v3/files?fields=id', {
    method: 'POST',
    json: {
      name: 'Fotos de productos',
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parent],
      appProperties: { mostrador_carpeta: instance },
    },
  });
  return created.id as string;
}
async function sendPhoto(access: () => Promise<string>, metadata: object, photo: Buffer) {
  const boundary = randomUUID();
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\nContent-Type: image/webp\r\n\r\n`,
    ),
    photo,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  for (let attempt = 1; ; attempt++) {
    const response = await call(
      `${google.api}/upload/drive/v3/files?uploadType=multipart&fields=id,md5Checksum`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await access()}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      },
    ).catch(() => null);
    if (response?.ok) {
      const saved: any = await response.json();
      if (saved.md5Checksum === createHash('md5').update(photo).digest('hex')) return;
      await trash(await access(), saved.id).catch(() => {});
    } else if (response && response.status < 500 && response.status !== 429) {
      // Google also says «too fast» with a 403.
      const reason = (
        (await response
          .clone()
          .json()
          .catch(() => ({}))) as any
      )?.error?.errors?.[0]?.reason;
      if (!/rateLimitExceeded/i.test(reason ?? '')) throw await driveError(response);
    }
    if (attempt === 5)
      throw new AppError('GOOGLE_UNREACHABLE', 'Se interrumpió el envío a Google Drive.', 502);
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
  }
}
// Leaves Drive with every photo in use, and the server too: after recovering a database on a new
// server, the photos it is missing come back from Drive. Returns how many are in Drive.
async function syncPhotos(
  access: () => Promise<string>,
  instance: string,
  root: string,
  oldest: string | null,
) {
  const inDrive = await photosInDrive(await access()),
    saved = new Map(inDrive.map((f) => [f.appProperties.foto, f.id]));
  // Read after Drive's list, so that a photo changed in between is never taken as unused.
  const inUse = await photosInUse();
  const waiting = [...inUse.values()];
  let parent: Promise<string> | undefined,
    lost = 0;
  const work = async () => {
    for (let photo; (photo = waiting.shift());) {
      const file = await readPhoto(photo.branch, photo.id),
        copy = saved.get(photo.id);
      if (file && !copy) {
        parent ??= access().then((token) => photoFolder(token, instance, root));
        await sendPhoto(
          access,
          {
            name: photo.name,
            parents: [await parent],
            appProperties: { tipo: 'foto-producto', foto: photo.id, mostrador_fotos: instance },
          },
          file,
        );
      } else if (!file && copy) {
        const response = await call(`${google.api}/drive/v3/files/${copy}?alt=media`, {
          headers: { Authorization: `Bearer ${await access()}` },
        });
        if (!response.ok) throw await driveError(response);
        await recoverPhoto(photo.branch, photo.id, Buffer.from(await response.arrayBuffer()));
      } else if (!file) lost++;
    }
  };
  const results = await Promise.allSettled([work(), work(), work()]);
  for (const r of results) if (r.status === 'rejected') throw r.reason;
  if (lost) console.error({ status: 'PRODUCT_PHOTOS_MISSING', count: lost });
  // A photo that was replaced or removed stays while some backup that is kept may still name it.
  for (const f of inDrive) {
    if (f.appProperties.mostrador_fotos !== instance || inUse.has(f.appProperties.foto)) continue;
    const since = f.appProperties.sin_uso;
    if (!since)
      await drive(await access(), `/drive/v3/files/${f.id}?fields=id`, {
        method: 'PATCH',
        json: { appProperties: { sin_uso: new Date().toISOString() } },
      });
    else if (oldest && since < oldest) await trash(await access(), f.id);
  }
  return inUse.size - lost;
}
// The database is already safe in Drive when this runs: a problem here is told apart from it.
async function savePhotos(
  run: string,
  access: () => Promise<string>,
  instance: string,
  root: string,
) {
  await pool.query(
    "UPDATE backup_runs SET photos_status='running',photos_at=now(),photos_error=NULL WHERE id=$1",
    [run],
  );
  try {
    const oldest = await prune(await access(), instance);
    const total = await syncPhotos(access, instance, root, oldest);
    await pool.query(
      "UPDATE backup_runs SET photos_status='ok',photos_at=now(),photos_total=$2 WHERE id=$1",
      [run, total],
    );
  } catch (error: any) {
    const known = error instanceof AppError,
      message = known ? error.message : 'No se pudieron leer las fotos del servidor.';
    console.error({ status: 'PHOTOS_FAILED', code: error?.code ?? 'INTERNAL' });
    await pool.query(
      "UPDATE backup_runs SET photos_status='failed',photos_at=now(),photos_error=$2 WHERE id=$1",
      [run, message],
    );
    await warn('photos', `Los datos sí se respaldaron, pero faltan fotos de productos. ${message}`);
  }
}

// ---------- Cuándo toca ----------
async function zone() {
  return (
    (await pool.query('SELECT timezone FROM branches WHERE active ORDER BY name LIMIT 1')).rows[0]
      ?.timezone ?? 'America/Chihuahua'
  );
}
// The first backup is due as soon as Drive is connected; the next ones at 04:00, with the stores
// closed. A failed one is tried again after 1, 2, 4… hours, at most a day apart.
export async function nextBackup(): Promise<Date | null> {
  return (
    await pool.query(
      `WITH s AS (SELECT * FROM backup_settings WHERE id=1),
       done AS (SELECT max(r.finished_at) AS at FROM backup_runs r,s
         WHERE r.status='ok' AND r.started_at>=s.connected_at),
       bad AS (SELECT count(*)::int AS n,max(r.finished_at) AS at FROM backup_runs r,s,done
         WHERE r.status='failed' AND r.started_at>=s.connected_at
           AND r.started_at>coalesce(done.at,'-infinity'))
       SELECT CASE WHEN s.refresh_token IS NULL OR s.frequency='off' THEN NULL ELSE greatest(
         CASE WHEN done.at IS NULL THEN s.connected_at
           ELSE ((done.at AT TIME ZONE $1)::date + CASE s.frequency WHEN 'weekly' THEN interval '7 days'
             WHEN 'biweekly' THEN interval '15 days' ELSE interval '1 month' END
             + interval '4 hours') AT TIME ZONE $1 END,
         bad.at+least(interval '1 day',interval '1 hour'*power(2,least(bad.n,6)-1))) END AS at
       FROM s,done,bad`,
      [await zone()],
    )
  ).rows[0].at;
}

// ---------- Hacer un respaldo ----------
// Google's access lasts an hour and the first upload of every photo may take longer.
async function openDrive() {
  assertConfigured();
  const s = (await pool.query('SELECT * FROM backup_settings WHERE id=1')).rows[0];
  assert(s.refresh_token, 'GOOGLE_NOT_CONNECTED', 'Conecta primero Google Drive.');
  const key = setting('BACKUP_ENCRYPTION_KEY');
  const refresh = await unseal(s.refresh_token, key).catch(() => {
    throw new AppError(
      'GOOGLE_RECONNECT',
      'Cambió BACKUP_ENCRYPTION_KEY. Vuelve a conectar Google Drive en Configuración.',
    );
  });
  const grant = { grant_type: 'refresh_token', refresh_token: refresh };
  let token = '',
    renew = 0;
  const access = async () => {
    if (Date.now() >= renew) {
      token = (await tokens(grant)).access_token;
      renew = Date.now() + 45 * 60_000;
    }
    return token;
  };
  const parent = await folder(await access(), s.folder_id);
  return { key, access, parent, instance: s.instance_id as string };
}
async function perform(db: pg.PoolClient, run: string) {
  const { key, access, parent, instance } = await openDrive();
  const dir = await mkdtemp(join(tmpdir(), 'mostrador-'));
  try {
    const path = join(dir, 'respaldo');
    const made = await writeBackup(db, path, key);
    // Read back what was written before calling it a backup.
    await verifyBackup(path, key);
    const now = localTime(new Date(), await zone());
    const clock = `${String(Math.floor(now.minutes / 60)).padStart(2, '0')}${String(now.minutes % 60).padStart(2, '0')}`;
    const environment = process.env.RAILWAY_ENVIRONMENT_NAME;
    const name = `Mostrador ${environment && environment !== 'production' ? `(${environment}) ` : ''}${now.date} ${clock}.respaldo`;
    const saved = await upload(await access(), path, made.size, {
      name,
      parents: [parent],
      appProperties: { mostrador: instance },
    });
    if (saved.md5Checksum !== made.md5 || Number(saved.size) !== made.size) {
      // A bad copy must not take the place of a good one among those that are kept.
      await trash(await access(), saved.id).catch(() => {});
      throw new AppError(
        'BACKUP_MISMATCH',
        'El archivo guardado en Google Drive no coincide con el respaldo.',
      );
    }
    await pool.query(
      `UPDATE backup_runs SET status='ok',finished_at=now(),file_name=$2,file_id=$3,size_bytes=$4,row_count=$5 WHERE id=$1`,
      [run, name, saved.id, made.size, made.rows],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await savePhotos(run, access, instance, parent);
}
async function failed(run: string, error: any) {
  const known = error instanceof AppError;
  const code = known ? error.code : 'BACKUP_ERROR',
    message = known ? error.message : 'No se pudo generar el respaldo de la base de datos.';
  // Driver errors may quote data: only their code reaches the log.
  console.error({ status: 'BACKUP_FAILED', code: known ? code : (error?.code ?? 'INTERNAL') });
  await pool.query(
    `UPDATE backup_runs SET status='failed',finished_at=now(),error_code=$2,error_message=$3 WHERE id=$1`,
    [run, code, message],
  );
  await warn('backup', `No se pudo guardar el respaldo en Google Drive. ${message}`);
}
// Once a day at most for each kind of problem.
async function warn(kind: 'backup' | 'photos', message: string) {
  const today = localTime(new Date(), await zone()).date;
  for (const branch of await auditBranches(null))
    await transaction(branch, async (db) => {
      if (await alertsReady(db))
        await raise(db, branch, {
          kind: 'backup_failed',
          key: `${kind}:${today}`,
          date: today,
          message,
        });
    });
}
// One backup at a time, even while two versions of the API overlap in a deployment. Returns once
// it has started; `done` settles when it ends and never rejects.
export async function startBackup(kind: 'manual' | 'scheduled' | 'photos', actor: string | null) {
  const db = await pool.connect();
  let locked = false;
  const release = async () => {
    try {
      if (locked) await db.query('SELECT pg_advisory_unlock($1)', [LOCK]);
      db.release();
    } catch {
      db.release(true);
    }
  };
  try {
    locked = (await db.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK])).rows[0].ok;
    assert(locked, 'BACKUP_RUNNING', 'Ya se está haciendo un respaldo.');
    // Holding the lock means nobody else is working: a run left open was cut by a restart.
    await pool.query(
      `UPDATE backup_runs SET status='failed',finished_at=now(),error_code='BACKUP_INTERRUPTED',
         error_message='El servidor se reinició durante el respaldo.' WHERE status='running'`,
    );
    if (kind === 'photos') {
      const pending = await pendingPhotos();
      if (!pending) {
        await release();
        return null;
      }
      const done = openDrive()
        .then((o) => savePhotos(pending, o.access, o.instance, o.parent))
        .catch(async (e) => {
          await pool.query(
            "UPDATE backup_runs SET photos_status='failed',photos_at=now(),photos_error=$2 WHERE id=$1",
            [pending, e instanceof AppError ? e.message : 'No se pudieron guardar las fotos.'],
          );
        })
        .catch(() => console.error({ status: 'BACKUP_RECORD_FAILED' }))
        .finally(release);
      return { id: pending, done };
    }
    if (kind === 'scheduled') {
      const due = await nextBackup();
      if (!due || +due > Date.now()) {
        await release();
        return null;
      }
    }
    const run = randomUUID();
    await pool.query('INSERT INTO backup_runs(id,kind,requested_by) VALUES($1,$2,$3)', [
      run,
      kind,
      actor,
    ]);
    const done = perform(db, run)
      .catch((e) => failed(run, e))
      .catch(() => console.error({ status: 'BACKUP_RECORD_FAILED' }))
      .finally(release);
    return { id: run, done };
  } catch (e) {
    await release();
    throw e;
  }
}
export async function backupTick() {
  if (!(await ready())) return;
  const due = await nextBackup();
  if (due && +due <= Date.now()) await (await startBackup('scheduled', null))?.done;
  else if (due && (await pendingPhotos())) await (await startBackup('photos', null))?.done;
}
// The last backup, when its photos did not finish: they are tried again an hour later, without
// repeating the database.
async function pendingPhotos(): Promise<string | null> {
  return (
    (
      await pool.query(
        `SELECT id FROM (SELECT r.* FROM backup_runs r,backup_settings s
           WHERE r.status='ok' AND r.started_at>=s.connected_at ORDER BY r.started_at DESC LIMIT 1) r
         WHERE photos_status IS DISTINCT FROM 'ok'
           AND (photos_at IS NULL OR photos_at<now()-interval '1 hour')`,
      )
    ).rows[0]?.id ?? null
  );
}

// ---------- Configuración › Respaldos ----------
export const backups = express.Router();
async function record(actor: string, action: string, payload: Record<string, unknown>) {
  const branches = await auditBranches(null);
  if (branches.length)
    await transaction(branches[0], (db) => auditIn(db, branches, actor, action, payload));
}
async function superadmin(req: express.Request) {
  const user = await identity(req.headers.authorization);
  owner(user);
  assert(await ready(), 'SCHEMA_NOT_READY', 'Falta aplicar la migración de respaldos.', 503);
  return user;
}
const redirectUri = (req: express.Request) => `${publicBase(req)}/api/v1/backups/google/callback`;

backups.get('/backups', async (req, res) => {
  await superadmin(req);
  const s = (await pool.query('SELECT * FROM backup_settings WHERE id=1')).rows[0];
  const runs = (
    await pool.query(
      `SELECT id,kind,status,started_at,finished_at,file_name,size_bytes::text,error_code,error_message,
         photos_status,photos_total,photos_error
       FROM backup_runs ORDER BY started_at DESC LIMIT 10`,
    )
  ).rows;
  const last = (
    await pool.query(
      "SELECT finished_at FROM backup_runs WHERE status='ok' ORDER BY finished_at DESC LIMIT 1",
    )
  ).rows[0];
  res.json({
    missing: missing(),
    redirect_uri: redirectUri(req),
    connected: !!s.refresh_token,
    google_account: s.google_account,
    connected_at: s.connected_at,
    folder_url: s.folder_id ? `https://drive.google.com/drive/folders/${s.folder_id}` : null,
    frequency: s.frequency,
    keep: KEEP,
    next_at: await nextBackup(),
    last_ok_at: last?.finished_at ?? null,
    runs,
  });
});
backups.post('/backups/settings', async (req, res) => {
  const user = await superadmin(req);
  const { frequency } = z
    .object({ frequency: z.enum(['weekly', 'biweekly', 'monthly', 'off']) })
    .parse(req.body);
  await pool.query('UPDATE backup_settings SET frequency=$1 WHERE id=1', [frequency]);
  await record(user.id, 'backup.settings', { frequency });
  res.json({ ok: true });
});
backups.post('/backups/run', async (req, res) => {
  const user = await superadmin(req);
  assertConfigured();
  const s = (await pool.query('SELECT refresh_token FROM backup_settings WHERE id=1')).rows[0];
  assert(s.refresh_token, 'GOOGLE_NOT_CONNECTED', 'Conecta primero Google Drive.');
  const run = await startBackup('manual', user.id);
  await record(user.id, 'backup.run', {});
  res.status(202).json({ id: run!.id });
});
backups.post('/backups/google/start', async (req, res) => {
  const user = await superadmin(req);
  assertConfigured();
  const state = randomBytes(32).toString('base64url'),
    redirect = redirectUri(req);
  await pool.query(
    `INSERT INTO backup_oauth_states(state_hash,user_id,auth_version,redirect_uri,expires_at)
     VALUES($1,$2,$3,$4,now()+make_interval(mins=>$5))`,
    [digest(state), user.id, user.auth_version, redirect, STATE_MINUTES],
  );
  const query = new URLSearchParams({
    client_id: setting('GOOGLE_CLIENT_ID'),
    redirect_uri: redirect,
    response_type: 'code',
    scope: SCOPE,
    // Together they make Google hand over a permission that lasts, also when connecting again.
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  res.json({ url: `${google.authorize}?${query}` });
});
const page = (title: string, text: string) =>
  `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
  `<title>${title}</title><body style="font:16px system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem">` +
  `<h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body></html>`;
// Google brings the owner back here without Mostrador's session: the single-use state, made
// moments before by a signed-in superadministrator, says who they are.
backups.get(
  '/backups/google/callback',
  rateLimit({ windowMs: 15 * 60_000, limit: 30 }),
  async (req, res) => {
    try {
      assert(await ready(), 'SCHEMA_NOT_READY', 'Falta aplicar la migración de respaldos.', 503);
      const state = z.string().max(200).safeParse(req.query.state).data ?? '';
      const asked = (
        await pool.query(
          `UPDATE backup_oauth_states s SET used_at=now() FROM users u
           WHERE s.state_hash=$1 AND s.used_at IS NULL AND s.expires_at>now() AND u.id=s.user_id
             AND u.active AND u.role='superadmin' AND u.auth_version=s.auth_version
           RETURNING s.user_id,s.redirect_uri`,
          [digest(state)],
        )
      ).rows[0];
      assert(
        asked,
        'INVALID_STATE',
        'Esta autorización venció o ya se usó. Vuelve a Mostrador y toca Conectar Google Drive otra vez.',
        400,
      );
      const code = z.string().min(1).max(2000).safeParse(req.query.code).data;
      assert(code, 'DENIED', 'No se dio el permiso, así que no cambió nada en Mostrador.', 400);
      assertConfigured();
      const granted = await tokens({
        grant_type: 'authorization_code',
        code,
        redirect_uri: asked.redirect_uri,
      });
      assert(
        granted.refresh_token &&
          String(granted.scope ?? '')
            .split(' ')
            .includes(SCOPE),
        'SCOPE_MISSING',
        'Faltó marcar el permiso para guardar archivos en Google Drive. Vuelve a conectarlo y acepta esa casilla.',
        400,
      );
      const account = (
        await drive(granted.access_token, '/drive/v3/about?fields=user(emailAddress)')
      ).user?.emailAddress;
      await pool.query(
        `UPDATE backup_settings SET refresh_token=$1,
           folder_id=CASE WHEN google_account IS NOT DISTINCT FROM $2 THEN folder_id END,
           google_account=$2,connected_at=now(),connected_by=$3 WHERE id=1`,
        [
          await seal(granted.refresh_token, setting('BACKUP_ENCRYPTION_KEY')),
          account ?? null,
          asked.user_id,
        ],
      );
      await record(asked.user_id, 'backup.connect', { account });
      res.send(
        page(
          'Google Drive quedó conectado',
          'El primer respaldo comienza en unos minutos. Ya puedes cerrar esta pestaña y volver a Mostrador.',
        ),
      );
    } catch (e: any) {
      if (!(e instanceof AppError))
        console.error({ status: 'BACKUP_CONNECT_FAILED', code: e.code });
      res
        .status(e instanceof AppError ? e.status : 500)
        .send(
          page(
            'No se conectó Google Drive',
            e instanceof AppError ? e.message : 'Intenta de nuevo en unos minutos.',
          ),
        );
    }
  },
);
backups.post('/backups/google/disconnect', async (req, res) => {
  const user = await superadmin(req);
  const s = (await pool.query('SELECT refresh_token FROM backup_settings WHERE id=1')).rows[0];
  await pool.query('UPDATE backup_settings SET refresh_token=NULL,connected_at=NULL WHERE id=1');
  // Best effort: the files stay in Drive and Mostrador already forgot the permission.
  if (s.refresh_token)
    await unseal(s.refresh_token, setting('BACKUP_ENCRYPTION_KEY'))
      .then((token) =>
        call(google.revoke, { method: 'POST', body: new URLSearchParams({ token }) }, 10),
      )
      .catch(() => {});
  await record(user.id, 'backup.disconnect', {});
  res.json({ ok: true });
});
