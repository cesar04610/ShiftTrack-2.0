import type pg from 'pg';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { AppError, assert } from '../../../packages/domain/index.js';

// The backup file: every table as text values, one JSON line per block of rows, compressed and
// encrypted. It is written with the application's restricted role, so rows protected by branch
// (RLS) are read one branch at a time, all inside one snapshot of the database.
//
// Layout: magic · salt (16) · iv (12) · AES-256-GCM( gzip( lines ) ) · tag (16)

const MAGIC = Buffer.from('MOSTRADOR-RESPALDO-1\n');
const HEADER = MAGIC.length + 28;
const TAG = 16;
const BLOCK = 1000;
export const MIN_KEY_LENGTH = 16;

// Sessions, locks and this feature's own settings belong to the running server, not to the data.
const SKIPPED = [
  'schema_migrations',
  'auth_sessions',
  'device_sessions',
  'device_challenges',
  'register_leases',
  'backup_settings',
  'backup_runs',
  'backup_oauth_states',
  'promotion_pairings',
];

type Line =
  | { format: 1; created_at: string }
  | { table: string; columns: string[] }
  | { rows: (string | null)[][] }
  | { end: true; counts: Record<string, number> };

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const deriveKey = (passphrase: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      passphrase.trim().normalize('NFC'),
      salt,
      32,
      { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 2 ** 20 },
      (e, key) => (e ? reject(e) : resolve(key)),
    ),
  );

// Short secrets kept in the database (Google's permission), with the same key as the files.
export async function seal(text: string, passphrase: string) {
  const salt = randomBytes(16),
    iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', await deriveKey(passphrase, salt), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([salt, iv, body, cipher.getAuthTag()]).toString('base64');
}
export async function unseal(sealed: string, passphrase: string) {
  const all = Buffer.from(sealed, 'base64');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    await deriveKey(passphrase, all.subarray(0, 16)),
    all.subarray(16, 28),
  );
  decipher.setAuthTag(all.subarray(-TAG));
  return Buffer.concat([decipher.update(all.subarray(28, -TAG)), decipher.final()]).toString();
}

async function* dump(db: pg.PoolClient, counts: Record<string, number>): AsyncGenerator<Line> {
  yield { format: 1, created_at: new Date().toISOString() };
  const branches = (await db.query('SELECT id FROM branches ORDER BY id')).rows.map((b) => b.id);
  const tables = (
    await db.query(
      `SELECT c.relname AS name,c.relrowsecurity AS by_branch,
         array_agg(a.attname::text ORDER BY a.attnum) AS columns
       FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
         AND a.attgenerated=''
       WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND NOT c.relname=ANY($1::text[])
       GROUP BY 1,2 ORDER BY 1`,
      [SKIPPED],
    )
  ).rows as { name: string; by_branch: boolean; columns: string[] }[];
  for (const table of tables) {
    yield { table: table.name, columns: table.columns };
    counts[table.name] = 0;
    for (const branch of table.by_branch ? branches : ['']) {
      await db.query("SELECT set_config('app.branch_id',$1,true)", [branch]);
      await db.query(
        `DECLARE respaldo NO SCROLL CURSOR FOR SELECT ${table.columns.map((c) => `${quote(c)}::text`).join(',')} FROM public.${quote(table.name)}`,
      );
      for (;;) {
        const { rows } = await db.query({ text: `FETCH ${BLOCK} FROM respaldo`, rowMode: 'array' });
        if (rows.length) yield { rows };
        counts[table.name] += rows.length;
        if (rows.length < BLOCK) break;
      }
      await db.query('CLOSE respaldo');
    }
  }
  yield { end: true, counts };
}

export async function writeBackup(db: pg.PoolClient, path: string, passphrase: string) {
  const counts: Record<string, number> = {};
  const salt = randomBytes(16),
    iv = randomBytes(12),
    md5 = createHash('md5');
  const cipher = createCipheriv('aes-256-gcm', await deriveKey(passphrase, salt), iv);
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await db.query("SET LOCAL DateStyle='ISO, YMD'");
    await db.query("SET LOCAL IntervalStyle='postgres'");
    await db.query("SET LOCAL TimeZone='UTC'");
    const lines = async function* () {
      for await (const line of dump(db, counts)) yield JSON.stringify(line) + '\n';
    };
    await pipeline(
      Readable.from(lines()),
      createGzip(),
      cipher,
      async function* (source: AsyncIterable<Buffer>) {
        const parts = async function* () {
          yield Buffer.concat([MAGIC, salt, iv]);
          yield* source;
          yield cipher.getAuthTag();
        };
        for await (const part of parts()) {
          md5.update(part);
          yield part;
        }
      },
      createWriteStream(path, { mode: 0o600 }),
    );
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  }
  return {
    size: (await stat(path)).size,
    md5: md5.digest('hex'),
    rows: Object.values(counts).reduce((a, b) => a + b, 0),
    counts,
  };
}

// Calls onLine for each line and only resolves when the whole file is authentic and complete.
async function readLines(path: string, passphrase: string, onLine: (l: Line) => Promise<void>) {
  const size = (await stat(path)).size;
  const file = await open(path);
  const head = Buffer.alloc(HEADER),
    tag = Buffer.alloc(TAG);
  try {
    await file.read(head, 0, HEADER, 0);
    if (size > HEADER + TAG) await file.read(tag, 0, TAG, size - TAG);
  } finally {
    await file.close();
  }
  assert(
    size > HEADER + TAG && head.subarray(0, MAGIC.length).equals(MAGIC),
    'BACKUP_INVALID',
    'El archivo no es un respaldo de Mostrador o está incompleto.',
    400,
  );
  const decipher = createDecipheriv(
    'aes-256-gcm',
    await deriveKey(passphrase, head.subarray(MAGIC.length, MAGIC.length + 16)),
    head.subarray(MAGIC.length + 16),
  );
  decipher.setAuthTag(tag);
  let ended = false;
  const seen: Record<string, number> = {};
  let table = '';
  // When the pipeline fails, its reader may still be busy with a block: it is told to stop and
  // waited for, so nothing is written after the caller rolls back. Its own error is the real one.
  let stopped = false,
    cause: unknown,
    reading: Promise<void> | undefined;
  const take = async (text: string) => {
    if (stopped) return;
    const line = JSON.parse(text) as Line;
    if ('table' in line) seen[(table = line.table)] = 0;
    if ('rows' in line) seen[table] += line.rows.length;
    if ('end' in line) {
      const names = new Set([...Object.keys(seen), ...Object.keys(line.counts)]);
      ended = [...names].every((name) => seen[name] === line.counts[name]);
    }
    await onLine(line);
  };
  try {
    await pipeline(
      createReadStream(path, { start: HEADER, end: size - TAG - 1 }),
      decipher,
      createGunzip(),
      (source: AsyncIterable<Buffer>) =>
        (reading = (async () => {
          let pending: Buffer[] = [];
          for await (const chunk of source) {
            let from = 0;
            for (let at; (at = chunk.indexOf(10, from)) >= 0; from = at + 1) {
              await take(Buffer.concat([...pending, chunk.subarray(from, at)]).toString());
              pending = [];
            }
            pending.push(chunk.subarray(from));
          }
        })().catch((e) => {
          if (!stopped) cause = e;
          throw e;
        })),
    );
  } catch (failure) {
    stopped = true;
    await reading?.catch(() => {});
    const e: any = (cause as any)?.code === 'ABORT_ERR' ? failure : (cause ?? failure);
    if (/^Z_/.test(e?.code ?? '') || /unable to authenticate/i.test(e?.message ?? ''))
      throw new AppError(
        'BACKUP_KEY',
        'La clave no corresponde a este respaldo o el archivo está dañado.',
        400,
      );
    throw e;
  }
  assert(ended, 'BACKUP_INVALID', 'El respaldo está incompleto.', 400);
  return seen;
}
export const verifyBackup = (path: string, passphrase: string) =>
  readLines(path, passphrase, async () => {});

// Fills a database that already has the migrations applied and no data. Everything happens in one
// transaction: with any problem the target stays as it was.
export async function restoreBackup(db: pg.Client | pg.PoolClient, path: string, key: string) {
  await verifyBackup(path, key);
  const role = (
    await db.query('SELECT rolsuper OR rolbypassrls AS ok FROM pg_roles WHERE rolname=current_user')
  ).rows[0];
  assert(
    role?.ok,
    'BACKUP_ROLE',
    'La restauración necesita el usuario propietario de PostgreSQL, no el de la aplicación.',
    400,
  );
  await db.query('BEGIN');
  try {
    // Dropping and adding the foreign keys again loads tables in any order and checks every one.
    const keys = (
      await db.query(
        `SELECT conrelid::regclass::text AS tbl,conname,pg_get_constraintdef(oid) AS def
         FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace`,
      )
    ).rows;
    for (const k of keys)
      await db.query(`ALTER TABLE ${k.tbl} DROP CONSTRAINT ${quote(k.conname)}`);
    // migrate.ts creates a signing key for a new database; the backup brings the real one.
    await db.query('DELETE FROM server_keys');
    const skipped: Record<string, number> = {};
    let insert = '',
      width = 0,
      current = '';
    const counts = await readLines(path, key, async (line) => {
      if ('table' in line) {
        current = line.table;
        insert = '';
        width = line.columns.length;
        const types = new Map(
          (
            await db.query(
              `SELECT attname,format_type(atttypid,atttypmod) AS type FROM pg_attribute
               WHERE attrelid=to_regclass($1) AND attnum>0 AND NOT attisdropped`,
              [`public.${quote(current)}`],
            )
          ).rows.map((r) => [r.attname, r.type]),
        );
        if (!types.size) return;
        const missing = line.columns.filter((c) => !types.has(c));
        assert(
          !missing.length,
          'BACKUP_SCHEMA',
          `La base no tiene ${current}.${missing.join(', ')}. Aplica las migraciones de una versión igual o más nueva que la del respaldo.`,
          400,
        );
        assert(
          !(await db.query(`SELECT 1 FROM public.${quote(current)} LIMIT 1`)).rowCount,
          'BACKUP_NOT_EMPTY',
          `La base de destino ya tiene datos (${current}). Restaura solo en una base nueva y vacía.`,
          409,
        );
        const columns = line.columns.map(quote).join(',');
        insert =
          `INSERT INTO public.${quote(current)}(${columns}) OVERRIDING SYSTEM VALUE ` +
          `SELECT ${line.columns.map((c, i) => `v.c${i}::${types.get(c)}`).join(',')} ` +
          `FROM unnest(${line.columns.map((_, i) => `$${i + 1}::text[]`).join(',')}) ` +
          `AS v(${line.columns.map((_, i) => `c${i}`).join(',')})`;
      } else if ('rows' in line) {
        // A table that no longer exists in this version is reported, never dropped in silence.
        if (!insert) skipped[current] = (skipped[current] ?? 0) + line.rows.length;
        else
          await db.query(
            insert,
            Array.from({ length: width }, (_, i) => line.rows.map((r) => r[i])),
          );
      }
    });
    for (const s of (
      await db.query(
        `SELECT c.oid::regclass::text AS tbl,a.attname AS col,
           pg_get_serial_sequence(c.oid::regclass::text,a.attname) AS seq
         FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
         WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
           AND pg_get_serial_sequence(c.oid::regclass::text,a.attname) IS NOT NULL`,
      )
    ).rows)
      await db.query(
        `SELECT setval($1::regclass,coalesce(max(${quote(s.col)}),0)+1,false) FROM ${s.tbl}`,
        [s.seq],
      );
    for (const k of keys)
      await db.query(`ALTER TABLE ${k.tbl} ADD CONSTRAINT ${quote(k.conname)} ${k.def}`);
    await db.query('COMMIT');
    return { counts, skipped };
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  }
}
