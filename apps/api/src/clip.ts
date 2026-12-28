import { AppError } from '../../../packages/domain/index.js';

// Clip's hosted checkout: the customer types their card on Clip's page, never here. Both stores
// charge to the same Clip account, whose keys only live in the server's variables.
const base = () => (process.env.CLIP_API_URL || 'https://api.payclip.com').replace(/\/+$/, '');
// With test keys Clip says «paid» without charging anything, so a real store never works with them.
export function clipOn() {
  const {
    CLIP_API_KEY: key,
    CLIP_API_SECRET: secret,
    NODE_ENV,
    RAILWAY_ENVIRONMENT_NAME,
  } = process.env;
  if (!key || !secret) return false;
  const pretend = [key, secret].some((k) => /^\s*test_/i.test(k));
  return !pretend || NODE_ENV !== 'production' || RAILWAY_ENVIRONMENT_NAME === 'pruebas';
}

async function ask(path: string, body?: object) {
  let status = 0;
  try {
    const response = await fetch(`${base()}/v2/checkout${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(
          `${process.env.CLIP_API_KEY}:${process.env.CLIP_API_SECRET}`,
        ).toString('base64')}`,
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    status = response.status;
    if (response.ok) return (await response.json()) as Record<string, unknown>;
  } catch {
    /* Sin respuesta útil de Clip: se avisa abajo. */
  }
  // Neither the keys nor what Clip answered go to the logs.
  console.error({ status: 'CLIP_FAILED', call: body ? 'create' : 'status', http: status });
  throw new AppError(
    'PAYMENT_UNAVAILABLE',
    'El pago en línea no está disponible en este momento. Intenta de nuevo o paga al recibir tu pedido.',
    503,
  );
}
const local = ['development', 'test'].includes(process.env.NODE_ENV || '');
// The customer is sent to this address: only to Clip.
function trusted(value: unknown) {
  try {
    const { protocol, hostname } = new URL(String(value));
    return (
      (protocol === 'https:' && /(^|\.)(payclip\.com|payclip\.io|clip\.mx)$/.test(hostname)) ||
      (local && ['127.0.0.1', 'localhost'].includes(hostname))
    );
  } catch {
    return false;
  }
}

export async function createCheckout(p: {
  reference: string;
  description: string;
  amount_cents: number;
  expires: Date;
  success: string;
  back: string;
  webhook: string;
}) {
  const answer = await ask('', {
    amount: p.amount_cents / 100,
    currency: 'MXN',
    purchase_description: p.description,
    redirection_url: { success: p.success, error: p.back, default: p.back },
    metadata: { external_reference: p.reference },
    webhook_url: p.webhook,
    expires_at: p.expires.toISOString(),
  });
  const id = String(answer.payment_request_id ?? ''),
    url = String(answer.payment_request_url ?? '');
  if (!/^[\w-]{8,64}$/.test(id) || !trusted(url)) {
    console.error({ status: 'CLIP_FAILED', call: 'create', http: 'unexpected answer' });
    throw new AppError(
      'PAYMENT_UNAVAILABLE',
      'El pago en línea no está disponible en este momento.',
      503,
    );
  }
  return { id, url };
}

// What Clip itself says about a checkout: neither the customer's return nor a notice is proof.
export async function checkoutStatus(id: string, amount_cents: number) {
  const answer = await ask(`/${encodeURIComponent(id)}`),
    status = String(answer.status ?? '');
  if (status === 'CHECKOUT_COMPLETED') {
    const same =
      (answer.payment_request_id ?? id) === id &&
      (answer.currency ?? 'MXN') === 'MXN' &&
      Math.round(Number(answer.amount ?? amount_cents / 100) * 100) === amount_cents;
    if (same) return 'paid' as const;
    console.error({ status: 'CLIP_MISMATCH', checkout: id });
    return 'unknown' as const;
  }
  return /^CHECKOUT_(CANCELL?ED|EXPIRED)$/.test(status) ? ('closed' as const) : ('open' as const);
}
