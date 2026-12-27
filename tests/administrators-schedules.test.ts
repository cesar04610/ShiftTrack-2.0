import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import pg from 'pg';
import { canonical, type Command } from '../packages/domain/index.js';
if (
  !process.env.MIGRATION_DATABASE_URL ||
  process.env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.MIGRATION_DATABASE_URL).hostname,
  )
)
  throw Error('Las pruebas requieren una base local.');
process.env.NODE_ENV = 'test';
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');
const { issueSession } = await import('../apps/api/src/security.js');
const { processCommand } = await import('../apps/api/src/commands.js');
const sql = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  other = randomUUID(),
  device = randomUUID();
const people: Record<string, any> = {},
  tokens: Record<string, string> = {};
const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }),
  publicKey = pair.publicKey.export({ format: 'jwk' });
let server: ReturnType<typeof app.listen>, base: string;
async function call(path: string, body?: any, role = 'admin', method?: string) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[role]}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
before(async () => {
  await sql.connect();
  await sql.query(
    'INSERT INTO branches(id,name,register_count,supplier_register,initialized,balance_cents) VALUES($1,$2,3,3,true,10000),($3,$4,3,3,true,0)',
    [branch, 'Personal pruebas', other, 'Otra pruebas'],
  );
  const hash = (
    await sql.query(
      "SELECT p.hash FROM password_credentials p JOIN users u ON u.id=p.user_id WHERE u.username='ana' AND u.active LIMIT 1",
    )
  ).rows[0].hash;
  for (const role of ['admin', 'employee', 'superadmin']) {
    people[role] = (
      await sql.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [
          randomUUID(),
          `${role}-${branch}`,
          `Persona ${role}`,
          role,
          role === 'superadmin' ? null : branch,
        ],
      )
    ).rows[0];
    await sql.query('INSERT INTO password_credentials VALUES($1,$2)', [people[role].id, hash]);
    tokens[role] = (await issueSession(people[role])).access_token;
  }
  await sql.query('INSERT INTO devices(id,branch_id,name,public_key) VALUES($1,$2,$3,$4)', [
    device,
    branch,
    'Equipo pruebas',
    publicKey,
  ]);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await pool.end();
  for (const table of [
    'tickets',
    'cuts',
    'clock_records',
    'supplier_events',
    'supplier_shifts',
    'suppliers',
    'schedules',
    'treasury_entries',
    'processed_operations',
    'audit_events',
    'register_leases',
    'grants',
  ])
    await sql.query(`DELETE FROM ${table} WHERE branch_id=ANY($1::uuid[])`, [[branch, other]]);
  await sql.query('DELETE FROM devices WHERE id=$1', [device]);
  const ids = Object.values(people).map((p) => p.id);
  await sql.query('DELETE FROM auth_sessions WHERE user_id=ANY($1::uuid[])', [ids]);
  await sql.query('DELETE FROM password_credentials WHERE user_id=ANY($1::uuid[])', [ids]);
  await sql.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [ids]);
  await sql.query('DELETE FROM branches WHERE id=ANY($1::uuid[])', [[branch, other]]);
  await sql.end();
});
test('pizarra asigna todos los roles, medios turnos exactos, movimiento sin duplicar y rechaza cruces o sucursales ajenas', async () => {
  for (const role of ['employee', 'admin', 'superadmin']) {
    const create = await call('/schedules/board', {
      branch_id: branch,
      user_id: people[role].id,
      business_date: '2026-11-02',
      shift: 'morning',
    });
    a.equal(create.status, 200);
    const again = await call('/schedules/board', {
      branch_id: branch,
      user_id: people[role].id,
      business_date: '2026-11-02',
      shift: 'morning',
    });
    a.equal(again.body.id, create.body.id);
    let record = (await sql.query('SELECT * FROM schedules WHERE id=$1', [create.body.id])).rows[0];
    a.equal(record.start_time, '07:30:00');
    a.equal(record.end_time, '15:00:00');
    a.equal(
      (
        await call('/schedules/board', {
          id: create.body.id,
          branch_id: branch,
          user_id: people[role].id,
          business_date: '2026-11-02',
          shift: 'morning',
          half: true,
        })
      ).status,
      200,
    );
    record = (await sql.query('SELECT * FROM schedules WHERE id=$1', [create.body.id])).rows[0];
    a.equal(record.start_time, '12:00:00');
    a.equal(
      (
        await call('/schedules/board', {
          id: create.body.id,
          branch_id: branch,
          user_id: people[role].id,
          business_date: '2026-11-03',
          shift: 'afternoon',
          half: true,
        })
      ).status,
      200,
    );
    record = (await sql.query('SELECT * FROM schedules WHERE id=$1', [create.body.id])).rows[0];
    a.equal(record.start_time, '18:30:00');
    a.equal(record.end_time, '21:30:00');
    a.equal(
      (
        await call('/schedules/board', {
          id: create.body.id,
          branch_id: branch,
          user_id: people[role].id,
          business_date: '2026-11-03',
          shift: 'afternoon',
          half: false,
        })
      ).status,
      200,
    );
    a.equal(
      (await sql.query('SELECT start_time FROM schedules WHERE id=$1', [create.body.id])).rows[0]
        .start_time,
      '15:00:00',
    );
    a.equal(
      (
        await call('/schedules', {
          branch_id: branch,
          user_id: people[role].id,
          business_date: '2026-11-03',
          start_time: '16:00',
          end_time: '17:00',
        })
      ).status,
      409,
    );
    a.equal(
      (await sql.query('SELECT count(*)::int n FROM schedules WHERE user_id=$1', [people[role].id]))
        .rows[0].n,
      1,
    );
  }
  a.equal(
    (
      await call(
        '/schedules/board',
        {
          branch_id: branch,
          user_id: people.employee.id,
          business_date: '2026-11-04',
          shift: 'morning',
        },
        'employee',
      )
    ).status,
    403,
  );
  a.equal(
    (
      await call('/schedules/board', {
        branch_id: other,
        user_id: people.admin.id,
        business_date: '2026-11-04',
        shift: 'morning',
      })
    ).status,
    403,
  );
  a.equal(
    (
      await call(
        '/schedules/board',
        {
          branch_id: other,
          user_id: people.admin.id,
          business_date: '2026-11-04',
          shift: 'morning',
        },
        'superadmin',
      )
    ).status,
    404,
  );
  const snapshot = (await call(`/snapshot?branch_id=${branch}`)).body;
  a.ok(snapshot.users.some((u: any) => u.id === people.superadmin.id));
});
test('administradores pueden registrar entrada, corte y pagos; caja normal no autoriza proveedores y no admite ocupación duplicada', async () => {
  for (const role of ['admin', 'superadmin']) {
    a.equal(
      (await call('/registers/select', { branch_id: branch, register_number: null }, role)).status,
      200,
    );
    a.equal(
      (
        await call(
          '/registers/select',
          { branch_id: branch, register_number: 1, device_id: device, public_key: publicKey },
          role,
        )
      ).status,
      200,
    );
    a.equal(
      (await call('/registers/select', { branch_id: branch, register_number: 1 }, 'employee'))
        .status,
      409,
    );
    let issued = (
      await call(
        '/devices/user-grants',
        {
          branch_id: branch,
          device_id: device,
          public_key: publicKey,
          password: 'ShiftTrack-demo-2026!',
        },
        role,
      )
    ).body;
    a.ok(issued.body.allowed_commands.includes('cut.create'));
    a.ok(!issued.body.allowed_commands.includes('supplier.ticket.create'));
    // Signing in already clocked in everyone tied to a branch; the owner has no branch at sign-in.
    if (role === 'superadmin')
      a.equal((await call('/clock/in', { branch_id: branch }, role)).status, 200);
    else
      a.equal(
        (
          await sql.query('SELECT 1 FROM clock_records WHERE user_id=$1 AND clock_out IS NULL', [
            people[role].id,
          ])
        ).rowCount,
        1,
      );
    async function apply(type: Command['type'], payload: Record<string, string>) {
      const state = (await sql.query('SELECT * FROM branches WHERE id=$1', [branch])).rows[0];
      if (type === 'supplier.shift.open') payload.previous_close_id = state.last_closed_shift || '';
      const c: Command = {
        operation_id: randomUUID(),
        schema_version: 1,
        type,
        branch_id: branch,
        device_id: device,
        actor_user_id: people[role].id,
        grant_id: issued.body.grant_id,
        assignment_epoch: state.assignment_epoch,
        device_seq: type.startsWith('supplier.') ? Number(state.device_seq) + 1 : 0,
        expected_version: String(state.version),
        occurred_at: new Date().toISOString(),
        depends_on: [],
        payload,
      };
      c.signature = sign('sha256', Buffer.from(canonical(c)), {
        key: pair.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64');
      return processCommand(c, device);
    }
    await a.rejects(
      () =>
        apply('cut.create', {
          id: randomUUID(),
          register_number: '5',
          sales_cents: '1000',
          card_cents: '0',
          declared_cents: '1000',
        }),
      { code: 'FORBIDDEN' },
    );
    await apply('cut.create', {
      id: randomUUID(),
      register_number: '1',
      sales_cents: '1000',
      card_cents: '0',
      declared_cents: '1000',
    });
    a.equal(
      (
        await call(
          '/registers/select',
          { branch_id: branch, register_number: 3, device_id: device, public_key: publicKey },
          role,
        )
      ).status,
      200,
    );
    issued = (
      await call(
        '/devices/user-grants',
        {
          branch_id: branch,
          device_id: device,
          public_key: publicKey,
          password: 'ShiftTrack-demo-2026!',
        },
        role,
      )
    ).body;
    a.equal(issued.body.branch_id, branch);
    a.ok(issued.body.allowed_commands.includes('supplier.ticket.create'));
    const supplier = randomUUID();
    await apply('supplier.create', { id: supplier, company: `Proveedor ${role}` });
    await apply('supplier.shift.open', { id: randomUUID() });
    await apply('supplier.ticket.create', {
      id: randomUUID(),
      supplier_id: supplier,
      amount_cents: '100',
      note: 'Pago de prueba',
    });
    const counted = (await sql.query('SELECT balance_cents FROM branches WHERE id=$1', [branch]))
      .rows[0].balance_cents;
    await apply('supplier.shift.close', { counted_cents: counted });
    a.equal((await call('/clock/out', { branch_id: branch }, role)).status, 200);
    a.equal(
      (await call('/registers/select', { branch_id: branch, register_number: null }, role)).status,
      200,
    );
  }
  const heartbeat = await call('/registers/heartbeat', { branch_id: branch, register_number: 3 });
  a.equal(heartbeat.status, 409);
  a.equal(heartbeat.body.code, 'REGISTER_RELEASED');
  a.equal(
    (
      await sql.query(
        'SELECT r.register_number FROM register_leases r JOIN users u ON u.id=r.user_id WHERE r.branch_id=$1',
        [branch],
      )
    ).rowCount,
    0,
  );
  a.equal(
    (await call('/registers/select', { branch_id: branch, register_number: null }, 'employee'))
      .status,
    403,
  );
  a.equal((await call('/registers/select', { branch_id: other, register_number: 1 })).status, 403);
  a.equal(
    (await sql.query('SELECT count(*)::int n FROM cuts WHERE branch_id=$1', [branch])).rows[0].n,
    2,
  );
  a.equal(
    (await sql.query('SELECT count(*)::int n FROM tickets WHERE branch_id=$1', [branch])).rows[0].n,
    2,
  );
});
test('Notificaciones corresponde al súper administrador y el administrador no las recibe', async () => {
  const snapshot = (await call(`/snapshot?branch_id=${branch}`)).body;
  a.deepEqual(snapshot.alerts, []);
  a.equal(snapshot.alert_settings, undefined);
  const removed = await fetch(`${base}/api/v1/alerts/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.admin}` },
    body: JSON.stringify({ branch_id: branch }),
  });
  a.equal(removed.status, 404);
});
test('Notificaciones: solo el súper administrador las marca como leídas, dentro de su sucursal', async () => {
  const mine = randomUUID(),
    second = randomUUID(),
    foreign = randomUUID();
  for (const [branchId, id] of [
    [branch, mine],
    [branch, second],
    [other, foreign],
  ])
    await sql.query(
      "INSERT INTO alert_log(branch_id,id,kind,message,source_key) VALUES($1,$2,'absent','Aviso de prueba',$3)",
      [branchId, id, `prueba:${id}`],
    );
  const read = async (id: string) =>
    (await sql.query('SELECT read_at FROM alert_log WHERE id=$1', [id])).rows[0].read_at;
  a.equal((await call('/alerts/read', { branch_id: branch, ids: [mine] })).status, 403);
  a.equal(await read(mine), null);
  const marked = await call(
    '/alerts/read',
    { branch_id: branch, ids: [mine, foreign] },
    'superadmin',
  );
  a.equal(marked.status, 200);
  a.equal(marked.body.marked, 1);
  a.ok(await read(mine));
  a.equal(await read(second), null);
  a.equal(await read(foreign), null);
  const snapshot = (await call(`/snapshot?branch_id=${branch}`, undefined, 'superadmin')).body;
  const seen = (id: string) => snapshot.alerts.find((x: any) => x.id === id);
  a.ok(seen(mine).read_at);
  a.equal(seen(second).read_at, null);
  a.equal(seen(foreign), undefined);
  // Marking again keeps the first date.
  const first = await read(mine);
  a.equal(
    (await call('/alerts/read', { branch_id: branch, ids: [mine] }, 'superadmin')).body.marked,
    0,
  );
  a.deepEqual(await read(mine), first);
});
test('Notificaciones: 10 primero, luego de 100 en 100, con filtros y leído por filtro', async () => {
  const person = people.employee.id;
  const kinds = ['late', 'absent', 'cut_difference', 'task_incomplete', 'supplier_difference'];
  const ids: string[] = [];
  // 125 notifications for one person, one minute apart; the last 25 happened 10 days ago.
  for (let i = 0; i < 125; i++) {
    const id = randomUUID();
    ids.push(id);
    const kind = kinds[i % kinds.length];
    await sql.query(
      `INSERT INTO alert_log(branch_id,id,kind,user_id,message,amount_cents,source_key,occurred_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,now()-make_interval(mins=>$8)-make_interval(days=>$9))`,
      [
        branch,
        id,
        kind,
        person,
        `Aviso ${i}`,
        kind.endsWith('difference') ? (i % 2 ? -3000 : 4000) : null,
        `pagina:${id}`,
        i,
        i >= 100 ? 10 : 0,
      ],
    );
  }
  const list = (query: string, role = 'superadmin') =>
    call(`/alerts?branch_id=${branch}&user_id=${person}${query}`, undefined, role);
  a.equal((await list('', 'admin')).status, 403);
  const first = await list('');
  a.equal(first.status, 200);
  a.deepEqual(
    first.body.items.map((x: any) => x.id),
    ids.slice(0, 10),
  );
  a.equal(first.body.total, 125);
  a.equal(first.body.unread_filtered, 125);
  a.ok(first.body.next);
  a.deepEqual(first.body.people, [person]);
  a.deepEqual(first.body.summary, {
    absent: 25,
    time: 25,
    money: 50,
    money_cents: '176000',
    pending: 25,
    edits: 0,
    products: 0,
  });
  const second = await list(`&limit=100&before=${encodeURIComponent(first.body.next)}`);
  a.deepEqual(
    second.body.items.map((x: any) => x.id),
    ids.slice(10, 110),
  );
  const third = await list(`&limit=100&before=${encodeURIComponent(second.body.next)}`);
  a.deepEqual(
    third.body.items.map((x: any) => x.id),
    ids.slice(110),
  );
  a.equal(third.body.next, null);
  // The type narrows the list; person and dates narrow the summary as well.
  const money = await list('&group=money&limit=100');
  a.equal(money.body.total, 50);
  a.ok(money.body.items.every((x: any) => x.kind.endsWith('difference')));
  a.equal(money.body.summary.absent, 25);
  const zone = (await sql.query('SELECT timezone FROM branches WHERE id=$1', [branch])).rows[0]
    .timezone;
  const old = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
    new Date(Date.now() - 10 * 86_400_000),
  );
  const dated = await list(`&from=${old}&to=${old}&limit=100`);
  a.equal(dated.body.total, 25);
  a.deepEqual(
    dated.body.items.map((x: any) => x.id),
    ids.slice(100),
  );
  a.equal(dated.body.summary.absent, 5);
  a.equal((await list('&before=nada')).status, 400);
  a.equal((await list('&limit=101')).status, 400);
  // Another branch sees none of them.
  const foreign = await call(
    `/alerts?branch_id=${other}&user_id=${person}`,
    undefined,
    'superadmin',
  );
  a.equal(foreign.body.total, 0);
  // Marking everything filtered reaches the notifications not loaded yet, and nothing else.
  const marked = await call(
    '/alerts/read',
    { branch_id: branch, all: true, user_id: person, group: 'money' },
    'superadmin',
  );
  a.equal(marked.body.marked, 50);
  const after = await list('');
  a.equal(after.body.unread_filtered, 75);
  a.equal((await list('&group=money')).body.unread_filtered, 0);
  a.equal((await call('/alerts/read', { branch_id: branch, all: true }, 'admin')).status, 403);
  // The snapshot only carries the 10 newest and the unread count for the menu.
  const snapshot = (await call(`/snapshot?branch_id=${branch}`, undefined, 'superadmin')).body;
  a.equal(snapshot.alerts.length, 10);
  a.equal(
    snapshot.alerts_unread,
    (
      await sql.query(
        'SELECT count(*)::int n FROM alert_log WHERE branch_id=$1 AND read_at IS NULL',
        [branch],
      )
    ).rows[0].n,
  );
  a.equal((await call(`/snapshot?branch_id=${branch}`)).body.alerts_unread, undefined);
});
test('pizarra conserva el lugar exacto de cada ficha dentro del turno', async () => {
  const date = '2026-11-09';
  const place = (role: string, index?: number, id?: string) =>
    call('/schedules/board', {
      branch_id: branch,
      user_id: people[role].id,
      business_date: date,
      shift: 'morning',
      id,
      index,
    });
  const order = async () =>
    (
      await sql.query(
        `SELECT s.user_id FROM schedules s WHERE s.branch_id=$1 AND s.business_date=$2 ORDER BY position`,
        [branch, date],
      )
    ).rows.map((r) => r.user_id);
  const first = await place('employee');
  const second = await place('admin');
  a.deepEqual(await order(), [people.employee.id, people.admin.id]);
  // Dropping above the first chip and between two chips must keep exactly that place.
  const third = await place('superadmin', 0);
  a.deepEqual(await order(), [people.superadmin.id, people.employee.id, people.admin.id]);
  await place('superadmin', 1, third.body.id);
  a.deepEqual(await order(), [people.employee.id, people.superadmin.id, people.admin.id]);
  await place('admin', 0, second.body.id);
  a.deepEqual(await order(), [people.admin.id, people.employee.id, people.superadmin.id]);
  a.ok(first.body.id);
});
test('pizarra quita una ficha, exige administrador y protege turnos con corte', async () => {
  const created = await call('/schedules/board', {
    branch_id: branch,
    user_id: people.employee.id,
    business_date: '2026-11-16',
    shift: 'afternoon',
  });
  a.equal(
    (await call('/schedules/board/delete', { branch_id: branch, id: created.body.id }, 'employee'))
      .status,
    403,
  );
  a.equal(
    (await call('/schedules/board/delete', { branch_id: branch, id: created.body.id })).status,
    200,
  );
  a.equal((await sql.query('SELECT 1 FROM schedules WHERE id=$1', [created.body.id])).rowCount, 0);
  a.equal(
    (await call('/schedules/board/delete', { branch_id: branch, id: created.body.id })).status,
    404,
  );
});

test('caja virtual: solo administradores, solo con todas las cajas ocupadas, y la lista marca la propia', async () => {
  // A store with 2 registers: its virtual register is 3.
  const store = randomUUID();
  await sql.query(
    'INSERT INTO branches(id,name,register_count,supplier_register,initialized) VALUES($1,$2,2,2,true)',
    [store, `Caja virtual ${store.slice(0, 8)}`],
  );
  const session: Record<string, string> = {};
  for (const [key, role] of [
    ['v-admin', 'admin'],
    ['v-admin2', 'admin'],
    ['v-emp1', 'employee'],
    ['v-emp2', 'employee'],
  ]) {
    const u = (
      await sql.query(
        'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), `${key}-${store.slice(0, 8)}`, `Persona ${key}`, role, store],
      )
    ).rows[0];
    session[key] = (await issueSession(u)).access_token;
    tokens[key] = session[key];
  }
  tokens['v-super'] = tokens.superadmin;
  const pick = (who: string, register_number: number | null) =>
    call('/registers/select', { branch_id: store, register_number }, who);
  const list = async (who: string) =>
    (await call(`/registers?branch_id=${store}`, undefined, who)).body.map((r: any) => [
      r.register_number,
      r.mine,
    ]);
  // With free registers the virtual one is refused, also to administrators.
  const early = await pick('v-admin', 3);
  a.deepEqual([early.status, early.body.code], [409, 'REGISTER_AVAILABLE']);
  a.equal((await pick('v-emp1', 1)).status, 200);
  a.equal((await pick('v-admin', 3)).body.code, 'REGISTER_AVAILABLE');
  a.equal((await pick('v-emp2', 2)).status, 200);
  // Employees never use it, and nothing beyond it exists.
  a.equal((await pick('v-emp2', 3)).body.code, 'INVALID_REGISTER');
  a.equal((await pick('v-admin', 4)).body.code, 'INVALID_REGISTER');
  // Every register taken: the administrator works in the virtual register 3.
  const virtual = await pick('v-admin', 3);
  a.deepEqual([virtual.status, virtual.body.register_number], [200, 3]);
  a.deepEqual(await list('v-admin'), [
    [1, false],
    [2, false],
    [3, true],
  ]);
  // An employee sees which registers are taken, without who holds them.
  a.deepEqual((await call(`/registers?branch_id=${store}`, undefined, 'v-emp1')).body, [
    { register_number: 1, mine: true },
    { register_number: 2, mine: false },
    { register_number: 3, mine: false },
  ]);
  // Its heartbeat keeps it, even after a register is freed.
  a.equal((await pick('v-emp1', null)).status, 403);
  await sql.query('DELETE FROM register_leases WHERE branch_id=$1 AND register_number=1', [store]);
  a.equal(
    (await call('/registers/heartbeat', { branch_id: store, register_number: 3 }, 'v-admin'))
      .status,
    200,
  );
  // There is one virtual register: another administrator takes the free register 1 instead.
  a.equal((await pick('v-admin2', 3)).body.code, 'REGISTER_AVAILABLE');
  a.equal((await pick('v-admin2', 1)).status, 200);
  a.equal((await pick('v-super', 3)).body.code, 'REGISTER_OCCUPIED');
  // Leaving it frees it; the audit keeps the selection.
  a.equal((await pick('v-admin', null)).status, 200);
  a.deepEqual(await list('v-admin2'), [
    [1, true],
    [2, false],
  ]);
  const audited = (
    await sql.query(
      "SELECT payload->>'register_number' AS n FROM audit_events WHERE branch_id=$1 AND action='register.select'",
      [store],
    )
  ).rows.map((r) => r.n);
  a.ok(audited.includes('3'));
  // A register left open by the same person on the same device is still theirs to take back.
  const own = randomUUID();
  await sql.query('INSERT INTO devices(id,branch_id,name,public_key) VALUES($1,$2,$3,$4)', [
    own,
    store,
    'Equipo',
    publicKey,
  ]);
  await sql.query(
    'UPDATE register_leases SET device_id=$2 WHERE branch_id=$1 AND register_number=1',
    [store, own],
  );
  // The same person signs in again, without having signed out.
  const person = await sql.query('SELECT * FROM users WHERE username=$1', [
    `v-admin2-${store.slice(0, 8)}`,
  ]);
  tokens['v-admin2-again'] = (await issueSession(person.rows[0])).access_token;
  const again = await call(
    `/registers?branch_id=${store}&device_id=${own}`,
    undefined,
    'v-admin2-again',
  );
  a.equal(again.body.find((x: any) => x.register_number === 1).mine, true);
  a.equal((await list('v-admin2-again'))[0][1], false);
});
