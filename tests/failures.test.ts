import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import pg from 'pg';
import { canonical } from '../packages/domain/index.js';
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
const { issueSession, issueGrant, digest, purgeExpiredSessions } =
  await import('../apps/api/src/security.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID(),
  device = randomUUID(),
  pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
let server: ReturnType<typeof app.listen>,
  base: string,
  adminToken: string,
  employeeToken: string,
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
before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,2),($3,$4,1)', [
    branch,
    'Fallas prueba',
    other,
    'Otra sucursal fallas',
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
    if (home === other) continue;
    if (role === 'admin') adminToken = issued.access_token;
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
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  await db.end();
});

test('un corte de la base de datos no rechaza la captura ni cierra la API', async () => {
  const lock = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await lock.connect();
  await db.query("INSERT INTO device_sessions VALUES($1,$2,now()+interval '5 minutes')", [
    digest('corte'),
    device,
  ]);
  const body: any = {
    operation_id: randomUUID(),
    schema_version: 1,
    type: 'shortage.create',
    branch_id: branch,
    actor_user_id: employee.id,
    device_id: device,
    grant_id: grant.body.grant_id,
    assignment_epoch: 1,
    device_seq: 0,
    expected_version: '0',
    occurred_at: new Date().toISOString(),
    depends_on: [],
    payload: { id: randomUUID(), product: 'Pan', note: '' },
  };
  body.signature = sign('sha256', Buffer.from(canonical(body)), {
    key: pair.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  const push = async () => {
    const r = await fetch(`${base}/api/v1/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Device corte' },
      body: JSON.stringify({ commands: [body] }),
    });
    return { status: r.status, body: await r.json() };
  };
  await lock.query('BEGIN');
  await lock.query('SELECT 1 FROM branches WHERE id=$1 FOR UPDATE', [branch]);
  const holder = (await lock.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const sending = push();
  // Only the connection that waits for this branch, and then this process's idle ones.
  for (let i = 0; i < 50; i++) {
    const cut = await db.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
      [holder],
    );
    if (cut.rowCount) break;
    await new Promise((done) => setTimeout(done, 50));
  }
  const answer = await sending;
  a.equal(answer.status, 503);
  a.equal(answer.body.code, 'TEMPORARY');
  await lock.query('ROLLBACK');
  await lock.end();
  a.ok(pool.listenerCount('error') > 0);
  a.equal((await push()).body.results[0].status, 'confirmed');
});

test('una sesión vencida no ocupa su caja, y lo vencido se borra', async () => {
  await call('/registers/select', employeeToken, { branch_id: branch, register_number: 1 });
  const taken = async () => (await call(`/registers?branch_id=${branch}`, adminToken)).body.length;
  a.equal(await taken(), 1);
  await db.query(
    "UPDATE auth_sessions SET issued_at=now()-interval '3 days',expires_at=now()-interval '2 days' WHERE user_id=$1",
    [employee.id],
  );
  a.equal(await taken(), 0);
  await db.query("INSERT INTO device_sessions VALUES($1,$2,now()-interval '2 days')", [
    digest('viejo'),
    device,
  ]);
  await purgeExpiredSessions();
  const left = async (table: string, hash: string) =>
    (await db.query(`SELECT 1 FROM ${table} WHERE token_hash=$1`, [hash])).rowCount;
  a.equal(await left('device_sessions', digest('viejo')), 0);
  a.equal(await left('device_sessions', digest('corte')), 1);
  a.equal(await left('auth_sessions', digest(employeeToken)), 0);
  a.equal(await left('auth_sessions', digest(adminToken)), 1);
});

test('copiar una semana omite los turnos que se enciman', async () => {
  const turn = (date: string, start_time: string, end_time: string) =>
    call('/schedules', adminToken, {
      user_id: employee.id,
      business_date: date,
      start_time,
      end_time,
    });
  a.equal((await turn('2027-03-01', '07:30', '15:00')).status, 201);
  a.equal((await turn('2027-03-02', '07:30', '15:00')).status, 201);
  a.equal((await turn('2027-03-08', '12:00', '18:00')).status, 201);
  const copied = await call('/schedules/clone', adminToken, {
    source_date: '2027-03-01',
    target_date: '2027-03-08',
  });
  a.deepEqual(copied.body, { count: 1, skipped: 1 });
});
