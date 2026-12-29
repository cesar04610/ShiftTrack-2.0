// Token opaco por pestaña; la expiración y revocación se verifican en PostgreSQL.
const sessionKey = 'shifttrack-session-v1';
let accessToken: string | undefined;
try {
  accessToken = sessionStorage.getItem(sessionKey) || undefined;
} catch {
  /* memoria si no hay storage */
}
function storeToken(token?: string) {
  accessToken = token;
  try {
    if (token) sessionStorage.setItem(sessionKey, token);
    else sessionStorage.removeItem(sessionKey);
  } catch {
    /* No guardar contraseñas ni recurrir a localStorage. */
  }
}
export function hasOnlineSession() {
  return !!accessToken;
}
// pagehide covers tab/window close and navigation without logging out on minimization.
// Delivery is best effort; a fresh login can recover its own box on this device.
function closeWindowSession() {
  const token = accessToken;
  storeToken();
  if (!token) return;
  const body = JSON.stringify({ token });
  if (
    !navigator.sendBeacon?.(
      '/api/v1/auth/logout-on-close',
      new Blob([body], { type: 'application/json' }),
    )
  )
    fetch('/api/v1/auth/logout-on-close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
}
window.addEventListener('pagehide', closeWindowSession);
window.addEventListener('beforeunload', closeWindowSession);
// A page restored from the back/forward cache must not reuse its revoked session.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});
export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: any,
    public status?: number,
  ) {
    super(message);
  }
}
// The server or the connection could not answer now; the same request may work in a moment.
export const isTemporary = (e: unknown) =>
  e instanceof ApiError &&
  (e.code === 'NETWORK' || e.code === 'RATE_LIMIT' || (e.status ?? 0) >= 500);
// The time of the server in each answer, and how long the answer took. offline.ts listens.
export const serverClock = { heard: (_at: number, _took: number) => {} };
// Whether the last request reached the server. The browser says it is connected as soon as the
// modem is on, even when there is no Internet behind it.
let reached = true;
export const serverReached = () => reached;
// A quick check, so nobody waits for a request that will not be answered.
export async function probe() {
  if (!navigator.onLine) return false;
  try {
    return (await request('/health', undefined, undefined, 3_000)).status === 'ok';
  } catch {
    return false;
  }
}
export async function request(
  path: string,
  body?: unknown,
  authorization?: string,
  timeout = 15_000,
) {
  const token = authorization ?? (accessToken ? `Bearer ${accessToken}` : undefined);
  const asked = performance.now();
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    reached = false;
    throw new ApiError('NETWORK', 'No se pudo conectar con el servidor.');
  }
  const took = performance.now() - asked;
  let result: any;
  try {
    result = await response.json();
  } catch {
    if (response.status === 429)
      throw new ApiError('RATE_LIMIT', 'Demasiados intentos. Espera unos minutos.');
    // A page of the modem or of the hosting instead of an answer: the server was not reached.
    reached = false;
    throw new ApiError('NETWORK', 'No se pudo conectar con el servidor.');
  }
  reached = true;
  const at = Date.parse(response.headers.get('date') || '');
  if (at) serverClock.heard(at, took);
  if (!response.ok) throw new ApiError(result.code, result.message, result, response.status);
  return result;
}
export async function onlineLogin(
  username: string,
  password: string,
  branchId?: string,
  wanted: (user: any) => boolean = () => true,
) {
  const result = await request('/auth/login', {
    username,
    password,
    ...(branchId ? { branch_id: branchId } : {}),
  });
  if (result.branch_required)
    throw new ApiError(
      'BRANCH_REQUIRED',
      'Selecciona la sucursal en la que vas a trabajar.',
      result,
    );
  if (!wanted(result.user)) {
    // The person signed out while this was on its way.
    await request('/auth/logout', {}, `Bearer ${result.access_token}`).catch(() => {});
    return null;
  }
  storeToken(result.access_token);
  return result;
}
export async function logoutSession() {
  const token = accessToken;
  storeToken();
  if (token && navigator.onLine) {
    try {
      await request('/auth/logout', {}, `Bearer ${token}`);
    } catch {
      /* Sin red: se borra el acceso local; la caja puede recuperarse al volver a entrar en este equipo. */
    }
  }
}
export async function download(path: string, filename: string) {
  if (!accessToken) throw new Error('Inicia sesión con conexión.');
  const response = await fetch(`/api/v1${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new Error('No se pudo descargar el archivo.');
  const url = URL.createObjectURL(await response.blob()),
    link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function uploadSupplierExcel(
  branchId: string,
  file: File,
  mode: 'preview' | 'confirm',
  operationId?: string,
  previewHash?: string,
) {
  if (!accessToken) throw new Error('Inicia sesión con conexión para importar proveedores.');
  const query = new URLSearchParams({ branch_id: branchId, mode });
  if (operationId) query.set('operation_id', operationId);
  if (previewHash) query.set('preview_hash', previewHash);
  let response: Response;
  try {
    response = await fetch(`/api/v1/suppliers/import?${query}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
      body: file,
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new Error('No se pudo conectar. Puedes volver a intentar la misma importación.');
  }
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      response.status === 413 ? 'El archivo supera el límite de 2 MB.' : result.message,
    );
  return result;
}
export async function uploadCatalog(
  branchId: string,
  file: File,
  mode: 'preview' | 'confirm',
  operationId?: string,
  previewHash?: string,
  withStock = false,
) {
  if (!accessToken) throw new Error('Inicia sesión con conexión para importar el catálogo.');
  const query = new URLSearchParams({ branch_id: branchId, mode });
  if (operationId) query.set('operation_id', operationId);
  if (previewHash) query.set('preview_hash', previewHash);
  if (withStock) query.set('stock', '1');
  let response: Response;
  try {
    response = await fetch(`/api/v1/products/import?${query}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/vnd.ms-excel',
      },
      body: file,
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new Error('No se pudo conectar. Puedes volver a intentar la misma importación.');
  }
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      response.status === 413 ? 'El archivo supera el límite de 8 MB.' : result.message,
    );
  return result;
}
export async function imageUrl(id: string, branchId: string) {
  if (!accessToken) throw new Error('Conecta para ver la evidencia sincronizada.');
  const r = await fetch(`/api/v1/media/${id}/content?branch_id=${branchId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) throw new Error('No se pudo cargar la evidencia.');
  return URL.createObjectURL(await r.blob());
}
// The photo of a supplier's paper ticket.
export const uploadTicketPhoto = (branchId: string, ticketId: string, photo: Blob) =>
  uploadPhoto(`/supplier-tickets/${ticketId}/photo`, branchId, photo);
export const uploadProductPhoto = (branchId: string, productId: string, photo: Blob) =>
  uploadPhoto(`/products/${productId}/photo`, branchId, photo);
export const uploadPromotion = (branchId: string, name: string, image: Blob) =>
  uploadPhoto('/promotions/image', branchId, image, { name });
export const uploadPromotionVideo = async (
  branchId: string,
  name: string,
  seconds: number,
  video: Blob,
  poster: Blob | null,
) => {
  const { id } = await uploadPhoto(
    '/promotions/video',
    branchId,
    video,
    { name, seconds: String(seconds) },
    300_000,
  );
  // Without its picture the video works the same.
  if (poster) await uploadPhoto(`/promotions/${id}/poster`, branchId, poster).catch(() => {});
};
// Sent as the image itself.
async function uploadPhoto(
  path: string,
  branchId: string,
  photo: Blob,
  more: Record<string, string> = {},
  timeout = 60_000,
) {
  if (!accessToken) throw new Error('Inicia sesión con conexión para guardar la foto.');
  let response: Response;
  try {
    response = await fetch(
      `/api/v1${path}?${new URLSearchParams({ branch_id: branchId, ...more })}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': photo.type || 'image/jpeg',
        },
        body: photo,
        signal: AbortSignal.timeout(timeout),
      },
    );
  } catch {
    throw new ApiError(
      'NETWORK',
      'No se pudo enviar la foto. Revisa la conexión e intenta de nuevo.',
    );
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new ApiError(
      result.code || 'HTTP',
      response.status === 413
        ? 'El archivo es demasiado grande.'
        : result.message || 'No se pudo guardar la foto.',
    );
  return result;
}
