import { lineCents, money, unitCents } from '../../../../packages/domain/index.js';

export type Offer = {
  id: string;
  description: string;
  price: number;
  bulk: boolean;
  wholesale: [number, number][];
  available: 'yes' | 'ask' | 'no';
  max_milli: number;
  // Missing in a cart saved before photos existed.
  photo?: string | null;
};
export type StoreInfo = {
  enabled: boolean;
  name: string;
  phone: string;
  open: boolean;
  paused: boolean;
  opens: string;
  closes: string;
  weekdays: number[];
  colonies: { name: string; fee_cents: number }[];
  min_order_cents: number;
  card: boolean;
  // Pay with a card on Clip's page, before receiving it.
  online: boolean;
  privacy_notice: string;
  assistant: boolean;
};
export type Location = { latitude: number; longitude: number; accuracy_m: number };
export type OrderItem = {
  line: number;
  product_id: string;
  description: string;
  bulk: boolean;
  requested_milli: number;
  quantity_milli: number;
  total_cents: number;
};
export type Order = {
  id: string;
  number: number;
  status: string;
  needs_approval: boolean;
  pickup: boolean;
  colony: string;
  street: string;
  house_number: string;
  location: Location | null;
  payment: 'cash' | 'card' | 'online';
  paid: boolean;
  refund_cents: number;
  // later: it is paid when the store finishes weighing it.
  pay: 'no' | 'later' | 'now';
  paying: boolean;
  pays_with_cents: number | null;
  fee_cents: number;
  total_cents: number;
  created_at: string;
  updated_at: string;
  items: OrderItem[];
  events: { kind: string; note: string; occurred_at: string }[];
};
export class CallError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export async function call(slug: string, path: string, body?: unknown, authorization?: string) {
  let response: Response, result: any;
  try {
    response = await fetch(`/api/v1/public/${encodeURIComponent(slug)}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': body instanceof Blob ? body.type : 'application/json',
        ...(authorization ? { Authorization: authorization } : {}),
      },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(path.startsWith('/assistant') ? 40_000 : 20_000),
    });
    result = await response.json();
  } catch {
    throw new CallError('NETWORK', 'No hay conexión. Revisa tu Internet e intenta de nuevo.');
  }
  if (!response.ok) {
    if (result.code === 'ASSISTANT_UNAVAILABLE') throw new CallError(result.code, result.message);
    if (response.status >= 500)
      throw new CallError('NETWORK', 'La tienda no pudo responder. Intenta de nuevo.');
    throw new CallError(result.code, result.message);
  }
  return result;
}
export const pesos = (cents: number) => money(String(cents));
export const amountOf = (o: Offer, milli: number) => lineCents(milli, unitCents(o, milli));
export const quantityText = (milli: number, bulk: boolean) =>
  bulk
    ? milli < 1000
      ? `${milli} g`
      : `${Number((milli / 1000).toFixed(3))} kg`
    : String(milli / 1000);
export const hour = (iso: string) =>
  new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' }).format(new Date(iso));
export const phoneText = (phone: string) => phone.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');

// The cart, the address and the orders stay on this phone.
export function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Navegación privada: el pedido sigue mientras la página esté abierta. */
  }
}
export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
export function paintStore(name: string) {
  document.documentElement.dataset.store = /madeira/i.test(name)
    ? 'madeira'
    : /quates|cuates/i.test(name)
      ? 'quates'
      : '';
}
// Clip's page replaces this one and comes back to the same order.
export async function payOnline(slug: string, token: string, order: Order) {
  const { url } = await call(
    slug,
    '/order/pay',
    { total_cents: order.total_cents },
    `Order ${token}`,
  );
  write(`mostrador-pedidos-${slug}-paying`, token);
  window.location.assign(url);
}
// ?pago= is only where the customer comes from; whether it was paid, the store says.
export function backFromPaying(slug: string) {
  return new URLSearchParams(window.location.search).has('pago')
    ? read<string | null>(`mostrador-pedidos-${slug}-paying`, null)
    : null;
}
