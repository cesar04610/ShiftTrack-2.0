import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  randomUUID,
  randomBytes,
} from 'node:crypto';
import argon2 from 'argon2';
import type pg from 'pg';
import { pool, transaction } from './db.js';
import { writeAudit } from './audit-detail.js';
import { SESSION_HOURS, clockInAtLogin, clockOutAtLogout } from './attendance.js';
import {
  assert,
  canonical,
  isAttendance,
  offlineTypes,
  type User,
  type Command,
} from '../../../packages/domain/index.js';
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function sessionToken(header?: string) {
  assert(
    header && /^Bearer [A-Za-z0-9_-]{43}$/.test(header),
    'UNAUTHENTICATED',
    'Inicia sesión.',
    401,
  );
  return header!.slice(7);
}
export async function issueSession(user: User) {
  const session = await createSession(user);
  // Attendance runs after the connection above is released; a failure must never block sign-in.
  await clockInAtLogin(session.user).catch(() => console.error({ status: 'CLOCK_IN_FAILED' }));
  return session;
}
async function createSession(user: User) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const current = (await db.query('SELECT * FROM users WHERE id=$1 FOR SHARE', [user.id]))
      .rows[0];
    assert(
      current?.active && current.auth_version === user.auth_version,
      'UNAUTHENTICATED',
      'Cuenta o sesión desactivada.',
      401,
    );
    const accessToken = randomBytes(32).toString('base64url');
    const row = (
      await db.query(
        `INSERT INTO auth_sessions(token_hash,user_id,auth_version,expires_at) VALUES($1,$2,$3,now()+make_interval(hours=>$4)) RETURNING expires_at`,
        [digest(accessToken), current.id, current.auth_version, SESSION_HOURS],
      )
    ).rows[0];
    await db.query('DELETE FROM auth_sessions WHERE user_id=$1 AND expires_at<=now()', [
      current.id,
    ]);
    await db.query('COMMIT');
    return {
      access_token: accessToken,
      expires_at: row.expires_at,
      user: current,
      server_time: new Date().toISOString(),
    };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}
export async function revokeSession(header?: string) {
  const ended = (
    await pool.query('DELETE FROM auth_sessions WHERE token_hash=$1 RETURNING user_id', [
      digest(sessionToken(header)),
    ])
  ).rows[0];
  if (!ended) return;
  const user = (
    await pool.query('SELECT id,role,branch_id FROM users WHERE id=$1', [ended.user_id])
  ).rows[0];
  if (user) await clockOutAtLogout(user).catch(() => console.error({ status: 'CLOCK_OUT_FAILED' }));
}
export async function identity(header?: string): Promise<User> {
  const user = (
    await pool.query(
      "SELECT u.* FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND (s.expires_at IS NULL OR s.expires_at>now()) AND u.active AND s.auth_version=u.auth_version AND (u.role='superadmin' OR EXISTS(SELECT 1 FROM branches b WHERE b.id=u.branch_id AND b.active))",
      [digest(sessionToken(header))],
    )
  ).rows[0];
  assert(user, 'UNAUTHENTICATED', 'Sesión vencida o desactivada. Inicia sesión.', 401);
  return user;
}
export async function passwordAccounts(
  username: string,
  password: string,
  branchId?: string,
  userId?: string,
) {
  const rows = (
    await pool.query(
      `SELECT u.*,p.hash,(u.role='superadmin' OR EXISTS(SELECT 1 FROM branches b WHERE b.id=u.branch_id AND b.active)) AS branch_active
 FROM users u JOIN password_credentials p ON p.user_id=u.id
 WHERE username=$1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR u.branch_id=$2) AND ($3::uuid IS NULL OR u.id=$3)`,
      [
        username
          .trim()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase(),
        branchId || null,
        userId || null,
      ],
    )
  ).rows;
  const matches: User[] = [];
  if (!rows.length) await argon2.verify(await dummyHash, password);
  for (const row of rows) {
    const valid = await argon2.verify(row.hash, password);
    if (valid && row.active && row.branch_active) {
      const { hash: _, branch_active: __, ...user } = row;
      matches.push(user as User);
    }
  }
  assert(matches.length, 'INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos.', 401);
  return matches;
}
export async function checkPassword(
  username: string,
  password: string,
  branchId?: string,
  userId?: string,
) {
  const matches = await passwordAccounts(username, password, branchId, userId);
  assert(
    matches.length === 1,
    'BRANCH_REQUIRED',
    'Selecciona la sucursal en la que vas a trabajar.',
    409,
  );
  return matches[0];
}
const dummyHash = argon2.hash(randomBytes(32));
export function verifySignature(body: unknown, signature: string, jwk: object) {
  try {
    return verify(
      'sha256',
      Buffer.from(canonical(body)),
      { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64'),
    );
  } catch {
    return false;
  }
}
export async function issueGrant(
  user: User,
  deviceId: string,
  publicKey: object,
  registerNumber?: number | null,
) {
  const device = (
    await pool.query(
      'SELECT d.*,b.assignment_epoch,b.device_id AS assigned_device FROM devices d JOIN branches b ON b.id=d.branch_id WHERE d.id=$1',
      [deviceId],
    )
  ).rows[0];
  assert(device?.active, 'DEVICE_NOT_ASSIGNED', 'Este equipo no está registrado.', 403);
  assert(
    user.role === 'superadmin' || user.branch_id === device.branch_id,
    'DEVICE_BRANCH_MISMATCH',
    'Este equipo está registrado en otra sucursal. Usa un equipo de tu sucursal para preparar el acceso offline.',
    403,
  );
  const branch = (await pool.query('SELECT * FROM branches WHERE id=$1', [device.branch_id]))
    .rows[0];
  assert(branch?.active, 'BRANCH_INACTIVE', 'Esta sucursal fue eliminada.', 403);
  const id = randomUUID(),
    issued = new Date(),
    expires = null;
  const body = {
    grant_id: id,
    ...(registerNumber !== undefined ? { register_number: registerNumber } : {}),
    user_id: user.id,
    branch_id: device.branch_id,
    device_id: device.id,
    assignment_epoch: device.assignment_epoch,
    auth_version: user.auth_version,
    issued_at: issued.toISOString(),
    expires_at: null,
    ...(registerNumber != null ? { register_access: true } : {}),
    allowed_commands: offlineTypes.filter(
      (t) =>
        !t.startsWith('supplier.') ||
        (registerNumber === undefined
          ? device.assigned_device === device.id
          : registerNumber === branch.supplier_register),
    ),
    public_key: publicKey,
  };
  const keys = (await pool.query('SELECT * FROM server_keys WHERE id=1')).rows[0];
  const signature = sign('sha256', Buffer.from(canonical(body)), {
    key: createPrivateKey({ key: keys.private_jwk, format: 'jwk' }),
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  await pool.query('INSERT INTO grants VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
    id,
    user.id,
    device.id,
    device.branch_id,
    user.auth_version,
    body,
    signature,
    issued,
    expires,
  ]);
  return { body, signature, server_public_key: keys.public_jwk };
}
export async function deviceIdentity(header?: string) {
  assert(header?.startsWith('Device '), 'UNAUTHENTICATED', 'Transporte de equipo requerido.', 401);
  const row = (
    await pool.query(
      'SELECT d.* FROM device_sessions s JOIN devices d ON d.id=s.device_id WHERE s.token_hash=$1 AND s.expires_at>now() AND d.active',
      [digest(header!.slice(7))],
    )
  ).rows[0];
  assert(row, 'UNAUTHENTICATED', 'Transporte vencido.', 401);
  return row;
}
// Sales already charged are real money: one signed before the account changed (new password,
// deactivated or deleted) is accepted when it arrives later. Everything else, and any sale made
// after the change, still goes to review.
export async function accountCovers(
  db: Pick<pg.PoolClient, 'query'>,
  account: { active: boolean; auth_version: number },
  grantedVersion: number,
  command: Command,
) {
  if (account.active && account.auth_version === grantedVersion) return true;
  if (command.type !== 'sale.create') return false;
  return !!(
    await db.query(
      'SELECT 1 FROM user_auth_versions WHERE user_id=$1 AND auth_version=$2 AND ended_at>$3',
      [command.actor_user_id, grantedVersion, command.occurred_at],
    )
  ).rowCount;
}
export async function validateCommand(command: Command, deviceId: string) {
  const { signature, ...body } = command;
  const grant = (
    await pool.query(
      'SELECT g.*,u.active,u.role,u.auth_version AS current_auth_version FROM grants g JOIN users u ON u.id=g.user_id WHERE g.id=$1',
      [command.grant_id],
    )
  ).rows[0];
  assert(
    grant &&
      grant.device_id === deviceId &&
      body.device_id === deviceId &&
      grant.user_id === body.actor_user_id &&
      grant.branch_id === body.branch_id,
    'FORBIDDEN',
    'Concesión ajena o desconocida.',
    403,
  );
  assert(
    signature && verifySignature(body, signature, grant.body.public_key),
    'FORBIDDEN',
    'Firma de captura inválida.',
    403,
  );
  assert(
    grant.body.allowed_commands.includes(command.type) || isAttendance(command.type),
    'FORBIDDEN',
    'Operación no autorizada.',
    403,
  );
  const branch = (
    await pool.query('SELECT active,register_count FROM branches WHERE id=$1', [command.branch_id])
  ).rows[0];
  assert(
    branch?.active,
    'REQUIRES_ADMIN_REVIEW',
    'La sucursal fue eliminada; conserva la captura para revisión.',
  );
  // Without Internet a person may work at any register of the store, not only the one this access
  // was prepared for; administrators also at the virtual one that comes after them.
  if (command.type === 'cut.create' || command.type === 'sale.create') {
    const register = Number(command.payload.register_number);
    assert(
      (grant.body.register_number != null && register === grant.body.register_number) ||
        (Number.isInteger(register) &&
          register >= 1 &&
          register <= branch.register_count + (grant.role === 'employee' ? 0 : 1)),
      'FORBIDDEN',
      'La captura debe corresponder a una caja de la sucursal.',
      403,
    );
  }
  const occurred = Date.parse(command.occurred_at);
  assert(
    Number.isFinite(occurred) &&
      occurred >= +grant.issued_at &&
      (grant.expires_at === null || occurred < +grant.expires_at) &&
      occurred <= Date.now() + 60_000,
    'REQUIRES_ADMIN_REVIEW',
    'La hora de captura requiere revisión.',
  );
  assert(
    await accountCovers(
      pool,
      { active: grant.active, auth_version: grant.current_auth_version },
      grant.auth_version,
      command,
    ),
    'REQUIRES_ADMIN_REVIEW',
    'La cuenta cambió; conserva el pendiente para revisión.',
  );
  return grant;
}
// A failed sign-in is written to the audit log when the name points to exactly one account.
export async function recordFailedLogin(username: string, branchId?: string) {
  const accounts = (
    await pool.query(
      `SELECT id,branch_id FROM users WHERE username=$1 AND deleted_at IS NULL AND branch_id IS NOT NULL
       AND ($2::uuid IS NULL OR branch_id=$2)`,
      [
        username
          .trim()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase(),
        branchId && branchId !== 'owner' ? branchId : null,
      ],
    )
  ).rows;
  if (accounts.length !== 1) return;
  await transaction(accounts[0].branch_id, (db) =>
    writeAudit(db, accounts[0].branch_id, accounts[0].id, 'auth.login_failed', {}),
  );
}
// Expired sessions and device passes are useless; without this they would pile up forever.
export async function purgeExpiredSessions() {
  await pool.query("DELETE FROM device_sessions WHERE expires_at<now()-interval '1 day'");
  await pool.query("DELETE FROM device_challenges WHERE expires_at<now()-interval '1 day'");
  await pool.query("DELETE FROM auth_sessions WHERE expires_at<now()-interval '1 day'");
}
