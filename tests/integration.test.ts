import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID, generateKeyPairSync, sign, createHash } from 'node:crypto';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { canonical, localTime, shiftBusinessDate, type Command } from '../packages/domain/index.js';
if (process.env.NODE_ENV === 'production' || !process.env.MIGRATION_DATABASE_URL)
  throw Error('Las pruebas requieren la base local de desarrollo.');
process.env.NODE_ENV = 'test';
const { app } = await import('../apps/api/src/server.js');
const { pool, transaction } = await import('../apps/api/src/db.js');
const { processCommand } = await import('../apps/api/src/commands.js');
const { issueGrant, issueSession, validateCommand } = await import('../apps/api/src/security.js');
const sql = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
let server: ReturnType<typeof app.listen>,
  base: string,
  branch: string,
  other: string,
  device: string,
  employee: any,
  second: any,
  ownerToken: string,
  employeeToken: string,
  adminToken: string,
  grant: any;
const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
let seq = 0,
  version = 0;
async function call(path: string, body?: unknown, token = ownerToken) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
async function token(username: string) {
  const { status, body } = await call(
    '/auth/login',
    { username, password: 'ShiftTrack-demo-2026!' },
    '',
  );
  a.equal(status, 200);
  a.match(body.access_token, /^[A-Za-z0-9_-]{43}$/);
  a.ok(Date.parse(body.expires_at) > Date.now() + 8.9 * 3600_000);
  return body.access_token as string;
}

function command(
  type: Command['type'],
  payload: Record<string, string>,
  actor = employee,
  issued = grant,
  instant = new Date().toISOString(),
): Command {
  const c: Command = {
    operation_id: randomUUID(),
    schema_version: 1,
    type,
    branch_id: branch,
    actor_user_id: actor.id,
    device_id: device,
    grant_id: issued.body.grant_id,
    assignment_epoch: 1,
    device_seq: type.startsWith('supplier.') ? seq + 1 : 0,
    expected_version: String(version),
    occurred_at: instant,
    depends_on: [],
    payload,
  };
  c.signature = sign('sha256', Buffer.from(canonical(c)), {
    key: pair.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  return c;
}
async function apply(c: Command) {
  const result = await processCommand(c, device);
  if (c.type.startsWith('supplier.')) {
    seq = c.device_seq;
    version = Number(result.version);
  }
  return result;
}
before(async () => {
  await sql.connect();
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  ownerToken = await token('cesar');
  employeeToken = await token('ana');
  adminToken = await token('admin');
  branch = randomUUID();
  other = randomUUID();
  device = randomUUID();
  await sql.query('INSERT INTO branches(id,name) VALUES($1,$2),($3,$4)', [
    branch,
    `Prueba ${branch}`,
    other,
    `Otra ${other}`,
  ]);
  await sql.query('UPDATE branches SET register_count=3 WHERE id=$1', [branch]);
  const hash = (
    await sql.query(
      "SELECT p.hash FROM password_credentials p JOIN users u ON u.id=p.user_id WHERE username='ana'",
    )
  ).rows[0].hash;
  for (const index of [0, 1]) {
    const id = randomUUID();
    const user = (
      await sql.query(
        "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,'employee',$4) RETURNING *",
        [id, `test-${id}`, `Empleado ${index}`, branch],
      )
    ).rows[0];
    await sql.query('INSERT INTO password_credentials VALUES($1,$2)', [id, hash]);
    if (index === 0) employee = user;
    else second = user;
  }
  await sql.query('INSERT INTO devices VALUES($1,$2,$3,$4,true)', [
    device,
    branch,
    'Equipo de prueba',
    pair.publicKey.export({ format: 'jwk' }),
  ]);
  await sql.query('UPDATE branches SET device_id=$2 WHERE id=$1', [branch, device]);
  grant = await issueGrant(employee, device, pair.publicKey.export({ format: 'jwk' }));
});
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  await sql.end();
  await pool.end();
});
test('cajas online: selección válida, ocupación concurrente y liberación al salir', async () => {
  const firstToken = (await issueSession(employee)).access_token;
  const secondToken = (await issueSession(second)).access_token;
  const responses = await Promise.all([
    call('/registers/select', { register_number: 3 }, firstToken),
    call('/registers/select', { register_number: 3 }, secondToken),
  ]);
  a.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const winner = responses[0].status === 200 ? firstToken : secondToken;
  const loser = winner === firstToken ? secondToken : firstToken;
  a.equal((await call('/registers/select', { register_number: 4 }, loser)).status, 400);
  a.equal((await call('/registers/heartbeat', { register_number: 3 }, winner)).status, 200);
  const granted = await call(
    '/devices/user-grants',
    {
      device_id: device,
      password: 'ShiftTrack-demo-2026!',
      public_key: pair.publicKey.export({ format: 'jwk' }),
    },
    winner,
  );
  a.equal(granted.status, 200);
  a.equal(granted.body.body.register_number, 3);
  a.ok(!granted.body.body.allowed_commands.some((t: string) => t.startsWith('supplier.')));
  a.equal((await call('/auth/logout', {}, winner)).status, 200);
  a.equal((await call('/registers/select', { register_number: 3 }, loser)).status, 200);
  await transaction(branch, async (db) => {
    await db.query(
      "UPDATE register_leases SET expires_at=now()-interval '1 second' WHERE register_number=3",
    );
  });
  a.equal((await call('/registers/heartbeat', { register_number: 3 }, loser)).status, 409);
  a.equal((await call('/registers/select', { register_number: 3 }, loser)).status, 200);
  await call('/auth/logout', {}, loser);
});
test('preparación automática, caja de proveedores y liberación administrativa sin vencimiento', async () => {
  const access = (await issueSession(employee)).access_token;
  const newDevice = randomUUID(),
    jwk = pair.publicKey.export({ format: 'jwk' });
  const selected = await call(
    '/registers/select',
    { register_number: 1, device_id: newDevice, public_key: jwk },
    access,
  );
  a.equal(selected.status, 200);
  a.equal(selected.body.expires_at, null);
  const prepared = await call(
    '/devices/user-grants',
    { device_id: newDevice, password: 'ShiftTrack-demo-2026!', public_key: jwk },
    access,
  );
  a.equal(prepared.status, 200);
  a.equal(prepared.body.body.expires_at, null);
  a.ok(prepared.body.body.allowed_commands.includes('supplier.shift.open'));
  await sql.query(
    "UPDATE auth_sessions SET issued_at=now()-interval '12 hours' WHERE token_hash=$1",
    [createHash('sha256').update(access).digest('hex')],
  );
  a.equal((await call('/registers/heartbeat', { register_number: 1 }, access)).status, 200);
  a.equal(
    (await call(`/registers/1/release`, { branch_id: branch, password: 'incorrecta' })).status,
    401,
  );
  a.equal(
    (await call(`/registers/1/release`, { branch_id: branch, password: 'ShiftTrack-demo-2026!' }))
      .status,
    200,
  );
  a.equal((await call('/auth/me', undefined, access)).status, 401);
  const next = (await issueSession(second)).access_token;
  a.equal((await call('/registers/select', { register_number: 1 }, next)).status, 200);
  await call('/auth/logout', {}, next);
});
test('cerrar ventana libera caja y el mismo equipo recupera una sesión abandonada', async () => {
  const first = (await issueSession(employee)).access_token;
  const registration = {
    register_number: 3,
    device_id: device,
    public_key: pair.publicKey.export({ format: 'jwk' }),
  };
  a.equal((await call('/registers/select', registration, first)).status, 200);
  const other = (await issueSession(second)).access_token;
  a.equal((await call('/registers/select', registration, other)).status, 409);
  const replacement = (await issueSession(employee)).access_token;
  a.equal((await call('/registers/heartbeat', { register_number: 3 }, replacement)).status, 409);
  a.equal(
    (await call('/registers/select', { ...registration, device_id: randomUUID() }, replacement))
      .status,
    409,
  );
  a.equal((await call('/registers/select', registration, replacement)).status, 200);
  a.equal((await call('/auth/me', undefined, first)).status, 401);
  a.equal((await call('/auth/logout-on-close', { token: first }, '')).status, 200);
  a.equal((await call('/registers/heartbeat', { register_number: 3 }, replacement)).status, 200);
  a.equal((await call('/auth/logout-on-close', { token: replacement }, '')).status, 200);
  a.equal((await call('/registers/select', registration, other)).status, 200);
  await call('/auth/logout', {}, other);
});
test('mismo usuario en dos sucursales, selección de acceso y eliminación conservando historial', async () => {
  const username = `jenny-${randomUUID().slice(0, 8)}`,
    password = 'ShiftTrack-demo-2026!';
  const accounts = [];
  for (const name of ['Quates', 'Madeira']) {
    const b = await call('/branches', {
      name: `${name} ${randomUUID()}`,
      register_count: 3,
      supplier_register: 3,
    });
    a.equal(b.status, 201);
    const u = await call('/users', {
      branch_id: b.body.id,
      username,
      name: 'Jenny',
      role: 'employee',
      password,
    });
    a.equal(u.status, 201);
    accounts.push({ branch: b.body.id, id: u.body.id });
  }
  const selection = await call('/auth/login', { username, password }, '');
  a.equal(selection.status, 200);
  a.equal(selection.body.branch_required, true);
  a.equal(selection.body.access_token, undefined);
  a.deepEqual(
    selection.body.branches.map((b: any) => b.id).sort(),
    accounts.map((a) => a.branch).sort(),
  );
  const loginA = await call(
    '/auth/login',
    { username, password, branch_id: accounts[0].branch },
    '',
  );
  const loginB = await call(
    '/auth/login',
    { username, password, branch_id: accounts[1].branch },
    '',
  );
  a.equal(loginA.body.user.id, accounts[0].id);
  a.equal(loginB.body.user.id, accounts[1].id);
  a.equal(
    (await call(`/snapshot?branch_id=${accounts[1].branch}`, undefined, loginA.body.access_token))
      .status,
    403,
  );
  a.equal((await call('/auth/login', { username, password: 'incorrecta' }, '')).status, 401);
  a.equal(
    (
      await call('/users', {
        branch_id: accounts[0].branch,
        username,
        name: 'Duplicada',
        role: 'employee',
        password,
      })
    ).body.code,
    'USER_EXISTS',
  );
  const record = randomUUID();
  await sql.query(
    'INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in,clock_out) VALUES($1,$2,$3,CURRENT_DATE,now(),now())',
    [accounts[0].branch, record, accounts[0].id],
  );
  const adminName = `admin-${randomUUID().slice(0, 8)}`;
  await call('/users', {
    branch_id: accounts[0].branch,
    username: adminName,
    name: 'Administrador',
    role: 'admin',
    password,
  });
  const manager = await token(adminName);
  a.equal(
    (await call(`/users/${accounts[1].id}/delete`, { branch_id: accounts[0].branch }, manager))
      .status,
    403,
  );
  a.equal(
    (await call(`/users/${accounts[0].id}/delete`, { branch_id: accounts[0].branch }, manager))
      .status,
    200,
  );
  a.equal((await call('/auth/me', undefined, loginA.body.access_token)).status, 401);
  a.equal((await call('/auth/me', undefined, loginB.body.access_token)).status, 200);
  a.equal((await sql.query('SELECT id FROM clock_records WHERE id=$1', [record])).rowCount, 1);
  const deleted = (await sql.query('SELECT * FROM users WHERE id=$1', [accounts[0].id])).rows[0];
  a.ok(deleted.deleted_at);
  a.equal(deleted.active, false);
  const replacement = await call('/users', {
    branch_id: accounts[0].branch,
    username,
    name: 'Jenny nueva',
    role: 'employee',
    password,
  });
  a.equal(replacement.status, 201);
  a.notEqual(replacement.body.id, accounts[0].id);
  const recreated = await call(
    '/auth/login',
    { username, password, branch_id: accounts[0].branch },
    '',
  );
  a.equal(recreated.body.user.id, replacement.body.id);
});
test('eliminar sucursal exige dueño y contraseña, revoca acceso y conserva historial', async () => {
  const invalid = await call('/branches', {
    name: 'Inválida',
    register_count: 2,
    supplier_register: 3,
  });
  a.equal(invalid.status, 400);
  const created = await call('/branches', {
    name: `Historial ${randomUUID()}`,
    register_count: 3,
    supplier_register: 3,
  });
  a.equal(created.status, 201);
  const id = created.body.id,
    username = `archive-${randomUUID()}`;
  const account = await call('/users', {
    username,
    name: 'Historial',
    role: 'employee',
    branch_id: id,
    password: 'ShiftTrack-demo-2026!',
  });
  a.equal(account.status, 201);
  const employeeSession = await token(username);
  const recordId = randomUUID();
  await sql.query('DELETE FROM clock_records WHERE user_id=$1', [account.body.id]);
  await sql.query(
    'INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in) VALUES($1,$2,$3,CURRENT_DATE,now())',
    [id, recordId, account.body.id],
  );
  a.equal(
    (await call(`/branches/${id}/deactivate`, { password: 'ShiftTrack-demo-2026!' }, adminToken))
      .status,
    403,
  );
  a.equal((await call(`/branches/${id}/deactivate`, { password: 'wrong' })).status, 401);
  a.equal((await call('/auth/me', undefined, employeeSession)).status, 200);
  a.equal(
    (await call(`/branches/${id}/deactivate`, { password: 'ShiftTrack-demo-2026!' })).status,
    200,
  );
  a.equal((await sql.query('SELECT active FROM branches WHERE id=$1', [id])).rows[0].active, false);
  a.equal((await sql.query('SELECT id FROM clock_records WHERE id=$1', [recordId])).rowCount, 1);
  a.equal(
    (
      await sql.query('SELECT user_id FROM password_credentials WHERE user_id=$1', [
        account.body.id,
      ])
    ).rowCount,
    1,
  );
  a.equal((await call('/auth/me', undefined, employeeSession)).status, 401);
  a.equal(
    (await call('/auth/login', { username, password: 'ShiftTrack-demo-2026!' }, '')).status,
    401,
  );
  a.ok(!(await call('/branches')).body.some((b: any) => b.id === id));
  a.ok((await call('/branches?include_archived=true')).body.some((b: any) => b.id === id));
  const history = await call(`/snapshot?branch_id=${id}`);
  a.equal(history.status, 200);
  a.ok(history.body.clock.some((r: any) => r.id === recordId));
  a.equal(
    (
      await call('/treasury/opening', {
        branch_id: id,
        cash_cents: '0',
        bank_cents: '0',
        supplier_cents: '0',
      })
    ).body.code,
    'BRANCH_INACTIVE',
  );
});
test('equipo de otra sucursal deniega concesión offline sin invalidar la sesión online', async () => {
  const body = {
    device_id: device,
    password: 'ShiftTrack-demo-2026!',
    public_key: pair.publicKey.export({ format: 'jwk' }),
  };
  const response = await call('/devices/user-grants', body, employeeToken);
  a.equal(response.status, 403);
  a.equal(response.body.code, 'DEVICE_BRANCH_MISMATCH');
  a.equal((await call('/auth/me', undefined, employeeToken)).status, 200);
  a.equal((await call(`/snapshot?branch_id=${branch}`, undefined, employeeToken)).status, 403);
  const user = (await call('/auth/me', undefined, employeeToken)).body;
  a.equal(
    (await sql.query('SELECT id FROM grants WHERE user_id=$1 AND device_id=$2', [user.id, device]))
      .rowCount,
    0,
  );
  const admin = await call('/devices/user-grants', body, adminToken);
  a.equal(admin.status, 403);
  a.equal(admin.body.code, 'DEVICE_BRANCH_MISMATCH');
});
test('sesión propia y ámbito de sucursal; RLS sin contexto no filtra datos ajenos', async () => {
  a.equal((await call(`/snapshot?branch_id=${branch}`, undefined, employeeToken)).status, 403);
  a.equal((await call(`/snapshot?branch_id=${branch}`, undefined, adminToken)).status, 403);
  a.equal((await pool.query('SELECT * FROM treasury_entries')).rowCount, 0);
  a.equal(
    (
      await call(
        '/users',
        {
          branch_id: branch,
          role: 'admin',
          username: 'intruso',
          name: 'Intruso',
          password: 'No-permitido-123',
        },
        employeeToken,
      )
    ).status,
    403,
  );
  a.equal((await call('/branches', { name: 'Prohibida' }, adminToken)).status, 403);
});
test('sesiones opacas: hash en SQL, vencimiento, cierre individual y credenciales genéricas', async () => {
  const id = randomUUID(),
    username = `session-${id}`;
  const hash = (
    await sql.query(
      "SELECT hash FROM password_credentials WHERE user_id=(SELECT id FROM users WHERE username='ana')",
    )
  ).rows[0].hash;
  await sql.query(
    "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,'Sesiones','employee',$3)",
    [id, username, branch],
  );
  await sql.query('INSERT INTO password_credentials VALUES($1,$2)', [id, hash]);
  const login = await call('/auth/login', { username, password: 'ShiftTrack-demo-2026!' }, '');
  const first = login.body.access_token,
    second = await token(username);
  a.equal(login.status, 200);
  const row = (
    await sql.query('SELECT * FROM auth_sessions WHERE token_hash=$1', [
      createHash('sha256').update(first).digest('hex'),
    ])
  ).rows[0];
  a.equal(row.user_id, id);
  // Sessions close by themselves nine hours after signing in.
  a.ok(
    +row.expires_at - Date.now() > 8.9 * 3600_000 && +row.expires_at - Date.now() <= 9 * 3600_000,
  );
  a.notEqual(row.token_hash, first);
  a.equal((await call('/auth/me', undefined, first)).body.id, id);
  a.equal((await call('/auth/logout', {}, first)).status, 200);
  a.equal((await call('/auth/me', undefined, first)).status, 401);
  a.equal((await call('/auth/me', undefined, second)).status, 200);
  await sql.query(
    "UPDATE auth_sessions SET issued_at=now()-interval '9 hours',expires_at=now()-interval '1 hour' WHERE token_hash=$1",
    [createHash('sha256').update(second).digest('hex')],
  );
  a.equal((await call('/auth/me', undefined, second)).status, 401);
  a.equal((await call('/auth/me', undefined, randomUUID())).status, 401);
  const wrong = await call('/auth/login', { username, password: 'incorrecta' }, '');
  const unknown = await call(
    '/auth/login',
    { username: `absent-${id}`, password: 'incorrecta' },
    '',
  );
  a.equal(wrong.status, 401);
  a.deepEqual(wrong.body, unknown.body);
});
test('cambiar contraseña revoca todas las sesiones y conserva concesiones para revisión', async () => {
  const id = randomUUID(),
    username = `password-${id}`;
  const hash = (
    await sql.query(
      "SELECT hash FROM password_credentials WHERE user_id=(SELECT id FROM users WHERE username='ana')",
    )
  ).rows[0].hash;
  const user = (
    await sql.query(
      "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,'Cambio contraseña','employee',$3) RETURNING *",
      [id, username, branch],
    )
  ).rows[0];
  await sql.query('INSERT INTO password_credentials VALUES($1,$2)', [id, hash]);
  const first = await token(username),
    second = await token(username);
  const localGrant = await issueGrant(user, device, pair.publicKey.export({ format: 'jwk' }));
  const pending = command(
    'shortage.create',
    { id: randomUUID(), description: 'Pendiente', amount_cents: '100' },
    user,
    localGrant,
  );
  a.equal(
    (
      await call(
        '/auth/change-password',
        { old_password: 'incorrecta', password: 'Nueva-contrasena-2026!' },
        first,
      )
    ).status,
    401,
  );
  a.equal((await call('/auth/me', undefined, second)).status, 200);
  a.equal(
    (
      await call(
        '/auth/change-password',
        { old_password: 'ShiftTrack-demo-2026!', password: 'Nueva-contrasena-2026!' },
        first,
      )
    ).status,
    200,
  );
  a.equal((await call('/auth/me', undefined, first)).status, 401);
  a.equal((await call('/auth/me', undefined, second)).status, 401);
  a.equal((await sql.query('SELECT 1 FROM auth_sessions WHERE user_id=$1', [id])).rowCount, 0);
  a.equal(
    (await call('/auth/login', { username, password: 'ShiftTrack-demo-2026!' }, '')).status,
    401,
  );
  const fresh = await call('/auth/login', { username, password: 'Nueva-contrasena-2026!' }, '');
  a.equal(fresh.status, 200);
  a.equal((await call('/auth/me', undefined, fresh.body.access_token)).status, 200);
  await a.rejects(validateCommand(pending, device), (e: any) => e.code === 'REQUIRES_ADMIN_REVIEW');
  a.equal(
    (await sql.query('SELECT 1 FROM grants WHERE id=$1', [localGrant.body.grant_id])).rowCount,
    1,
  );
  await sql.query('UPDATE users SET active=false,auth_version=auth_version+1 WHERE id=$1', [id]);
  a.equal((await call('/auth/me', undefined, fresh.body.access_token)).status, 401);
  await a.rejects(issueSession(user), (e: any) => e.code === 'UNAUTHENTICATED');
});
test('apertura incluye proveedores una sola vez y no permite reinicializar', async () => {
  a.equal(
    (
      await call('/treasury/opening', {
        branch_id: branch,
        cash_cents: '1000000',
        bank_cents: '500000',
        supplier_cents: '200000',
      })
    ).status,
    200,
  );
  a.equal(
    (
      await call('/treasury/opening', {
        branch_id: branch,
        cash_cents: '1000000',
        bank_cents: '500000',
        supplier_cents: '200000',
      })
    ).status,
    409,
  );
  const totals = await transaction(
    branch,
    async (db) =>
      (await db.query('SELECT sum(cash_cents) cash,sum(bank_cents) bank FROM treasury_entries'))
        .rows[0],
  );
  a.equal(totals.cash, '1000000');
  a.equal(totals.bank, '500000');
});
const supplier = randomUUID(),
  shift = randomUUID(),
  ticket = randomUUID();
test('pago concurrente reenviado 100 veces produce un solo efecto y adición es traslado interno', async () => {
  await apply(command('supplier.create', { id: supplier, company: 'Proveedor prueba' }));
  await apply(command('supplier.shift.open', { id: shift, previous_close_id: '' }));
  await apply(command('supplier.balance.add', { amount_cents: '50000' }));
  const c = command('supplier.ticket.create', {
    id: ticket,
    supplier_id: supplier,
    amount_cents: '30000',
  });
  const results = await Promise.all(Array.from({ length: 100 }, () => processCommand(c, device)));
  seq = c.device_seq;
  version = Number(results[0].version);
  a.ok(results.every((x) => x.operation_id === c.operation_id));
  const rows = await transaction(branch, async (db) => ({
    tickets: (await db.query('SELECT * FROM tickets')).rows,
    entries: (await db.query('SELECT * FROM treasury_entries')).rows,
  }));
  a.equal(rows.tickets.length, 1);
  a.equal(
    rows.entries.reduce((s, t) => s + BigInt(t.cash_cents), 0n),
    970000n,
  );
  a.equal(
    (await sql.query('SELECT balance_cents FROM branches WHERE id=$1', [branch])).rows[0]
      .balance_cents,
    '220000',
  );
  const changed = { ...c, payload: { ...c.payload, amount_cents: '999' } };
  const { signature: _, ...body } = changed;
  changed.signature = sign('sha256', Buffer.from(canonical(body)), {
    key: pair.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  await a.rejects(() => processCommand(changed, device), { code: 'VERSION_CONFLICT' });
});
test('cierre contado y relevo conservan dinero y autoría', async () => {
  await apply(command('supplier.shift.close', { counted_cents: '219000' }));
  const newGrant = await issueGrant(second, device, pair.publicKey.export({ format: 'jwk' }));
  await apply(
    command(
      'supplier.shift.open',
      { id: randomUUID(), previous_close_id: shift },
      second,
      newGrant,
    ),
  );
  const state = (
    await sql.query('SELECT * FROM supplier_shifts WHERE branch_id=$1 ORDER BY opened_at', [branch])
  ).rows;
  a.equal(state[0].difference_cents, '-1000');
  a.equal(state[1].opening_cents, '219000');
  a.equal(state[1].actor_user_id, second.id);
  await a.rejects(
    () => apply(command('supplier.ticket.void', { id: ticket, reason: 'Después del cierre' })),
    { code: 'FORBIDDEN' },
  );
  // Leave the stream closed for subsequent independent tests.
  await apply(command('supplier.shift.close', { counted_cents: '219000' }, second, newGrant));
});
test('ficha previa, corte único y contado de ventas alimentan general', async () => {
  const date = localTimeForTest();
  // Signing in during earlier tests may have left an automatic entry open; close it first.
  await sql.query(
    'UPDATE clock_records SET clock_out=now() WHERE user_id=$1 AND clock_out IS NULL',
    [employee.id],
  );
  // One second earlier: the database clock has microseconds and the command only milliseconds, so
  // an entry "now" could land after the cut and the cut would attach to the previous entry.
  await sql.query(
    "INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in) VALUES($1,$2,$3,$4,now()-interval '1 second')",
    [branch, randomUUID(), employee.id, date],
  );
  const c = command('cut.create', {
    id: randomUUID(),
    sales_cents: '100000',
    card_cents: '20000',
    declared_cents: '79000',
    register_number: '1',
    note: 'Me faltaron $25 de efectivo porque se los presté a Memo',
  });
  await apply(c);
  await apply(c);
  a.equal(
    (await sql.query('SELECT note FROM cuts WHERE id=$1', [c.payload.id])).rows[0].note,
    'Me faltaron $25 de efectivo porque se los presté a Memo',
  );
  await a.rejects(
    () => apply(command('cut.create', { ...c.payload, id: randomUUID() })),
    (e: any) => e.code === '23505',
  );
  const total = await transaction(
    branch,
    async (db) =>
      (await db.query('SELECT sum(cash_cents) cash,sum(bank_cents) bank FROM treasury_entries'))
        .rows[0],
  );
  a.equal(total.cash, '1049000');
  a.equal(total.bank, '520000');
});
test('el corte conserva el turno de entrada al cerrar tarde o al día siguiente', async () => {
  for (const [entry, label, date] of [
    ['2026-09-30T12:00:00Z', 'Mañana', '2026-09-30'],
    ['2026-09-30T22:00:00Z', 'Tarde', '2026-09-30'],
    ['2026-10-01T10:30:00Z', 'Tarde', '2026-09-30'],
  ]) {
    const clock = randomUUID(),
      id = randomUUID();
    await sql.query(
      'INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in,clock_out) VALUES($1,$2,$3,$4,$5,now())',
      [branch, clock, employee.id, date, entry],
    );
    await apply(
      command('cut.create', {
        id,
        clock_record_id: clock,
        // Another register, so these $0 cuts never mix with the sales averages checked later.
        register_number: '2',
        sales_cents: '0',
        card_cents: '0',
        declared_cents: '0',
      }),
    );
    const saved = (
      await sql.query('SELECT label,business_date,clock_record_id FROM cuts WHERE id=$1', [id])
    ).rows[0];
    a.equal(saved.label, label);
    a.equal(saved.business_date.toISOString().slice(0, 10), date);
    a.equal(saved.clock_record_id, clock);
  }
});
function localTimeForTest() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chihuahua',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
test('equipo erróneo, firma alterada y concesión vencida bloquean capturas', async () => {
  const c = command('shortage.create', { id: randomUUID(), product: 'Agua' });
  await a.rejects(() => processCommand(c, randomUUID()), { code: 'FORBIDDEN' });
  await a.rejects(
    () => processCommand({ ...c, payload: { ...c.payload, product: 'Alterado' } }, device),
    { code: 'FORBIDDEN' },
  );
  const past = await issueGrant(employee, device, pair.publicKey.export({ format: 'jwk' }));
  await sql.query(
    "UPDATE grants SET issued_at=now()-interval '9 hours',expires_at=now()-interval '1 hour' WHERE id=$1",
    [past.body.grant_id],
  );
  await a.rejects(
    () =>
      apply(command('shortage.create', { id: randomUUID(), product: 'Vencida' }, employee, past)),
    { code: 'REQUIRES_ADMIN_REVIEW' },
  );
  // Expiration at reception does not erase an earlier capture inside its valid window.
  const captured = new Date(Date.now() - 2 * 3600_000).toISOString();
  await apply(
    command(
      'shortage.create',
      { id: randomUUID(), product: 'Captura anterior válida' },
      employee,
      past,
      captured,
    ),
  );
});
async function transport() {
  const challenge = (await call('/devices/challenge', { device_id: device }, '')).body;
  const signature = sign('sha256', Buffer.from(canonical(challenge)), {
    key: pair.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  return (await call('/devices/session', { id: challenge.id, signature }, '')).body.token;
}
async function deviceCall(path: string, body: unknown, token: string) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Device ${token}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
test('correcciones esperan equipo pausado; original y contado permanecen intactos', async () => {
  const pause = (await call('/supplier-corrections/prepare', { branch_id: branch })).body;
  const data = {
    branch_id: branch,
    ticket_id: ticket,
    type: 'documentary',
    amount_cents: '1000',
    reason: 'Rectificación documental de prueba',
    pause_token: pause.pause_token,
  };
  a.equal((await call('/supplier-corrections', data)).status, 409);
  const state = (await sql.query('SELECT * FROM branches WHERE id=$1', [branch])).rows[0];
  const token = await transport();
  a.equal(
    (
      await deviceCall(
        '/devices/pause-ack',
        { pause_token: pause.pause_token, version: state.version, device_seq: state.device_seq },
        token,
      )
    ).status,
    200,
  );
  await a.rejects(() => apply(command('supplier.balance.add', { amount_cents: '100' })), {
    code: 'BOX_PAUSED',
  });
  a.equal((await call('/supplier-corrections', data)).status, 200);
  version++;
  a.equal(
    (await sql.query('SELECT balance_cents FROM branches WHERE id=$1', [branch])).rows[0]
      .balance_cents,
    '219000',
  );
  const next = (await call('/supplier-corrections/prepare', { branch_id: branch })).body;
  a.equal(
    (
      await deviceCall(
        '/devices/pause-ack',
        { pause_token: next.pause_token, version: String(version), device_seq: String(seq) },
        token,
      )
    ).status,
    200,
  );
  a.equal(
    (
      await call('/supplier-corrections', {
        ...data,
        pause_token: next.pause_token,
        type: 'refund',
        amount_cents: '2000',
        reason: 'Devolución física de prueba',
      })
    ).status,
    200,
  );
  version++;
  a.equal(
    (await sql.query('SELECT balance_cents FROM branches WHERE id=$1', [branch])).rows[0]
      .balance_cents,
    '221000',
  );
  a.equal(
    (await sql.query('SELECT amount_cents FROM tickets WHERE id=$1', [ticket])).rows[0]
      .amount_cents,
    '30000',
  );
  a.equal(
    (await sql.query('SELECT counted_cents FROM supplier_shifts WHERE id=$1', [shift])).rows[0]
      .counted_cents,
    '219000',
  );
});
test('turno del día anterior exige conteo antes de permitir pagos', async () => {
  const yesterday = localTime(new Date(Date.now() - 86400000), 'America/Chihuahua').date,
    id = randomUUID();
  await sql.query(
    "INSERT INTO supplier_shifts(branch_id,id,actor_user_id,business_date,opened_at,opening_cents) VALUES($1,$2,$3,$4,now()-interval '1 day',221000)",
    [branch, id, employee.id, yesterday],
  );
  await sql.query('UPDATE branches SET active_shift=$2 WHERE id=$1', [branch, id]);
  await a.rejects(() => apply(command('supplier.balance.add', { amount_cents: '100' })), {
    code: 'PREVIOUS_SHIFT_UNCLOSED',
  });
  await apply(command('supplier.shift.reconcile', { counted_cents: '220000' }));
  a.equal(
    (await sql.query('SELECT difference_cents FROM supplier_shifts WHERE id=$1', [id])).rows[0]
      .difference_cents,
    '-1000',
  );
});
test('las tareas de caja y turno se asignan solas, fotografías privadas y Excel real', async () => {
  // Tasks belong to the work day, which runs until 05:00 the next morning.
  const date = shiftBusinessDate(new Date(), 'America/Chihuahua');
  const { assignSetupTasks } = await import('../apps/api/src/task-setup.js');
  const zone = { id: branch, timezone: 'America/Chihuahua' };
  // 16:00 in Chihuahua (UTC-6) on the current work day, whenever the suite runs.
  const afternoon = new Date(`${date}T22:00:00Z`);
  const today = new Date(`${date}T12:00:00Z`).getUTCDay();
  const list = { branch_id: branch, shift: 'afternoon', half: false, register_number: 1 };
  a.equal((await call('/tasks/setup', { ...list, title: 'Aseo diario' })).status, 201);
  // A task of another weekday, another shift length and another register never reach this person.
  a.equal(
    (await call('/tasks/setup', { ...list, title: 'Otro día', weekdays: [(today + 1) % 7] }))
      .status,
    201,
  );
  a.equal((await call('/tasks/setup', { ...list, half: true, title: 'Medio turno' })).status, 201);
  a.equal(
    (await call('/tasks/setup', { ...list, register_number: 2, title: 'Caja dos' })).status,
    201,
  );
  a.equal(
    (await call('/tasks/setup', { ...list, title: 'Sin permiso' }, employeeToken)).status,
    403,
  );
  a.equal((await call('/tasks/setup', { ...list, register_number: 99, title: 'X' })).status, 400);
  const assigned = async () =>
    (
      await sql.query(
        'SELECT title,register_number,half FROM tasks WHERE branch_id=$1 AND user_id=$2 AND setup_item_id IS NOT NULL ORDER BY title',
        [branch, employee.id],
      )
    ).rows;
  // The schedule decides the shift: full afternoon first, a half shift later.
  const turn = randomUUID();
  const schedule = (start: string, end: string) =>
    sql.query(
      `INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(branch_id,id) DO UPDATE SET start_time=EXCLUDED.start_time,end_time=EXCLUDED.end_time`,
      [branch, turn, employee.id, date, start, end],
    );
  await schedule('15:00', '21:30');
  await transaction(branch, async (db) => {
    await assignSetupTasks(db, zone, employee.id, 1, afternoon);
    await assignSetupTasks(db, zone, employee.id, 1, afternoon);
  });
  a.deepEqual(await assigned(), [{ title: 'Aseo diario', register_number: 1, half: false }]);
  // Picking another register replaces the pending tasks of that shift with the new register's.
  await transaction(branch, (db) => assignSetupTasks(db, zone, employee.id, 2, afternoon));
  a.deepEqual(await assigned(), [{ title: 'Caja dos', register_number: 2, half: false }]);
  // A half-shift schedule decides the list; the copy brings the full list along.
  await schedule('18:30', '21:30');
  await transaction(branch, (db) =>
    assignSetupTasks(db, zone, employee.id, 1, new Date(`${date}T23:00:00Z`)),
  );
  a.deepEqual(await assigned(), [{ title: 'Medio turno', register_number: 1, half: true }]);
  // Copying a day brings only that day's tasks; a task already there just gains the new day.
  const copy = async (weekday: number) =>
    (
      await call('/tasks/setup/copy', {
        branch_id: branch,
        from: { shift: 'afternoon', half: false, register_number: 1, weekday: today },
        to: { shift: 'afternoon', half: true, register_number: 1, weekday },
      })
    ).body.count;
  a.equal(await copy((today + 1) % 7), 1);
  a.equal(await copy((today + 1) % 7), 0);
  a.equal(await copy(today), 1);
  a.deepEqual(
    (
      await sql.query(
        "SELECT weekdays FROM task_setup_items WHERE branch_id=$1 AND half AND title='Aseo diario'",
        [branch],
      )
    ).rows.map((r) => r.weekdays),
    [[today, (today + 1) % 7].sort()],
  );
  // Adding a task that the list already has on another day does not duplicate it either.
  a.equal(
    (await call('/tasks/setup', { ...list, title: 'otro DÍA', weekdays: [(today + 2) % 7] }))
      .status,
    201,
  );
  await schedule('15:00', '21:30');
  await transaction(branch, (db) => assignSetupTasks(db, zone, employee.id, 1, afternoon));
  a.deepEqual(await assigned(), [{ title: 'Aseo diario', register_number: 1, half: false }]);
  // Renaming follows today's pending task; removing it from the list takes the pending task away.
  const snapshot = (await call(`/snapshot?branch_id=${branch}`)).body;
  const item = snapshot.task_setup.find((i: any) => i.title === 'Aseo diario' && !i.half);
  a.equal(snapshot.task_setup.length, 5);
  a.equal(
    (
      await call(`/tasks/setup/${item.id}`, {
        branch_id: branch,
        title: 'Aseo general',
        weekdays: [0, 1, 2, 3, 4, 5, 6],
      })
    ).status,
    200,
  );
  a.equal((await assigned())[0].title, 'Aseo general');
  const removable = snapshot.task_setup.find((i: any) => i.title === 'Caja dos');
  await transaction(branch, (db) => assignSetupTasks(db, zone, employee.id, 2, afternoon));
  a.equal((await call(`/tasks/setup/${removable.id}/delete`, { branch_id: branch })).status, 200);
  a.deepEqual(await assigned(), []);
  await transaction(branch, (db) => assignSetupTasks(db, zone, employee.id, 1, afternoon));
  // An extraordinary task can be removed while pending; a task of a list cannot.
  const extra = await call('/tasks', {
    branch_id: branch,
    user_id: employee.id,
    title: 'Extra',
    due_date: date,
  });
  a.equal(extra.status, 201);
  a.equal(
    (
      await call('/tasks', {
        branch_id: branch,
        user_id: employee.id,
        title: 'Ayer',
        due_date: '2020-01-01',
      })
    ).status,
    400,
  );
  a.equal((await call(`/tasks/${extra.body.id}/delete`, { branch_id: branch })).status, 200);
  await sql.query('DELETE FROM schedules WHERE id=$1', [turn]);
  const tasks = (await sql.query('SELECT * FROM tasks WHERE branch_id=$1', [branch])).rows;
  a.equal(tasks.length, 1);
  const photo = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#059669' } })
    .png()
    .toBuffer();
  const c = command('task.complete', {
    id: tasks[0].id,
    note: 'Con fotografía',
    media_id: randomUUID(),
    media_hash: createHash('sha256').update(photo).digest('hex'),
  });
  await a.rejects(() => apply(c), { code: 'DEPENDENCY_PENDING' });
  const deviceToken = await transport();
  a.equal(
    (
      await deviceCall(
        '/media/upload',
        { command: c, base64: photo.toString('base64') },
        deviceToken,
      )
    ).status,
    200,
  );
  await apply(c);
  const evidence = await fetch(
    `${base}/api/v1/media/${c.payload.media_id}/content?branch_id=${branch}`,
    { headers: { Authorization: `Bearer ${ownerToken}` } },
  );
  a.equal(evidence.status, 200);
  a.equal(evidence.headers.get('content-type'), 'image/png');
  a.deepEqual(Buffer.from(await evidence.arrayBuffer()), photo);
  a.equal(
    (
      await fetch(`${base}/api/v1/media/${c.payload.media_id}/content?branch_id=${other}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      })
    ).status,
    404,
  );
  a.equal(
    (
      await fetch(`${base}/api/v1/media/${c.payload.media_id}/content?branch_id=${branch}`, {
        headers: { Authorization: `Bearer ${employeeToken}` },
      })
    ).status,
    403,
  );
  // Evidence expires after thirty days: the file is removed and the API answers 410.
  const { purgeExpiredMedia } = await import('../apps/api/src/media.js');
  a.equal(await purgeExpiredMedia(), 0);
  await sql.query("UPDATE media_objects SET created_at=now()-interval '31 days' WHERE id=$1", [
    c.payload.media_id,
  ]);
  a.equal(await purgeExpiredMedia(), 1);
  a.equal(
    (
      await fetch(`${base}/api/v1/media/${c.payload.media_id}/content?branch_id=${branch}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      })
    ).status,
    410,
  );
  a.equal(await purgeExpiredMedia(), 0);
  const shift = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const period = `from=${shift(-180)}&to=${shift(180)}`;
  const summary = (await call(`/reports?branch_id=${branch}&${period}`)).body;
  a.equal(summary.expenses.by_supplier.length, 1);
  a.equal(summary.expenses.totals.net_cents, '27000');
  a.equal(summary.operations.tasks.length, 1);
  // Sales cuts and general cash travel with the same report; their totals match their rows.
  a.equal(summary.sales.totals.cuts, summary.sales.cuts.length);
  a.equal(
    summary.sales.totals.sales_cents,
    summary.sales.cuts.reduce((s: bigint, c: any) => s + BigInt(c.sales_cents), 0n).toString(),
  );
  a.ok(summary.sales.cuts.length > 0);
  a.equal(summary.treasury.totals.entries, summary.treasury.entries.length);
  a.ok(summary.treasury.entries.length > 0);
  a.equal(
    (await call(`/reports?branch_id=${branch}&${period}`, undefined, employeeToken)).status,
    403,
  );
  a.equal((await call(`/reports?branch_id=${branch}&from=2026-02-01&to=2026-01-01`)).status, 400);
  const report = await fetch(`${base}/api/v1/reports/export?branch_id=${branch}&${period}`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  a.equal(report.status, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(await report.arrayBuffer()) as any);
  // Title, blank line and headings come before the data.
  a.equal(book.getWorksheet('Tickets')!.rowCount, 4);
  a.equal(book.getWorksheet('Tareas')!.rowCount, 4);
  a.equal(book.getWorksheet('Cortes de ventas')!.rowCount, 3 + summary.sales.cuts.length);
  a.equal(book.getWorksheet('Caja general')!.rowCount, 3 + summary.treasury.entries.length);
  const analytics = (await call(`/analytics?branch_id=${branch}`)).body;
  a.equal(analytics.spending.find((s: any) => s.id === supplier).net_cents, '27000');
  // The baseline of this cut: employee, register 1, weekday of today's work day. Other tests add
  // cuts on other weekdays, so the first row depends on which day the suite runs.
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  a.equal(
    analytics.baselines.find(
      (r: any) => r.user_id === employee.id && r.register_number === 1 && r.weekday === weekday,
    )?.average_cents,
    '100000',
  );
  a.equal((await call(`/analytics?branch_id=${branch}`, undefined, employeeToken)).status, 403);
});
test('quien llega después de que terminó su turno de mañana recibe las tareas de la tarde', async () => {
  // Saturday 14 Nov 2026 in Chihuahua (UTC-6): scheduled 07:30–15:00, but entered at 15:30.
  const { assignSetupTasks } = await import('../apps/api/src/task-setup.js');
  const zone = { id: branch, timezone: 'America/Chihuahua' };
  const day = '2026-11-14',
    at = (time: string) => new Date(`${day}T${time}:00-06:00`);
  const person = (
    await sql.query(
      "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,'Orlando prueba','employee',$3) RETURNING id",
      [randomUUID(), `orlando-${randomUUID()}`, branch],
    )
  ).rows[0].id;
  for (const [shift, titles] of [
    [
      'morning',
      ['Rellenar puerta 1', 'Rellenar croquetas', 'Rellenar puerta 2', 'Trapear', 'Bajar mandado'],
    ],
    ['afternoon', ['Rellenar puerta 1', 'Rellenar croquetas']],
  ] as const)
    for (const title of titles)
      await sql.query(
        'INSERT INTO task_setup_items(branch_id,id,shift,half,register_number,title,weekdays) VALUES($1,$2,$3,false,3,$4,$5)',
        [branch, randomUUID(), shift, title, [6]],
      );
  await sql.query(
    "INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time) VALUES($1,$2,$3,$4,'07:30','15:00')",
    [branch, randomUUID(), person, day],
  );
  const entry = randomUUID();
  await sql.query(
    'INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in) VALUES($1,$2,$3,$4,$5)',
    [branch, entry, person, day, at('15:30')],
  );
  const given = async () =>
    (
      await sql.query(
        'SELECT shift,count(*)::int AS n FROM tasks WHERE user_id=$1 AND due_date=$2 GROUP BY shift ORDER BY shift',
        [person, day],
      )
    ).rows;
  // A wrong assignment made before the fix: the five morning tasks.
  await sql.query(
    `INSERT INTO tasks(branch_id,id,user_id,title,due_date,setup_item_id,shift,half,register_number)
     SELECT branch_id,gen_random_uuid(),$2,title,$3,id,shift,half,register_number FROM task_setup_items
     WHERE branch_id=$1 AND register_number=3 AND shift='morning' AND weekdays='{6}'`,
    [branch, person, day],
  );
  await transaction(branch, (db) => assignSetupTasks(db, zone, person, 3, at('15:30')));
  // The morning tasks he could not do are taken away; he gets the two of the afternoon.
  a.deepEqual(await given(), [{ shift: 'afternoon', n: 2 }]);
  await transaction(branch, (db) => assignSetupTasks(db, zone, person, 3, at('18:29')));
  a.deepEqual(await given(), [{ shift: 'afternoon', n: 2 }]);

  // Someone who entered during the morning and stays past 15:00 is doing overtime of the morning,
  // and a double shift that worked the morning keeps its morning tasks.
  await sql.query('DELETE FROM tasks WHERE user_id=$1', [person]);
  await sql.query('UPDATE clock_records SET clock_in=$2 WHERE id=$1', [entry, at('07:25')]);
  await transaction(branch, (db) => assignSetupTasks(db, zone, person, 3, at('09:00')));
  await transaction(branch, (db) => assignSetupTasks(db, zone, person, 3, at('15:20')));
  a.deepEqual(await given(), [{ shift: 'morning', n: 5 }]);
  await sql.query(
    "INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time) VALUES($1,$2,$3,$4,'15:00','21:30')",
    [branch, randomUUID(), person, day],
  );
  await transaction(branch, (db) => assignSetupTasks(db, zone, person, 3, at('15:20')));
  a.deepEqual(await given(), [
    { shift: 'afternoon', n: 2 },
    { shift: 'morning', n: 5 },
  ]);
  await sql.query('DELETE FROM tasks WHERE user_id=$1', [person]);
  await sql.query('DELETE FROM task_setup_items WHERE branch_id=$1 AND register_number=3', [
    branch,
  ]);
  await sql.query('UPDATE clock_records SET clock_out=clock_in WHERE id=$1', [entry]);
});
test('una tarea solo se completa en su día de trabajo; después queda como no realizada', async () => {
  const today = shiftBusinessDate(new Date(), 'America/Chihuahua');
  const shift = (days: number) =>
    new Date(Date.parse(`${today}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const task = async (due: string) => {
    const id = randomUUID();
    await sql.query(
      "INSERT INTO tasks(branch_id,id,user_id,title,due_date) VALUES($1,$2,$3,'Acomodar refrescos',$4)",
      [branch, id, employee.id, due],
    );
    return id;
  };
  const current = await task(today);
  await apply(command('task.complete', { id: current, note: '' }));
  a.ok(
    (await sql.query('SELECT completed_at FROM tasks WHERE id=$1', [current])).rows[0].completed_at,
  );
  // Yesterday's work day is over and tomorrow's has not started: neither can be done now.
  for (const due of [shift(-1), shift(1)]) {
    const id = await task(due);
    await a.rejects(() => apply(command('task.complete', { id, note: '' })), {
      code: 'TASK_EXPIRED',
    });
    a.equal(
      (await sql.query('SELECT completed_at FROM tasks WHERE id=$1', [id])).rows[0].completed_at,
      null,
    );
  }
  const report = (await call(`/reports?branch_id=${branch}&from=${shift(-1)}&to=${shift(1)}`)).body
    .operations;
  a.ok(report.tasks.filter((t: any) => t.missed).every((t: any) => t.date < today));
  a.ok(report.tasks.some((t: any) => t.missed && t.date === shift(-1)));
  a.equal(report.tasks.find((t: any) => t.date === shift(1)).missed, false);
  // Leave no undone tasks behind for the alert test that follows.
  await sql.query("DELETE FROM tasks WHERE branch_id=$1 AND title='Acomodar refrescos'", [branch]);
});
test('gasto y retiro bancario online tienen efecto único al repetir el identificador', async () => {
  const before = (
    await sql.query(
      'SELECT sum(cash_cents)::text cash,sum(bank_cents)::text bank FROM treasury_entries WHERE branch_id=$1',
      [branch],
    )
  ).rows[0];
  const id = randomUUID(),
    withdrawal = {
      branch_id: branch,
      operation_id: id,
      kind: 'bank_withdrawal',
      amount_cents: '50000',
      note: 'Retiro a efectivo',
    };
  const replies = await Promise.all(
    Array.from({ length: 10 }, () => call('/treasury/movements', withdrawal)),
  );
  a.ok(replies.every((x) => x.status === 201));
  const expense = {
    ...withdrawal,
    operation_id: randomUUID(),
    kind: 'expense',
    amount_cents: '10000',
    note: 'Gasto independiente',
  };
  a.equal((await call('/treasury/movements', expense)).status, 201);
  a.equal((await call('/treasury/movements', expense)).status, 201);
  a.equal(
    (await call('/treasury/movements', { ...withdrawal, amount_cents: '60000' })).status,
    409,
  );
  const after = (
    await sql.query(
      'SELECT sum(cash_cents)::text cash,sum(bank_cents)::text bank FROM treasury_entries WHERE branch_id=$1',
      [branch],
    )
  ).rows[0];
  a.equal(BigInt(after.cash) - BigInt(before.cash), 40000n);
  a.equal(BigInt(after.bank) - BigInt(before.bank), -50000n);
});
test('administrador no crea otro administrador y último dueño queda protegido', async () => {
  const branchAdmin = (await call('/auth/me', undefined, adminToken)).body;
  a.equal(
    (
      await call(
        '/users',
        {
          branch_id: branchAdmin.branch_id,
          role: 'admin',
          username: `bad-${randomUUID()}`,
          name: 'No permitido',
          password: 'No-permitido-123',
        },
        adminToken,
      )
    ).status,
    403,
  );
  const owner = (await call('/auth/me')).body;
  a.equal((await call(`/users/${owner.id}/deactivate`, { branch_id: branch })).status, 409);
});
test('desactivar a quien tiene el turno de proveedores abierto se rechaza hasta cerrarlo', async () => {
  const own = randomUUID();
  await sql.query('INSERT INTO branches(id,name) VALUES($1,$2)', [own, `Desactivar ${own}`]);
  for (const role of ['employee', 'admin']) {
    const person = (
      await sql.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `baja-${randomUUID()}`, `Baja ${role}`, role, own],
      )
    ).rows[0];
    const shift = randomUUID();
    await sql.query(
      'INSERT INTO supplier_shifts(branch_id,id,actor_user_id,business_date,opened_at,opening_cents) VALUES($1,$2,$3,current_date,now(),1000)',
      [own, shift, person.id],
    );
    const refused = await call(`/users/${person.id}/deactivate`, { branch_id: own });
    a.equal(refused.status, 409);
    a.equal(refused.body.code, 'OPEN_SHIFT');
    a.equal(
      (await sql.query('SELECT active FROM users WHERE id=$1', [person.id])).rows[0].active,
      true,
    );
    await sql.query('UPDATE supplier_shifts SET closed_at=now() WHERE id=$1', [shift]);
    a.equal((await call(`/users/${person.id}/deactivate`, { branch_id: own })).status, 200);
    a.equal(
      (await sql.query('SELECT active FROM users WHERE id=$1', [person.id])).rows[0].active,
      false,
    );
  }
});
test('otro equipo permite tareas y cortes, pero nunca proveedores en paralelo', async () => {
  const support = randomUUID();
  const body = {
    id: support,
    branch_id: branch,
    name: 'Equipo secundario',
    public_key: pair.publicKey.export({ format: 'jwk' }),
    supplier_register: 2,
  };
  a.equal((await call('/devices/register', body)).status, 409);
  a.equal((await call('/devices/register', { ...body, supplier_enabled: false })).status, 201);
  a.equal(
    (await sql.query('SELECT device_id FROM branches WHERE id=$1', [branch])).rows[0].device_id,
    device,
  );
  const localGrant = await issueGrant(employee, support, pair.publicKey.export({ format: 'jwk' }));
  a.ok(localGrant.body.allowed_commands.includes('cut.create'));
  a.ok(!localGrant.body.allowed_commands.some((x) => x.startsWith('supplier.')));
  function inSupport(c: Command) {
    const { signature: _, ...unsigned } = c;
    const changed = { ...unsigned, device_id: support };
    return {
      ...changed,
      signature: sign('sha256', Buffer.from(canonical(changed)), {
        key: pair.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64'),
    };
  }
  await processCommand(
    inSupport(
      command(
        'shortage.create',
        { id: randomUUID(), product: 'Equipo secundario' },
        employee,
        localGrant,
      ),
    ),
    support,
  );
  await a.rejects(
    () =>
      processCommand(
        inSupport(
          command(
            'supplier.create',
            { id: randomUUID(), company: 'No autorizado' },
            employee,
            localGrant,
          ),
        ),
        support,
      ),
    { code: 'FORBIDDEN' },
  );
});
test('alertas de la tienda: tarde, falta, salida anticipada, sin corte, tarea, corte y proveedores', async () => {
  const { evaluateAlerts, cutDifferenceAlert, supplierDifferenceAlert } =
    await import('../apps/api/src/alerts.js');
  const zone = 'America/Mazatlan';
  // Wednesday 2026-09-02 at 16:00 local time (UTC-7): the day shifts are over. A date well in the past keeps
  // this test apart from records other tests create around the real current date.
  const now = new Date('2026-09-02T23:00:00Z');
  const day = '2026-09-02';
  const late = employee,
    absent = second;
  const present = (
    await sql.query(
      "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,'Puntual','employee',$3) RETURNING *",
      [randomUUID(), `puntual-${randomUUID()}`, branch],
    )
  ).rows[0];
  for (const person of [late, absent, present])
    await sql.query(
      'INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time) VALUES($1,$2,$3,$4,$5,$6)',
      [branch, randomUUID(), person.id, day, '07:30', '15:00'],
    );
  const clock = (user: any, entry: string, exit: string) =>
    sql.query(
      'INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in,clock_out) VALUES($1,$2,$3,$4,$5,$6)',
      [branch, randomUUID(), user.id, day, entry, exit],
    );
  // 08:10 local is 40 minutes late; leaving at 14:00 is an hour early; no cut was made.
  await clock(late, '2026-09-02T15:10:00Z', '2026-09-02T21:00:00Z');
  // 07:45 is within the 20 minute tolerance; leaving at 14:55 is within the exit tolerance.
  await clock(present, '2026-09-02T14:45:00Z', '2026-09-02T21:55:00Z');
  await sql.query(
    "INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,declared_cents,expected_cents,difference_cents,occurred_at) VALUES($1,$2,$3,1,$4,'Mañana',1000,0,1000,1000,0,$5)",
    [branch, randomUUID(), present.id, day, '2026-09-02T21:50:00Z'],
  );
  await sql.query(
    "INSERT INTO tasks(branch_id,id,user_id,title,due_date) VALUES($1,$2,$3,'Limpiar vitrinas','2026-09-01')",
    [branch, randomUUID(), present.id],
  );
  const kinds = async () =>
    (
      await sql.query(
        'SELECT kind,user_id,message FROM alert_log WHERE branch_id=$1 ORDER BY kind,user_id',
        [branch],
      )
    ).rows;
  const raised = await transaction(branch, (db) =>
    evaluateAlerts(db, { id: branch, timezone: zone }, now),
  );
  const rows = await kinds();
  a.equal(raised, 5);
  a.deepEqual(rows.map((r) => r.kind).sort(), [
    'absent',
    'early_exit',
    'late',
    'missing_cut',
    'task_incomplete',
  ]);
  a.ok(rows.find((r) => r.kind === 'late' && r.user_id === late.id)!.message.includes('40 min'));
  a.equal(rows.find((r) => r.kind === 'absent')!.user_id, absent.id);
  a.equal(rows.find((r) => r.kind === 'task_incomplete')!.user_id, present.id);
  // Evaluating again never repeats an alert.
  a.equal(
    await transaction(branch, (db) => evaluateAlerts(db, { id: branch, timezone: zone }, now)),
    0,
  );
  // Cuts and the supplier cash box only alert above their limits.
  await transaction(branch, async (db) => {
    const cut = (difference: string) => ({
      id: randomUUID(),
      userId: present.id,
      date: day,
      label: 'Mañana',
      difference,
      at: now.toISOString(),
    });
    await cutDifferenceAlert(db, branch, cut('-2500'));
    await cutDifferenceAlert(db, branch, cut('2500'));
    await cutDifferenceAlert(db, branch, cut('-2501'));
    await cutDifferenceAlert(db, branch, cut('3000'));
    const shift = (counted: bigint) => ({
      id: randomUUID(),
      userId: present.id,
      date: day,
      expected: 50000n,
      counted,
      at: now.toISOString(),
    });
    await supplierDifferenceAlert(db, branch, shift(60000n));
    await supplierDifferenceAlert(db, branch, shift(60001n));
    await supplierDifferenceAlert(db, branch, shift(39999n));
  });
  const all = await kinds();
  a.equal(all.filter((r) => r.kind === 'cut_difference').length, 2);
  a.equal(all.filter((r) => r.kind === 'supplier_difference').length, 2);
  a.ok(all.find((r) => r.kind === 'cut_difference' && r.message.includes('faltante de $25.01')));
});
test('alertas: el dueño no genera falta y los administradores no generan "sin corte"', async () => {
  const { evaluateAlerts } = await import('../apps/api/src/alerts.js');
  const zone = 'America/Mazatlan';
  const now = new Date('2026-09-09T23:00:00Z');
  const day = '2026-09-09';
  const insertUser = async (role: string, branchId: string | null) =>
    (
      await sql.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `alerta-${randomUUID()}`, `Persona ${role}`, role, branchId],
      )
    ).rows[0];
  const owner = await insertUser('superadmin', null),
    manager = await insertUser('admin', branch),
    worker = await insertUser('employee', branch);
  for (const person of [owner, manager, worker])
    await sql.query(
      'INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time) VALUES($1,$2,$3,$4,$5,$6)',
      [branch, randomUUID(), person.id, day, '07:30', '15:00'],
    );
  // Both work a full morning on time and make no cut; only the employee is expected to.
  for (const person of [manager, worker])
    await sql.query(
      'INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in,clock_out) VALUES($1,$2,$3,$4,$5,$6)',
      [branch, randomUUID(), person.id, day, '2026-09-09T14:30:00Z', '2026-09-09T22:00:00Z'],
    );
  await transaction(branch, (db) => evaluateAlerts(db, { id: branch, timezone: zone }, now));
  const rows = (
    await sql.query(
      'SELECT kind,user_id FROM alert_log WHERE branch_id=$1 AND user_id=ANY($2::uuid[])',
      [branch, [owner.id, manager.id, worker.id]],
    )
  ).rows;
  a.deepEqual(rows, [{ kind: 'missing_cut', user_id: worker.id }]);
});
test('reenviar una captura ya confirmada devuelve su resultado aunque la cuenta haya cambiado', async () => {
  const person = (
    await sql.query(
      "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,'Reenvío','employee',$3) RETURNING *",
      [randomUUID(), `reenvio-${randomUUID()}`, branch],
    )
  ).rows[0];
  const issued = await issueGrant(person, device, pair.publicKey.export({ format: 'jwk' }));
  const first = command(
    'shortage.create',
    { id: randomUUID(), product: 'Reenvío' },
    person,
    issued,
  );
  const confirmed = await processCommand(first, device);
  a.equal(confirmed.status, 'confirmed');
  // The account changes (for example a new password) before the lost reply is retried.
  await sql.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1', [person.id]);
  a.deepEqual(await processCommand(first, device), confirmed);
  // The stored result is only handed back to the device that sent the capture.
  await a.rejects(() => processCommand(first, randomUUID()), { code: 'FORBIDDEN' });
  // A new capture from the changed account still goes to review.
  await a.rejects(
    () =>
      processCommand(
        command('shortage.create', { id: randomUUID(), product: 'Nueva' }, person, issued),
        device,
      ),
    { code: 'REQUIRES_ADMIN_REVIEW' },
  );
  a.equal(
    (await sql.query('SELECT count(*) FROM shortages WHERE actor_user_id=$1', [person.id])).rows[0]
      .count,
    '1',
  );
});
test('doble turno: después del corte, volver a entrar abre un registro nuevo', async () => {
  const { clockInAtLogin } = await import('../apps/api/src/attendance.js');
  const person = async () =>
    (
      await sql.query(
        "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,'Doble turno','employee',$3) RETURNING *",
        [randomUUID(), `doble-${randomUUID()}`, branch],
      )
    ).rows[0];
  // Morning entry 8 hours ago, signed out 5 minutes ago; one of them made the morning cut.
  const morning = async (user: any, withCut: boolean) => {
    const id = randomUUID();
    await sql.query(
      "INSERT INTO clock_records VALUES($1,$2,$3,current_date,now()-interval '8 hours',now()-interval '5 minutes')",
      [branch, id, user.id],
    );
    if (withCut)
      await sql.query(
        "INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,declared_cents,expected_cents,difference_cents,occurred_at,clock_record_id) VALUES($1,$2,$3,1,current_date,'Mañana',0,0,0,0,0,now()-interval '6 minutes',$4)",
        [branch, randomUUID(), user.id, id],
      );
    return id;
  };
  const records = async (user: any) =>
    (
      await sql.query('SELECT id,clock_out FROM clock_records WHERE user_id=$1 ORDER BY clock_in', [
        user.id,
      ])
    ).rows;
  const done = await person(),
    reload = await person();
  const doneMorning = await morning(done, true),
    reloadMorning = await morning(reload, false);
  await clockInAtLogin(done);
  await clockInAtLogin(reload);
  // After the cut, the afternoon gets its own entry; the morning entry stays closed.
  const afterCut = await records(done);
  a.equal(afterCut.length, 2);
  a.equal(afterCut[0].id, doneMorning);
  a.ok(afterCut[0].clock_out);
  a.equal(afterCut[1].clock_out, null);
  // Without a cut, a quick return (for example a reload) still continues the same entry.
  a.deepEqual(await records(reload), [{ id: reloadMorning, clock_out: null }]);
});
test('alertas: en doble turno, quien ya estaba trabajando no llega tarde al segundo turno', async () => {
  const { evaluateAlerts } = await import('../apps/api/src/alerts.js');
  const zone = 'America/Mazatlan';
  const day = '2026-09-16';
  // 23:00 local (UTC-7): both shifts of the day are over.
  const now = new Date('2026-09-17T06:00:00Z');
  const person = async (name: string) =>
    (
      await sql.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `turno-${randomUUID()}`, name, 'employee', branch],
      )
    ).rows[0];
  const double = await person('Doble'),
    late = await person('Tarde de verdad');
  const schedule = (user: any, start: string, end: string) =>
    sql.query(
      'INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time) VALUES($1,$2,$3,$4,$5,$6)',
      [branch, randomUUID(), user.id, day, start, end],
    );
  const worked = async (user: any, entry: string, exit: string, label: string) => {
    const id = randomUUID();
    await sql.query('INSERT INTO clock_records VALUES($1,$2,$3,$4,$5,$6)', [
      branch,
      id,
      user.id,
      day,
      entry,
      exit,
    ]);
    await sql.query(
      'INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,declared_cents,expected_cents,difference_cents,occurred_at,clock_record_id) VALUES($1,$2,$3,1,$4,$5,0,0,0,0,0,$6,$7)',
      [branch, randomUUID(), user.id, day, label, exit, id],
    );
  };
  await schedule(double, '07:30', '15:00');
  await schedule(double, '15:00', '21:30');
  await schedule(late, '15:00', '21:30');
  // 07:25–16:25: the session expired after 9 hours; back at 16:26 until 21:35.
  await worked(double, '2026-09-16T14:25:00Z', '2026-09-16T23:25:00Z', 'Mañana');
  await worked(double, '2026-09-16T23:26:00Z', '2026-09-17T04:35:00Z', 'Tarde');
  // Arrives at 16:26 without having worked before: really late.
  await worked(late, '2026-09-16T23:26:00Z', '2026-09-17T04:35:00Z', 'Tarde');
  await transaction(branch, (db) => evaluateAlerts(db, { id: branch, timezone: zone }, now));
  const rows = (
    await sql.query(
      'SELECT kind,user_id FROM alert_log WHERE branch_id=$1 AND user_id=ANY($2::uuid[])',
      [branch, [double.id, late.id]],
    )
  ).rows;
  a.deepEqual(rows, [{ kind: 'late', user_id: late.id }]);
});
test('el snapshot solo envía 15 días de historia y el saldo de caja general incluye todo', async () => {
  const own = randomUUID();
  await sql.query('INSERT INTO branches(id,name) VALUES($1,$2)', [own, `Historia ${own}`]);
  const owner = (await call('/auth/me')).body;
  const worker = (
    await sql.query(
      "INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,'Historia','employee',$3) RETURNING *",
      [randomUUID(), `historia-${randomUUID()}`, own],
    )
  ).rows[0];
  const ids = () => ({ old: randomUUID(), recent: randomUUID() });
  const treasury = ids(),
    audit = ids(),
    cut = ids(),
    schedule = ids(),
    task = ids(),
    ticket = ids(),
    shift = ids();
  const supplier = randomUUID(),
    openOldShift = randomUUID(),
    openOldTicket = randomUUID(),
    oldOpenShortage = randomUUID(),
    oldResolvedShortage = randomUUID();
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const dayAgo = (days: number) => ago(days).slice(0, 10);
  for (const [id, at, cash, bank] of [
    [treasury.old, ago(30), '100000', '5000'],
    [treasury.recent, ago(2), '2500', '700'],
  ])
    await sql.query(
      "INSERT INTO treasury_entries(branch_id,id,source_id,kind,cash_cents,bank_cents,note,actor_user_id,occurred_at) VALUES($1,$2,$2,'cash_adjustment',$3,$4,'Prueba',$5,$6)",
      [own, id, cash, bank, owner.id, at],
    );
  for (const [id, at] of [
    [audit.old, ago(30)],
    [audit.recent, ago(2)],
  ])
    await sql.query(
      "INSERT INTO audit_events(branch_id,id,actor_user_id,action,payload,received_at) VALUES($1,$2,$3,'register.select','{}',$4)",
      [own, id, owner.id, at],
    );
  // Of the log, only the register entries travel; the rest is in Reportes.
  const otherEvent = randomUUID();
  await sql.query(
    "INSERT INTO audit_events(branch_id,id,actor_user_id,action,payload,received_at) VALUES($1,$2,$3,'user.update','{}',$4)",
    [own, otherEvent, owner.id, ago(1)],
  );
  for (const [id, days] of [
    [cut.old, 30],
    [cut.recent, 2],
  ] as const)
    await sql.query(
      "INSERT INTO cuts(branch_id,id,user_id,register_number,business_date,label,sales_cents,card_cents,declared_cents,expected_cents,difference_cents,occurred_at) VALUES($1,$2,$3,1,$4,'Mañana',0,0,0,0,0,$5)",
      [own, id, worker.id, dayAgo(days), ago(days)],
    );
  // A schedule planned for next week is history-to-come and always travels.
  for (const [id, date] of [
    [schedule.old, dayAgo(30)],
    [schedule.recent, dayAgo(-7)],
  ])
    await sql.query(
      "INSERT INTO schedules(branch_id,id,user_id,business_date,start_time,end_time) VALUES($1,$2,$3,$4,'07:30','15:00')",
      [own, id, worker.id, date],
    );
  for (const [id, date] of [
    [task.old, dayAgo(30)],
    [task.recent, dayAgo(1)],
  ])
    await sql.query(
      "INSERT INTO tasks(branch_id,id,user_id,title,due_date) VALUES($1,$2,$3,'Prueba',$4)",
      [own, id, worker.id, date],
    );
  await sql.query("INSERT INTO suppliers(branch_id,id,company) VALUES($1,$2,'Proveedor')", [
    own,
    supplier,
  ]);
  for (const [id, opened, closed] of [
    [shift.old, ago(30), ago(30)],
    [shift.recent, ago(2), ago(2)],
    [openOldShift, ago(20), null],
  ])
    await sql.query(
      'INSERT INTO supplier_shifts(branch_id,id,actor_user_id,business_date,opened_at,closed_at,opening_cents) VALUES($1,$2,$3,$4,$5,$6,0)',
      [own, id, worker.id, opened!.slice(0, 10), opened, closed],
    );
  await sql.query('UPDATE branches SET active_shift=$2,last_closed_shift=$3 WHERE id=$1', [
    own,
    openOldShift,
    shift.recent,
  ]);
  for (const [id, shiftId, at] of [
    [ticket.old, shift.old, ago(30)],
    [ticket.recent, shift.recent, ago(2)],
    [openOldTicket, openOldShift, ago(20)],
  ])
    await sql.query(
      'INSERT INTO tickets(branch_id,id,supplier_id,shift_id,actor_user_id,amount_cents,occurred_at) VALUES($1,$2,$3,$4,$5,100,$6)',
      [own, id, supplier, shiftId, worker.id, at],
    );
  for (const [id, resolved] of [
    [oldOpenShortage, false],
    [oldResolvedShortage, true],
  ])
    await sql.query(
      "INSERT INTO shortages(branch_id,id,actor_user_id,product,occurred_at,resolved) VALUES($1,$2,$3,'Agua',$4,$5)",
      [own, id, worker.id, ago(30), resolved],
    );
  const snapshot = await call(`/snapshot?branch_id=${own}`);
  a.equal(snapshot.status, 200);
  const has = (list: any[], id: string) => list.some((row) => row.id === id);
  const data = snapshot.body;
  const workDay = shiftBusinessDate(new Date(), 'America/Chihuahua');
  a.equal(
    data.history_since,
    new Date(Date.parse(`${workDay}T00:00:00Z`) - 15 * 86_400_000).toISOString().slice(0, 10),
  );
  for (const [list, pair] of [
    [data.treasury, treasury],
    [data.audit, audit],
    [data.cuts, cut],
    [data.schedules, schedule],
    [data.tasks, task],
    [data.tickets, ticket],
    [data.shifts, shift],
  ] as const) {
    a.ok(has(list, pair.recent));
    a.ok(!has(list, pair.old));
  }
  // The open supplier shift and its tickets travel whatever their age, for the relay.
  a.ok(has(data.shifts, openOldShift));
  a.ok(has(data.tickets, openOldTicket));
  // A shortage still open is pending work; a resolved old one is history.
  a.ok(has(data.shortages, oldOpenShortage));
  a.ok(!has(data.shortages, oldResolvedShortage));
  // The general cash balance still counts the old movement.
  a.deepEqual(data.treasury_totals, { cash_cents: '102500', bank_cents: '5700' });
  a.ok(!has(data.audit, otherEvent));
  // A device that already holds this copy is not sent it again, until something changes.
  const again = `/snapshot?branch_id=${own}&copy=${data.copy}`;
  a.deepEqual((await call(again)).body, { unchanged: true });
  // Registers renew their hold every 30 seconds; that is not something new for the screen.
  for (const register of [1, 2]) {
    const hash = createHash('sha256').update(randomUUID()).digest('hex');
    await sql.query(
      "INSERT INTO auth_sessions(token_hash,user_id,auth_version,expires_at) VALUES($1,$2,1,now()+interval '1 hour')",
      [hash, worker.id],
    );
    await sql.query(
      'INSERT INTO register_leases(branch_id,register_number,session_hash,user_id) VALUES($1,$2,$3,$4)',
      [own, register, hash, worker.id],
    );
  }
  const held = (await call(`/snapshot?branch_id=${own}`)).body;
  a.deepEqual(
    held.occupied_registers.map((r: any) => r.register_number),
    [1, 2],
  );
  await sql.query(
    'UPDATE register_leases SET expires_at=NULL WHERE branch_id=$1 AND register_number=1',
    [own],
  );
  a.deepEqual((await call(`/snapshot?branch_id=${own}&copy=${held.copy}`)).body, {
    unchanged: true,
  });
  // It travels compressed.
  const packed = await fetch(`${base}/api/v1/snapshot?branch_id=${own}`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Accept-Encoding': 'gzip' },
  });
  a.equal(packed.headers.get('content-encoding'), 'gzip');
  a.equal((await packed.json()).copy, held.copy);
  await sql.query('UPDATE shortages SET resolved=true WHERE id=$1', [oldOpenShortage]);
  const changed = (await call(again)).body;
  a.notEqual(changed.copy, data.copy);
  a.ok(!has(changed.shortages, oldOpenShortage));
});
test('movimientos bancarios de cualquier rango con saldo corrido sobre toda la historia', async () => {
  const own = randomUUID();
  // America/Chihuahua is UTC-6 all year.
  await sql.query("INSERT INTO branches(id,name,timezone) VALUES($1,$2,'America/Chihuahua')", [
    own,
    `Banco ${own}`,
  ]);
  const owner = (await call('/auth/me')).body;
  const entry = (at: string, bank: string, cash = '0') =>
    sql.query(
      "INSERT INTO treasury_entries(branch_id,id,source_id,kind,cash_cents,bank_cents,note,actor_user_id,occurred_at) VALUES($1,$2,$2,'bank_adjustment',$3,$4,'Prueba',$5,$6)",
      [own, randomUUID(), cash, bank, owner.id, at],
    );
  await entry('2026-03-01T18:00:00Z', '100000'); // 1 de marzo, antes del rango
  await entry('2026-03-10T18:00:00Z', '-20000'); // 10 de marzo
  await entry('2026-03-10T19:00:00Z', '0', '5000'); // solo efectivo: no es movimiento bancario
  await entry('2026-03-21T03:00:00Z', '7000'); // 20 de marzo a las 21:00 en Chihuahua
  await entry('2026-04-02T18:00:00Z', '1000'); // después del rango
  const bank = (query: string, token = ownerToken) =>
    call(`/treasury/bank?branch_id=${own}&${query}`, undefined, token);
  const range = await bank('from=2026-03-05&to=2026-03-20');
  a.equal(range.status, 200);
  a.equal(range.body.opening_cents, '100000');
  a.equal(range.body.current_cents, '88000');
  a.deepEqual(
    range.body.entries.map((e: any) => [e.bank_cents, e.balance_cents]),
    [
      ['-20000', '80000'],
      ['7000', '87000'],
    ],
  );
  a.equal((await bank('from=2026-03-21&to=2026-03-05')).status, 400);
  a.equal((await bank('from=2026-03-05&to=2026-03-20', employeeToken)).status, 403);
});
test('empleado desactivado conserva registros y sus comandos van a revisión', async () => {
  const c = command('shortage.create', { id: randomUUID(), product: 'Cuenta desactivada' });
  await sql.query('UPDATE users SET active=false,auth_version=auth_version+1 WHERE id=$1', [
    employee.id,
  ]);
  await a.rejects(() => apply(c), { code: 'REQUIRES_ADMIN_REVIEW' });
  a.equal(
    (await sql.query('SELECT count(*) FROM tickets WHERE actor_user_id=$1', [employee.id])).rows[0]
      .count,
    '1',
  );
});

test('iniciar sesión registra la entrada, cerrar sesión la salida y la sesión vence a las 9 horas', async () => {
  const { closeAbandonedClocks } = await import('../apps/api/src/attendance.js');
  const username = `asistencia-${randomUUID().slice(0, 8)}`;
  const account = await call('/users', {
    branch_id: branch,
    username,
    name: 'Asistencia',
    role: 'employee',
    password: 'ShiftTrack-demo-2026!',
  });
  a.equal(account.status, 201);
  const open = async () =>
    (
      await sql.query('SELECT * FROM clock_records WHERE user_id=$1 ORDER BY clock_in', [
        account.body.id,
      ])
    ).rows;
  const first = await token(username);
  let rows = await open();
  a.equal(rows.length, 1);
  a.equal(rows[0].clock_out, null);
  // A second device does not duplicate the entry, and the exit waits for the last session.
  const second = await token(username);
  a.equal((await open()).length, 1);
  a.equal((await call('/auth/logout', {}, first)).status, 200);
  a.equal((await open())[0].clock_out, null);
  a.equal((await call('/auth/logout', {}, second)).status, 200);
  rows = await open();
  a.ok(rows[0].clock_out);
  // Signing in again right away (a reload) continues the same shift.
  const third = await token(username);
  rows = await open();
  a.equal(rows.length, 1);
  a.equal(rows[0].clock_out, null);
  a.equal((await call('/auth/logout-on-close', { token: third }, '')).status, 200);
  a.ok((await open())[0].clock_out);
  // After a longer pause a new entry starts.
  await sql.query("UPDATE clock_records SET clock_out=now()-interval '1 hour' WHERE user_id=$1", [
    account.body.id,
  ]);
  const fourth = await token(username);
  rows = await open();
  a.equal(rows.length, 2);
  a.equal(rows[1].clock_out, null);
  // An expired session closes its entry at the nine-hour mark.
  await sql.query(
    "UPDATE auth_sessions SET issued_at=now()-interval '10 hours',expires_at=now()-interval '1 hour' WHERE token_hash=$1",
    [createHash('sha256').update(fourth).digest('hex')],
  );
  await sql.query("UPDATE clock_records SET clock_in=now()-interval '10 hours' WHERE id=$1", [
    rows[1].id,
  ]);
  a.ok((await closeAbandonedClocks()) >= 1);
  const expired = (await open()).find((r) => r.id === rows[1].id);
  a.ok(expired.clock_out);
  a.equal(Math.round((+expired.clock_out - +expired.clock_in) / 3600_000), 9);
});
test('administración captura un corte olvidado una sola vez y lo liga a la entrada del turno', async () => {
  const day = '2026-01-15',
    clock = randomUUID();
  await sql.query(
    "INSERT INTO clock_records VALUES($1,$2,$3,$4,($4::date+time '07:02') AT TIME ZONE 'America/Chihuahua',($4::date+time '14:55') AT TIME ZONE 'America/Chihuahua')",
    [branch, clock, second.id, day],
  );
  const cut = {
    branch_id: branch,
    operation_id: randomUUID(),
    user_id: second.id,
    business_date: day,
    label: 'Mañana',
    register_number: '2',
    sales_cents: '150000',
    card_cents: '40000',
    declared_cents: '108000',
    note: 'Olvidó capturarlo',
  };
  a.equal((await call('/cuts/manual', cut, employeeToken)).status, 403);
  a.equal((await call('/cuts/manual', cut, ownerToken)).status, 201);
  // Same operation again is accepted without a second cut; a new one for that shift is refused.
  a.equal((await call('/cuts/manual', cut, ownerToken)).status, 201);
  a.equal(
    (await call('/cuts/manual', { ...cut, operation_id: randomUUID() }, ownerToken)).status,
    409,
  );
  const saved = (
    await sql.query('SELECT * FROM cuts WHERE user_id=$1 AND business_date=$2', [second.id, day])
  ).rows;
  a.equal(saved.length, 1);
  a.equal(saved[0].clock_record_id, clock);
  a.equal(saved[0].difference_cents, '-2000');
  a.match(saved[0].note, /^Capturado por .* · Olvidó capturarlo$/);
  const money = (
    await sql.query(
      "SELECT cash_cents::text,bank_cents::text FROM treasury_entries WHERE source_id=$1 AND kind='cut'",
      [cut.operation_id],
    )
  ).rows;
  a.deepEqual(money, [{ cash_cents: '108000', bank_cents: '40000' }]);
  a.equal(
    (
      await call(
        '/cuts/manual',
        { ...cut, operation_id: randomUUID(), business_date: '2999-01-01' },
        ownerToken,
      )
    ).status,
    400,
  );
});
test('un súper administrador elimina administradores y dueños solo con su contraseña', async () => {
  const hash = (
    await sql.query(
      "SELECT p.hash FROM password_credentials p JOIN users u ON u.id=p.user_id WHERE username='cesar' AND role='superadmin'",
    )
  ).rows[0].hash;
  const person = async (role: string) => {
    const id = randomUUID();
    const row = (
      await sql.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [
          id,
          `${role}-${id.slice(0, 8)}`,
          `Cuenta ${role}`,
          role,
          role === 'superadmin' ? null : branch,
        ],
      )
    ).rows[0];
    await sql.query('INSERT INTO password_credentials VALUES($1,$2)', [id, hash]);
    return row;
  };
  const manager = await person('admin'),
    colleague = await person('admin'),
    partner = await person('superadmin');
  const managerToken = (await issueSession(manager)).access_token;
  const remove = (target: any, body: object, as = ownerToken) =>
    call(`/users/${target.id}/delete`, { branch_id: branch, ...body }, as);
  // Employees and administrators cannot remove administrators.
  a.equal((await remove(colleague, {}, employeeToken)).status, 403);
  a.equal(
    (await remove(colleague, { password: 'ShiftTrack-demo-2026!' }, managerToken)).status,
    403,
  );
  // An owner must type their own correct password.
  a.equal((await remove(colleague, {})).body.code, 'WRONG_PASSWORD');
  a.equal((await remove(colleague, { password: 'equivocada' })).body.code, 'WRONG_PASSWORD');
  a.equal((await remove(manager, { password: 'ShiftTrack-demo-2026!' })).status, 200);
  const gone = (await sql.query('SELECT active,deleted_at FROM users WHERE id=$1', [manager.id]))
    .rows[0];
  a.equal(gone.active, false);
  a.ok(gone.deleted_at);
  // Their open sessions end at once.
  a.equal((await call(`/snapshot?branch_id=${branch}`, undefined, managerToken)).status, 401);
  a.equal((await remove(partner, { password: 'ShiftTrack-demo-2026!' })).status, 200);
  const cesar = (
    await sql.query("SELECT id FROM users WHERE username='cesar' AND role='superadmin'")
  ).rows[0];
  a.equal((await remove(cesar, { password: 'ShiftTrack-demo-2026!' })).status, 403);
  a.equal(
    (await sql.query('SELECT deleted_at FROM users WHERE id=$1', [colleague.id])).rows[0]
      .deleted_at,
    null,
  );
});
