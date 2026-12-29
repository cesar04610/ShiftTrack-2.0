import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { lineCents, money, parseMoney, unitCents } from '../../../packages/domain/index.js';
import { loadCatalog, type CatalogProduct } from './offline';
import MobileSales from './MobileSales';
import ProductList from './Products';
import { request, uploadCatalog } from './api';

// Backup point of sale, used when SICAR is down. It follows SICAR's keys so cashiers already
// know it: scan or type a code, F2 searches, F5 sets the quantity, F6 deletes, Esc charges.
export const MAX_LINES = 150;
export type Line = { key: number; product: CatalogProduct; quantity: number };
type Modal =
  | null
  | { type: 'search' }
  | { type: 'quantity'; key: number }
  | { type: 'clear' }
  | { type: 'pay' }
  | { type: 'summary' }
  | { type: 'change'; total: number; received: number; payment: 'cash' | 'card' };
export type TurnSummary = {
  count: number;
  total: bigint;
  cash: bigint;
  card: bigint;
  online: bigint;
};

export const pesos = (cents: number | bigint) => money(String(cents));
const fold = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
export const lineTotal = lineCents;
export const unitPrice = (product: CatalogProduct, quantity: number) =>
  unitCents(product, quantity);
export const lineAmount = (line: { product: CatalogProduct; quantity: number }) =>
  lineTotal(line.quantity, unitPrice(line.product, line.quantity));
export const wholesaleText = (product: Pick<CatalogProduct, 'wholesale' | 'bulk'>) =>
  product.wholesale
    .map(
      ([units, cents]) => `Desde ${units / 1000} ${product.bulk ? 'kg' : 'pzas'}: ${pesos(cents)}`,
    )
    .join(' · ');
export const quantityLabel = (line: { product: CatalogProduct; quantity: number }) =>
  line.product.bulk
    ? `${(line.quantity / 1000).toFixed(3)} kg`
    : String(Number((line.quantity / 1000).toFixed(3)));

// Nobody hands over a whole extra bill of $1,000: it is a product scanned in this box, or a typo.
export const tooMuch = (total: number, received: number) =>
  received - total >= 100_000
    ? `El cambio sería de ${pesos(received - total)}. Revisa con cuánto paga; si escaneaste un producto, vuelve a la venta y agrégalo ahí.`
    : '';

// The sales a cashier still has to hand over: everything since their last cut, at most one day.
export function turnSales(data: any, userId: string): TurnSummary {
  const lastCut = Math.max(
    Date.now() - 86_400_000,
    ...(data?.cuts || [])
      .filter((c: any) => c.user_id === userId)
      .map((c: any) => Date.parse(c.occurred_at) || 0),
  );
  const summary = { count: 0, total: 0n, cash: 0n, card: 0n, online: 0n };
  for (const sale of data?.sales || []) {
    if (!(Date.parse(sale.occurred_at) > lastCut)) continue;
    const amount = BigInt(sale.total_cents);
    // It went to the store's Clip account: the cashier neither has it nor reports it in the cut.
    if (sale.payment === 'online') {
      summary.online += amount;
      continue;
    }
    summary.count++;
    summary.total += amount;
    summary[sale.payment === 'card' ? 'card' : 'cash'] += amount;
  }
  return summary;
}

function catalogIndex(products: CatalogProduct[]) {
  const byCode = new Map<string, CatalogProduct>(),
    byDigits = new Map<string, CatalogProduct | null>();
  for (const p of products) byCode.set(p.clave.toLowerCase(), p);
  // A product's own code wins over another product's alternate code.
  for (const p of products)
    if (p.alt && !byCode.has(p.alt.toLowerCase())) byCode.set(p.alt.toLowerCase(), p);
  // Scanners differ on the leading zeros of a barcode; accept them when only one product fits.
  for (const p of products)
    for (const code of [p.clave, p.alt]) {
      const digits = /^\d+$/.test(code) ? code.replace(/^0+/, '') : '';
      if (digits)
        byDigits.set(digits, byDigits.has(digits) && byDigits.get(digits) !== p ? null : p);
    }
  const haystack = products.map((p) => fold(`${p.description} ${p.clave} ${p.alt}`));
  return {
    find(code: string) {
      const key = code.trim().toLowerCase();
      return (
        byCode.get(key) ??
        (/^\d+$/.test(key) ? (byDigits.get(key.replace(/^0+/, '')) ?? undefined) : undefined)
      );
    },
    search(query: string, limit = 60) {
      const words = fold(query).split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      const found: CatalogProduct[] = [],
        first = words[0];
      // Descriptions that start with what was typed go first.
      for (const starts of [true, false])
        for (let i = 0; i < products.length && found.length < limit; i++)
          if (
            haystack[i].startsWith(first) === starts &&
            words.every((word) => haystack[i].includes(word))
          )
            found.push(products[i]);
      return found;
    },
  };
}
// Bulk products are weighed in kilos, as in SICAR: 0.3 is 300 grams. Up to three decimals (a gram);
// a comma works as the point. Returns thousandths of a kilo, or 0 when it is not a valid amount.
export function parseKilos(text: string) {
  const match = /^(\d{0,4})(?:[.,](\d{0,3}))?$/.exec(text.trim());
  return match ? Number(match[1] || 0) * 1000 + Number((match[2] || '').padEnd(3, '0')) : 0;
}
// Whoever is used to typing grams would sell 300 kilos instead of 300 grams.
export const kilosWarning = (quantity: number) =>
  quantity >= 50_000
    ? `Son ${quantity / 1000} kilos. Si son gramos, escribe ${quantity / 1_000_000}.`
    : '';
export function useCatalog(branchId: string, version: number | undefined) {
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  useEffect(() => {
    let current = true;
    loadCatalog(branchId)
      .then((list) => current && setProducts(list))
      .catch(() => current && setProducts([]));
    return () => {
      current = false;
    };
  }, [branchId, version]);
  const index = useMemo(() => catalogIndex(products || []), [products]);
  return { products, index };
}

function Dialog({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  const id = useId();
  return (
    <div className="modal-backdrop">
      <div
        className={wide ? 'pos-dialog wide' : 'pos-dialog'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>
  );
}
export function TurnSales({ summary }: { summary: TurnSummary }) {
  return (
    <div className="turn-sales">
      <div>
        <span>Ventas totales</span>
        <strong>{pesos(summary.total)}</strong>
        <small>
          {summary.count} {summary.count === 1 ? 'venta' : 'ventas'}
        </small>
      </div>
      <div>
        <span>Efectivo que debes tener</span>
        <strong>{pesos(summary.cash)}</strong>
        <small>Ventas en efectivo</small>
      </div>
      <div>
        <span>Pagos con tarjeta</span>
        <strong>{pesos(summary.card)}</strong>
        <small>Vouchers de la terminal</small>
      </div>
      {summary.online > 0n && (
        <div>
          <span>Pagado en línea</span>
          <strong>{pesos(summary.online)}</strong>
          <small>No entra en tu corte</small>
        </div>
      )}
    </div>
  );
}

// The sale in progress survives a visit to another page; it belongs to one user at one branch.
// The phone and computer screens share it, so turning the phone does not lose the sale.
export const carts = new Map<string, Line[]>();
let lineKey = 0;
export const nextLineKey = () => ++lineKey;
// The same rule for both screens: no price, no sale; a repeated piece adds one more.
export function addLine(lines: Line[], product: CatalogProduct): Line[] | string {
  if (product.price <= 0)
    return `«${product.description}» no tiene precio en el catálogo. No se puede vender.`;
  const same = product.bulk ? undefined : lines.find((l) => l.product.id === product.id);
  if (!same && lines.length >= MAX_LINES)
    return `Una venta admite hasta ${MAX_LINES} renglones. Cobra esta venta y abre otra.`;
  return same
    ? lines.map((l) => (l === same ? { ...l, quantity: l.quantity + 1000 } : l))
    : [...lines, { key: nextLineKey(), product, quantity: 1000 }];
}
export type SalesProps = {
  branchId: string;
  userId: string;
  catalogVersion?: number;
  registerNumber: number | null;
  canSell: boolean;
  summary: TurnSummary;
  onSell: (payload: Record<string, string>) => Promise<void>;
  onOpenCut: () => void;
};
// A phone (touch screen, narrow) gets its own screen made for fingers and the camera; a
// computer keeps the SICAR-like keyboard screen.
const PHONE = '(pointer: coarse) and (max-width: 1023px)';
export function usePhone() {
  const [phone, setPhone] = useState(() => !!window.matchMedia?.(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia?.(PHONE);
    if (!query) return;
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return phone;
}
export default function SalesScreen(props: SalesProps) {
  return usePhone() ? <MobileSales {...props} /> : <DesktopSales {...props} />;
}

function DesktopSales({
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
  const [lines, setLines] = useState<Line[]>(() => carts.get(cartKey) || []),
    [selected, setSelected] = useState<number | null>(null),
    [lastId, setLastId] = useState<string | null>(null),
    [code, setCode] = useState(''),
    [error, setError] = useState(''),
    [modal, setModal] = useState<Modal>(null),
    [payment, setPayment] = useState<'cash' | 'card'>('cash'),
    [received, setReceived] = useState(''),
    [payError, setPayError] = useState(''),
    [saving, setSaving] = useState(false),
    [query, setQuery] = useState(''),
    [highlight, setHighlight] = useState(0),
    [amount, setAmount] = useState('');
  const scannedAt = useRef(0),
    codeInput = useRef<HTMLInputElement>(null),
    receivedInput = useRef<HTMLInputElement>(null),
    finishButton = useRef<HTMLButtonElement>(null),
    inputId = useId();
  const total = lines.reduce((sum, l) => sum + lineAmount(l), 0);
  const results = useMemo(
    () => (modal?.type === 'search' ? index.search(query) : []),
    [modal, query, index],
  );
  const editing = modal?.type === 'quantity' ? lines.find((l) => l.key === modal.key) : undefined;
  useEffect(() => {
    carts.set(cartKey, lines);
  }, [cartKey, lines]);
  useEffect(() => {
    if (!modal) codeInput.current?.focus();
  }, [modal]);
  useEffect(() => {
    if (modal?.type !== 'pay') return;
    if (payment === 'cash') receivedInput.current?.focus();
    else finishButton.current?.focus();
  }, [modal, payment]);
  useEffect(() => {
    document
      .querySelector('.pos-results tr.selected, .pos-lines tr.selected')
      ?.scrollIntoView({ block: 'nearest' });
  }, [highlight, selected, results]);

  function addProduct(product: CatalogProduct) {
    const next = addLine(lines, product);
    if (typeof next === 'string') {
      setError(next);
      return false;
    }
    setLines(next);
    setLastId(product.id);
    setSelected(null);
    setError('');
    return true;
  }
  // Enter with nothing typed: one more piece of the selected product or, with none selected, of the
  // last one scanned. Bulk products are weighed, so Enter does not add a kilo to them.
  function addPiece() {
    // Some scanners end the code with two Enters; the second one is not the cashier's.
    if (performance.now() - scannedAt.current < 80) return;
    // After an error the next Enter only clears it: the last product is not the one just scanned.
    if (error) return setError('');
    const line =
      lines.find((l) => l.key === selected) ??
      [...lines].reverse().find((l) => l.product.id === lastId) ??
      lines.at(-1);
    if (!line || line.product.bulk || line.quantity + 1000 > 9_999_000) return;
    setLines(lines.map((l) => (l === line ? { ...l, quantity: l.quantity + 1000 } : l)));
  }
  function submitCode(event: FormEvent) {
    event.preventDefault();
    const text = code.trim();
    setCode('');
    // With the change on screen only a scan counts: a loose Enter must not add pieces unseen.
    if (!text) return modal ? undefined : addPiece();
    scannedAt.current = performance.now();
    const product = index.find(text);
    if (product) addProduct(product);
    else setError(`Producto no encontrado: ${text}`);
  }
  function openQuantity(line: Line | undefined) {
    if (!line) return;
    setAmount(String(line.quantity / 1000));
    setModal({ type: 'quantity', key: line.key });
  }
  const newQuantity = !editing
    ? 0
    : editing.product.bulk
      ? parseKilos(amount)
      : /^\d{1,4}$/.test(amount.trim())
        ? Number(amount.trim()) * 1000
        : 0;
  function saveQuantity(event: FormEvent) {
    event.preventDefault();
    if (!editing || newQuantity <= 0 || newQuantity > 9_999_000) return;
    setLines(lines.map((l) => (l === editing ? { ...l, quantity: newQuantity } : l)));
    setModal(null);
  }
  function remove() {
    // Leaves the button, so the next Enter does not delete again.
    codeInput.current?.focus();
    if (selected != null) {
      setLines(lines.filter((l) => l.key !== selected));
      setSelected(null);
    } else if (lines.length) setModal({ type: 'clear' });
  }
  function openPay() {
    if (!lines.length) return;
    setPayment('cash');
    setReceived('');
    setPayError('');
    setModal({ type: 'pay' });
  }
  // An empty amount means the customer paid the exact total.
  let receivedCents: number | null = total;
  if (payment === 'cash' && received.trim())
    try {
      receivedCents = Number(parseMoney(received.trim()));
    } catch {
      receivedCents = null;
    }
  async function finish(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (receivedCents === null) return setPayError('Escribe con cuánto paga el cliente.');
    if (receivedCents < total)
      return setPayError(`Faltan ${pesos(total - receivedCents)} para cubrir el total.`);
    const excess = tooMuch(total, receivedCents);
    if (excess) {
      receivedInput.current?.select();
      return setPayError(excess);
    }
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
      setSelected(null);
      setError('');
      setModal({ type: 'change', total, received: receivedCents, payment });
    } catch (e) {
      setPayError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
  function pick(product: CatalogProduct | undefined) {
    if (!product) return;
    addProduct(product);
    setModal(null);
  }

  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event) => {
    // The browser's own F5 would reload the page and close the session.
    if (['F2', 'F5', 'F6', 'F8', 'F9', 'F10'].includes(event.key)) event.preventDefault();
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (modal) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!saving) setModal(null);
      } else if (modal.type === 'pay' && event.key === 'F8') setPayment('cash');
      else if (modal.type === 'pay' && event.key === 'F9') setPayment('card');
      else if (modal.type === 'search' && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        setHighlight((h) =>
          Math.max(0, Math.min(results.length - 1, h + (event.key === 'ArrowDown' ? 1 : -1))),
        );
      } else if (modal.type === 'change' && event.key.length === 1 && event.key !== ' ') {
        // The next customer's product: it goes to the next sale instead of being lost. The change
        // stays on screen until Esc, so an accidental scan never hides it.
        codeInput.current?.focus();
      }
      return;
    }
    if (!canSell) return;
    if (event.key === 'Enter') {
      const inControl = document.activeElement?.closest('input,button,a,select,textarea');
      // Holding Enter counts once; after a click elsewhere Enter still belongs to the code box.
      if (event.repeat) event.preventDefault();
      else if (!inControl) {
        event.preventDefault();
        codeInput.current?.focus();
        codeInput.current?.form?.requestSubmit();
      }
      return;
    }
    const position = lines.findIndex((l) => l.key === selected);
    if (event.key === 'F2') {
      setQuery('');
      setHighlight(0);
      setModal({ type: 'search' });
    } else if (event.key === 'F5') openQuantity(lines[position] ?? lines.at(-1));
    else if (event.key === 'F6') remove();
    else if (event.key === 'F10') setModal({ type: 'summary' });
    else if (event.key === 'Escape') {
      event.preventDefault();
      openPay();
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && lines.length) {
      event.preventDefault();
      const next =
        position < 0
          ? event.key === 'ArrowDown'
            ? 0
            : lines.length - 1
          : position + (event.key === 'ArrowDown' ? 1 : -1);
      setSelected(lines[next]?.key ?? null);
    } else if (event.key.length === 1 && !(document.activeElement instanceof HTMLInputElement))
      // A scan must land in the code box wherever the last click was.
      codeInput.current?.focus();
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  if (!canSell)
    return <div className="notice">Selecciona una caja con conexión para registrar ventas.</div>;
  if (products && !products.length)
    return (
      <div className="notice">
        Esta sucursal todavía no tiene catálogo de productos. Un administrador debe importarlo desde
        SICAR en el menú Productos, con conexión a Internet.
      </div>
    );
  const change = receivedCents === null ? null : receivedCents - total;
  return (
    <div className="pos">
      <form className="pos-entry" onSubmit={submitCode}>
        <label htmlFor={inputId}>Código del producto</label>
        <input
          id={inputId}
          ref={codeInput}
          value={code}
          autoComplete="off"
          autoFocus
          placeholder="Escanea el producto o escribe su clave y presiona Enter"
          onChange={(e) => setCode(e.target.value)}
        />
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setQuery('');
            setHighlight(0);
            setModal({ type: 'search' });
          }}
        >
          Buscar (F2)
        </button>
      </form>
      {error && (
        <div className="error pos-error" role="alert">
          {error}
        </div>
      )}
      <div className="table-wrap pos-lines">
        <table>
          <thead>
            <tr>
              <th>Cant.</th>
              <th>Clave</th>
              <th>Descripción</th>
              <th className="number">Precio</th>
              <th className="number">Importe</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr
                key={line.key}
                className={line.key === selected ? 'selected' : ''}
                aria-selected={line.key === selected}
                onClick={() => setSelected(line.key === selected ? null : line.key)}
              >
                <td>
                  <button
                    type="button"
                    className="pos-quantity"
                    title="Cambiar cantidad"
                    aria-label={`Cantidad de ${line.product.description}: ${quantityLabel(line)}. Cambiar`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openQuantity(line);
                    }}
                  >
                    {quantityLabel(line)}
                  </button>
                </td>
                <td>{line.product.clave}</td>
                <td>{line.product.description}</td>
                <td className="number">
                  {unitPrice(line.product, line.quantity) < line.product.price && (
                    <em className="pos-tag">Mayoreo</em>
                  )}{' '}
                  {pesos(unitPrice(line.product, line.quantity))}
                </td>
                <td className="number">{pesos(lineAmount(line))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!lines.length && (
          <p className="pos-empty">
            {products ? 'Escanea un producto para empezar la venta.' : 'Cargando catálogo…'}
          </p>
        )}
      </div>
      <div className="pos-footer">
        <div className="pos-keys">
          <button
            type="button"
            className="secondary"
            disabled={!lines.length}
            onClick={() => openQuantity(lines.find((l) => l.key === selected) ?? lines.at(-1))}
          >
            <kbd>F5</kbd> Cantidad / granel
          </button>
          <button type="button" className="secondary" disabled={!lines.length} onClick={remove}>
            <kbd>F6</kbd> {selected != null ? 'Eliminar producto' : 'Eliminar todo'}
          </button>
          <button type="button" className="secondary" onClick={() => setModal({ type: 'summary' })}>
            <kbd>F10</kbd> Ventas del turno
          </button>
          <button type="button" className="primary" disabled={!lines.length} onClick={openPay}>
            <kbd>Esc</kbd> Cobrar
          </button>
        </div>
        <div className="pos-total" aria-live="polite">
          <span>
            {lines.length} {lines.length === 1 ? 'renglón' : 'renglones'}
          </span>
          <small>TOTAL</small>
          <strong>{pesos(total)}</strong>
        </div>
      </div>

      {modal?.type === 'search' && (
        <Dialog title="Buscar producto" wide>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              pick(results[highlight]);
            }}
          >
            <input
              autoFocus
              aria-label="Buscar por descripción o clave"
              placeholder="Escribe parte de la descripción o la clave"
              value={query}
              autoComplete="off"
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlight(0);
              }}
            />
          </form>
          <div className="table-wrap pos-results">
            <table>
              <thead>
                <tr>
                  <th>Clave</th>
                  <th>Descripción</th>
                  <th className="number">Precio</th>
                </tr>
              </thead>
              <tbody>
                {results.map((p, i) => (
                  <tr
                    key={p.id}
                    className={i === highlight ? 'selected' : ''}
                    onClick={() => pick(p)}
                  >
                    <td>{p.clave}</td>
                    <td>
                      {p.description}
                      {p.bulk && <em className="pos-tag">Granel</em>}
                      {p.wholesale.length > 0 && (
                        <small className="pos-wholesale">{wholesaleText(p)}</small>
                      )}
                    </td>
                    <td className="number">{p.price > 0 ? pesos(p.price) : 'Sin precio'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!results.length && (
              <p className="pos-empty">
                {query.trim() ? 'Ningún producto coincide.' : 'Escribe para buscar en el catálogo.'}
              </p>
            )}
          </div>
          <p className="pos-hint">
            <kbd>↑</kbd> <kbd>↓</kbd> elegir · <kbd>Enter</kbd> agregar · <kbd>Esc</kbd> cerrar
          </p>
        </Dialog>
      )}

      {editing && (
        <Dialog title={editing.product.description}>
          <form onSubmit={saveQuantity}>
            <div className="field">
              <label htmlFor={`${inputId}-quantity`}>
                {editing.product.bulk ? 'Cantidad en kilos' : 'Cantidad de piezas'}
              </label>
              <input
                id={`${inputId}-quantity`}
                autoFocus
                inputMode={editing.product.bulk ? 'decimal' : 'numeric'}
                autoComplete="off"
                value={amount}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
            <p className="pos-preview">
              {newQuantity > 0 ? (
                <>
                  {editing.product.bulk && <>{(newQuantity / 1000).toFixed(3)} kg · </>}
                  {unitPrice(editing.product, newQuantity) < editing.product.price && (
                    <>Mayoreo a {pesos(unitPrice(editing.product, newQuantity))} · </>
                  )}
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
            <div className="import-actions">
              <button type="submit" className="primary" disabled={newQuantity <= 0}>
                Aceptar (Enter)
              </button>
              <button type="button" className="secondary" onClick={() => setModal(null)}>
                Cancelar (Esc)
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {modal?.type === 'clear' && (
        <Dialog title="¿Deseas borrar todos los productos?">
          <p>
            Se quitarán los {lines.length} renglones de esta venta. No hay ningún producto
            seleccionado.
          </p>
          <div className="import-actions">
            <button
              type="button"
              className="danger"
              autoFocus
              onClick={() => {
                setLines([]);
                setError('');
                setModal(null);
              }}
            >
              Sí, borrar todo (Enter)
            </button>
            <button type="button" className="secondary" onClick={() => setModal(null)}>
              No (Esc)
            </button>
          </div>
        </Dialog>
      )}

      {modal?.type === 'pay' && (
        <Dialog title="Cobrar">
          <form onSubmit={finish}>
            <div className="pos-amount">
              <span>Total</span>
              <strong>{pesos(total)}</strong>
            </div>
            <div className="pos-payment" role="radiogroup" aria-label="Tipo de pago">
              {(
                [
                  ['cash', 'Efectivo', 'F8'],
                  ['card', 'Tarjeta', 'F9'],
                ] as const
              ).map(([value, label, key]) => (
                <button
                  type="button"
                  key={value}
                  role="radio"
                  aria-checked={payment === value}
                  className={payment === value ? 'primary' : 'secondary'}
                  onClick={() => {
                    setPayment(value);
                    setPayError('');
                  }}
                >
                  {label} <kbd>{key}</kbd>
                </button>
              ))}
            </div>
            {payment === 'cash' ? (
              <>
                <div className="field">
                  <label htmlFor={`${inputId}-received`}>Paga con · MXN</label>
                  <input
                    id={`${inputId}-received`}
                    ref={receivedInput}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={(total / 100).toFixed(2)}
                    value={received}
                    onChange={(e) => {
                      setReceived(e.target.value);
                      setPayError('');
                    }}
                  />
                </div>
                <div className="pos-amount change">
                  <span>Cambio</span>
                  <strong>{change !== null && change >= 0 ? pesos(change) : '—'}</strong>
                </div>
              </>
            ) : (
              <p className="pos-preview">
                Cobra {pesos(total)} en la terminal y confirma cuando el pago esté aprobado.
              </p>
            )}
            {payError && (
              <div className="error" role="alert">
                {payError}
              </div>
            )}
            <div className="import-actions">
              <button type="submit" className="primary" ref={finishButton} disabled={saving}>
                {saving ? 'Guardando…' : 'Terminar venta (Enter)'}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={saving}
                onClick={() => setModal(null)}
              >
                Volver a la venta (Esc)
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {modal?.type === 'change' && (
        <Dialog title="Venta registrada">
          <div className="pos-amount change big">
            <span>{modal.payment === 'cash' ? 'Cambio entregado' : 'Pago con tarjeta'}</span>
            <strong>
              {pesos(modal.payment === 'cash' ? modal.received - modal.total : modal.total)}
            </strong>
          </div>
          <p className="pos-preview">
            Total {pesos(modal.total)}
            {modal.payment === 'cash' && <> · Pagó con {pesos(modal.received)}</>}
          </p>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {lines.length > 0 && (
            <div className="notice" role="status">
              Siguiente venta:{' '}
              {lines.map((l) => `${quantityLabel(l)} × ${l.product.description}`).join(', ')}
            </div>
          )}
          <p className="pos-hint">
            Presiona <kbd>Esc</kbd> para continuar con la siguiente venta. Lo que escanees ahora
            entra en ella.
          </p>
          <button type="button" className="secondary" onClick={() => setModal(null)}>
            Continuar (Esc)
          </button>
        </Dialog>
      )}

      {modal?.type === 'summary' && (
        <Dialog title="Ventas del turno" wide>
          <p>
            Ventas registradas en Mostrador desde tu último corte. Es solo informativo: cuenta tu
            efectivo y captura las cantidades reales en <strong>Mi corte</strong>.
          </p>
          <TurnSales summary={summary} />
          <div className="import-actions">
            <button type="button" className="primary" onClick={onOpenCut}>
              Ir a Mi corte
            </button>
            <button type="button" className="secondary" onClick={() => setModal(null)}>
              Cerrar (Esc)
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

type Preview = {
  preview_hash: string;
  summary: Record<
    | 'total'
    | 'new'
    | 'changed'
    | 'unchanged'
    | 'removed'
    | 'kept'
    | 'bulk'
    | 'unit_fixed'
    | 'unit_doubtful'
    | 'wholesale'
    | 'unpriced'
    | 'uneven'
    | 'invalid',
    number
  > & {
    stock?: number;
    stock_available?: number;
    stock_negative?: number;
    stock_invalid?: number;
  };
  invalid: { row: number; clave: string; description: string; message: string }[];
  uneven: { row: number; clave: string; description: string; message: string }[];
  wholesale_issues: { row: number; clave: string; description: string; message: string }[];
  unit_fixes: { row: number; clave: string; description: string; message: string }[];
  unit_doubts: { row: number; clave: string; description: string; message: string }[];
  sample: { clave: string; description: string; price_cents: string; bulk: boolean }[];
};
const count = (n: number) => n.toLocaleString('es-MX');
function CatalogImport({
  branchId,
  branchName,
  online,
  onImported,
}: {
  branchId: string;
  branchName: string;
  online: boolean;
  onImported: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [file, setFile] = useState<File>(),
    [preview, setPreview] = useState<Preview>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState<Preview['summary']>(),
    [withStock, setWithStock] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    fileInput = useRef<HTMLInputElement>(null),
    operation = useRef(crypto.randomUUID()),
    active = useRef(true),
    title = useId();
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  function reset() {
    setFile(undefined);
    setPreview(undefined);
    setWithStock(false);
    setError('');
    if (fileInput.current) fileInput.current.value = '';
    operation.current = crypto.randomUUID();
  }
  function close() {
    if (busy) return;
    setOpen(false);
    setSaved(undefined);
    reset();
  }
  async function send(mode: 'preview' | 'confirm') {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const result = await uploadCatalog(
        branchId,
        file,
        mode,
        operation.current,
        preview?.preview_hash,
        withStock,
      );
      if (!active.current) return;
      if (mode === 'preview') setPreview(result);
      else {
        reset();
        setSaved(result);
        await onImported().catch(() => {});
      }
    } catch (e) {
      if (active.current) setError((e as Error).message);
    } finally {
      if (active.current) setBusy(false);
    }
  }
  const s = preview?.summary;
  const issues = (titleText: string, rows: Preview['invalid'], openFirst = false) =>
    rows.length > 0 && (
      <details className="import-issues" open={openFirst}>
        <summary>{titleText}</summary>
        <div className="table-wrap import-preview">
          <table>
            <thead>
              <tr>
                <th>Fila</th>
                <th>Clave</th>
                <th>Descripción</th>
                <th>Detalle</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.row}>
                  <td>{r.row}</td>
                  <td>{r.clave || '—'}</td>
                  <td>{r.description || '—'}</td>
                  <td>{r.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    );
  return (
    <>
      <button
        className="primary"
        disabled={!online}
        title={online ? undefined : 'Conéctate a Internet para importar el catálogo.'}
        onClick={() => setOpen(true)}
      >
        Importar catálogo de SICAR
      </button>
      <dialog
        ref={dialog}
        className="supplier-import-dialog"
        aria-labelledby={title}
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <h2 id={title}>Importar catálogo de SICAR</h2>
        <p>
          Sucursal: <strong>{branchName}</strong>. En SICAR exporta los artículos a Excel y carga
          aquí ese archivo <strong>.xls</strong> tal como sale, sin modificarlo.
        </p>
        <p>
          Solo se guardan clave, clave alterna, descripción, precio 1, precios de mayoreo (2 a 4),
          categoría, departamento y si se vende a granel. A los precios se les suman IVA (16%) e
          IEPS (8%) cuando el artículo los tiene marcados. El archivo reemplaza al catálogo: lo que
          ya no venga en él deja de venderse. No cambia los productos que agregaste, modificaste o
          eliminaste a mano en Mostrador.
        </p>
        <div className="field import-file">
          <label htmlFor={`${title}-file`}>Archivo de SICAR (.xls · hasta 8 MB)</label>
          <input
            id={`${title}-file`}
            type="file"
            accept=".xls,application/vnd.ms-excel"
            disabled={busy}
            ref={fileInput}
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              setPreview(undefined);
              setSaved(undefined);
              setError('');
              setFile(undefined);
              operation.current = crypto.randomUUID();
              if (chosen && !chosen.name.toLowerCase().endsWith('.xls'))
                setError('Usa el archivo .xls que exporta SICAR.');
              else if (chosen && chosen.size > 8 * 1024 * 1024)
                setError('El archivo supera el límite de 8 MB.');
              else setFile(chosen);
            }}
          />
        </div>
        <label className="import-stock">
          <input
            type="checkbox"
            checked={withStock}
            disabled={busy}
            onChange={(e) => {
              setWithStock(e.target.checked);
              setPreview(undefined);
              setSaved(undefined);
              operation.current = crypto.randomUUID();
            }}
          />
          <span>
            <strong>Importar también existencias</strong>
            <small>
              Úsalo solo al dejar SICAR, con la tienda cerrada y sin ventas pendientes de enviar. La
              columna EXIST. del archivo reemplaza la existencia de cada producto en Inventario.
            </small>
          </span>
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {saved && (
          <div className="import-success" role="status">
            <strong>Catálogo guardado correctamente.</strong>
            <p>
              {count(saved.total)} productos a la venta: {count(saved.new)} nuevos,{' '}
              {count(saved.changed)} actualizados y {count(saved.removed)} dados de baja. Cada caja
              lo descarga sola al actualizar su pantalla con conexión.
              {saved.stock !== undefined &&
                ` Se guardó la existencia de ${count(saved.stock)} productos.`}
            </p>
          </div>
        )}
        {s && preview && (
          <>
            <div className="import-summary" role="status">
              <p>
                <strong>{count(s.total)} productos</strong> en el archivo: {count(s.new)} nuevos,{' '}
                {count(s.changed)} con cambios y {count(s.unchanged)} sin cambios. {count(s.bulk)}{' '}
                se venden a granel y {count(s.wholesale)} tienen precio de mayoreo.
              </p>
              <ul>
                {s.stock !== undefined && (
                  <li>
                    Se reemplazará la existencia de <strong>{count(s.stock)}</strong> productos;{' '}
                    {count(s.stock_available!)} tienen al menos una pieza o kilo parcial.
                    {s.stock_negative! > 0 &&
                      ` ${count(s.stock_negative!)} vienen en negativo y empezarán en 0.`}
                    {s.stock_invalid! > 0 &&
                      ` ${count(s.stock_invalid!)} no traen una existencia válida y se quedan como están.`}
                  </li>
                )}
                {s.removed > 0 && (
                  <li>
                    <strong>{count(s.removed)}</strong> productos del catálogo actual ya no vienen
                    en el archivo y dejarán de venderse.
                  </li>
                )}
                {s.kept > 0 && (
                  <li>
                    <strong>{count(s.kept)}</strong> se cambiaron a mano en Mostrador y se conservan
                    así.
                  </li>
                )}
                {s.unit_fixed > 0 && (
                  <li>
                    <strong>{count(s.unit_fixed)}</strong> tienen en SICAR una marca de granel que
                    no corresponde con el producto y se corregirán al guardar.
                  </li>
                )}
                {s.unit_doubtful > 0 && (
                  <li>
                    <strong>{count(s.unit_doubtful)}</strong> vienen a granel y no se pudo saber si
                    van por pieza: se quedan a granel. Si alguno va por pieza, cámbialo en Productos
                    (Unidad de venta: PZA); las siguientes importaciones lo respetan.
                  </li>
                )}
                {s.unpriced > 0 && (
                  <li>
                    <strong>{count(s.unpriced)}</strong> no tienen precio: aparecerán en la
                    búsqueda, pero no se podrán vender.
                  </li>
                )}
                {s.uneven > 0 && (
                  <li>
                    <strong>{count(s.uneven)}</strong> quedan con centavos poco comunes; revisa en
                    SICAR si les falta marcar un impuesto.
                  </li>
                )}
                {s.invalid > 0 && (
                  <li>
                    <strong>{count(s.invalid)}</strong> filas tienen errores y se omitirán.
                  </li>
                )}
              </ul>
            </div>
            {issues('Filas que se omitirán', preview.invalid, true)}
            {issues('Precios con centavos poco comunes', preview.uneven)}
            {issues('Precios de mayoreo que no se aplicarán', preview.wholesale_issues, true)}
            {issues('Pieza o granel corregido', preview.unit_fixes)}
            {issues('A granel por revisar', preview.unit_doubts)}
            <details className="import-issues">
              <summary>Muestra de cómo quedan los primeros productos</summary>
              <div className="table-wrap import-preview">
                <table>
                  <thead>
                    <tr>
                      <th>Clave</th>
                      <th>Descripción</th>
                      <th>Precio al público</th>
                      <th>Granel</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample.map((p) => (
                      <tr key={p.clave}>
                        <td>{p.clave}</td>
                        <td>{p.description}</td>
                        <td>{money(p.price_cents)}</td>
                        <td>{p.bulk ? 'Sí' : 'No'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
        <div className="import-actions">
          {preview ? (
            <button className="primary" disabled={busy} onClick={() => send('confirm')}>
              {busy
                ? 'Guardando…'
                : `Guardar catálogo de ${count(preview.summary.total)} productos`}
            </button>
          ) : (
            <button className="primary" disabled={busy || !file} onClick={() => send('preview')}>
              {busy ? 'Revisando…' : 'Revisar archivo'}
            </button>
          )}
          <button className="secondary" disabled={busy} onClick={close}>
            Cerrar
          </button>
        </div>
      </dialog>
    </>
  );
}

const paymentNames: Record<string, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  online: 'En línea',
};
// Administration: the catalog and the sales captured in Mostrador.
export function ProductsAdmin({
  branchId,
  branchName,
  online,
  catalog,
  timezone,
  today,
  onImported,
}: {
  branchId: string;
  branchName: string;
  online: boolean;
  catalog?: { version: number; product_count: number; imported_at: string | null };
  timezone: string;
  today: string;
  onImported: () => Promise<void>;
}) {
  const [date, setDate] = useState(today),
    [sales, setSales] = useState<any[] | null>(null),
    [error, setError] = useState('');
  const dateId = useId();
  useEffect(() => {
    let current = true;
    setSales(null);
    setError('');
    if (!online || !date) return;
    request(`/sales?branch_id=${branchId}&date=${date}`)
      .then((r) => current && setSales(r.sales))
      .catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [branchId, date, online]);
  const cashiers = useMemo(() => {
    const totals = new Map<
      string,
      { name: string; count: number; cash: bigint; card: bigint; online: bigint }
    >();
    for (const sale of sales || []) {
      const row = totals.get(sale.user_id) || {
        name: sale.user_name,
        count: 0,
        cash: 0n,
        card: 0n,
        online: 0n,
      };
      row.count++;
      row[sale.payment as 'cash' | 'card' | 'online'] += BigInt(sale.total_cents);
      totals.set(sale.user_id, row);
    }
    return [...totals.values()].sort((x, y) => x.name.localeCompare(y.name, 'es'));
  }, [sales]);
  const hour = (value: string) =>
    new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: timezone }).format(
      new Date(value),
    );
  return (
    <>
      <ProductList
        branchId={branchId}
        online={online}
        catalogVersion={catalog?.version}
        onChanged={onImported}
      />
      <section className="card">
        <div className="card-title">
          <h2>Importar de SICAR</h2>
          <p>
            {catalog?.imported_at
              ? `${count(catalog.product_count)} productos a la venta · última importación ${new Intl.DateTimeFormat(
                  'es-MX',
                  { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone },
                ).format(new Date(catalog.imported_at))}`
              : 'Todavía no se ha importado el catálogo de esta sucursal.'}
          </p>
        </div>
        <p>
          Trae al catálogo los productos y precios de SICAR. Los productos que agregaste,
          modificaste o eliminaste aquí a mano se quedan como los dejaste.
        </p>
        <CatalogImport
          key={branchId}
          branchId={branchId}
          branchName={branchName}
          online={online}
          onImported={onImported}
        />
      </section>
      <section className="card">
        <div className="card-title">
          <h2>Ventas registradas en Mostrador</h2>
          <p>Ventas capturadas en las cajas por día de trabajo. Los cortes siguen en Cortes.</p>
        </div>
        <div className="field">
          <label htmlFor={dateId}>Día</label>
          <input
            id={dateId}
            type="date"
            value={date}
            max={today}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        {!online && <div className="notice">Conecta a Internet para consultar las ventas.</div>}
        {error && <div className="error">{error}</div>}
        {online && !error && sales === null && <p>Cargando ventas…</p>}
        {sales && !sales.length && <p className="pos-empty">No hay ventas registradas ese día.</p>}
        {sales && sales.length > 0 && (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Cajero</th>
                    <th>Ventas</th>
                    <th>Efectivo</th>
                    <th>Tarjeta</th>
                    <th>En línea</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {cashiers.map((c) => (
                    <tr key={c.name}>
                      <td>{c.name}</td>
                      <td>{c.count}</td>
                      <td>{pesos(c.cash)}</td>
                      <td>{pesos(c.card)}</td>
                      <td>{pesos(c.online)}</td>
                      <td>{pesos(c.cash + c.card + c.online)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="sale-list">
              {sales.map((sale) => (
                <details key={sale.id}>
                  <summary>
                    <span>
                      {hour(sale.occurred_at)} · Caja {sale.register_number} · {sale.user_name}
                      {sale.order_number && ` · Pedido #${sale.order_number}`}
                    </span>
                    <span>
                      {paymentNames[sale.payment] ?? sale.payment} ·{' '}
                      <strong>{money(sale.total_cents)}</strong>
                    </span>
                  </summary>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Cant.</th>
                          <th>Clave</th>
                          <th>Descripción</th>
                          <th>Precio</th>
                          <th>Importe</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sale.items.map((item: any, i: number) => (
                          <tr key={i}>
                            <td>{Number((item.quantity_milli / 1000).toFixed(3))}</td>
                            <td>{item.clave}</td>
                            <td>{item.description}</td>
                            <td>{money(item.unit_price_cents)}</td>
                            <td>{money(item.total_cents)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {Number(sale.delivery_fee_cents) > 0 && (
                    <p>Envío a domicilio {money(sale.delivery_fee_cents)}</p>
                  )}
                  {sale.payment === 'cash' && (
                    <p>
                      Pagó con {money(sale.received_cents)} · Cambio {money(sale.change_cents)}
                    </p>
                  )}
                </details>
              ))}
            </div>
          </>
        )}
      </section>
    </>
  );
}
