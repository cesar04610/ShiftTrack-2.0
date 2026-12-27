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
  throw Error('Las pruebas requieren PostgreSQL local.');
process.env.NODE_ENV = 'test';
const { pool } = await import('../apps/api/src/db.js');
const { issueSession, issueGrant } = await import('../apps/api/src/security.js');
const { processCommand } = await import('../apps/api/src/commands.js');
const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branch = randomUUID(),
  device = randomUUID(),
  product = randomUUID(),
  pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,2)', [
    branch,
    `Sin Internet ${branch.slice(0, 8)}`,
  ]);
  await db.query('INSERT INTO devices VALUES($1,$2,$3,$4,true)', [
    device,
    branch,
    'Equipo',
    pair.publicKey.export({ format: 'jwk' }),
  ]);
  await db.query(
    "INSERT INTO products(branch_id,id,clave,description,price_cents,bulk) VALUES($1,$2,'7501','Leche',3000,false)",
    [branch, product],
  );
});
after(async () => {
  await pool.end();
  await db.end();
});
// A person prepared yesterday at register 1, as this computer keeps them.
async function person(role = 'employee') {
  const user = (
    await db.query(
      'INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
      [randomUUID(), `sin-${randomUUID().slice(0, 8)}`, 'Persona', role, branch],
    )
  ).rows[0];
  const grant = await issueGrant(user, device, pair.publicKey.export({ format: 'jwk' }), 1);
  await db.query("UPDATE grants SET issued_at=now()-interval '3 days' WHERE id=$1", [
    grant.body.grant_id,
  ]);
  const send = (type: Command['type'], payload: Record<string, string>, at: string) => {
    const c: Command = {
      operation_id: randomUUID(),
      schema_version: 1,
      type,
      branch_id: branch,
      actor_user_id: user.id,
      device_id: device,
      grant_id: grant.body.grant_id,
      assignment_epoch: 1,
      device_seq: 0,
      expected_version: '0',
      occurred_at: at,
      depends_on: [],
      payload,
    };
    c.signature = sign('sha256', Buffer.from(canonical(c)), {
      key: pair.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    return processCommand(c, device);
  };
  return {
    user,
    in: (id: string, at: string) => send('clock.in', { id }, at),
    out: (at: string) => send('clock.out', { id: randomUUID() }, at),
    sell: (register: number, at: string) =>
      send(
        'sale.create',
        {
          id: randomUUID(),
          payment: 'cash',
          items: JSON.stringify([[product, 1000, 3000]]),
          total_cents: '3000',
          received_cents: '3000',
          register_number: String(register),
        },
        at,
      ),
    cut: (clock: string, at: string) =>
      send(
        'cut.create',
        {
          id: randomUUID(),
          clock_record_id: clock,
          register_number: '2',
          sales_cents: '3000',
          card_cents: '0',
          declared_cents: '3000',
        },
        at,
      ),
    clocks: async () =>
      (
        await db.query(
          'SELECT id,clock_in,clock_out FROM clock_records WHERE user_id=$1 ORDER BY clock_in',
          [user.id],
        )
      ).rows.map((r) => ({
        id: r.id,
        in: r.clock_in.toISOString(),
        out: r.clock_out?.toISOString() ?? null,
      })),
  };
}

test('mañana sin Internet: entrada, venta en otra caja y corte quedan en el turno de ese día', async () => {
  const p = await person();
  const yesterday = randomUUID(),
    today = randomUUID();
  await db.query(
    'INSERT INTO clock_records(branch_id,id,user_id,business_date,clock_in,clock_out) VALUES($1,$2,$3,$4::timestamptz::date,$4,$5)',
    [branch, yesterday, p.user.id, ago(28), ago(21)],
  );
  const start = ago(5),
    end = ago(1);
  await p.in(today, start);
  await p.sell(2, ago(4));
  await p.cut(today, ago(1.1));
  await p.out(end);
  a.deepEqual((await p.clocks()).slice(1), [{ id: today, in: start, out: end }]);
  const linked = await db.query(
    'SELECT (SELECT clock_record_id FROM sales WHERE user_id=$1) AS sale,(SELECT clock_record_id FROM cuts WHERE user_id=$1) AS cut',
    [p.user.id],
  );
  a.deepEqual(linked.rows[0], { sale: today, cut: today });
});

test('reiniciar a medio turno continúa la misma entrada y volver a conectarse no crea otra', async () => {
  const p = await person();
  const id = randomUUID(),
    start = ago(4);
  await p.in(id, start);
  await p.in(id, ago(3));
  // The server had recorded an exit when the window closed.
  await db.query('UPDATE clock_records SET clock_out=$2 WHERE id=$1', [id, ago(2.5)]);
  await p.in(id, ago(2));
  a.deepEqual(await p.clocks(), [{ id, in: start, out: null }]);
  await issueSession(p.user);
  a.deepEqual(await p.clocks(), [{ id, in: start, out: null }]);
});

test('entrada recibida tarde: no se encima con otra y no pasa de nueve horas', async () => {
  const p = await person();
  await issueSession(p.user);
  const online = (await p.clocks())[0];
  const first = randomUUID(),
    start = ago(3);
  await p.in(first, start);
  a.deepEqual(await p.clocks(), [{ id: first, in: start, out: online.in }, online]);
  const q = await person(),
    old = randomUUID(),
    began = ago(30);
  await q.in(old, began);
  a.deepEqual(await q.clocks(), [
    { id: old, in: began, out: new Date(Date.parse(began) + 9 * HOUR).toISOString() },
  ]);
});

test('el corte de una entrada que se unió a otra queda en la que existe', async () => {
  const p = await person();
  await issueSession(p.user);
  const online = (await p.clocks())[0].id,
    proposed = randomUUID(),
    now = new Date().toISOString();
  await p.in(proposed, now);
  await p.cut(proposed, now);
  a.equal((await p.clocks()).length, 1);
  a.equal(
    (await db.query('SELECT clock_record_id FROM cuts WHERE user_id=$1', [p.user.id])).rows[0]
      .clock_record_id,
    online,
  );
  // After its cut that entry is finished: the next one is another shift.
  await p.in(randomUUID(), new Date(Date.now() + 1000).toISOString());
  a.equal((await p.clocks()).length, 2);
});

test('sin Internet se vende en cualquier caja de la tienda; la virtual solo un administrador', async () => {
  const employee = await person(),
    admin = await person('admin');
  await employee.sell(1, ago(1));
  await employee.sell(2, ago(1));
  await a.rejects(employee.sell(3, ago(1)), { code: 'FORBIDDEN' });
  await admin.sell(3, ago(1));
  await a.rejects(admin.sell(4, ago(1)), { code: 'FORBIDDEN' });
});
