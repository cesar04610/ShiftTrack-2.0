import { createPortal } from 'react-dom';
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { BarChart3, Camera, Minus, Plus, Search, Trash2, X } from 'lucide-react';
import { parseMoney } from '../../../packages/domain/index.js';
import type { CatalogProduct } from './offline';
import {
  addLine,
  carts,
  kilosWarning,
  lineAmount,
  unitPrice,
  wholesaleText,
  parseKilos,
  pesos,
  quantityLabel,
  tooMuch,
  TurnSales,
  useCatalog,
  type Line,
  type SalesProps,
} from './Sales';
import type { ScanResult } from './BarcodeScanner';

// The camera code is loaded only when a cashier opens it on the phone.
const BarcodeScanner = lazy(() => import('./BarcodeScanner'));

// The sale screen for phones: big buttons for fingers, no keyboard shortcuts, and the camera
// as the barcode scanner. It shares the catalog, the cart and the rules with the computer screen.
type Layer =
  | null
  | { type: 'scan' }
  | { type: 'search' }
  | { type: 'quantity'; key: number }
  // A bulk product just added: it joins the sale only once its kilos are written.
  | { type: 'weigh'; product: CatalogProduct; back: Layer }
  | { type: 'clear' }
  | { type: 'pay' }
  | { type: 'summary' }
  | { type: 'done'; total: number; received: number; payment: 'cash' | 'card' };
const BILLS = [2000, 5000, 10000, 20000, 50000, 100000];
const GRAMS = [100, 250, 500, 750, 1000];

// Android's back button closes the open window instead of leaving Mostrador, which would end
// the session. One history entry stands for "a window is open" while any is.
export function useBackButton(open: boolean, onBack: () => void) {
  const back = useRef(onBack),
    isOpen = useRef(open);
  back.current = onBack;
  isOpen.current = open;
  useEffect(() => {
    if (!open) return;
    let ours = true,
      timer = 0;
    const push = () => history.pushState({ ...(history.state || {}), posLayer: true }, '');
    push();
    const listener = () => {
      // The back button already took our entry away.
      ours = false;
      back.current();
      // A window that stays open (a sale being saved) needs its entry again, once the screen
      // has updated.
      timer = window.setTimeout(() => {
        if (isOpen.current && !ours) {
          push();
          ours = true;
        }
      }, 50);
    };
    window.addEventListener('popstate', listener);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('popstate', listener);
      if (ours && history.state?.posLayer) history.back();
    };
  }, [open]);
}

export default function MobileSales({
  branchId,
  userId,
  catalogVersion,
  registerNumber,
  canSell,
  summary,
  onSell,
  onOpenCut,
}: SalesProps) {
  const cartKey = `${branchId}:${userId}`;
  const { products, index } = useCatalog(branchId, catalogVersion);
  const [lines, setLinesState] = useState<Line[]>(() => carts.get(cartKey) || []),
    [layer, setLayer] = useState<Layer>(null),
    [toast, setToast] = useState<{ ok: boolean; text: string; at: number } | null>(null),
    [query, setQuery] = useState(''),
    [amount, setAmount] = useState(''),
    [payment, setPayment] = useState<'cash' | 'card'>('cash'),
    [received, setReceived] = useState(''),
    [payError, setPayError] = useState(''),
    [saving, setSaving] = useState(false);
  // The camera adds several products in a row: it must always see the latest cart.
  const current = useRef(lines);
  const setLines = (next: Line[]) => {
    current.current = next;
    carts.set(cartKey, next);
    setLinesState(next);
  };
  const id = useId();
  const total = lines.reduce((sum, l) => sum + lineAmount(l), 0),
    pieces = lines.reduce((sum, l) => sum + (l.product.bulk ? 1 : l.quantity / 1000), 0);
  const results = useMemo(
    () => (layer?.type === 'search' ? index.search(query, 40) : []),
    [layer, query, index],
  );
  const editing =
    layer?.type === 'quantity'
      ? lines.find((l) => l.key === layer.key)
      : layer?.type === 'weigh'
        ? { key: 0, product: layer.product, quantity: 0 }
        : undefined;
  // Weighing a product read by the camera returns to the camera, to go on scanning.
  const closeQuantity = () => setLayer(layer?.type === 'weigh' ? layer.back : null);

  useBackButton(!!layer, () => {
    if (!saving) setLayer(null);
  });
  // Pulling the page down must not reload it: reloading ends the session.
  useEffect(() => {
    document.documentElement.classList.add('m-pos-page');
    return () => document.documentElement.classList.remove('m-pos-page');
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  function add(product: CatalogProduct, back: Layer): ScanResult {
    const next = addLine(current.current, product);
    if (typeof next === 'string') return { ok: false, text: next };
    if (product.bulk) {
      setAmount('');
      setLayer({ type: 'weigh', product, back });
      return { ok: true, text: `${product.description} · escribe los kilos` };
    }
    setLines(next);
    return { ok: true, text: `${product.description} · ${pesos(product.price)}` };
  }
  function scan(code: string): ScanResult {
    const product = index.find(code);
    return product
      ? add(product, { type: 'scan' })
      : { ok: false, text: `Producto no encontrado: ${code}` };
  }
  function pick(product: CatalogProduct) {
    const result = add(product, null);
    if (result.ok && product.bulk) return;
    setToast({ ...result, at: Date.now() });
    if (result.ok) setLayer(null);
  }
  function searchSubmit(event: FormEvent) {
    event.preventDefault();
    // A typed code goes straight to the sale, as with the scanner.
    const exact = index.find(query);
    if (exact) return pick(exact);
    if (results.length === 1) pick(results[0]);
  }
  function step(line: Line, delta: number) {
    const quantity = line.quantity + delta * 1000;
    if (quantity < 1000 || quantity > 9_999_000) return;
    setLines(lines.map((l) => (l === line ? { ...l, quantity } : l)));
  }
  function remove(line: Line) {
    setLines(lines.filter((l) => l !== line));
  }
  function openQuantity(line: Line) {
    setAmount(String(line.quantity / 1000));
    setLayer({ type: 'quantity', key: line.key });
  }
  const newQuantity = !editing
    ? 0
    : editing.product.bulk
      ? parseKilos(amount)
      : /^\d{1,4}$/.test(amount.trim())
        ? Number(amount.trim()) * 1000
        : 0;
  function saveQuantity(event?: FormEvent) {
    event?.preventDefault();
    if (!editing || newQuantity <= 0 || newQuantity > 9_999_000) return;
    if (layer?.type === 'weigh') {
      const next = addLine(lines, layer.product, newQuantity);
      if (typeof next !== 'string') setLines(next);
    } else setLines(lines.map((l) => (l === editing ? { ...l, quantity: newQuantity } : l)));
    closeQuantity();
  }
  function openPay() {
    if (!lines.length) return;
    setPayment('cash');
    setReceived('');
    setPayError('');
    setLayer({ type: 'pay' });
  }
  // An empty amount means the customer paid the exact total.
  let receivedCents: number | null = total;
  if (payment === 'cash' && received.trim())
    try {
      receivedCents = Number(parseMoney(received.trim()));
    } catch {
      receivedCents = null;
    }
  const change = receivedCents === null ? null : receivedCents - total;
  async function finish(event?: FormEvent) {
    event?.preventDefault();
    if (saving) return;
    if (receivedCents === null) return setPayError('Escribe con cuánto paga el cliente.');
    if (receivedCents < total)
      return setPayError(`Faltan ${pesos(total - receivedCents)} para cubrir el total.`);
    const excess = tooMuch(total, receivedCents);
    if (excess) return setPayError(excess);
    setSaving(true);
    setPayError('');
    try {
      await onSell({
        id: crypto.randomUUID(),
        register_number: String(registerNumber),
        payment,
        total_cents: String(total),
        received_cents: String(receivedCents),
        items: JSON.stringify(
          lines.map((l) => [l.product.id, l.quantity, unitPrice(l.product, l.quantity)]),
        ),
      });
      setLines([]);
      setLayer({ type: 'done', total, received: receivedCents, payment });
    } catch (e) {
      setPayError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  if (!canSell)
    return <div className="notice">Selecciona una caja con conexión para registrar ventas.</div>;
  if (products && !products.length)
    return (
      <div className="notice">
        Esta sucursal todavía no tiene catálogo de productos. Un administrador debe importarlo desde
        SICAR en el menú Productos, con conexión a Internet.
      </div>
    );
  // The bar and windows are fixed to the screen. They are drawn in <body> because the page's
  // entry animation leaves a transform that would pin fixed elements to the page instead.
  // The next bills above the total, so the cashier taps what the customer handed over.
  const bills = BILLS.filter((b) => b > total).slice(0, 4);
  return (
    <div className="m-pos">
      <div className="m-pos-bar">
        <button
          type="button"
          className="m-search-open"
          onClick={() => {
            setQuery('');
            setLayer({ type: 'search' });
          }}
        >
          <Search size={20} /> Buscar producto
        </button>
        <button
          type="button"
          className="m-scan-open"
          disabled={!products}
          onClick={() => setLayer({ type: 'scan' })}
        >
          <Camera size={22} /> Escanear
        </button>
      </div>

      {toast && (
        <div className={toast.ok ? 'm-toast ok' : 'm-toast error'} role="status">
          {toast.text}
        </div>
      )}

      {lines.length ? (
        <ul className="m-lines" aria-label="Productos de la venta">
          {lines.map((line) => (
            <li key={line.key}>
              <div className="m-line-info">
                <strong>{line.product.description}</strong>
                <small>
                  {line.product.clave} · {pesos(unitPrice(line.product, line.quantity))}
                  {line.product.bulk ? ' el kilo' : ''}
                  {unitPrice(line.product, line.quantity) < line.product.price ? ' · Mayoreo' : ''}
                </small>
              </div>
              <span className="m-line-total">{pesos(lineAmount(line))}</span>
              <div className="m-line-actions">
                {line.product.bulk ? (
                  <button
                    type="button"
                    className="m-weight"
                    aria-label={`Cantidad de ${line.product.description}: ${quantityLabel(line)}. Cambiar`}
                    onClick={() => openQuantity(line)}
                  >
                    {quantityLabel(line)}
                  </button>
                ) : (
                  <div className="m-stepper">
                    <button
                      type="button"
                      aria-label={`Quitar una pieza de ${line.product.description}`}
                      disabled={line.quantity <= 1000}
                      onClick={() => step(line, -1)}
                    >
                      <Minus size={20} />
                    </button>
                    <button
                      type="button"
                      className="m-count"
                      aria-label={`Cantidad de ${line.product.description}: ${quantityLabel(line)}. Cambiar`}
                      onClick={() => openQuantity(line)}
                    >
                      {quantityLabel(line)}
                    </button>
                    <button
                      type="button"
                      aria-label={`Agregar una pieza de ${line.product.description}`}
                      onClick={() => step(line, 1)}
                    >
                      <Plus size={20} />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="m-remove"
                  aria-label={`Eliminar ${line.product.description}`}
                  onClick={() => remove(line)}
                >
                  <Trash2 size={20} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="m-empty">
          <Camera size={44} />
          <p>
            {products
              ? 'Toca Escanear y apunta la cámara al código de barras, o busca el producto por su nombre.'
              : 'Cargando catálogo…'}
          </p>
        </div>
      )}

      <div className="m-pos-links">
        <button type="button" onClick={() => setLayer({ type: 'summary' })}>
          <BarChart3 size={18} /> Ventas del turno
        </button>
        {lines.length > 0 && (
          <button type="button" className="danger-link" onClick={() => setLayer({ type: 'clear' })}>
            <Trash2 size={18} /> Vaciar venta
          </button>
        )}
      </div>

      {createPortal(
        <div className="m-pos-layers">
          <div className="m-pay-bar">
            <div>
              <small>
                {lines.length} {lines.length === 1 ? 'producto' : 'productos'}
                {pieces > lines.length ? ` · ${pieces} piezas` : ''}
              </small>
              <strong aria-live="polite">{pesos(total)}</strong>
            </div>
            <button type="button" className="primary" disabled={!lines.length} onClick={openPay}>
              Cobrar
            </button>
          </div>

          {layer?.type === 'scan' && (
            <Suspense fallback={<div className="m-scanner" />}>
              <BarcodeScanner
                onCode={scan}
                onClose={() => setLayer(null)}
                footer={
                  <>
                    <span>
                      {lines.length} {lines.length === 1 ? 'producto' : 'productos'} ·{' '}
                      <strong>{pesos(total)}</strong>
                    </span>
                    <button type="button" className="primary" onClick={() => setLayer(null)}>
                      Listo
                    </button>
                  </>
                }
              />
            </Suspense>
          )}

          {layer?.type === 'search' && (
            <div className="m-screen" role="dialog" aria-modal="true" aria-label="Buscar producto">
              <form className="m-screen-head" onSubmit={searchSubmit}>
                <button
                  type="button"
                  className="m-round"
                  aria-label="Cerrar búsqueda"
                  onClick={() => setLayer(null)}
                >
                  <X size={22} />
                </button>
                <input
                  autoFocus
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  aria-label="Buscar por nombre o clave"
                  placeholder="Nombre o clave del producto"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </form>
              <ul className="m-results">
                {results.map((p) => (
                  <li key={p.id}>
                    <button type="button" disabled={p.price <= 0} onClick={() => pick(p)}>
                      <span>
                        <strong>{p.description}</strong>
                        <small>
                          {p.clave}
                          {p.bulk ? ' · Granel, precio por kilo' : ''}
                          {p.wholesale.length ? ` · ${wholesaleText(p)}` : ''}
                        </small>
                      </span>
                      <b>{p.price > 0 ? pesos(p.price) : 'Sin precio'}</b>
                    </button>
                  </li>
                ))}
              </ul>
              {!results.length && (
                <p className="m-hint">
                  {query.trim()
                    ? 'Ningún producto coincide.'
                    : 'Escribe para buscar en el catálogo.'}
                </p>
              )}
            </div>
          )}

          {editing && (
            <div className="m-sheet-backdrop" onClick={closeQuantity}>
              <form
                className="m-sheet"
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${id}-qty`}
                onClick={(e) => e.stopPropagation()}
                onSubmit={saveQuantity}
              >
                <h2 id={`${id}-qty`}>{editing.product.description}</h2>
                <label htmlFor={`${id}-amount`}>
                  {editing.product.bulk ? 'Cantidad en kilos' : 'Cantidad de piezas'}
                </label>
                <input
                  id={`${id}-amount`}
                  autoFocus
                  inputMode={editing.product.bulk ? 'decimal' : 'numeric'}
                  enterKeyHint="done"
                  autoComplete="off"
                  value={amount}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) =>
                    setAmount(e.target.value.replace(editing.product.bulk ? /[^\d.,]/g : /\D/g, ''))
                  }
                />
                {editing.product.bulk && (
                  <div className="m-chips" aria-label="Cantidades comunes">
                    {GRAMS.map((g) => (
                      <button
                        type="button"
                        key={g}
                        aria-pressed={newQuantity === g}
                        onClick={() => setAmount(String(g / 1000))}
                      >
                        {g === 1000 ? '1 kg' : `${g} g`}
                      </button>
                    ))}
                  </div>
                )}
                <p className="m-hint">
                  {newQuantity > 0 ? (
                    <>
                      {editing.product.bulk && <>{(newQuantity / 1000).toFixed(3)} kg · </>}
                      Importe:{' '}
                      <strong>
                        {pesos(lineAmount({ product: editing.product, quantity: newQuantity }))}
                      </strong>
                    </>
                  ) : editing.product.bulk ? (
                    'Escribe los kilos: 0.3 son 300 gramos, 0.5 es medio kilo.'
                  ) : (
                    'Escribe un número entero de piezas.'
                  )}
                </p>
                {editing.product.bulk && kilosWarning(newQuantity) && (
                  <div className="notice warning" role="alert">
                    {kilosWarning(newQuantity)}
                  </div>
                )}
                <div className="m-sheet-actions">
                  <button type="button" className="secondary" onClick={closeQuantity}>
                    Cancelar
                  </button>
                  <button type="submit" className="primary" disabled={newQuantity <= 0}>
                    Aceptar
                  </button>
                </div>
              </form>
            </div>
          )}

          {layer?.type === 'clear' && (
            <div className="m-sheet-backdrop" onClick={() => setLayer(null)}>
              <div
                className="m-sheet"
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${id}-clear`}
                onClick={(e) => e.stopPropagation()}
              >
                <h2 id={`${id}-clear`}>¿Deseas borrar todos los productos?</h2>
                <p className="m-hint">Se quitarán los {lines.length} productos de esta venta.</p>
                <div className="m-sheet-actions">
                  <button type="button" className="secondary" onClick={() => setLayer(null)}>
                    No
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      setLines([]);
                      setLayer(null);
                    }}
                  >
                    Sí, borrar todo
                  </button>
                </div>
              </div>
            </div>
          )}

          {layer?.type === 'pay' && (
            <form
              className="m-screen m-pay"
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${id}-pay`}
              onSubmit={finish}
            >
              <div className="m-screen-head">
                <button
                  type="button"
                  className="m-round"
                  aria-label="Volver a la venta"
                  disabled={saving}
                  onClick={() => setLayer(null)}
                >
                  <X size={22} />
                </button>
                <h2 id={`${id}-pay`}>Cobrar</h2>
              </div>
              <div className="m-pay-body">
                <div className="m-amount">
                  <span>Total</span>
                  <strong>{pesos(total)}</strong>
                </div>
                <div className="m-segment" role="radiogroup" aria-label="Tipo de pago">
                  {(
                    [
                      ['cash', 'Efectivo'],
                      ['card', 'Tarjeta'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      type="button"
                      key={value}
                      role="radio"
                      aria-checked={payment === value}
                      onClick={() => {
                        setPayment(value);
                        setPayError('');
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {payment === 'cash' ? (
                  <>
                    <label htmlFor={`${id}-received`}>¿Con cuánto paga?</label>
                    <input
                      id={`${id}-received`}
                      inputMode="decimal"
                      enterKeyHint="done"
                      autoComplete="off"
                      placeholder={(total / 100).toFixed(2)}
                      value={received}
                      onChange={(e) => {
                        setReceived(e.target.value);
                        setPayError('');
                      }}
                    />
                    <div className="m-chips" aria-label="Billetes">
                      <button
                        type="button"
                        aria-pressed={!received.trim()}
                        onClick={() => setReceived('')}
                      >
                        Exacto
                      </button>
                      {bills.map((b) => (
                        <button
                          type="button"
                          key={b}
                          aria-pressed={receivedCents === b && !!received.trim()}
                          onClick={() => {
                            setReceived(String(b / 100));
                            setPayError('');
                          }}
                        >
                          {pesos(b).replace('.00', '')}
                        </button>
                      ))}
                    </div>
                    <div className="m-amount change">
                      <span>Cambio</span>
                      <strong>{change !== null && change >= 0 ? pesos(change) : '—'}</strong>
                    </div>
                  </>
                ) : (
                  <p className="m-hint">
                    Cobra {pesos(total)} en la terminal y confirma cuando el pago esté aprobado.
                  </p>
                )}
                {payError && (
                  <div className="error" role="alert">
                    {payError}
                  </div>
                )}
              </div>
              <div className="m-screen-foot">
                <button type="submit" className="primary" disabled={saving}>
                  {saving ? 'Guardando…' : 'Terminar venta'}
                </button>
              </div>
            </form>
          )}

          {layer?.type === 'done' && (
            <div
              className="m-screen m-done"
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${id}-done`}
            >
              <div className="m-pay-body">
                <h2 id={`${id}-done`}>Venta registrada</h2>
                <div className="m-amount change big">
                  <span>{layer.payment === 'cash' ? 'Cambio entregado' : 'Pago con tarjeta'}</span>
                  <strong>
                    {pesos(layer.payment === 'cash' ? layer.received - layer.total : layer.total)}
                  </strong>
                </div>
                <p className="m-hint">
                  Total {pesos(layer.total)}
                  {layer.payment === 'cash' && <> · Pagó con {pesos(layer.received)}</>}
                </p>
              </div>
              <div className="m-screen-foot">
                <button type="button" className="primary" autoFocus onClick={() => setLayer(null)}>
                  Nueva venta
                </button>
              </div>
            </div>
          )}

          {layer?.type === 'summary' && (
            <div
              className="m-screen"
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${id}-summary`}
            >
              <div className="m-screen-head">
                <button
                  type="button"
                  className="m-round"
                  aria-label="Cerrar ventas del turno"
                  onClick={() => setLayer(null)}
                >
                  <X size={22} />
                </button>
                <h2 id={`${id}-summary`}>Ventas del turno</h2>
              </div>
              <div className="m-pay-body">
                <p className="m-hint">
                  Ventas registradas en Mostrador desde tu último corte. Es solo informativo: cuenta
                  tu efectivo y captura las cantidades reales en Mi corte.
                </p>
                <TurnSales summary={summary} />
              </div>
              <div className="m-screen-foot">
                <button type="button" className="primary" onClick={onOpenCut}>
                  Ir a Mi corte
                </button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
