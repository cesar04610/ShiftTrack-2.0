import { AppError } from '../../../../packages/domain/index.js';
import {
  airtimeTiming,
  type AirtimeProduct,
  type AirtimeProvider,
  type ProviderOutcome,
  type SendRequest,
} from './provider.js';

// Adaptador de Sivetel (API REST). Todavía no hay cuenta ni documentación de la API, así que aquí
// solo está lo que no depende de ellas: lectura de credenciales desde variables de entorno,
// llamada HTTP con tiempo límite y la clasificación de fallas de red que usan los reintentos.
// Al tener la cuenta, completar las funciones marcadas «PENDIENTE» con las rutas, campos y
// códigos de respuesta que entregue Sivetel, y ajustar los nombres de variables si su
// autenticación es distinta (por ejemplo, un token en lugar de usuario y contraseña).
//
// Las credenciales solo se leen de variables de entorno (en Railway, las del servicio API). Nunca
// se escriben en el código, la base de datos, la auditoría ni los registros.

const REQUIRED = ['SIVETEL_API_URL', 'SIVETEL_USER', 'SIVETEL_PASSWORD'] as const;
export function sivetelMissing() {
  return REQUIRED.filter((name) => !process.env[name]);
}
function config() {
  const url = new URL(process.env.SIVETEL_API_URL!);
  if (url.protocol !== 'https:' && process.env.NODE_ENV === 'production')
    throw new AppError('AIRTIME_CONFIG', 'SIVETEL_API_URL debe usar https.', 500);
  return {
    url,
    user: process.env.SIVETEL_USER!,
    password: process.env.SIVETEL_PASSWORD!,
    terminal: process.env.SIVETEL_TERMINAL_ID || '',
  };
}

// Errores de red que ocurren antes de que la solicitud llegue al proveedor: reintentar es seguro.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);
type HttpResult =
  | { ok: true; status: number; body: any }
  | { ok: false; outcome: Extract<ProviderOutcome, { outcome: 'unknown' | 'not_sent' }> };

export async function sivetelCall(
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<HttpResult> {
  const c = config();
  const target = new URL(
    path.replace(/^\//, ''),
    c.url.href.endsWith('/') ? c.url : `${c.url.href}/`,
  );
  try {
    const response = await fetch(target, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        // PENDIENTE: confirmar el esquema de autenticación de Sivetel.
        Authorization: `Basic ${Buffer.from(`${c.user}:${c.password}`).toString('base64')}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs ?? airtimeTiming().timeoutMs),
    });
    const text = await response.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    // Un 5xx o una respuesta ilegible no dice si la operación se aplicó: se verifica después.
    if (response.status >= 500 || (response.ok && parsed === null && text))
      return {
        ok: false,
        outcome: {
          outcome: 'unknown',
          code: `HTTP_${response.status}`,
          message: 'Respuesta no válida del proveedor.',
        },
      };
    return { ok: true, status: response.status, body: parsed };
  } catch (e: any) {
    const code = e?.cause?.code || e?.code || e?.name;
    if (NOT_SENT.has(code))
      return {
        ok: false,
        outcome: { outcome: 'not_sent', code, message: 'No se pudo conectar con Sivetel.' },
      };
    return {
      ok: false,
      outcome: {
        outcome: 'unknown',
        code: code === 'TimeoutError' ? 'TIMEOUT' : String(code || 'NETWORK'),
        message: 'Sivetel no respondió a tiempo.',
      },
    };
  }
}

function pending(what: string): never {
  throw new AppError(
    'AIRTIME_NOT_IMPLEMENTED',
    `El adaptador de Sivetel aún no tiene ${what}: falta la documentación de su API.`,
    503,
  );
}

export const sivetelProvider: AirtimeProvider = {
  id: 'sivetel',
  testMode: false,
  label: 'Sivetel',
  async catalog(): Promise<AirtimeProduct[]> {
    // PENDIENTE: leer el catálogo de compañías, montos y servicios de Sivetel y convertirlo a
    // AirtimeProduct (montos en centavos, patrón del número o la referencia).
    return pending('el catálogo');
  },
  async send(_request: SendRequest): Promise<ProviderOutcome> {
    // PENDIENTE: enviar la recarga o el pago con sivetelCall(). Mandar request.id (o el folio)
    // como referencia del cliente si Sivetel lo admite, para que un reenvío no se cobre dos veces.
    // Convertir la respuesta: aprobada → approved con su folio y autorización; rechazo definitivo
    // → rejected con el mensaje; si sivetelCall() no obtuvo respuesta, devolver su outcome.
    return pending('el envío de operaciones');
  },
  async status(_request: SendRequest): Promise<ProviderOutcome> {
    // PENDIENTE: consultar la operación por la referencia del cliente. Si Sivetel no la tiene,
    // devolver not_found (Mostrador la reenvía); si no responde, devolver el outcome de la red.
    return pending('la consulta de operaciones');
  },
};
