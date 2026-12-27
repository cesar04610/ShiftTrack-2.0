import Dexie, { type Table } from 'dexie';
import {
  canonical,
  assert,
  cents,
  localTime,
  cutAmounts,
  shiftLabel,
  shiftBusinessDate,
  isAttendance,
  type Command,
  type User,
} from '../../../packages/domain/index.js';
import {
  request,
  onlineLogin,
  logoutSession,
  hasOnlineSession,
  probe,
  ApiError,
  isTemporary,
  serverClock,
} from './api';
type Meta = { id: string; value: any };
export type Pending = {
  id: string;
  command: Command;
  state: 'pending' | 'sending' | 'confirmed' | 'needs_review' | 'blocked';
  message?: string;
  result?: any;
};
type Prepared = {
  username: string;
  user: User;
  grant: any;
  salt: string;
  iv: string;
  encrypted: string;
  lastWall: number;
  offset: number;
};
class LocalDB extends Dexie {
  meta!: Table<Meta, string>;
  users!: Table<Prepared, string>;
  outbox!: Table<Pending, string>;
  caches!: Table<Meta, string>;
  media!: Table<{ id: string; blob: Blob; confirmed: boolean }, string>;
  constructor() {
    super('shifttrack-v1');
    this.version(1).stores({ meta: 'id', users: 'username', outbox: 'id,state', caches: 'id' });
    this.version(2).stores({ media: 'id' });
  }
}
export const db = new LocalDB();
const bytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const b64 = (data: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(data)));
const encoding = new TextEncoder();
let privateKey: CryptoKey | null = null,
  session: Prepared | null = null,
  clockAnchor: { server: number; mono: number; wall: number } | null = null;
const anchorAt = (server: number) => ({ server, mono: performance.now(), wall: Date.now() });
// Time since the anchor. A phone that sleeps stops its running counter but not its clock, and a
// clock that is set back does not stop the counter: the larger of both is the real one.
const anchoredNow = (a: NonNullable<typeof clockAnchor>) =>
  a.server + Math.max(performance.now() - a.mono, Date.now() - a.wall);
// Every answer of the server says its time (in whole seconds): a computer whose clock was changed
// is corrected by itself. Small differences stay, so captures keep their order.
serverClock.heard = (at, took) => {
  const now = clockAnchor && anchoredNow(clockAnchor);
  if (now === null || now < at - 2000 || now > at + 3000 + took) clockAnchor = anchorAt(at + 500);
};
// Counts what is captured or confirmed, to notice a copy of the server that was already on its way.
let changes = 0;
let releaseWriter: (() => void) | null = null;
const curve = { name: 'ECDSA', namedCurve: 'P-256' };
async function passwordKey(password: string, salt: Uint8Array) {
  const material = await crypto.subtle.importKey(
    'raw',
    encoding.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: 310000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
async function signature(body: unknown, key: CryptoKey) {
  return b64(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      encoding.encode(canonical(body)),
    ),
  );
}
export async function getDevice(branchId?: string) {
  branchId ||= session?.user.branch_id || onlineCredentials?.user.branch_id || undefined;
  if (branchId) {
    const scoped = await db.meta.get(`device:${branchId}`);
    if (scoped) return scoped.value;
  }
  let stored = await db.meta.get('device');
  if (stored) return stored.value;
  const pair = await crypto.subtle.generateKey(curve, false, ['sign', 'verify']);
  const device = {
    id: crypto.randomUUID(),
    private_key: pair.privateKey,
    public_key: await crypto.subtle.exportKey('jwk', pair.publicKey),
  };
  await db.meta.put({ id: 'device', value: device });
  return device;
}
async function activateWriter() {
  if (releaseWriter) return;
  assert(
    navigator.locks,
    'UNSUPPORTED',
    'Este navegador no admite exclusión de pestañas. Usa Chrome o Edge.',
  );
  await new Promise<void>((resolve, reject) => {
    navigator.locks
      .request('shifttrack-active-employee', { ifAvailable: true }, async (lock) => {
        if (!lock) {
          reject(
            new Error(
              'Otra pestaña tiene la sesión operativa abierta. Ciérrala antes de continuar.',
            ),
          );
          return;
        }
        await new Promise<void>((done) => {
          releaseWriter = done;
          resolve();
        });
      })
      .catch(reject);
  });
}
let onlineCredentials: { user: User; password: string } | null = null;
// Who signed in without Internet, to connect again by itself when it returns. Memory only.
let offlineCredentials: { user: User; password: string; refused?: boolean } | null = null;
// Changes at every sign-out: work that was on its way for the previous person is dropped.
let signedIn = 0;
async function prepareEmployee(user: User, password: string, branchId = user.branch_id!) {
  user = { ...user, branch_id: branchId };
  const turn = signedIn;
  const device = await getDevice(user.branch_id!);
  const username = user.username;
  await activateWriter();
  const pair = await crypto.subtle.generateKey(curve, true, ['sign', 'verify']);
  try {
    const grant = await request('/devices/user-grants', {
      device_id: device.id,
      branch_id: branchId,
      password,
      public_key: await crypto.subtle.exportKey('jwk', pair.publicKey),
    });
    const serverKey = await crypto.subtle.importKey('jwk', grant.server_public_key, curve, false, [
      'verify',
    ]);
    assert(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        serverKey,
        bytes(grant.signature),
        encoding.encode(canonical(grant.body)),
      ),
      'BAD_GRANT',
      'No se pudo verificar la autorización del servidor.',
    );
    const salt = crypto.getRandomValues(new Uint8Array(16)),
      iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await passwordKey(password, salt),
      jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      encoding.encode(JSON.stringify({ key: jwk, check: 'shifttrack-v1' })),
    );
    const prepared: Prepared = {
      username,
      user,
      grant,
      salt: b64(salt),
      iv: b64(iv),
      encrypted: b64(encrypted),
      lastWall: Date.now(),
      offset: Date.parse(grant.body.issued_at) - Date.now(),
    };
    await db.users.put({ ...prepared, username: `${user.branch_id}:${username}` });
    const legacy = await db.users.get(username);
    if (legacy?.user.id === user.id) await db.users.delete(username);
    assert(turn === signedIn, 'SIGNED_OUT', 'La sesión se cerró.');
    // Together: a sale being signed right now uses either the previous access or this one.
    session = prepared;
    privateKey = pair.privateKey;
    clockAnchor = anchorAt(Date.parse(grant.body.issued_at));
    await db.meta.put({ id: 'wall-highwater', value: Date.now() });
    await navigator.storage?.persist();
  } catch (e) {
    // A valid online session does not require an offline grant on this device.
    if (
      e instanceof ApiError &&
      (e.code === 'DEVICE_NOT_ASSIGNED' || e.code === 'DEVICE_BRANCH_MISMATCH')
    ) {
      session = null;
      privateKey = null;
      releaseWriter?.();
      releaseWriter = null;
    } else throw e;
  }
}
export function preparedRegister(): number | undefined {
  return session?.grant.body.register_number ?? undefined;
}
// Supplier payments follow one chain of balances, so they need the access of that register, which
// is only given with Internet. Selling and cuts work at any register.
export function suppliersPrepared() {
  return !!session?.grant.body.allowed_commands.includes('supplier.ticket.create');
}
export async function selectRegister(
  registerNumber: number,
  connected: boolean,
  requestedBranch?: string,
) {
  if (!connected) {
    assert(
      session && privateKey && (!requestedBranch || session.user.branch_id === requestedBranch),
      'REGISTER_NOT_PREPARED',
      'Se fue la conexión antes de elegir caja. Cierra sesión y vuelve a entrar para trabajar sin Internet.',
    );
    await trustedNow();
    return { prepared: true };
  }
  const branchId = requestedBranch || onlineCredentials?.user.branch_id || session?.user.branch_id;
  const device = await getDevice(branchId || undefined);
  const alreadyWriter = !!releaseWriter;
  await activateWriter();
  try {
    const lease = await request('/registers/select', {
      register_number: registerNumber,
      branch_id: branchId,
      device_id: device.id,
      public_key: device.public_key,
    });
    if (branchId && lease.device_id)
      await db.meta.put({ id: `device:${branchId}`, value: { ...device, id: lease.device_id } });
    if (onlineCredentials) {
      const credentials = onlineCredentials;
      await prepareEmployee(credentials.user, credentials.password, branchId || undefined);
      if (credentials.user.role === 'employee') onlineCredentials = null;
    } else
      assert(
        !session || preparedRegister() === registerNumber,
        'REGISTER_NOT_PREPARED',
        'Inicia sesión de nuevo para preparar otra caja.',
      );
    return { prepared: !!session };
  } catch (error) {
    if (!alreadyWriter) {
      releaseWriter?.();
      releaseWriter = null;
    }
    throw error;
  }
}

export async function leaveRegister(branchId: string, connected: boolean) {
  if (connected) await request('/registers/select', { branch_id: branchId, register_number: null });
  privateKey = null;
  session = null;
  releaseWriter?.();
  releaseWriter = null;
}

export async function login(username: string, password: string, branchId?: string) {
  username = username.trim().toLowerCase();
  const connected = await probe();
  if (connected) {
    // An entry captured without Internet must arrive before this sign-in, or the server would
    // count two entries for the same shift.
    const waiting = (await db.outbox.toArray()).some(
      (x) => isAttendance(x.command.type) && (x.state === 'pending' || x.state === 'sending'),
    );
    if (waiting)
      await Promise.race([
        sync().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 8_000)),
      ]);
  }
  try {
    // Without an answer from the server nobody waits: this computer already knows the person.
    if (!connected && (await db.users.toArray()).some((p) => p.user.username === username))
      throw new ApiError('NETWORK', 'No se pudo conectar con el servidor.');
    const result = await onlineLogin(username, password, branchId),
      device = await getDevice();
    const user = result.user as User;
    clockAnchor = anchorAt(Date.parse(result.server_time));
    onlineCredentials = { user, password };
    offlineCredentials = null;
    session = null;
    privateKey = null;
    return {
      user,
      prepared: !!session,
      offline: false,
      sessionEnd: result.expires_at ? Date.parse(result.expires_at) : null,
    };
  } catch (e) {
    if (!(e instanceof ApiError && e.code === 'NETWORK')) {
      await logout();
      throw e;
    }
    const saved = (await db.users.toArray()).filter((p) => p.user.username === username);
    const byBranch = new Map<string, Prepared>();
    for (const p of saved) {
      const key = p.user.branch_id!;
      if (!byBranch.has(key) || p.username.includes(':')) byBranch.set(key, p);
    }
    if (!branchId && byBranch.size > 1) {
      const branches = [];
      for (const [id, p] of byBranch) {
        const snapshot = (await db.caches.get(`snapshot:${id}:${p.user.id}`))?.value;
        branches.push({ id, name: snapshot?.branch.name || id });
      }
      throw new ApiError('BRANCH_REQUIRED', 'Selecciona la sucursal en la que vas a trabajar.', {
        branches,
      });
    }
    const prepared = branchId ? byBranch.get(branchId) : byBranch.values().next().value;
    assert(
      prepared,
      'NOT_PREPARED',
      'Este empleado necesita iniciar sesión con conexión en este equipo.',
    );
    const attempts = (await db.meta.get(`attempts:${username}`))?.value || { count: 0, until: 0 };
    assert(
      Date.now() >= attempts.until,
      'RATE_LIMIT',
      'Espera un minuto antes de volver a intentar.',
    );
    try {
      const key = await passwordKey(password, bytes(prepared.salt));
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes(prepared.iv) },
        key,
        bytes(prepared.encrypted),
      );
      const data = JSON.parse(new TextDecoder().decode(plain));
      assert(data.check === 'shifttrack-v1', 'INVALID_CREDENTIALS', 'Contraseña incorrecta.');
      privateKey = await crypto.subtle.importKey('jwk', data.key, curve, false, ['sign']);
    } catch {
      const count = attempts.count + 1;
      await db.meta.put({
        id: `attempts:${username}`,
        value: { count, until: count >= 5 ? Date.now() + 60_000 : 0 },
      });
      throw new Error('Usuario o contraseña incorrectos.');
    }
    session = prepared;
    clockAnchor = null;
    try {
      await trustedNow();
      await activateWriter();
    } catch (e) {
      privateKey = null;
      session = null;
      throw e;
    }
    await db.meta.put({ id: `attempts:${username}`, value: { count: 0, until: 0 } });
    offlineCredentials = { user: prepared.user, password };
    return { user: prepared.user, prepared: true, offline: true, sessionEnd: null };
  }
}
export const reconnectRefused = () => !!offlineCredentials?.refused;
let reconnecting: Promise<{ sessionEnd: number | null } | null> | null = null;
// The Internet returned for someone who signed in without it: opens their session while they keep
// working with the access of this computer.
export function reconnect() {
  const credentials = offlineCredentials;
  if (!credentials || credentials.refused || hasOnlineSession()) return Promise.resolve(null);
  return (reconnecting ||= (async () => {
    try {
      const { user, password } = credentials;
      const result = await onlineLogin(
        user.username,
        password,
        user.role === 'superadmin' ? 'owner' : user.branch_id!,
        (signed) => offlineCredentials === credentials && signed.id === user.id,
      );
      if (!result) return null;
      onlineCredentials = { user: { ...result.user, branch_id: user.branch_id }, password };
      offlineCredentials = null;
      return { sessionEnd: result.expires_at ? Date.parse(result.expires_at) : null };
    } catch (e) {
      // The password or the account changed meanwhile: what is captured now would be rejected.
      if (e instanceof ApiError && e.code === 'INVALID_CREDENTIALS') {
        credentials.refused = true;
        return null;
      }
      throw e;
    } finally {
      reconnecting = null;
    }
  })());
}
const tracked = (user: User) => !!user.branch_id && user.role !== 'superadmin';
// Signing in without Internet records the entry on this computer. Restarting in the middle of a
// shift continues the same entry, as signing in does with Internet.
export async function clockIn(user: User, branchId: string) {
  if (!tracked(user)) return;
  const cached = (await db.caches.get(`snapshot:${branchId}:${user.id}`))?.value,
    now = Date.now();
  const last = (cached?.clock || [])
    .filter((r: any) => r.user_id === user.id && Date.parse(r.clock_in) <= now)
    .sort((a: any, b: any) => Date.parse(b.clock_in) - Date.parse(a.clock_in))[0];
  const continues =
    last &&
    now - Date.parse(last.clock_in) < 9 * 3_600_000 &&
    (!last.clock_out || now - Date.parse(last.clock_out) < 15 * 60_000) &&
    !(cached.cuts || []).some(
      (c: any) =>
        c.clock_record_id === last.id ||
        (c.user_id === user.id &&
          !c.clock_record_id &&
          Date.parse(c.occurred_at) >= Date.parse(last.clock_in)),
    );
  await enqueue('clock.in', { id: continues ? last.id : crypto.randomUUID() }, user, branchId);
}
export async function clockOut(user: User, branchId: string) {
  if (!tracked(user) || !session || !privateKey) return;
  await enqueue('clock.out', { id: crypto.randomUUID() }, user, branchId);
}
function applyClock(clock: any[], c: Command, zone: string) {
  if (c.type === 'clock.in') {
    const entry = clock.find((r) => r.id === c.payload.id);
    if (entry) entry.clock_out = null;
    else
      clock.push({
        id: c.payload.id,
        branch_id: c.branch_id,
        user_id: c.actor_user_id,
        business_date: shiftBusinessDate(c.occurred_at, zone),
        clock_in: c.occurred_at,
        clock_out: null,
      });
  } else {
    const open = clock.filter((r) => r.user_id === c.actor_user_id && !r.clock_out);
    for (const entry of open) entry.clock_out = c.occurred_at;
  }
}
// What this computer needs to open and sell without Internet, and who can already do it.
export async function offlineReadiness(branchId: string) {
  const people = [];
  for (const p of await db.users.toArray()) {
    if (p.user.branch_id !== branchId) continue;
    people.push({
      user_id: p.user.id,
      auth_version: Number(p.grant.body.auth_version),
      prepared_at: p.grant.body.issued_at as string,
      ready: !!(await db.caches.get(`snapshot:${branchId}:${p.user.id}`)),
    });
  }
  return {
    app: !!navigator.serviceWorker?.controller,
    products: (await loadCatalog(branchId).catch(() => [])).length,
    protected: (await navigator.storage?.persisted?.().catch(() => false)) || false,
    people,
  };
}
export async function trustedNow() {
  assert(
    session && privateKey,
    'NOT_PREPARED',
    'Selecciona tu caja con conexión para preparar este equipo.',
  );
  const wall = Date.now(),
    high = (await db.meta.get('wall-highwater'))?.value || session.lastWall;
  // With the server's time known, the clock of this computer does not matter.
  assert(
    clockAnchor || wall >= high - 2000,
    'CLOCK_CHANGED',
    'El reloj retrocedió. Necesitas validar con conexión.',
  );
  const known = !!clockAnchor,
    now = clockAnchor ? anchoredNow(clockAnchor) : wall + session.offset;
  assert(
    now >= Date.parse(session.grant.body.issued_at) &&
      (session.grant.body.expires_at === null || now < Date.parse(session.grant.body.expires_at)),
    'GRANT_EXPIRED',
    'Este acceso anterior venció. Inicia sesión con conexión para actualizarlo; los pendientes se conservan.',
  );
  await db.meta.put({ id: 'wall-highwater', value: known ? wall : Math.max(high, wall) });
  return new Date(now).toISOString();
}
export function expiresAt() {
  return session?.grant.body.expires_at as string | undefined;
}
export async function logout() {
  signedIn++;
  onlineCredentials = null;
  offlineCredentials = null;
  privateKey = null;
  session = null;
  clockAnchor = null;
  releaseWriter?.();
  releaseWriter = null;
  await logoutSession();
}
export async function snapshot(user: User, branchId: string, refresh = true) {
  const device = await getDevice(branchId),
    key = `snapshot:${branchId}:${user.id}`;
  if (refresh) {
    try {
      let data: any = null;
      // Something captured or confirmed while the copy was on its way is missing in it: ask again.
      let since = changes,
        tries = 0,
        unchanged = false;
      do {
        since = changes;
        // `copy` names the exact answer that is saved here, and is dropped as soon as something is
        // captured on it. If the server still has the same one, it does not send it again.
        const saved = (await db.caches.get(key))?.value;
        const answer = await request(
          `/snapshot?branch_id=${branchId}&device_id=${device.id}${saved?.copy ? `&copy=${saved.copy}` : ''}`,
        );
        unchanged = !!answer.unchanged;
        data = unchanged ? saved : answer;
      } while (changes !== since && ++tries < 3);
      await navigator.locks.request('shifttrack-write', async () => {
        const pending = (await db.outbox.toArray()).filter(
          (x) => x.state !== 'confirmed' && x.command.branch_id === branchId,
        );
        const previous = (await db.caches.get(key))?.value;
        for (const row of pending.filter((x) => x.command.actor_user_id === user.id)) {
          const c = row.command,
            p = c.payload;
          if (c.type === 'task.complete') {
            const task = data.tasks.find((t: any) => t.id === p.id);
            if (task) {
              task.completed_at = c.occurred_at;
              task.note = p.note || '';
            }
          }
          if (c.type === 'cut.create' && !data.cuts.some((x: any) => x.id === p.id)) {
            const local = previous?.cuts.find((x: any) => x.id === p.id);
            if (local) data.cuts.push(local);
          }
          if (c.type === 'shortage.create' && !data.shortages.some((x: any) => x.id === p.id)) {
            const local = previous?.shortages.find((x: any) => x.id === p.id);
            if (local) data.shortages.push(local);
          }
          if (isAttendance(c.type)) applyClock(data.clock, c, data.branch.timezone);
          if (c.type === 'sale.create' && data.sales && !data.sales.some((x: any) => x.id === p.id))
            data.sales.push(localSale(c));
        }
        if (pending.length || changes !== since) delete data.copy;
        if (!unchanged || !data.copy) await db.caches.put({ id: key, value: data });
        // An old balance here would make the server reject the next payment.
        if (changes === since && !pending.some((x) => x.command.type.startsWith('supplier.')))
          await db.caches.put({
            id: `box:${branchId}`,
            value: {
              branch: data.branch,
              suppliers: data.suppliers,
              tickets: data.tickets || [],
              shifts: data.shifts || [],
            },
          });
      });
      // Last and outside the lock: it may take long, and captures do not wait for it.
      if (data.catalog) await refreshCatalog(branchId, data.catalog.version).catch(() => {});
    } catch (e) {
      if (!(
        e instanceof ApiError &&
        (e.code === 'NETWORK' || (e.code === 'UNAUTHENTICATED' && session?.user.id === user.id))
      ))
        throw e;
    }
  }
  const cached = (await db.caches.get(key))?.value;
  assert(cached, 'NO_CACHE', 'Conecta para descargar los datos de esta sucursal.');
  const box = (await db.caches.get(`box:${branchId}`))?.value;
  // Shared box data is visible only to the designated device's employee or an administrator.
  if (
    box &&
    (user.role !== 'employee' ||
      (session?.grant.body.register_access
        ? session.grant.body.register_number === box.branch.supplier_register
        : box.branch.device_id === device.id))
  )
    return { ...cached, ...box };
  return cached;
}
export async function enqueue(
  type: Command['type'],
  payload: Record<string, string>,
  user: User,
  branchId: string,
  photo?: Blob,
) {
  assert(
    session && privateKey,
    'NOT_PREPARED',
    'Selecciona tu caja con conexión para preparar el acceso antes de registrar movimientos.',
  );
  assert(
    session?.user.id === user.id && session.user.branch_id === branchId,
    'FORBIDDEN',
    'La sesión no corresponde a esta sucursal.',
  );
  // The access may be renewed while this is being signed: keep the one it started with.
  const access = session,
    signingKey = privateKey;
  assert(
    access.grant.body.allowed_commands.includes(type) || isAttendance(type),
    'FORBIDDEN',
    'Operación no preparada en este equipo.',
  );
  const occurred_at = await trustedNow(),
    device = await getDevice(branchId);
  return navigator.locks.request('shifttrack-write', async () => {
    const box = (await db.caches.get(`box:${branchId}`))?.value;
    assert(box, 'NO_CACHE', 'Conecta para preparar los datos de caja.');
    const b = structuredClone(box.branch),
      supplier = type.startsWith('supplier.'),
      id = crypto.randomUUID();
    if (photo) {
      assert(
        photo.size > 0 && photo.size <= 5 * 1024 * 1024,
        'INVALID_IMAGE',
        'Fotografía de máximo 5 MiB.',
      );
      payload.media_id = crypto.randomUUID();
      payload.media_hash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', await photo.arrayBuffer())),
      )
        .map((x) => x.toString(16).padStart(2, '0'))
        .join('');
    }
    const pending = (await db.outbox.toArray()).filter(
      (x) =>
        x.state !== 'confirmed' &&
        x.command.branch_id === branchId &&
        x.command.type.startsWith('supplier.'),
    );
    if (supplier)
      assert(
        !pending.some((x) => x.state === 'needs_review' || x.state === 'blocked'),
        'REQUIRES_ADMIN_REVIEW',
        'Hay una captura de la caja de proveedores que el servidor rechazó. Un administrador debe revisarla en este equipo, en el recuadro de operaciones que requieren revisión, antes de seguir operando la caja.',
      );
    const date = localTime(occurred_at, b.timezone).date;
    if (supplier) {
      assert(
        !b.pause_token && !b.local_paused,
        'BOX_PAUSED',
        'Caja detenida para corrección administrativa. Conecta para recibir la nueva versión.',
      );
      assert(
        (access.grant.body.register_access
          ? access.grant.body.register_number === b.supplier_register
          : b.device_id === device.id) && b.assignment_epoch === access.grant.body.assignment_epoch,
        'DEVICE_NOT_ASSIGNED',
        'Este equipo no administra esta caja.',
      );
      assert(
        b.initialized,
        'OPENING_REQUIRED',
        'El administrador debe registrar los saldos de arranque.',
      );
      if (
        b.active_shift &&
        b.active_shift.business_date.slice(0, 10) !== date &&
        type !== 'supplier.shift.reconcile'
      )
        throw new Error('Cuenta el efectivo y reconcilia el turno pendiente del día anterior.');
    }
    let balance = BigInt(b.balance_cents);
    if (type === 'supplier.shift.open') {
      assert(!b.active_shift, 'SHIFT_OPEN', 'Ya hay un responsable en la caja.');
      payload.previous_close_id = b.last_closed_shift || '';
      b.active_shift = {
        id: payload.id,
        actor_user_id: user.id,
        business_date: date,
        opened_at: occurred_at,
        opening_cents: balance.toString(),
      };
    } else if (type === 'supplier.shift.close' || type === 'supplier.shift.reconcile') {
      assert(b.active_shift, 'NO_SHIFT', 'No hay turno abierto.');
      assert(
        type === 'supplier.shift.reconcile' || b.active_shift.actor_user_id === user.id,
        'FORBIDDEN',
        'Solo el responsable cierra su turno.',
      );
      if (type === 'supplier.shift.reconcile')
        assert(
          b.active_shift.business_date.slice(0, 10) < date,
          'FORBIDDEN',
          'Solo reconcilia un turno del día anterior.',
        );
      const amount = cents(payload.counted_cents);
      assert(amount >= 0n, 'INVALID_AMOUNT', 'Conteo inválido.');
      box.shifts = [
        ...box.shifts,
        {
          ...b.active_shift,
          closed_at: occurred_at,
          expected_cents: balance.toString(),
          counted_cents: amount.toString(),
          difference_cents: (amount - balance).toString(),
        },
      ];
      b.last_closed_shift = b.active_shift.id;
      b.active_shift = null;
      balance = amount;
    } else if (
      type === 'supplier.ticket.create' ||
      type === 'supplier.balance.add' ||
      type === 'supplier.ticket.void'
    ) {
      assert(
        b.active_shift?.actor_user_id === user.id,
        'FORBIDDEN',
        'Abre tu turno o recibe el relevo primero.',
      );
      if (type === 'supplier.ticket.void') {
        const ticket = box.tickets.find((x: any) => x.id === payload.id);
        assert(
          ticket &&
            !ticket.voided &&
            ticket.actor_user_id === user.id &&
            ticket.shift_id === b.active_shift.id,
          'FORBIDDEN',
          'No puedes anular este ticket.',
        );
        assert(
          Date.parse(occurred_at) - Date.parse(ticket.occurred_at) <= 300_000,
          'REQUIRES_ADMIN_REVIEW',
          'La anulación propia vence a los cinco minutos.',
        );
        assert(payload.reason?.trim(), 'REASON_REQUIRED', 'Escribe el motivo.');
        ticket.voided = true;
        ticket.void_reason = payload.reason;
        balance += BigInt(ticket.amount_cents);
      } else {
        const amount = cents(payload.amount_cents);
        assert(amount > 0n, 'INVALID_AMOUNT', 'El importe debe ser positivo.');
        balance += type === 'supplier.balance.add' ? amount : -amount;
        if (type === 'supplier.ticket.create')
          box.tickets.push({
            ...payload,
            shift_id: b.active_shift.id,
            actor_user_id: user.id,
            occurred_at,
            voided: false,
          });
      }
    } else if (type === 'supplier.create')
      box.suppliers.push({
        id: payload.id,
        company: payload.company,
        representative: payload.representative,
        phone: payload.phone,
        product_type: payload.product_type,
        active: true,
      });
    const command: Command = {
      operation_id: id,
      schema_version: 1,
      type,
      branch_id: branchId,
      device_id: device.id,
      actor_user_id: user.id,
      grant_id: access.grant.body.grant_id,
      assignment_epoch: access.grant.body.assignment_epoch,
      device_seq: supplier ? Number(b.device_seq) + 1 : 0,
      expected_version: b.version,
      occurred_at,
      depends_on: supplier && pending.length ? [pending.at(-1)!.id] : [],
      payload,
    };
    let cutClock: any = null;
    if (type === 'cut.create') {
      const cached = (await db.caches.get(`snapshot:${branchId}:${user.id}`))?.value;
      cutClock = (cached?.clock || [])
        .filter(
          (r: any) => r.user_id === user.id && Date.parse(r.clock_in) <= Date.parse(occurred_at),
        )
        .sort((a: any, b: any) => Date.parse(b.clock_in) - Date.parse(a.clock_in))[0];
      assert(
        cutClock,
        'CLOCK_REQUIRED',
        'Inicia sesión con conexión para registrar tu entrada antes de guardar el corte.',
      );
      assert(
        !(cached?.cuts || []).some(
          (r: any) =>
            r.clock_record_id === cutClock.id ||
            (!r.clock_record_id && Date.parse(r.occurred_at) >= Date.parse(cutClock.clock_in)),
        ),
        'DUPLICATE_BUSINESS_RECORD',
        'Este registro de entrada ya tiene un corte.',
      );
      payload.clock_record_id = cutClock.id;
      cutAmounts(payload.sales_cents, payload.card_cents, payload.declared_cents);
    }
    command.signature = await signature(command, signingKey);
    if (supplier) {
      b.balance_cents = balance.toString();
      b.version = (BigInt(b.version) + 1n).toString();
      b.device_seq = command.device_seq;
      box.branch = b;
    }
    changes++;
    await db.transaction('rw', db.outbox, db.caches, db.media, async () => {
      await db.outbox.add({ id, command, state: 'pending' });
      if (supplier) await db.caches.put({ id: `box:${branchId}`, value: box });
      if (photo) await db.media.add({ id: payload.media_id, blob: photo, confirmed: false });
      const key = `snapshot:${branchId}:${user.id}`,
        cached = (await db.caches.get(key))?.value;
      if (cached) {
        if (type === 'task.complete') {
          const task = cached.tasks.find((t: any) => t.id === payload.id);
          assert(task?.user_id === user.id, 'FORBIDDEN', 'Tarea ajena.');
          task.completed_at = occurred_at;
          task.note = payload.note || '';
          task.media_id = payload.media_id;
        }
        if (type === 'shortage.create')
          cached.shortages.push({ ...payload, actor_user_id: user.id, occurred_at });
        if (type === 'sale.create') (cached.sales ||= []).push(localSale(command));
        if (isAttendance(type)) applyClock((cached.clock ||= []), command, b.timezone);
        if (type === 'cut.create')
          cached.cuts.push({
            ...payload,
            user_id: user.id,
            business_date: shiftBusinessDate(cutClock.clock_in, b.timezone),
            label: shiftLabel(cutClock.clock_in, b.timezone),
            clock_record_id: cutClock.id,
            ...cutAmounts(payload.sales_cents, payload.card_cents, payload.declared_cents),
            occurred_at,
          });
        // It no longer is what the server sent.
        delete cached.copy;
        await db.caches.put({ id: key, value: cached });
      }
    });
    return id;
  });
}
let syncing: Promise<void> | null = null,
  syncAgain = false;
// Something captured while another round is being sent goes right after it, not 30 seconds later.
export function sync(): Promise<void> {
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  syncing = (async () => {
    do {
      syncAgain = false;
      await syncOnce();
    } while (syncAgain);
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}
async function syncOnce() {
  // A capture whose dependency was still pending is sent again: the dependency may be confirmed now.
  const allRows = (await db.outbox.toArray()).filter(
    (x) => x.state === 'pending' || x.state === 'sending' || x.state === 'blocked',
  );
  const current = await getDevice();
  const known = (await db.meta.toArray())
    .filter((x) => x.id === 'device' || x.id.startsWith('device:'))
    .map((x) => x.value);
  const devices = Array.from(new Map([current, ...known].map((x) => [x.id, x])).values());
  for (const device of devices) {
    const rows = allRows.filter((x) => x.command.device_id === device.id);
    if (
      !rows.length &&
      !(await db.caches.toArray()).some(
        (x) =>
          x.id.startsWith('box:') &&
          (x.value.branch.device_id === device.id ||
            (device.id === current.id &&
              session?.grant.body.register_access &&
              session.grant.body.register_number === x.value.branch.supplier_register)),
      )
    )
      continue;
    const challenge = await request('/devices/challenge', { device_id: device.id });
    const transportSession = await request('/devices/session', {
      id: challenge.id,
      signature: await signature(challenge, device.private_key),
    });
    // UUIDs are not sortable by creation time; suppliers use their durable stream sequence.
    rows.sort(
      (a, b) =>
        a.command.occurred_at.localeCompare(b.command.occurred_at) ||
        a.command.device_seq - b.command.device_seq,
    );
    // Photos go last and one by one: a slow or rejected one does not hold the sales.
    const withPhoto = new Set<string>();
    for (const row of rows) {
      const id = row.command.payload.media_id,
        image = id && (await db.media.get(id));
      if (image && !image.confirmed) withPhoto.add(row.id);
    }
    rows.sort((a, b) => Number(withPhoto.has(a.id)) - Number(withPhoto.has(b.id)));
    // Up to 20 commands per request, and fewer when sales with many lines would exceed its size.
    for (let i = 0; i < rows.length;) {
      const batch: Pending[] = [];
      for (let size = 0; i < rows.length && batch.length < 20; i++) {
        size += JSON.stringify(rows[i].command).length;
        if (batch.length && (size > 80_000 || withPhoto.has(rows[i].id))) break;
        batch.push(rows[i]);
      }
      await db.outbox.bulkPut(batch.map((x) => ({ ...x, state: 'sending' })));
      const photo = batch.find((x) => withPhoto.has(x.id));
      if (photo) {
        const id = photo.command.payload.media_id,
          image = (await db.media.get(id))!;
        try {
          const data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve((reader.result as string).split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(image.blob);
          });
          const ack = await request(
            '/media/upload',
            { command: photo.command, base64: data },
            `Device ${transportSession.token}`,
            60_000,
          );
          assert(
            ack.media_id === id && ack.status === 'confirmed',
            'UPLOAD_PENDING',
            'La foto aún no está confirmada.',
          );
          await db.media.update(id, { confirmed: true });
        } catch (e) {
          // Rejected for good (the task no longer exists): someone reviews it. Otherwise it stays
          // for the next round.
          const rejected = e instanceof ApiError && !isTemporary(e) && e.code !== 'UNAUTHENTICATED';
          await db.outbox.update(photo.id, {
            state: rejected ? 'needs_review' : 'pending',
            message: rejected ? e.message : undefined,
          });
          continue;
        }
      }
      const response = await request(
        '/sync/push',
        { commands: batch.map((x) => x.command) },
        `Device ${transportSession.token}`,
      );
      changes++;
      for (const ack of response.results) {
        const row = await db.outbox.get(ack.operation_id);
        if (!row) continue;
        // A confirmed sale now lives on the server; keeping hundreds a day would slow the queue.
        if (ack.status === 'confirmed' && row.command.type === 'sale.create')
          await db.outbox.delete(row.id);
        else
          await db.outbox.update(row.id, {
            state:
              ack.status === 'confirmed'
                ? 'confirmed'
                : ack.code === 'DEPENDENCY_PENDING'
                  ? 'blocked'
                  : 'needs_review',
            message: ack.message,
            result: ack,
          });
      }
    }
    // Asked before taking the lock, so a slow answer does not hold a sale.
    const state = await request('/devices/state', undefined, `Device ${transportSession.token}`);
    await navigator.locks.request('shifttrack-write', async () => {
      const key = `box:${state.id}`,
        box = (await db.caches.get(key))?.value;
      if (state.device_id !== device.id && !state.supplier_access) return;
      if (!box) return;
      if (state.pause_token) {
        box.branch.local_paused = true;
        box.branch.pause_token = state.pause_token;
        await db.caches.put({ id: key, value: box });
        const pending = (await db.outbox.toArray()).filter(
          (x) =>
            x.state !== 'confirmed' &&
            x.command.branch_id === state.id &&
            x.command.type.startsWith('supplier.'),
        );
        if (!pending.length)
          await request(
            '/devices/pause-ack',
            {
              pause_token: state.pause_token,
              version: String(box.branch.version),
              device_seq: String(box.branch.device_seq),
            },
            `Device ${transportSession.token}`,
          );
      } else if (box.branch.local_paused) {
        // Keep paused until an authenticated snapshot incorporates the corrected version.
        box.branch.pause_token = null;
        await db.caches.put({ id: key, value: box });
      }
    });
  }
}
// A sale as the turn summary needs it, before the server confirms it.
function localSale(c: Command) {
  return {
    id: c.payload.id,
    register_number: Number(c.payload.register_number),
    payment: c.payload.payment,
    total_cents: c.payload.total_cents,
    occurred_at: c.occurred_at,
  };
}
export type CatalogProduct = {
  id: string;
  clave: string;
  alt: string;
  description: string;
  price: number;
  bulk: boolean;
  cost: number;
  vat: boolean;
  ieps: boolean;
  // Pieces in the supplier's box (1 when it does not come in a box) and whether the purchase
  // price is for the whole box.
  pack: number;
  costPerPack: boolean;
  // Wholesale prices: [units in thousandths, price in cents], from fewer to more units.
  wholesale: [number, number][];
  category: string;
  department: string;
};
// The product catalog is kept whole on the device so selling works without Internet. It is
// downloaded again only when an import changed its version.
async function refreshCatalog(branchId: string, version: number) {
  const key = `catalog:${branchId}`,
    saved = (await db.caches.get(key))?.value;
  if (saved?.version === version) return;
  const fresh = await request(`/products?branch_id=${branchId}`);
  if (fresh.products) await db.caches.put({ id: key, value: fresh });
}
export async function loadCatalog(branchId: string): Promise<CatalogProduct[]> {
  const saved = (await db.caches.get(`catalog:${branchId}`))?.value;
  return (saved?.products || []).map((p: any[]) => ({
    id: p[0],
    clave: p[1],
    alt: p[2],
    description: p[3],
    price: p[4],
    bulk: !!p[5],
    // Purchase price in thousandths of a peso; catalogs saved before it existed have none.
    cost: Number(p[6] ?? 0),
    vat: !!p[7],
    ieps: !!p[8],
    pack: Number(p[9] ?? 1) || 1,
    costPerPack: !!p[10],
    wholesale: p[11] || [],
    category: p[12] || '',
    department: p[13] || '',
  }));
}
export async function listPending() {
  return (await db.outbox.toArray()).filter((x) => x.state !== 'confirmed');
}
// A capture the server rejected never took effect there. An administrator can discard it so the
// device can operate again; a copy stays in this browser, and the screen offers a backup file first.
export async function discardPending(id: string) {
  await navigator.locks.request('shifttrack-write', async () => {
    const row = await db.outbox.get(id);
    assert(
      row && row.state === 'needs_review',
      'NOT_FOUND',
      'Esta captura ya no requiere revisión.',
    );
    await db.transaction('rw', db.outbox, db.media, db.meta, async () => {
      await db.meta.put({
        id: `discarded:${id}`,
        value: { ...row, discarded_at: new Date().toISOString() },
      });
      if (row.command.payload.media_id) await db.media.delete(row.command.payload.media_id);
      await db.outbox.delete(id);
    });
  });
}
