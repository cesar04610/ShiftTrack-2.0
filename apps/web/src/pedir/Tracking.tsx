import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft } from 'lucide-react';
import {
  backFromPaying,
  call,
  CallError,
  hour,
  payOnline,
  pesos,
  quantityText,
  type Order,
  type StoreInfo,
} from './client';
import { CallStore } from './Shop';

const CLOSED = ['delivered', 'rejected', 'cancelled', 'failed'];
const steps = [
  ['new', 'Enviado a la tienda'],
  ['preparing', 'En proceso'],
  ['ready', 'Listo'],
  ['on_way', 'Va en camino'],
  ['outside', 'Afuera de tu casa'],
] as const;
const pickupSteps = [
  ['new', 'Enviado a la tienda'],
  ['preparing', 'En proceso'],
  ['ready', 'Listo para recoger'],
] as const;
const titles: Record<string, [string, string]> = {
  new: ['Recibimos tu pedido', 'En un momento la tienda lo revisa y empieza a prepararlo.'],
  preparing: ['Tu pedido está en proceso', 'Estamos juntando tus productos.'],
  ready: ['Tu pedido ya está listo', 'En cuanto salga te avisamos aquí.'],
  on_way: ['Tu pedido ya va en camino', 'Ten listo tu pago.'],
  outside: ['Ya estamos afuera de tu casa', 'Sal a recibir tu pedido.'],
  delivered: ['Pedido entregado', '¡Gracias por tu compra!'],
  rejected: ['La tienda no pudo tomar tu pedido', ''],
  cancelled: ['Pedido cancelado', ''],
  failed: ['No pudimos entregar tu pedido', ''],
};
const pickupTitles: typeof titles = {
  ...titles,
  ready: ['Tu pedido está listo para recoger', 'Pasa hoy por él, en el horario de la tienda.'],
};
// A store that has not opened the order after this long may be without Internet.
const UNSEEN_MINUTES = 5;

export default function Tracking({
  slug,
  store,
  token,
  onBack,
  onGone,
}: {
  slug: string;
  store: StoreInfo;
  token: string;
  onBack: () => void;
  onGone: () => void;
}) {
  const [order, setOrder] = useState<Order | null>(null),
    [offline, setOffline] = useState(false),
    [error, setError] = useState(''),
    [asking, setAsking] = useState(false),
    [busy, setBusy] = useState(false),
    // Just came back from Clip, which may take a moment to confirm the payment.
    [returned] = useState(
      () => backFromPaying(slug) === token && /pago=listo/.test(window.location.search),
    ),
    [, tick] = useState(0);
  const before = useRef<string | null>(null),
    gone = useRef(onGone);
  gone.current = onGone;
  const show = useCallback((next: Order) => {
    const mark = `${next.status}${next.needs_approval}`;
    if (before.current && before.current !== mark) navigator.vibrate?.([200, 100, 200]);
    before.current = mark;
    document.title = `${next.needs_approval ? 'Revisa tu pedido' : (next.pickup ? pickupTitles : titles)[next.status][0]} · ${store.name}`;
    setOrder(next);
    setOffline(false);
  }, []);
  const load = useCallback(() => {
    call(slug, '/order', undefined, `Order ${token}`)
      .then(show)
      .catch((e: CallError) => (e.code === 'NOT_FOUND' ? gone.current() : setOffline(true)));
  }, [slug, token, show]);
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);
  async function pay() {
    setBusy(true);
    setError('');
    try {
      await payOnline(slug, token, order!);
    } catch (e) {
      setError((e as Error).message);
      load();
    } finally {
      setBusy(false);
    }
  }
  const closed = !!order && CLOSED.includes(order.status);
  useEffect(() => {
    if (closed) return;
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
      tick((n) => n + 1);
    }, 8_000);
    // Coming back to the page shows what happened meanwhile at once.
    const visible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load, closed]);
  async function act(path: string, body: object) {
    setBusy(true);
    setError('');
    try {
      show(await call(slug, path, body, `Order ${token}`));
      setAsking(false);
    } catch (e) {
      setError((e as Error).message);
      load();
    } finally {
      setBusy(false);
    }
  }
  if (!order)
    return (
      <main className="message">
        <p>{offline ? 'Sin conexión. Volviendo a intentar…' : 'Buscando tu pedido…'}</p>
      </main>
    );
  const path = order.pickup ? pickupSteps : steps,
    at = path.findIndex(([s]) => s === order.status),
    when = (kind: string) => order.events.filter((e) => e.kind === kind).at(-1)?.occurred_at,
    reason = order.events.filter((e) => e.kind === order.status).at(-1)?.note,
    unseen =
      order.status === 'new' && Date.now() - Date.parse(order.created_at) > UNSEEN_MINUTES * 60_000,
    canCancel =
      !order.paid &&
      !order.refund_cents &&
      (order.status === 'new' || (order.needs_approval && order.status === 'preparing'));
  const [title, usual] = (order.pickup ? pickupTitles : titles)[order.status],
    detail = order.paid && order.status === 'on_way' ? 'Ya está pagado.' : usual,
    confirming = returned && order.paying && !order.paid;
  return (
    <>
      <header className="bar">
        <button className="back" onClick={onBack}>
          <ChevronLeft size={22} /> Volver a la tienda
        </button>
      </header>
      <main className="shop">
        <div className={`status ${order.status}`} role="status" aria-live="polite">
          <small>
            Pedido #{order.number} · {store.name}
          </small>
          <h1>{title}</h1>
          <p>{reason || detail}</p>
        </div>
        {offline && !closed && (
          <p className="note">Sin conexión. Esto es lo último que supimos de tu pedido.</p>
        )}
        {unseen && (
          <p className="note">
            La tienda todavía no abre tu pedido. Puede que no tenga Internet: llámales para
            confirmarlo.
          </p>
        )}
        {order.needs_approval && (
          <section className="approval" aria-labelledby="approval-title">
            <h2 id="approval-title">La tienda cambió tu pedido</h2>
            <p>
              Revisa los productos marcados y el nuevo total:{' '}
              <strong>{pesos(order.total_cents)}</strong>.{' '}
              {order.pickup ? 'No lo terminamos' : 'No lo enviaremos'} hasta que lo aceptes.
            </p>
            <button
              className="main"
              disabled={busy}
              onClick={() => act('/order/approve', { version: order.updated_at })}
            >
              Aceptar cambios
            </button>
          </section>
        )}
        {order.paid && !CLOSED.slice(1).includes(order.status) && (
          <p className="note" role="status">
            <Check size={18} /> Pagado en línea
            {order.status === 'delivered' ? '.' : ': no debes nada al recibirlo.'}
          </p>
        )}
        {order.refund_cents > 0 && (
          <p className="note" role="status">
            La tienda te va a devolver {pesos(order.refund_cents)} a la tarjeta con la que pagaste.
          </p>
        )}
        {!order.paid && order.pay === 'now' && (
          <section className="approval" aria-label="Pago en línea">
            {confirming && (
              <p role="status">Estamos confirmando tu pago con Clip. No vuelvas a pagar todavía.</p>
            )}
            {!confirming && (
              <>
                <p>
                  Puedes pagar <strong>{pesos(order.total_cents)}</strong> con tarjeta en la página
                  segura de Clip, sin comisión.
                </p>
                <button className="main" disabled={busy} onClick={pay}>
                  {busy ? 'Abriendo Clip…' : 'Pagar en línea'}
                </button>
              </>
            )}
          </section>
        )}
        {!order.paid && order.pay === 'later' && order.payment === 'online' && (
          <p className="note">
            Podrás pagarlo aquí en línea en cuanto la tienda lo pese y esté listo.
          </p>
        )}
        {error && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        {at >= 0 && (
          <ol className="steps" aria-label="Avance del pedido">
            {path.map(([status, label], i) => (
              <li
                key={status}
                className={i < at ? 'done' : i === at ? 'now' : ''}
                aria-current={i === at ? 'step' : undefined}
              >
                <span className="dot">{i < at && <Check size={14} />}</span>
                {label}
                {i <= at && when(status) && <time>{hour(when(status)!)}</time>}
              </li>
            ))}
          </ol>
        )}
        <h2>Productos</h2>
        <ul className="cart" aria-label="Productos del pedido">
          {order.items.map((i) => {
            const added = !i.requested_milli,
              changed = i.quantity_milli !== i.requested_milli;
            return (
              <li
                key={i.line}
                className={changed && !(i.bulk && i.quantity_milli) ? 'changed' : ''}
              >
                <div>
                  <strong className={i.quantity_milli ? '' : 'gone'}>{i.description}</strong>
                  <span>
                    {!i.quantity_milli
                      ? 'No hay en la tienda'
                      : `${quantityText(i.quantity_milli, i.bulk)}${
                          added
                            ? ' · lo agregó la tienda'
                            : changed
                              ? ` · pediste ${quantityText(i.requested_milli, i.bulk)}`
                              : ''
                        }`}
                  </span>
                </div>
                <strong>{pesos(i.total_cents)}</strong>
              </li>
            );
          })}
        </ul>
        <dl className="totals">
          {!order.pickup && (
            <div>
              <dt>Envío</dt>
              <dd>{order.fee_cents ? pesos(order.fee_cents) : 'Gratis'}</dd>
            </div>
          )}
          <div className="sum">
            <dt>Total</dt>
            <dd>{pesos(order.total_cents)}</dd>
          </div>
        </dl>
        {order.pickup ? (
          closed ? null : (
            <p className="hint">
              Pasas a recogerlo a {store.name}
              {order.paid
                ? ', en el horario de la tienda.'
                : ' y pagas ahí, en efectivo o con tarjeta. Si no pasas el día que lo pediste, se cancela solo.'}
            </p>
          )
        ) : (
          <p className="hint">
            {order.paid || order.refund_cents
              ? ''
              : order.payment === 'online'
                ? 'Si no lo pagas en línea, pagas al recibirlo.'
                : order.payment === 'card'
                  ? 'Pagas con tarjeta al recibirlo.'
                  : order.pays_with_cents
                    ? `Pagas en efectivo con ${pesos(order.pays_with_cents)}.`
                    : 'Pagas en efectivo al recibirlo.'}{' '}
            Lo llevamos a {order.street} {order.house_number}, {order.colony}
            {order.location && ', con la ubicación que compartiste'}.
          </p>
        )}
        {canCancel &&
          (asking ? (
            <div className="confirm">
              <span>¿Cancelar tu pedido?</span>
              <button disabled={busy} className="danger" onClick={() => act('/order/cancel', {})}>
                Sí, cancelar
              </button>
              <button onClick={() => setAsking(false)}>No</button>
            </div>
          ) : (
            <button className="more" onClick={() => setAsking(true)}>
              Cancelar pedido
            </button>
          ))}
        <CallStore store={store} />
      </main>
    </>
  );
}
