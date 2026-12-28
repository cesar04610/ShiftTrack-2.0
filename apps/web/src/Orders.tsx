import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Bike, MapPin, Phone, Plus, Settings, ShoppingBag, Trash2 } from 'lucide-react';
import { mapLink, parseMoney } from '../../../packages/domain/index.js';
import { ApiError, request } from './api';
import { parseKilos, pesos, useCatalog } from './Sales';

// Online orders, to deliver or to be picked up: what the customers sent from the store's public page.
export type OrderStatus =
  | 'new'
  | 'preparing'
  | 'ready'
  | 'on_way'
  | 'outside'
  | 'delivered'
  | 'rejected'
  | 'cancelled'
  | 'failed';
type Item = {
  line: number;
  product_id: string;
  clave: string;
  description: string;
  bulk: boolean;
  requested_milli: number;
  quantity_milli: number;
  unit_price_cents: number;
  total_cents: number;
};
export type Order = {
  id: string;
  number: number;
  status: OrderStatus;
  pickup: boolean;
  needs_approval: boolean;
  customer_name: string;
  phone: string;
  colony: string;
  street: string;
  house_number: string;
  reference: string;
  location: { latitude: number; longitude: number; accuracy_m: number } | null;
  note: string;
  payment: 'cash' | 'card' | 'online';
  // Covered by what the customer paid online, and what has to be returned to them from Clip.
  paid: boolean;
  refund_cents: number;
  pays_with_cents: number | null;
  fee_cents: number;
  total_cents: number;
  sale_id: string | null;
  created_at: string;
  updated_at: string;
  previous_orders: number;
  blocked: boolean;
  courier_token: string | null;
  items: Item[];
  events: { kind: string; actor: string; note: string; occurred_at: string; user_name: string }[];
};
type Board = { enabled: boolean; paused: boolean; slug?: string; card?: boolean; orders: Order[] };

const statusNames: Record<OrderStatus, string> = {
  new: 'Nuevo',
  preparing: 'En proceso',
  ready: 'Listo',
  on_way: 'En camino',
  outside: 'Afuera de la casa',
  delivered: 'Entregado',
  rejected: 'Rechazado',
  cancelled: 'Cancelado',
  failed: 'No entregado',
};
const eventNames: Record<string, string> = {
  ...statusNames,
  new: 'Pedido recibido',
  changed: 'La tienda cambió el pedido',
  weighed: 'Se ajustó el peso',
  approved: 'El cliente aceptó los cambios',
  approved_by_phone: 'Cambios aceptados por teléfono',
  settled: 'Registrado como venta',
  paid: 'Pagado en línea',
  refunded: 'Pago devuelto',
};
const quantity = (milli: number, bulk: boolean) =>
  bulk ? `${Number((milli / 1000).toFixed(3))} kg` : String(milli / 1000);
const phoneText = (phone: string) => phone.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');
const owed = (o: Order) => o.status === 'delivered' && !o.sale_id;
const open = (o: Order) =>
  ['new', 'preparing', 'ready', 'on_way', 'outside'].includes(o.status) ||
  owed(o) ||
  o.refund_cents > 0;

// Two short notes, repeated while an order waits.
let audio: AudioContext | undefined;
function chime() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    [880, 1175].forEach((pitch, i) => {
      const at = audio!.currentTime + i * 0.22,
        tone = audio!.createOscillator(),
        volume = audio!.createGain();
      tone.frequency.value = pitch;
      volume.gain.setValueAtTime(0.0001, at);
      volume.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
      volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.4);
      tone.connect(volume).connect(audio!.destination);
      tone.start(at);
      tone.stop(at + 0.42);
    });
  } catch {
    /* Sin audio queda el aviso en pantalla. */
  }
}
const POLL = 10_000;
// Runs on every page of the store, so an order is heard while someone is charging a sale.
export function useOrders(branchId: string | undefined, enabled: boolean, online: boolean) {
  const [board, setBoard] = useState<Board | null>(null),
    [error, setError] = useState('');
  const asked = useRef(0);
  const reload = useCallback(async () => {
    if (!branchId) return;
    const turn = ++asked.current;
    try {
      const next: Board = await request(`/orders?branch_id=${branchId}`);
      // A slower, older answer does not replace a newer one.
      if (turn !== asked.current) return;
      setBoard(next);
      setError('');
    } catch (e) {
      if (turn === asked.current) setError((e as Error).message);
    }
  }, [branchId]);
  useEffect(() => {
    asked.current++;
    setBoard(null);
    if (!branchId || !enabled || !online) return;
    void reload();
    const timer = setInterval(reload, POLL);
    return () => {
      clearInterval(timer);
      asked.current++;
    };
  }, [branchId, enabled, online, reload]);
  const waiting = board?.orders.filter((o) => o.status === 'new') ?? [];
  const count = waiting.length;
  useEffect(() => {
    if (!count) return;
    chime();
    const timer = setInterval(chime, POLL);
    return () => clearInterval(timer);
  }, [count]);
  return { board, error, reload, waiting };
}

export function NewOrderBanner({ waiting, onOpen }: { waiting: Order[]; onOpen: () => void }) {
  if (!waiting.length) return null;
  const first = waiting[0];
  return (
    <div className="order-banner" role="status">
      {waiting.every((o) => o.pickup) ? <ShoppingBag size={22} /> : <Bike size={22} />}
      <span>
        {waiting.length === 1 ? (
          <>
            Nuevo pedido <strong>#{first.number}</strong> de {first.customer_name}
            {first.pickup && ', para recoger'} · {pesos(first.total_cents)}
          </>
        ) : (
          <strong>{waiting.length} pedidos nuevos en línea</strong>
        )}
      </span>
      <button type="button" onClick={onOpen}>
        Ver
      </button>
    </div>
  );
}

const columns: { title: string; of: (o: Order) => boolean }[] = [
  { title: 'Nuevos', of: (o) => o.status === 'new' },
  { title: 'En proceso', of: (o) => o.status === 'preparing' },
  { title: 'Listos', of: (o) => o.status === 'ready' },
  { title: 'En camino', of: (o) => o.status === 'on_way' || o.status === 'outside' },
  { title: 'Falta recibir el dinero', of: owed },
  {
    title: 'Falta devolver',
    of: (o) =>
      o.refund_cents > 0 && (!!o.sale_id || ['rejected', 'cancelled', 'failed'].includes(o.status)),
  },
];
export default function OrdersScreen({
  branchId,
  board,
  error,
  reload,
  online,
  isAdmin,
  registerNumber,
  catalogVersion,
  timezone,
  onSettled,
}: {
  branchId: string;
  board: Board | null;
  error: string;
  reload: () => Promise<void>;
  online: boolean;
  isAdmin: boolean;
  registerNumber: number | null;
  catalogVersion?: number;
  timezone: string;
  onSettled: () => Promise<unknown>;
}) {
  const [opened, setOpened] = useState<string | null>(null),
    [configuring, setConfiguring] = useState(false),
    [busy, setBusy] = useState(false),
    [problem, setProblem] = useState('');
  const time = (value: string) =>
    new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: timezone }).format(
      new Date(value),
    );
  if (!online)
    return (
      <p className="error" role="alert">
        Sin conexión. Los pedidos en línea necesitan Internet: los clientes verán que la tienda
        todavía no los abre.
      </p>
    );
  if (configuring)
    return (
      <OrderSettings
        branchId={branchId}
        onClose={async (saved) => {
          setConfiguring(false);
          if (saved) await onSettled();
          await reload();
        }}
      />
    );
  const order = board?.orders.find((o) => o.id === opened);
  const closed = (board?.orders ?? []).filter((o) => !open(o)).reverse();
  async function pause(paused: boolean) {
    setBusy(true);
    setProblem('');
    try {
      await request('/orders/pause', { branch_id: branchId, paused });
      await reload();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const card = (o: Order) => (
    <li key={o.id}>
      <button type="button" className={`order-card ${o.status}`} onClick={() => setOpened(o.id)}>
        <span>
          <strong>#{o.number}</strong> {o.customer_name}
        </span>
        <span>
          {o.pickup ? <b className="badge">Recoge en tienda</b> : o.colony} · {time(o.created_at)}
        </span>
        <span>
          {o.items.filter((i) => i.quantity_milli).length} productos ·{' '}
          <strong>{pesos(o.total_cents)}</strong>
        </span>
        {o.paid && <em>Pagado en línea</em>}
        {o.refund_cents > 0 && <em>Falta devolver {pesos(o.refund_cents)}</em>}
        {o.needs_approval && <em>Falta que el cliente acepte los cambios</em>}
        {o.status === 'outside' && <em>Afuera de la casa</em>}
        {o.status === 'new' && !o.previous_orders && <em>Primer pedido: confirma por teléfono</em>}
      </button>
    </li>
  );
  return (
    <>
      <div className="orders-top">
        {board?.enabled && (
          <button
            type="button"
            className={board.paused ? 'primary' : 'secondary'}
            disabled={busy}
            onClick={() => pause(!board.paused)}
          >
            {board.paused ? 'Volver a recibir pedidos' : 'Pausar pedidos nuevos'}
          </button>
        )}
        {isAdmin && (
          <button type="button" className="secondary" onClick={() => setConfiguring(true)}>
            <Settings size={16} /> Configurar
          </button>
        )}
      </div>
      {(problem || error) && (
        <p className="error" role="alert">
          {problem || error}
        </p>
      )}
      {board?.paused && (
        <p className="notice">
          Pedidos en pausa: los clientes no pueden enviar pedidos nuevos. Los que ya están siguen
          igual.
        </p>
      )}
      {!board ? (
        isAdmin ? (
          <section className="card">
            <div className="card-title">
              <h2>Pedidos en línea</h2>
              <p>
                Los clientes piden desde su teléfono, a domicilio o para recoger, y pagan al
                recibir. Están apagados en esta sucursal: configúralos para empezar.
              </p>
            </div>
          </section>
        ) : (
          !error && <p>Cargando pedidos…</p>
        )
      ) : (
        <>
          <div className="orders-board">
            {columns.map(({ title, of }) => {
              const list = board.orders.filter(of);
              if (!list.length && title === 'Falta devolver') return null;
              return (
                <section key={title} aria-label={title}>
                  <h2>
                    {title} <span>{list.length}</span>
                  </h2>
                  {list.length ? <ul>{list.map(card)}</ul> : <p>Ninguno</p>}
                </section>
              );
            })}
          </div>
          {closed.length > 0 && (
            <details className="card orders-closed">
              <summary>Cerrados en las últimas 24 horas ({closed.length})</summary>
              <ul>
                {closed.map((o) => (
                  <li key={o.id}>
                    <button type="button" className="link" onClick={() => setOpened(o.id)}>
                      #{o.number} {o.customer_name}
                    </button>
                    <span>
                      {statusNames[o.status]} · {pesos(o.total_cents)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {order && board && (
        <OrderDetail
          key={order.id}
          order={order}
          slug={board.slug!}
          card={!!board.card}
          isAdmin={isAdmin}
          branchId={branchId}
          catalogVersion={catalogVersion}
          registerNumber={registerNumber}
          time={time}
          reload={reload}
          onSettled={onSettled}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}

// What each step offers: the usual next one first, then the other ways out.
const actions: Partial<
  Record<
    OrderStatus,
    { next?: [OrderStatus, string]; ends?: [OrderStatus, string]; back?: [OrderStatus, string] }
  >
> = {
  new: { next: ['preparing', 'Aceptar y preparar'], ends: ['rejected', 'Rechazar'] },
  preparing: { next: ['ready', 'Ya está listo'], ends: ['cancelled', 'Cancelar pedido'] },
  ready: {
    next: ['on_way', 'Ya va en camino'],
    ends: ['cancelled', 'Cancelar pedido'],
    back: ['preparing', 'Regresar a En proceso'],
  },
  on_way: {
    next: ['outside', 'Ya está afuera de su casa'],
    ends: ['failed', 'No se pudo entregar'],
    back: ['ready', 'Regresar a Listo'],
  },
  outside: {
    next: ['delivered', 'Entregado'],
    ends: ['failed', 'No se pudo entregar'],
    back: ['on_way', 'Regresar a En camino'],
  },
  delivered: { back: ['on_way', 'No se ha entregado: regresar a En camino'] },
};
// Somebody comes for it: from ready it is charged and handed over in one step.
const pickupActions: typeof actions = {
  ...actions,
  ready: {
    ends: ['cancelled', 'Cancelar pedido'],
    back: ['preparing', 'Regresar a En proceso'],
  },
  delivered: {},
};
function OrderDetail({
  order,
  slug,
  card,
  isAdmin,
  branchId,
  catalogVersion,
  registerNumber,
  time,
  reload,
  onSettled,
  onClose,
}: {
  order: Order;
  slug: string;
  card: boolean;
  isAdmin: boolean;
  branchId: string;
  catalogVersion?: number;
  registerNumber: number | null;
  time: (value: string) => string;
  reload: () => Promise<void>;
  onSettled: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [ending, setEnding] = useState(false),
    [reason, setReason] = useState(''),
    [editing, setEditing] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    title = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  async function act(path: string, body: object, done?: () => unknown) {
    setBusy(true);
    setError('');
    try {
      await request(`/orders/${path}`, { branch_id: branchId, ...body });
      setEnding(false);
      setReason('');
      await done?.();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'NETWORK'
          ? 'No hay conexión. Intenta de nuevo.'
          : (e as Error).message,
      );
    } finally {
      await reload();
      setBusy(false);
    }
  }
  const move = (status: OrderStatus, why = '') =>
    act(`${order.id}/status`, { from: order.status, status, reason: why });
  const steps = (order.pickup ? pickupActions : actions)[order.status],
    charge = order.pickup ? order.status === 'ready' : owed(order),
    editable = order.status === 'new' || order.status === 'preparing';
  return (
    <dialog
      ref={dialog}
      className="supplier-import-dialog order-dialog"
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="order-head">
        <h2 id={title}>
          Pedido #{order.number} <span className="badge">{statusNames[order.status]}</span>
        </h2>
        <button type="button" className="secondary" onClick={onClose}>
          Cerrar
        </button>
      </div>
      <div className="order-who">
        <div>
          <strong>{order.customer_name}</strong>
          {order.pickup ? (
            <p>
              <b className="badge">Recoge en tienda</b>
            </p>
          ) : (
            <p>
              {order.street} {order.house_number}, {order.colony}
              {order.reference && (
                <>
                  <br />
                  {order.reference}
                </>
              )}
            </p>
          )}
          {order.location && (
            <a
              className="order-phone"
              href={mapLink(order.location)}
              target="_blank"
              rel="noreferrer"
            >
              <MapPin size={16} /> Abrir ubicación en Google Maps
            </a>
          )}
          {order.note && <p className="order-note">Nota: {order.note}</p>}
        </div>
        <div>
          <a href={`tel:+52${order.phone}`} className="order-phone">
            <Phone size={16} /> {phoneText(order.phone)}
          </a>
          <small>
            {order.previous_orders
              ? `${order.previous_orders} ${order.previous_orders === 1 ? 'pedido entregado' : 'pedidos entregados'} antes`
              : 'Primer pedido de este teléfono: llama para confirmar'}
          </small>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => act('block', { phone: order.phone, blocked: !order.blocked })}
          >
            {order.blocked ? 'Desbloquear teléfono' : 'Bloquear teléfono'}
          </button>
        </div>
      </div>
      {order.needs_approval && (
        <p className="notice">
          Esperando a que el cliente acepte los cambios en su teléfono. Si te lo confirma por
          llamada, usa «Cambiar productos» y marca la casilla.
        </p>
      )}
      {editing && editable ? (
        <ItemEditor
          order={order}
          branchId={branchId}
          catalogVersion={catalogVersion}
          onDone={async () => {
            setEditing(false);
            await reload();
          }}
        />
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Cant.</th>
                  <th>Producto</th>
                  <th>Importe</th>
                </tr>
              </thead>
              <tbody>
                {order.items.map((i) => (
                  <tr key={i.line} className={i.quantity_milli ? '' : 'order-gone'}>
                    <td>
                      {quantity(i.quantity_milli, i.bulk)}
                      {i.quantity_milli !== i.requested_milli && (
                        <small>
                          {i.requested_milli
                            ? ` (pidió ${quantity(i.requested_milli, i.bulk)})`
                            : ' (agregado)'}
                        </small>
                      )}
                    </td>
                    <td>
                      {i.description}
                      <small> {i.clave}</small>
                    </td>
                    <td>{pesos(i.total_cents)}</td>
                  </tr>
                ))}
                {!order.pickup && (
                  <tr>
                    <td />
                    <td>Envío</td>
                    <td>{pesos(order.fee_cents)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="order-total">
            Total <strong>{pesos(order.total_cents)}</strong>
            <span>
              {order.paid
                ? 'Ya está pagado en línea: no cobres nada.'
                : order.payment === 'online' && !order.sale_id
                  ? 'Eligió pagar en línea y todavía no paga. Si no lo hace, cóbrale al entregar.'
                  : order.pickup
                    ? 'Paga en la caja al recogerlo.'
                    : order.payment === 'card'
                      ? 'Paga con tarjeta: lleva la terminal.'
                      : order.pays_with_cents && order.pays_with_cents > order.total_cents
                        ? `Paga con ${pesos(order.pays_with_cents)}: lleva ${pesos(order.pays_with_cents - order.total_cents)} de cambio.`
                        : 'Paga en efectivo, exacto.'}
            </span>
          </p>
          {editable && (
            <button type="button" className="secondary" onClick={() => setEditing(true)}>
              Cambiar productos o pesos
            </button>
          )}
        </>
      )}
      {order.courier_token && <CourierCode order={order} slug={slug} />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {order.refund_cents > 0 && (
        <section className="order-settle">
          <h3>Devolver {pesos(order.refund_cents)}</h3>
          <p>
            El cliente lo pagó en línea y ya no corresponde. Se devuelve a mano desde la cuenta de
            Clip, que solo lo permite el mismo día del pago; después hay que hablar con Clip o
            devolverlo por transferencia.
          </p>
          {isAdmin ? (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(`${order.id}/refunded`, { refund_cents: order.refund_cents })}
            >
              Ya lo devolví
            </button>
          ) : (
            <p className="notice">Avisa al administrador para que lo devuelva hoy.</p>
          )}
        </section>
      )}
      {!editing && charge && (
        <section className="order-settle">
          <h3>
            {order.paid
              ? order.pickup
                ? 'Entregar'
                : 'Registrar la venta'
              : order.pickup
                ? 'Entregar y cobrar'
                : 'Recibir el dinero'}
          </h3>
          <p>
            {order.paid
              ? 'Ya está pagado en línea. Cuando el cliente lo tenga, regístralo:'
              : order.pickup
                ? 'Cuando pase por él y te pague, regístralo:'
                : 'Cuando tengas el pago, regístralo:'}{' '}
            queda como venta{order.paid ? '' : ' de tu turno'} por{' '}
            <strong>{pesos(order.total_cents)}</strong> y descuenta el inventario.
            {order.paid && ' No entra en tu corte.'}
          </p>
          {registerNumber == null ? (
            <p className="notice">Selecciona tu caja para registrarlo.</p>
          ) : (
            <div className="import-actions">
              {(order.paid
                ? (['online'] as const)
                : card || order.pickup || order.payment === 'card'
                  ? (['cash', 'card'] as const)
                  : (['cash'] as const)
              ).map((payment) => (
                <button
                  key={payment}
                  type="button"
                  className={
                    payment === order.payment || payment === 'online' ? 'primary' : 'secondary'
                  }
                  disabled={busy}
                  onClick={() =>
                    act(
                      `${order.id}/settle`,
                      { payment, total_cents: order.total_cents },
                      async () => {
                        await onSettled();
                        onClose();
                      },
                    )
                  }
                >
                  {payment === 'online'
                    ? 'Entregado, ya estaba pagado'
                    : payment === 'cash'
                      ? 'Recibí el efectivo'
                      : 'Se pagó con tarjeta'}
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      {!editing && steps && (
        <div className="import-actions order-actions">
          {ending && steps.ends ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void move(steps.ends![0], reason);
              }}
            >
              <label htmlFor={`${title}-reason`}>Motivo (el cliente lo verá)</label>
              <input
                id={`${title}-reason`}
                value={reason}
                required
                maxLength={200}
                autoFocus
                onChange={(e) => setReason(e.target.value)}
              />
              <button className="danger" disabled={busy}>
                {steps.ends[1]}
              </button>
              <button type="button" className="secondary" onClick={() => setEnding(false)}>
                Regresar
              </button>
            </form>
          ) : (
            <>
              {steps.next && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy || order.needs_approval}
                  onClick={() => move(steps.next![0])}
                >
                  {steps.next[1]}
                </button>
              )}
              {steps.ends && (
                <button type="button" className="danger-outline" onClick={() => setEnding(true)}>
                  {steps.ends[1]}
                </button>
              )}
              {steps.back && !order.sale_id && (
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => move(steps.back![0])}
                >
                  {steps.back[1]}
                </button>
              )}
            </>
          )}
        </div>
      )}
      <details className="order-log">
        <summary>Historial del pedido</summary>
        <ul>
          {order.events.map((e, i) => (
            <li key={i}>
              {time(e.occurred_at)} · {eventNames[e.kind] ?? e.kind}
              {e.actor === 'store'
                ? ` · ${e.user_name}`
                : e.actor === 'courier'
                  ? ' · repartidor'
                  : e.actor === 'system'
                    ? ' · automático'
                    : ' · cliente'}
              {e.note && ` · ${e.note}`}
            </li>
          ))}
        </ul>
      </details>
    </dialog>
  );
}

function Qr({ text, label }: { text: string; label: string }) {
  const [path, setPath] = useState<{ d: string; size: number } | null>(null);
  useEffect(() => {
    let current = true;
    void import('@zxing/library').then((z) => {
      const matrix = new z.QRCodeWriter().encode(text, z.BarcodeFormat.QR_CODE, 0, 0, new Map());
      let d = '';
      for (let y = 0; y < matrix.getHeight(); y++)
        for (let x = 0; x < matrix.getWidth(); x++) if (matrix.get(x, y)) d += `M${x} ${y}h1v1h-1z`;
      if (current) setPath({ d, size: matrix.getWidth() });
    });
    return () => {
      current = false;
    };
  }, [text]);
  return (
    path && (
      <svg
        viewBox={`0 0 ${path.size} ${path.size}`}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges"
      >
        <rect width="100%" height="100%" fill="#fff" />
        <path d={path.d} fill="#000" />
      </svg>
    )
  );
}

// Scanned with the phone of whoever delivers; it opens the address and the buttons, without an
// account. It works until the order is delivered or closed.
function CourierCode({ order, slug }: { order: Order; slug: string }) {
  const link = `${window.location.origin}/entrega/${slug}#${order.courier_token}`;
  return (
    <div className="order-qr">
      <Qr text={link} label="Código QR para el repartidor" />
      <div>
        <strong>Para quien lo lleva</strong>
        <p>
          Que escanee este código con la cámara de su celular: verá la dirección, cuánto cobrar y
          los botones para avisar «En camino», «Afuera» y «Entregado».
        </p>
        <a href={link} target="_blank" rel="noreferrer">
          Abrir en este equipo
        </a>
      </div>
    </div>
  );
}

function ItemEditor({
  order,
  branchId,
  catalogVersion,
  onDone,
}: {
  order: Order;
  branchId: string;
  catalogVersion?: number;
  onDone: () => Promise<void>;
}) {
  type Row = { id: string; description: string; bulk: boolean; asked: number | null; text: string };
  const { index } = useCatalog(branchId, catalogVersion);
  // The order as it was when editing started: if the customer changes it meanwhile, it is refused.
  const [version] = useState(order.updated_at),
    [rows, setRows] = useState<Row[]>(() =>
      order.items.map((i) => ({
        id: i.product_id,
        description: i.description,
        bulk: i.bulk,
        asked: i.requested_milli,
        text: String(i.quantity_milli / 1000),
      })),
    ),
    [query, setQuery] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const id = useId();
  const set = (at: string, text: string) =>
    setRows((list) => list.map((r) => (r.id === at ? { ...r, text } : r)));
  async function save(event: FormEvent) {
    event.preventDefault();
    const items = rows.map((r) => ({
      product_id: r.id,
      quantity_milli:
        r.text.trim() === ''
          ? -1
          : r.bulk
            ? parseKilos(r.text)
            : /^\d{1,4}$/.test(r.text.trim())
              ? Number(r.text) * 1000
              : -1,
    }));
    const wrong = items.findIndex((i) => i.quantity_milli < 0);
    if (wrong >= 0) return setError(`Revisa la cantidad de «${rows[wrong].description}».`);
    setBusy(true);
    setError('');
    try {
      await request(`/orders/${order.id}/items`, {
        branch_id: branchId,
        version,
        items,
        confirmed_by_phone: confirmed,
      });
      await onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const found = query.trim() ? index.search(query, 8) : [];
  return (
    <form className="order-editor" onSubmit={save}>
      <p>Escribe lo que sí se va a llevar. Pon 0 en lo que no hay.</p>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <label htmlFor={`${id}-${r.id}`}>
              {r.description}
              <small>
                {r.asked ? `Pidió ${quantity(r.asked, r.bulk)}` : 'Agregado por la tienda'}
              </small>
            </label>
            <input
              id={`${id}-${r.id}`}
              inputMode={r.bulk ? 'decimal' : 'numeric'}
              value={r.text}
              onChange={(e) => set(r.id, e.target.value)}
            />
            <span>{r.bulk ? 'kg' : 'pzas'}</span>
            <button
              type="button"
              className="icon-button"
              aria-label={`No hay ${r.description}`}
              onClick={() => set(r.id, '0')}
            >
              <Trash2 size={18} />
            </button>
          </li>
        ))}
      </ul>
      <label htmlFor={`${id}-add`}>Agregar o sustituir por otro producto</label>
      <input
        id={`${id}-add`}
        type="search"
        autoComplete="off"
        value={query}
        placeholder="Busca por nombre o clave"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
      />
      {found.length > 0 && (
        <ul className="order-found">
          {found.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => {
                  if (!rows.some((r) => r.id === p.id))
                    setRows((list) => [
                      ...list,
                      {
                        id: p.id,
                        description: p.description,
                        bulk: p.bulk,
                        asked: null,
                        text: '1',
                      },
                    ]);
                  setQuery('');
                }}
              >
                <Plus size={16} /> {p.description} · {pesos(p.price)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="order-check">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        El cliente ya aceptó estos cambios por teléfono
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="import-actions">
        <button className="primary" disabled={busy}>
          {busy ? 'Guardando…' : 'Guardar cambios'}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void onDone()}>
          Regresar
        </button>
      </div>
    </form>
  );
}

type SettingsData = {
  enabled: boolean;
  slug: string;
  phone: string;
  colonies: { name: string; fee_cents: number }[];
  min_order_cents: number;
  opens: string;
  closes: string;
  weekdays: number[];
  card: boolean;
  online: boolean;
  excluded_words: string;
  privacy_notice: string;
};
const days = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const plainMoney = (cents: number) => (cents ? String(cents / 100) : '0');
function OrderSettings({
  branchId,
  onClose,
}: {
  branchId: string;
  onClose: (saved: boolean) => Promise<void>;
}) {
  const [data, setData] = useState<SettingsData | null>(null),
    [colonies, setColonies] = useState<{ name: string; fee: string }[]>([]),
    [minimum, setMinimum] = useState('0'),
    [blocked, setBlocked] = useState<string[]>([]),
    [uncounted, setUncounted] = useState(0),
    // The server has the keys of the store's Clip account.
    [clip, setClip] = useState(false),
    [savedSlug, setSavedSlug] = useState(''),
    [hidden, setHidden] = useState<{ count: number; products: string[] } | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const id = useId();
  useEffect(() => {
    let current = true;
    request(`/orders/settings?branch_id=${branchId}`)
      .then((r) => {
        if (!current) return;
        setData(r.settings);
        if (r.settings.enabled) setSavedSlug(r.settings.slug);
        setColonies(
          (r.settings.colonies.length ? r.settings.colonies : [{ name: '', fee_cents: 0 }]).map(
            (c: any) => ({ name: c.name, fee: plainMoney(c.fee_cents) }),
          ),
        );
        setMinimum(plainMoney(r.settings.min_order_cents));
        setBlocked(r.blocked);
        setUncounted(r.uncounted);
        setClip(!!r.clip);
      })
      .catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [branchId]);
  if (!data)
    return error ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : (
      <p>Cargando configuración…</p>
    );
  const set = (patch: Partial<SettingsData>) => setData({ ...data, ...patch });
  const link = `${window.location.origin}/pedir/${data.slug}`;
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await request('/orders/settings', {
        branch_id: branchId,
        enabled: data!.enabled,
        slug: data!.slug,
        phone: data!.phone,
        colonies: colonies
          .filter((c) => c.name.trim())
          .map((c) => ({ name: c.name, fee_cents: Number(parseMoney(c.fee.trim() || '0')) })),
        min_order_cents: Number(parseMoney(minimum.trim() || '0')),
        opens: data!.opens,
        closes: data!.closes,
        weekdays: data!.weekdays,
        card: data!.card,
        online: data!.online,
        excluded_words: data!.excluded_words,
        privacy_notice: data!.privacy_notice,
      });
      await onClose(true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <form className="card order-settings" onSubmit={save}>
      <div className="card-title">
        <h2>Configurar pedidos en línea</h2>
        <p>Solo para esta sucursal.</p>
      </div>
      <label className="order-check">
        <input
          type="checkbox"
          checked={data.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        Recibir pedidos de clientes
      </label>
      {savedSlug && (
        <div className="order-qr">
          <Qr
            text={`${window.location.origin}/pedir/${savedSlug}`}
            label="Código QR para los clientes"
          />
          <div>
            <strong>Para los clientes</strong>
            <p>Comparte este enlace o imprime el código para ponerlo en la tienda.</p>
            <a
              href={`${window.location.origin}/pedir/${savedSlug}`}
              target="_blank"
              rel="noreferrer"
            >
              {window.location.origin}/pedir/{savedSlug}
            </a>
          </div>
        </div>
      )}
      {uncounted > 0 && (
        <p className="notice">
          {uncounted.toLocaleString('es-MX')} productos nunca se han contado en Inventario. Los
          clientes los verán como «por confirmar».
        </p>
      )}
      <div className="fields">
        <div className="field">
          <label htmlFor={`${id}-slug`}>Dirección para los clientes</label>
          <input
            id={`${id}-slug`}
            value={data.slug}
            maxLength={40}
            required
            onChange={(e) => set({ slug: e.target.value.toLowerCase() })}
          />
          <small>
            {link}. Al cambiarla, el enlace anterior y los pedidos en curso dejan de abrir.
          </small>
        </div>
        <div className="field">
          <label htmlFor={`${id}-phone`}>Teléfono de la tienda</label>
          <input
            id={`${id}-phone`}
            type="tel"
            value={data.phone}
            maxLength={30}
            onChange={(e) => set({ phone: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-minimum`}>Pedido mínimo a domicilio ($)</label>
          <input
            id={`${id}-minimum`}
            inputMode="decimal"
            value={minimum}
            onChange={(e) => setMinimum(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-opens`}>Recibe pedidos desde</label>
          <input
            id={`${id}-opens`}
            type="time"
            value={data.opens}
            required
            onChange={(e) => set({ opens: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-closes`}>Hasta</label>
          <input
            id={`${id}-closes`}
            type="time"
            value={data.closes}
            required
            onChange={(e) => set({ closes: e.target.value })}
          />
        </div>
      </div>
      <fieldset className="order-days">
        <legend>Días</legend>
        {days.map((d, i) => (
          <label key={d} className="order-check">
            <input
              type="checkbox"
              checked={data.weekdays.includes(i)}
              onChange={(e) =>
                set({
                  weekdays: e.target.checked
                    ? [...data.weekdays, i].sort()
                    : data.weekdays.filter((x) => x !== i),
                })
              }
            />
            {d}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Colonias a las que llevas pedidos y costo de envío</legend>
        {colonies.map((c, i) => (
          <div className="order-colony" key={i}>
            <input
              aria-label={`Colonia ${i + 1}`}
              placeholder="Nombre de la colonia"
              maxLength={80}
              value={c.name}
              onChange={(e) =>
                setColonies(colonies.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
              }
            />
            <input
              aria-label={`Envío a la colonia ${i + 1} en pesos`}
              inputMode="decimal"
              value={c.fee}
              onChange={(e) =>
                setColonies(colonies.map((x, j) => (j === i ? { ...x, fee: e.target.value } : x)))
              }
            />
            <button
              type="button"
              className="icon-button"
              aria-label={`Quitar colonia ${i + 1}`}
              onClick={() => setColonies(colonies.filter((_, j) => j !== i))}
            >
              <Trash2 size={18} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() => setColonies([...colonies, { name: '', fee: colonies.at(-1)?.fee ?? '0' }])}
        >
          <Plus size={16} /> Agregar colonia
        </button>
      </fieldset>
      <label className="order-check">
        <input
          type="checkbox"
          checked={data.card}
          onChange={(e) => set({ card: e.target.checked })}
        />
        También se puede pagar con tarjeta al recibir (llevando la terminal)
      </label>
      <label className="order-check">
        <input
          type="checkbox"
          checked={data.online}
          disabled={!clip && !data.online}
          onChange={(e) => set({ online: e.target.checked })}
        />
        También se puede pagar en línea con tarjeta (Clip)
      </label>
      {!clip && (
        <p>
          Para cobrar en línea falta conectar la cuenta de Clip en el servidor, con sus claves
          reales.
        </p>
      )}
      <div className="field">
        <label htmlFor={`${id}-words`}>No ofrecer productos que digan</label>
        <textarea
          id={`${id}-words`}
          rows={4}
          maxLength={3000}
          value={data.excluded_words}
          onChange={(e) => {
            set({ excluded_words: e.target.value });
            setHidden(null);
          }}
        />
        <small>
          Separa con comas. Se busca en el nombre, la categoría y el departamento del producto.
        </small>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            request('/orders/settings/restricted', {
              branch_id: branchId,
              words: data.excluded_words,
            })
              .then(setHidden)
              .catch((e) => setError(e.message))
          }
        >
          Ver qué productos quedan fuera
        </button>
        {hidden && (
          <details className="import-issues" open>
            <summary>{hidden.count.toLocaleString('es-MX')} productos no se ofrecen</summary>
            <p>{hidden.products.join(' · ') || 'Ninguno coincide con esas palabras.'}</p>
          </details>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-privacy`}>Aviso de privacidad</label>
        <textarea
          id={`${id}-privacy`}
          rows={5}
          maxLength={5000}
          value={data.privacy_notice}
          onChange={(e) => set({ privacy_notice: e.target.value })}
        />
        <small>
          Es un texto de ejemplo: complétalo con el nombre y domicilio del responsable y revísalo
          con quien te asesore.
        </small>
      </div>
      {blocked.length > 0 && (
        <fieldset>
          <legend>Teléfonos bloqueados</legend>
          <ul className="order-blocked">
            {blocked.map((phone) => (
              <li key={phone}>
                {phoneText(phone)}
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    request('/orders/block', { branch_id: branchId, phone, blocked: false })
                      .then(() => setBlocked(blocked.filter((p) => p !== phone)))
                      .catch((e) => setError(e.message))
                  }
                >
                  Desbloquear
                </button>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="import-actions">
        <button className="primary" disabled={busy}>
          {busy ? 'Guardando…' : 'Guardar configuración'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void onClose(false)}
        >
          Regresar
        </button>
      </div>
    </form>
  );
}
