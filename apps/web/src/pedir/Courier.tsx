import { useCallback, useEffect, useState } from 'react';
import { MapPin, Phone } from 'lucide-react';
import { mapLink } from '../../../../packages/domain/index.js';
import {
  call,
  CallError,
  paintStore,
  pesos,
  phoneText,
  quantityText,
  type Location,
} from './client';

// What opens with the order's QR code: the address, what to charge and the buttons that tell the
// customer where their order is. The code is after the # so it never reaches the server's logs.
type Delivery = {
  number: number;
  status: string;
  store: string;
  store_phone: string;
  payment: 'cash' | 'card' | 'online';
  paid: boolean;
  total_cents: number;
  pays_with_cents: number | null;
  customer_name?: string;
  phone?: string;
  colony?: string;
  street?: string;
  house_number?: string;
  reference?: string;
  location?: Location | null;
  note?: string;
  items?: { description: string; bulk: boolean; quantity_milli: number }[];
};
const labels: Record<string, string> = {
  preparing: 'Todavía se está preparando',
  ready: 'Listo para salir',
  on_way: 'En camino',
  outside: 'Afuera de la casa',
  delivered: 'Entregado',
  failed: 'No entregado',
};
export default function Courier({ slug }: { slug: string }) {
  const [token] = useState(() => window.location.hash.slice(1)),
    [order, setOrder] = useState<Delivery | null>(null),
    [error, setError] = useState(''),
    [failing, setFailing] = useState(false),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    call(slug, '/delivery', undefined, `Courier ${token}`)
      .then((o: Delivery) => {
        setOrder(o);
        setError('');
        paintStore(o.store);
        document.title = `Entrega #${o.number}`;
      })
      .catch((e: CallError) => setError(e.message));
  }, [slug, token]);
  useEffect(() => {
    load();
    const visible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, [load]);
  async function mark(status: string, why = '') {
    setBusy(true);
    setError('');
    try {
      setOrder(await call(slug, '/delivery/status', { status, reason: why }, `Courier ${token}`));
      setFailing(false);
    } catch (e) {
      setError((e as Error).message);
      if ((e as CallError).code !== 'NETWORK') load();
    } finally {
      setBusy(false);
    }
  }
  if (!order)
    return (
      <main className="message">
        <p role={error ? 'alert' : undefined}>{error || 'Abriendo la entrega…'}</p>
        {error && (
          <button className="main" onClick={load}>
            Intentar de nuevo
          </button>
        )}
      </main>
    );
  const charge = (
    <div className="charge">
      <small>
        {order.paid
          ? 'Ya está pagado: no cobres nada'
          : order.payment === 'card'
            ? 'Cobra con tarjeta'
            : 'Cobra en efectivo'}
      </small>
      <strong>{pesos(order.total_cents)}</strong>
      {!order.paid &&
        order.pays_with_cents !== null &&
        order.pays_with_cents > order.total_cents && (
          <p>
            Paga con {pesos(order.pays_with_cents)}. Lleva de cambio{' '}
            <b>{pesos(order.pays_with_cents - order.total_cents)}</b>.
          </p>
        )}
    </div>
  );
  const address = `${order.street} ${order.house_number}, ${order.colony}`;
  return (
    <>
      <header className="top">
        <p>{order.store}</p>
        <h1>Entrega #{order.number}</h1>
        <span className="state open">{labels[order.status] ?? 'Cerrado'}</span>
      </header>
      <main className="shop">
        {error && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        {!order.street ? (
          order.status === 'delivered' ? (
            <>
              <p className="note">
                Entregado.{!order.paid && ' Lleva el pago a la caja de la tienda.'}
              </p>
              {charge}
            </>
          ) : (
            <p className="note">Este pedido no está listo para entregarse o ya se cerró.</p>
          )
        ) : (
          <>
            {charge}
            <section className="address">
              <h2>{order.customer_name}</h2>
              <p>{address}</p>
              {order.reference && <p>{order.reference}</p>}
              {order.note && <p>Nota: {order.note}</p>}
              <div className="ask-actions">
                <a className="mic" href={`tel:+52${order.phone}`}>
                  <Phone size={18} /> {phoneText(order.phone!)}
                </a>
                <a
                  className="mic"
                  target="_blank"
                  rel="noreferrer"
                  href={mapLink(order.location ?? address)}
                >
                  <MapPin size={18} /> {order.location ? 'Ubicación' : 'Buscar en mapa'}
                </a>
              </div>
            </section>
            <div className="courier-actions">
              {order.status === 'ready' && (
                <button className="main" disabled={busy} onClick={() => mark('on_way')}>
                  Ya voy en camino
                </button>
              )}
              {order.status === 'on_way' && (
                <button className="main" disabled={busy} onClick={() => mark('outside')}>
                  Ya estoy afuera
                </button>
              )}
              {order.status === 'outside' && (
                <button className="main" disabled={busy} onClick={() => mark('delivered')}>
                  {order.paid ? 'Entregado' : 'Entregado y pagado'}
                </button>
              )}
              {order.status !== 'ready' &&
                (failing ? (
                  <form
                    className="fields"
                    onSubmit={(e) => {
                      e.preventDefault();
                      mark('failed', reason);
                    }}
                  >
                    <label>
                      ¿Qué pasó? El cliente lo verá.
                      <input
                        value={reason}
                        required
                        maxLength={200}
                        placeholder="Nadie salió a recibirlo"
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </label>
                    <button className="danger" disabled={busy}>
                      Marcar como no entregado
                    </button>
                    <button type="button" className="more" onClick={() => setFailing(false)}>
                      Regresar
                    </button>
                  </form>
                ) : (
                  <button className="more" onClick={() => setFailing(true)}>
                    No se pudo entregar
                  </button>
                ))}
            </div>
            <h2>Lleva</h2>
            <ul className="cart" aria-label="Productos de la entrega">
              {order.items!.map((i, n) => (
                <li key={n}>
                  <strong>{i.description}</strong>
                  <span>{quantityText(i.quantity_milli, i.bulk)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        <a className="call" href={`tel:+52${order.store_phone}`}>
          <Phone size={18} /> Llamar a la tienda
        </a>
      </main>
    </>
  );
}
