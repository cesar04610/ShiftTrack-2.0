import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronLeft,
  MapPin,
  Minus,
  Phone,
  Plus,
  Search,
  ShoppingBasket,
} from 'lucide-react';
import { mapLink } from '../../../../packages/domain/index.js';
import {
  amountOf,
  call,
  CallError,
  backFromPaying,
  newToken,
  paintStore,
  payOnline,
  pesos,
  phoneText,
  quantityText,
  read,
  write,
  type Location,
  type Offer,
  type Order,
  type StoreInfo,
} from './client';
import Assistant, { newTalk, type Talk } from './Assistant';
import Tracking from './Tracking';

type CartLine = { offer: Offer; milli: number };
type Option = Offer & { quantity_milli: number; choose_weight: boolean };
type Ask = { text: string; options: Option[] };
type Profile = {
  name: string;
  phone: string;
  colony: string;
  street: string;
  house: string;
  reference: string;
  location: Location | null;
};
type Sent = { token: string; number: number; at: string };
const blank: Profile = {
  name: '',
  phone: '',
  colony: '',
  street: '',
  house: '',
  reference: '',
  location: null,
};
const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const STEP = 250;

export function Stepper({
  offer,
  milli,
  onChange,
}: {
  offer: Offer;
  milli: number;
  onChange: (milli: number) => void;
}) {
  const step = offer.bulk ? STEP : 1000;
  // After an odd weight (20 pesos of ham) the buttons go to the next quarter of a kilo.
  const less = Math.max(0, (Math.ceil(milli / step) - 1) * step),
    more = Math.min(offer.max_milli, (Math.floor(milli / step) + 1) * step);
  return (
    <div className="stepper" role="group" aria-label={`Cantidad de ${offer.description}`}>
      <button type="button" aria-label="Menos" onClick={() => onChange(less)}>
        <Minus size={20} />
      </button>
      <output>{quantityText(milli, offer.bulk)}</output>
      <button
        type="button"
        aria-label="Más"
        disabled={milli >= offer.max_milli}
        onClick={() => onChange(more)}
      >
        <Plus size={20} />
      </button>
    </div>
  );
}

// What the customer is buying. Touching it shows it large.
export function Photo({ offer }: { offer: Offer }) {
  const [failed, setFailed] = useState(false),
    dialog = useRef<HTMLDialogElement>(null),
    [large, setLarge] = useState(false);
  if (!offer.photo || failed) return null;
  return (
    <>
      <button
        type="button"
        className="photo"
        aria-label={`Ver foto de ${offer.description}`}
        onClick={() => {
          setLarge(true);
          dialog.current?.showModal();
        }}
      >
        <img src={`${offer.photo}/small`} alt="" loading="lazy" onError={() => setFailed(true)} />
      </button>
      <dialog
        ref={dialog}
        className="photo-large"
        aria-label={offer.description}
        onClick={() => dialog.current?.close()}
        onClose={() => setLarge(false)}
      >
        {large && <img src={offer.photo} alt={offer.description} />}
        <p>{offer.description}</p>
        <button type="button" className="main">
          Cerrar
        </button>
      </dialog>
    </>
  );
}

export default function Shop({ slug }: { slug: string }) {
  const key = (name: string) => `mostrador-pedidos-${slug}-${name}`;
  const [store, setStore] = useState<StoreInfo | null>(null),
    [failed, setFailed] = useState<CallError | null>(null),
    [cart, setCart] = useState<CartLine[]>(() => read(key('cart'), [])),
    [sent, setSent] = useState<Sent[]>(() => read(key('orders'), [])),
    [view, setView] = useState<'shop' | 'cart' | { token: string }>(() => {
      const paying = backFromPaying(slug);
      if (paying) return { token: paying };
      const last = read<Sent[]>(key('orders'), []).at(-1);
      // Coming back to the page with an order on its way opens the order.
      return last && Date.now() - Date.parse(last.at) < 6 * 3600_000 && !read(key('seen'), false)
        ? { token: last.token }
        : 'shop';
    }),
    [text, setText] = useState(''),
    [asks, setAsks] = useState<Ask[] | null>(null),
    [talk, setTalk] = useState<Talk>(newTalk),
    [byHand, setByHand] = useState(false),
    // Said to the assistant or written with the address: what to bring change for.
    [paysWith, setPaysWith] = useState(''),
    // Another number is another purchase: the conversation of the one before stops.
    [purchase, setPurchase] = useState(0),
    // Comes for it, instead of having it delivered.
    [pickup, setPickup] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const box = useId(),
    results = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    call(slug, '')
      .then((s) => {
        setStore(s);
        setFailed(null);
        paintStore(s.name);
        document.title = `${s.name} · Pedidos en línea`;
      })
      .catch(setFailed);
  }, [slug]);
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);
  useEffect(() => write(key('cart'), cart), [cart]);
  useEffect(() => write(key('orders'), sent.slice(-10)), [sent]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);
  // Prices and stock of a cart left from another moment.
  const refresh = useCallback(async () => {
    const lines: CartLine[] = read(key('cart'), []);
    if (!lines.length) return '';
    const { products } = await call(slug, '/quote', { product_ids: lines.map((l) => l.offer.id) });
    // Cancelled while the prices were on their way.
    if (!read<CartLine[]>(key('cart'), []).length) return '';
    const now = new Map<string, Offer>(products.map((p: Offer) => [p.id, p]));
    const notes: string[] = [];
    const next = lines.flatMap((l) => {
      const offer = now.get(l.offer.id);
      if (!offer || !offer.max_milli) {
        notes.push(`Ya no hay «${l.offer.description}».`);
        return [];
      }
      if (offer.price !== l.offer.price)
        notes.push(`«${offer.description}» ahora cuesta ${pesos(offer.price)}.`);
      if (l.milli > offer.max_milli)
        notes.push(`De «${offer.description}» hay ${quantityText(offer.max_milli, offer.bulk)}.`);
      return [{ offer, milli: Math.min(l.milli, offer.max_milli) }];
    });
    setCart(next);
    return notes.join(' ');
  }, [slug]);

  const quantity = (id: string) => cart.find((l) => l.offer.id === id)?.milli ?? 0;
  function put(offer: Offer, milli: number) {
    setCart((lines) =>
      !milli
        ? lines.filter((l) => l.offer.id !== offer.id)
        : lines.some((l) => l.offer.id === offer.id)
          ? lines.map((l) => (l.offer.id === offer.id ? { offer, milli } : l))
          : [...lines, { offer, milli }],
    );
  }
  // Sent or cancelled, the next purchase starts from nothing.
  function clear() {
    setCart([]);
    setAsks(null);
    setTalk(newTalk);
    setPaysWith('');
    setPickup(false);
    setByHand(false);
    setText('');
    setError('');
    setPurchase((n) => n + 1);
  }
  function cancel() {
    // The next order is not a retry of this one.
    write(key('sending'), null);
    clear();
    setView('shop');
  }
  // It was sent, but the connection failed before the store answered.
  const unsure = () => !!read(key('sending'), null);
  async function search(words: string) {
    if (!words.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await call(slug, '/interpret', { text: words.trim().slice(0, 1000) });
      setAsks(r.asks);
      if (!r.asks.length) setError('Escribe qué productos necesitas, por ejemplo: una leche.');
      else setTimeout(() => results.current?.focus(), 0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (failed && !store)
    return (
      <main className="message">
        <h1>
          {failed.code === 'NETWORK' ? 'Sin conexión' : 'Esta tienda no recibe pedidos en línea'}
        </h1>
        <p>
          {failed.code === 'NETWORK'
            ? failed.message
            : 'Revisa que el enlace esté completo o pregunta en la tienda.'}
        </p>
        {failed.code === 'NETWORK' && (
          <button className="main" onClick={load}>
            Intentar de nuevo
          </button>
        )}
      </main>
    );
  if (!store)
    return (
      <main className="message">
        <p>Cargando la tienda…</p>
      </main>
    );
  if (typeof view === 'object')
    return (
      <Tracking
        slug={slug}
        store={store}
        token={view.token}
        onBack={() => {
          write(key('seen'), true);
          setView('shop');
        }}
        onGone={() => {
          setSent((list) => list.filter((s) => s.token !== view.token));
          setView('shop');
        }}
      />
    );
  if (view === 'cart')
    return (
      <Checkout
        slug={slug}
        store={store}
        cart={cart}
        put={put}
        refresh={refresh}
        storageKey={key}
        paysWith={paysWith}
        setPaysWith={setPaysWith}
        pickup={pickup}
        setPickup={setPickup}
        onBack={() => setView('shop')}
        onSent={(token, order) => {
          setSent((list) => [
            ...list.filter((s) => s.token !== token),
            { token, number: order.number, at: order.created_at },
          ]);
          write(key('seen'), false);
          clear();
          setView({ token });
        }}
        onCancel={cancel}
      />
    );
  const total = cart.reduce((sum, l) => sum + amountOf(l.offer, l.milli), 0);
  const last = sent.at(-1);
  return (
    <>
      <header className="top">
        <p>Pedidos a domicilio o para recoger</p>
        <h1>{store.name}</h1>
        <span className={store.open ? 'state open' : 'state'}>
          {store.open
            ? `Abierto hasta las ${store.closes}`
            : store.paused
              ? 'Pedidos en pausa por un momento'
              : 'Cerrado por ahora'}
        </span>
      </header>
      <main className="shop">
        {last && (
          <button className="last-order" onClick={() => setView({ token: last.token })}>
            Ver mi pedido #{last.number}
          </button>
        )}
        {!store.open && (
          <p className="note" role="status">
            {!store.enabled
              ? 'La tienda no está recibiendo pedidos en línea por ahora.'
              : store.paused
                ? 'La tienda no está recibiendo pedidos en este momento. Intenta en unos minutos.'
                : `Recibimos pedidos de ${store.opens} a ${store.closes}${
                    store.weekdays.length < 7
                      ? `: ${store.weekdays.map((d) => DAYS[d]).join(', ')}`
                      : ' todos los días'
                  }. Puedes ir armando tu pedido.`}
          </p>
        )}
        {store.assistant && !byHand ? (
          <>
            <Assistant
              key={purchase}
              slug={slug}
              talk={talk}
              setTalk={setTalk}
              cart={cart}
              onChange={put}
              onPickup={setPickup}
              onPaysWith={(pesos) => setPaysWith(pesos ? String(pesos) : '')}
              onFail={(words) => {
                setByHand(true);
                setText(words);
                search(words);
              }}
            />
            {cart.length > 0 && (
              <section className="result" aria-label="Tu pedido">
                <h2>Tu pedido</h2>
                <ul>
                  {cart.map((l) => (
                    <li key={l.offer.id}>
                      <Photo offer={l.offer} />
                      <div>
                        <strong>{l.offer.description}</strong>
                        <span>
                          {pesos(amountOf(l.offer, l.milli))}
                          {l.offer.available === 'ask' && ' · por confirmar'}
                        </span>
                      </div>
                      <Stepper offer={l.offer} milli={l.milli} onChange={(m) => put(l.offer, m)} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <>
            {byHand && (
              <p className="note" role="status">
                El asistente no está disponible por ahora. Elige aquí tus productos.
              </p>
            )}
            <form
              className="ask"
              onSubmit={(e) => {
                e.preventDefault();
                search(text);
              }}
            >
              <label htmlFor={box}>¿Qué necesitas?</label>
              <textarea
                id={box}
                rows={3}
                maxLength={1000}
                value={text}
                placeholder="Una leche, medio kilo de tortillas y una pasta de dientes"
                onChange={(e) => setText(e.target.value)}
              />
              <button className="main" disabled={busy || !text.trim()}>
                <Search size={20} /> {busy ? 'Buscando…' : 'Buscar'}
              </button>
              <small>También puedes dictarlo con el micrófono de tu teclado.</small>
            </form>
            {error && (
              <p className="problem" role="alert">
                {error}
              </p>
            )}
          </>
        )}
        <div ref={results} tabIndex={-1} className="asks">
          {asks?.map((ask, i) => (
            <AskResult key={`${i}-${ask.text}`} ask={ask} quantity={quantity} put={put} />
          ))}
        </div>
        {cart.length > 0 && <CancelCart unsure={unsure} onCancel={cancel} />}
      </main>
      {cart.length > 0 && (
        <div className="cart-bar">
          <button className="main" onClick={() => setView('cart')}>
            <ShoppingBasket size={20} />
            <span>
              Ver mi pedido ({cart.length} {cart.length === 1 ? 'producto' : 'productos'})
            </span>
            <strong>{pesos(total)}</strong>
          </button>
        </div>
      )}
    </>
  );
}

function AskResult({
  ask,
  quantity,
  put,
}: {
  ask: Ask;
  quantity: (id: string) => number;
  put: (offer: Offer, milli: number) => void;
}) {
  const [all, setAll] = useState(false);
  const chosen = ask.options.some((o) => quantity(o.id) > 0);
  const shown = all ? ask.options : ask.options.slice(0, 4);
  return (
    <section className={chosen ? 'result chosen' : 'result'} aria-label={ask.text}>
      <h2>
        <span className="asked">{ask.text}</span>
        {chosen && (
          <span className="tick">
            <Check size={16} /> Agregado
          </span>
        )}
      </h2>
      {!ask.options.length ? (
        <p className="none">
          No lo encontramos. Prueba con otra palabra o escríbelo en las notas del pedido.
        </p>
      ) : (
        <>
          {!chosen && ask.options.length > 1 && <p className="hint">Elige cuál quieres:</p>}
          <ul>
            {shown.map((o) => {
              const milli = quantity(o.id);
              return (
                <li key={o.id} className={o.available === 'no' ? 'out' : ''}>
                  <Photo offer={o} />
                  <div>
                    <strong>{o.description}</strong>
                    <span>
                      {pesos(o.price)}
                      {o.bulk ? ' por kilo' : ''}
                      {o.available === 'ask' && ' · por confirmar'}
                      {o.available === 'no' && ' · agotado'}
                    </span>
                  </div>
                  {milli > 0 ? (
                    <Stepper offer={o} milli={milli} onChange={(m) => put(o, m)} />
                  ) : (
                    o.available !== 'no' && (
                      <button
                        type="button"
                        className="add"
                        aria-label={`Agregar ${o.description}`}
                        onClick={() => put(o, o.quantity_milli)}
                      >
                        Agregar
                        {(o.bulk || o.quantity_milli > 1000) &&
                          ` ${quantityText(o.quantity_milli, o.bulk)}`}
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          {!all && ask.options.length > 4 && (
            <button type="button" className="more" onClick={() => setAll(true)}>
              Ver más opciones
            </button>
          )}
        </>
      )}
    </section>
  );
}

// Leaves the purchase before sending it. It asks first: the whole order is lost.
function CancelCart({ unsure, onCancel }: { unsure: () => boolean; onCancel: () => void }) {
  const [asking, setAsking] = useState(false);
  return asking ? (
    <div className="confirm">
      <span>
        {unsure()
          ? 'Tu pedido pudo haber llegado a la tienda. Si cancelas aquí, llama también para avisar. ¿Cancelar?'
          : '¿Cancelar y quitar todos los productos?'}
      </span>
      <button type="button" className="danger" onClick={onCancel}>
        Sí, cancelar
      </button>
      <button type="button" onClick={() => setAsking(false)}>
        No
      </button>
    </div>
  ) : (
    <button type="button" className="more" onClick={() => setAsking(true)}>
      Cancelar pedido
    </button>
  );
}

function Checkout({
  slug,
  store,
  cart,
  put,
  refresh,
  storageKey,
  paysWith,
  setPaysWith,
  pickup,
  setPickup,
  onBack,
  onSent,
  onCancel,
}: {
  slug: string;
  store: StoreInfo;
  cart: CartLine[];
  put: (offer: Offer, milli: number) => void;
  refresh: () => Promise<string>;
  storageKey: (name: string) => string;
  paysWith: string;
  setPaysWith: (pesos: string) => void;
  pickup: boolean;
  setPickup: (pickup: boolean) => void;
  onBack: () => void;
  onSent: (token: string, order: Order) => void;
  onCancel: () => void;
}) {
  const [profile, setProfile] = useState<Profile>(() => ({
      ...blank,
      ...read(storageKey('profile'), blank),
    })),
    [remembered] = useState(profile.location),
    [note, setNote] = useState(''),
    [payment, setPayment] = useState<Order['payment']>('cash'),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [error, setError] = useState('');
  const form = useId();
  useEffect(() => {
    refresh()
      .then(setNotice)
      .catch(() => {});
  }, [refresh]);
  const products = cart.reduce((sum, l) => sum + amountOf(l.offer, l.milli), 0),
    colony = store.colonies.find((c) => !pickup && c.name === profile.colony),
    total = products + (colony?.fee_cents ?? 0),
    // The minimum pays for the trip.
    missing = pickup ? 0 : store.min_order_cents - products,
    weighed = cart.some((l) => l.offer.bulk);
  const field = (name: Exclude<keyof Profile, 'location'>) => ({
    id: `${form}-${name}`,
    name,
    value: profile[name],
    onChange: (e: { target: { value: string } }) =>
      setProfile((p) => ({
        ...p,
        [name]: e.target.value,
        // The point saved with a previous order belongs to that other address.
        location:
          p.location === remembered && ['colony', 'street', 'house'].includes(name)
            ? null
            : p.location,
      })),
  });
  // What can be chosen: at the store everything but online is the same.
  const ways: Order['payment'][] = [
      'cash',
      ...(store.card && !pickup ? (['card'] as const) : []),
      ...(store.online ? (['online'] as const) : []),
    ],
    way = ways.includes(payment) ? payment : 'cash';
  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const cash = paysWith.trim() ? Math.round(Number(paysWith.replace(/[$,\s]/g, '')) * 100) : null;
    if (!pickup && way === 'cash' && cash !== null && !(cash >= total)) {
      setError(`Escribe una cantidad que cubra ${pesos(total)}, o deja la casilla vacía.`);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    write(storageKey('profile'), profile);
    // The same token goes again when nobody knows if the order arrived, so it is never doubled.
    const token = read<string | null>(storageKey('sending'), null) ?? newToken();
    write(storageKey('sending'), token);
    try {
      const order = await call(slug, '/orders', {
        token,
        items: cart.map((l) => ({ product_id: l.offer.id, quantity_milli: l.milli })),
        total_cents: total,
        customer_name: profile.name,
        phone: profile.phone,
        note,
        ...(pickup
          ? { pickup, payment: way }
          : {
              colony: profile.colony,
              street: profile.street,
              house_number: profile.house,
              reference: profile.reference,
              location: profile.location,
              payment: way,
              pays_with_cents: way === 'cash' ? cash : null,
            }),
      });
      write(storageKey('sending'), null);
      onSent(token, order);
      // If Clip fails, the order is already there with its button to pay.
      if (way === 'online' && order.pay === 'now')
        await payOnline(slug, token, order).catch(() => {});
    } catch (e) {
      const code = (e as CallError).code;
      if (code !== 'NETWORK') write(storageKey('sending'), null);
      setError(
        code === 'NETWORK'
          ? 'No sabemos si tu pedido llegó. Revisa tu Internet y toca otra vez «Enviar»: no se duplicará.'
          : code === 'VALIDATION_ERROR'
            ? `Revisa tu nombre${pickup ? ' y teléfono' : ', teléfono y dirección'}.`
            : (e as Error).message,
      );
      if (['PRICE_CHANGED', 'NOT_AVAILABLE'].includes(code))
        refresh()
          .then(setNotice)
          .catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header className="bar">
        <button className="back" onClick={onBack}>
          <ChevronLeft size={22} /> Seguir comprando
        </button>
      </header>
      <main className="shop">
        <h1>Tu pedido</h1>
        {notice && (
          <p className="note" role="status">
            {notice}
          </p>
        )}
        {!cart.length ? (
          <p className="none">Todavía no agregas productos.</p>
        ) : (
          <form onSubmit={send}>
            <ul className="cart" aria-label="Productos de tu pedido">
              {cart.map((l) => (
                <li key={l.offer.id}>
                  <Photo offer={l.offer} />
                  <div>
                    <strong>{l.offer.description}</strong>
                    <span>
                      {pesos(amountOf(l.offer, l.milli))}
                      {l.offer.available === 'ask' && ' · por confirmar'}
                    </span>
                  </div>
                  <Stepper offer={l.offer} milli={l.milli} onChange={(m) => put(l.offer, m)} />
                </li>
              ))}
            </ul>
            <h2>¿Cómo quieres recibirlo?</h2>
            <div className="choice" role="radiogroup" aria-label="Cómo quieres recibirlo">
              {[false, true].map((p) => (
                <label key={String(p)} className={pickup === p ? 'on' : ''}>
                  <input
                    type="radio"
                    name="pickup"
                    checked={pickup === p}
                    onChange={() => setPickup(p)}
                  />
                  {p ? 'Paso a recogerlo' : 'A domicilio'}
                </label>
              ))}
            </div>
            {pickup && (
              <p className="note">
                Lo preparamos en cuanto lo envíes. Pasa hoy mismo a <strong>{store.name}</strong>,
                en el horario de la tienda ({store.opens} a {store.closes}). Si no pasas hoy
                {store.online && ' y no está pagado'}, se cancela solo.
              </p>
            )}
            <h2>{pickup ? '¿Quién lo recoge?' : '¿A dónde lo llevamos?'}</h2>
            <div className="fields">
              <label htmlFor={`${form}-name`}>
                Tu nombre
                <input
                  {...field('name')}
                  required
                  minLength={2}
                  maxLength={80}
                  autoComplete="name"
                />
              </label>
              <label htmlFor={`${form}-phone`}>
                Teléfono (10 dígitos)
                <input
                  {...field('phone')}
                  required
                  type="tel"
                  inputMode="tel"
                  maxLength={20}
                  autoComplete="tel-national"
                />
              </label>
              {!pickup && (
                <>
                  <label htmlFor={`${form}-colony`}>
                    Colonia
                    <select {...field('colony')} required>
                      <option value="">Elige tu colonia</option>
                      {store.colonies.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name} · {c.fee_cents ? `envío ${pesos(c.fee_cents)}` : 'envío gratis'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="two">
                    <label htmlFor={`${form}-street`}>
                      Calle
                      <input
                        {...field('street')}
                        required
                        minLength={2}
                        maxLength={120}
                        autoComplete="address-line1"
                      />
                    </label>
                    <label htmlFor={`${form}-house`}>
                      Número
                      <input {...field('house')} required maxLength={20} />
                    </label>
                  </div>
                  <label htmlFor={`${form}-reference`}>
                    Cómo encontrar tu casa (opcional)
                    <input
                      {...field('reference')}
                      maxLength={200}
                      placeholder="Portón verde, entre 5a y 7a"
                    />
                  </label>
                  <LocationField
                    location={profile.location}
                    onChange={(location) => setProfile((p) => ({ ...p, location }))}
                  />
                </>
              )}
              <label htmlFor={`${form}-note`}>
                Nota para la tienda (opcional)
                <input
                  id={`${form}-note`}
                  value={note}
                  maxLength={300}
                  placeholder="Si no hay de esa leche, mándame otra"
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
            </div>
            <h2>{pickup && !store.online ? 'Pago' : '¿Cómo pagas?'}</h2>
            {pickup && !store.online && (
              <p>Pagas en la tienda al recogerlo, en efectivo o con tarjeta.</p>
            )}
            {ways.length > 1 && (
              <div className="choice" role="radiogroup" aria-label="Forma de pago">
                {ways.map((p) => (
                  <label key={p} className={way === p ? 'on' : ''}>
                    <input
                      type="radio"
                      name="payment"
                      checked={way === p}
                      onChange={() => setPayment(p)}
                    />
                    {p === 'online'
                      ? 'En línea'
                      : pickup
                        ? 'En la tienda'
                        : p === 'cash'
                          ? 'Efectivo al recibir'
                          : 'Tarjeta al recibir'}
                  </label>
                ))}
              </div>
            )}
            {way === 'online' && (
              <p className="note">
                {weighed
                  ? 'Pagas con tarjeta. Tu pedido lleva productos por kilo: podrás pagarlo aquí mismo en cuanto la tienda lo pese y esté listo.'
                  : 'Al enviar tu pedido se abre la página segura de Clip para pagarlo con tarjeta.'}{' '}
                No te cobramos comisión.
              </p>
            )}
            {!pickup && way === 'cash' && (
              <div className="fields">
                <label htmlFor={`${form}-cash`}>
                  {ways.length > 1 ? '' : 'En efectivo. '}¿Con cuánto pagas? (para llevarte cambio)
                  <input
                    id={`${form}-cash`}
                    inputMode="decimal"
                    value={paysWith}
                    placeholder="Exacto"
                    onChange={(e) => setPaysWith(e.target.value)}
                  />
                </label>
              </div>
            )}
            <dl className="totals">
              <div>
                <dt>Productos</dt>
                <dd>{pesos(products)}</dd>
              </div>
              {!pickup && (
                <div>
                  <dt>Envío</dt>
                  <dd>
                    {!colony
                      ? 'Elige tu colonia'
                      : colony.fee_cents
                        ? pesos(colony.fee_cents)
                        : 'Gratis'}
                  </dd>
                </div>
              )}
              <div className="sum">
                <dt>Total{weighed ? ' aproximado' : ''}</dt>
                <dd>{pesos(total)}</dd>
              </div>
            </dl>
            {weighed && (
              <p className="hint">
                Lo que se vende por kilo puede variar un poco al pesarlo. Si el total sube más de
                10%, te pedimos aceptarlo antes.
              </p>
            )}
            {missing > 0 && (
              <p className="note">
                El pedido mínimo es de {pesos(store.min_order_cents)} en productos. Te faltan{' '}
                {pesos(missing)}.
              </p>
            )}
            {!store.open && (
              <p className="note">La tienda no está recibiendo pedidos en este momento.</p>
            )}
            {error && (
              <p className="problem" role="alert">
                {error}
              </p>
            )}
            <button className="main send" disabled={busy || !store.open || missing > 0}>
              {busy
                ? 'Enviando…'
                : way === 'online' && !weighed
                  ? 'Enviar pedido y pagar'
                  : 'Enviar pedido a la tienda'}
            </button>
            {!busy && (
              <CancelCart unsure={() => !!read(storageKey('sending'), null)} onCancel={onCancel} />
            )}
            <details className="privacy">
              <summary>Al enviar aceptas el aviso de privacidad</summary>
              <p>{store.privacy_notice}</p>
            </details>
          </form>
        )}
        <CallStore store={store} />
      </main>
    </>
  );
}
// Beyond this a pin confuses more than it helps: usually a computer guessing by its Internet.
const MAX_ACCURACY = 1000,
  ROUGH_ACCURACY = 100;
function LocationField({
  location,
  onChange,
}: {
  location: Location | null;
  onChange: (location: Location | null) => void;
}) {
  const [asking, setAsking] = useState(false),
    [error, setError] = useState('');
  function locate() {
    setError('');
    if (!navigator.geolocation) {
      setError('Este teléfono no permite compartir la ubicación. Tu dirección es suficiente.');
      return;
    }
    setAsking(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setAsking(false);
        if (coords.accuracy > MAX_ACCURACY) {
          setError(
            'Tu ubicación no salió precisa. Activa el GPS e intenta de nuevo, o envía solo tu dirección.',
          );
          return;
        }
        onChange({
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy_m: Math.round(coords.accuracy),
        });
      },
      (e) => {
        setAsking(false);
        setError(
          e.code === e.PERMISSION_DENIED
            ? 'Permite la ubicación en tu navegador para agregarla, o envía solo tu dirección.'
            : 'No pudimos obtener tu ubicación. Activa el GPS e intenta de nuevo, o envía solo tu dirección.',
        );
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  }
  return (
    <div className="location" role="group" aria-label="Ubicación de tu casa">
      {location ? (
        <>
          <p role="status">
            <Check size={18} /> Ubicación agregada
          </p>
          {location.accuracy_m > ROUGH_ACCURACY && (
            <small>
              Es aproximada (unos {location.accuracy_m} metros). Revísala o vuelve a tomarla con el
              GPS activado.
            </small>
          )}
          <div>
            <a href={mapLink(location)} target="_blank" rel="noreferrer">
              Revisar en Google Maps
            </a>
            <button type="button" className="more" disabled={asking} onClick={locate}>
              {asking ? 'Buscando…' : 'Tomar otra vez'}
            </button>
            <button type="button" className="more" onClick={() => onChange(null)}>
              Quitar
            </button>
          </div>
        </>
      ) : (
        <>
          <button type="button" className="mic" disabled={asking} onClick={locate}>
            <MapPin size={20} /> {asking ? 'Buscando tu ubicación…' : 'Agregar mi ubicación'}
          </button>
          <small>
            Opcional: ayuda a encontrar tu casa. Úsalo solo si estás ahí en este momento.
          </small>
        </>
      )}
      {error && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
export function CallStore({ store }: { store: StoreInfo }) {
  return (
    <a className="call" href={`tel:+52${store.phone}`}>
      <Phone size={18} /> Llamar a la tienda: {phoneText(store.phone)}
    </a>
  );
}
