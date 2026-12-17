import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Camera, Check, ClipboardList, ImagePlus, Trash2, X } from 'lucide-react';
import { money } from '../../../packages/domain/index.js';
import { ApiError, imageUrl, request, uploadTicketPhoto } from './api';
import type { CatalogProduct } from './offline';
import { useCatalog } from './Sales';
import { useBackButton } from './MobileSales';
import type { ScanResult } from './BarcodeScanner';

const BarcodeScanner = lazy(() => import('./BarcodeScanner'));

// Optional extras of a supplier ticket at the supplier register: a photo of the paper ticket and
// its capture product by product. The capture adds the pieces to the inventory and compares the
// total at purchase price with what was paid. Both need Internet and the ticket already synced.
export type TicketInfo = { id: string; company: string; amount_cents: string };
type Capture = {
  ticket_id: string;
  matched: boolean;
  ticket_cents: string;
  captured_cents: string;
  user_name?: string;
};
type Extras = { captures: Record<string, Capture>; photos: Record<string, string> };
// Same tolerance as the server: purchase prices carry three decimals.
const TOLERANCE_CENTS = 50;
const pesosOf = (cents: number | bigint | string) => money(String(cents));
// Thousandths of a peso, as SICAR keeps purchase prices.
const costLabel = (mills: number) =>
  `$${(mills / 1000).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
const lineMills = (quantity: number, cost: number) => Math.floor((quantity * cost + 500) / 1000);
const quantityText = (milli: number, bulk: boolean) =>
  bulk
    ? `${(milli / 1000).toLocaleString('es-MX', { maximumFractionDigits: 3 })} kg`
    : `${milli / 1000} ${milli === 1000 ? 'pieza' : 'piezas'}`;

export function useTicketExtras(branchId: string, ids: string[], online: boolean) {
  const [extras, setExtras] = useState<Extras>({ captures: {}, photos: {} });
  const key = ids.join(',');
  const reload = useCallback(async () => {
    if (!online || !key) return;
    try {
      const r = await request(`/supplier-tickets/extras?branch_id=${branchId}&ids=${key}`);
      setExtras({
        captures: Object.fromEntries(r.captures.map((c: Capture) => [c.ticket_id, c])),
        photos: Object.fromEntries(r.photos.map((p: any) => [p.ticket_id, p.media_id])),
      });
    } catch {
      /* The list still works without the extras. */
    }
  }, [branchId, key, online]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { extras, reload };
}

// Phone photos are large: they travel as JPEG of at most 1600 pixels on the long side.
async function shrink(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height)),
      canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.82),
    );
    return blob || file;
  } catch {
    return file;
  }
}

// The photo and capture buttons of one ticket, with its capture state.
export function TicketExtras({
  ticket,
  branchId,
  catalogVersion,
  online,
  canEdit,
  capture,
  photo,
  onChanged,
  onMessage,
}: {
  ticket: TicketInfo;
  branchId: string;
  catalogVersion?: number;
  online: boolean;
  canEdit: boolean;
  capture?: Capture;
  photo?: string;
  onChanged: () => void;
  onMessage: (text: string) => void;
}) {
  const [capturing, setCapturing] = useState(false),
    [viewing, setViewing] = useState(false),
    [uploading, setUploading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  async function sendPhoto(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      await uploadTicketPhoto(branchId, ticket.id, await shrink(file));
      onMessage(`Foto del ticket de ${ticket.company} guardada.`);
      onChanged();
    } catch (e) {
      onMessage((e as Error).message);
    } finally {
      setUploading(false);
      if (picker.current) picker.current.value = '';
    }
  }
  async function showPhoto() {
    try {
      window.open(await imageUrl(photo!, branchId), '_blank', 'noopener');
    } catch (e) {
      onMessage((e as Error).message);
    }
  }
  return (
    <div className="ticket-extras">
      {capture && (
        <span
          className={`badge ${capture.matched ? '' : 'amber-badge'}`}
          title={`Capturado ${pesosOf(capture.captured_cents)} de ${pesosOf(capture.ticket_cents)}`}
        >
          {capture.matched ? (
            <>
              <Check size={14} /> Capturado correctamente
            </>
          ) : (
            `No cuadra por ${pesosOf(Math.abs(Number(capture.captured_cents) - Number(capture.ticket_cents)))}`
          )}
        </span>
      )}
      {photo && (
        <button type="button" className="text-button" onClick={showPhoto}>
          Ver foto
        </button>
      )}
      {capture && (
        <button type="button" className="text-button" onClick={() => setViewing(true)}>
          Ver captura
        </button>
      )}
      {canEdit && (
        <>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            aria-label={`Foto del ticket de ${ticket.company}`}
            onChange={(e) => void sendPhoto(e.target.files?.[0])}
          />
          <button
            type="button"
            className="secondary"
            disabled={!online || uploading}
            onClick={() => picker.current?.click()}
          >
            <ImagePlus size={16} />{' '}
            {uploading ? 'Enviando foto…' : photo ? 'Cambiar foto' : 'Tomar o agregar foto'}
          </button>
          {!capture && (
            <button
              type="button"
              className="secondary"
              disabled={!online}
              onClick={() => setCapturing(true)}
            >
              <ClipboardList size={16} /> Capturar ticket
            </button>
          )}
        </>
      )}
      {capturing && (
        <TicketCaptureScreen
          ticket={ticket}
          branchId={branchId}
          catalogVersion={catalogVersion}
          onClose={() => setCapturing(false)}
          onSaved={onChanged}
        />
      )}
      {viewing && (
        <CaptureView ticket={ticket} branchId={branchId} onClose={() => setViewing(false)} />
      )}
    </div>
  );
}

// A line of the capture. A product that is not in the catalog has no product yet: it is created
// when the capture is saved. Prices are the ones the cashier confirmed, maybe edited.
type Line = {
  key: string;
  product: CatalogProduct | null;
  clave: string;
  description: string;
  bulk: boolean;
  quantity: number;
  cost: number;
  price: number;
};
// What the product window holds while the cashier fills it in.
type Draft = {
  product: CatalogProduct | null;
  clave: string;
  description: string;
  bulk: boolean;
  cost: string;
  price: string;
  margin: string;
  pieces: string;
};
// Purchase prices in thousandths of a peso, sale prices in cents.
function parseAmount(text: string, decimals: number) {
  const clean = text.trim().replace(/[$,\s]/g, '');
  if (!new RegExp(`^\\d{1,7}(\\.\\d{0,${decimals}})?$`).test(clean)) return null;
  const [whole, fraction = ''] = clean.split('.');
  return Number(whole) * 10 ** decimals + Number(fraction.padEnd(decimals, '0') || 0);
}
const costText = (mills: number) => (mills ? String(mills / 1000) : '');
const priceText = (cents: number) => (cents ? (cents / 100).toFixed(2) : '');
// Profit over the purchase price: bought at $50 and sold at $60 is 20%.
export function marginOf(costMills: number, priceCents: number) {
  return costMills > 0 ? ((priceCents * 10 - costMills) / costMills) * 100 : null;
}
export function priceFromMargin(costMills: number, percent: number) {
  return Math.round((costMills * (1 + percent / 100)) / 10);
}
const marginText = (costMills: number, priceCents: number) => {
  const m = marginOf(costMills, priceCents);
  return m === null || !priceCents ? '' : String(Math.round(m * 10) / 10);
};
const marginLabel = (costMills: number, priceCents: number) => {
  const m = marginOf(costMills, priceCents);
  return m === null || !priceCents
    ? 'ganancia —'
    : `ganancia ${m.toLocaleString('es-MX', { maximumFractionDigits: 1 })}%`;
};

export function TicketCaptureScreen({
  ticket,
  branchId,
  catalogVersion,
  onClose,
  onSaved,
}: {
  ticket: TicketInfo;
  branchId: string;
  catalogVersion?: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { products, index } = useCatalog(branchId, catalogVersion);
  const [query, setQuery] = useState(''),
    [draft, setDraft] = useState<Draft | null>(null),
    [lines, setLines] = useState<Line[]>([]),
    [message, setMessage] = useState(''),
    [scanning, setScanning] = useState(false),
    [confirming, setConfirming] = useState(false),
    [saving, setSaving] = useState(false),
    [result, setResult] = useState<(Capture & { created?: number; changed?: number }) | null>(null);
  const codeBox = useRef<HTMLInputElement>(null),
    piecesBox = useRef<HTMLInputElement>(null),
    nameBox = useRef<HTMLInputElement>(null);
  const ids = {
    code: useId(),
    name: useId(),
    cost: useId(),
    price: useId(),
    margin: useId(),
    pieces: useId(),
    bulk: useId(),
  };
  const found = useMemo(() => (draft ? [] : index.search(query, 30)), [index, query, draft]);
  useBackButton(true, () => {
    if (scanning) setScanning(false);
    else if (draft) setDraft(null);
    else if (!saving) onClose();
  });
  useEffect(() => {
    codeBox.current?.focus();
  }, []);
  // Known products go straight to the pieces, as with SICAR; new ones start with the description.
  const draftKey = draft ? `${draft.product?.id ?? 'new'}:${draft.clave}` : '';
  useEffect(() => {
    if (!draftKey) return;
    (draftKey.startsWith('new:') ? nameBox : piecesBox).current?.focus();
  }, [draftKey]);

  const paid = Number(ticket.amount_cents),
    capturedMills = lines.reduce((sum, l) => sum + lineMills(l.quantity, l.cost), 0),
    captured = Math.floor((capturedMills + 5) / 10),
    difference = captured - paid,
    matched = Math.abs(difference) <= TOLERANCE_CENTS;

  function open(product: CatalogProduct | null, code: string) {
    // A product already in the capture keeps the prices typed for it.
    const same = lines.find((l) =>
      product ? l.product?.id === product.id : l.clave.toLowerCase() === code.toLowerCase(),
    );
    const cost = same?.cost ?? product?.cost ?? 0,
      price = same?.price ?? product?.price ?? 0;
    setDraft({
      product: same?.product ?? product,
      clave: same?.clave ?? product?.clave ?? code.trim(),
      description: same?.description ?? product?.description ?? '',
      bulk: same?.bulk ?? product?.bulk ?? false,
      cost: costText(cost),
      price: priceText(price),
      margin: marginText(cost, price),
      pieces: '',
    });
    setQuery('');
    setMessage('');
    setConfirming(false);
  }
  function scan(code: string): ScanResult {
    const hit = index.find(code);
    open(hit ?? null, code);
    setScanning(false);
    return { ok: true, text: hit ? hit.description : `Producto nuevo: ${code}` };
  }
  function submitCode(event: FormEvent) {
    event.preventDefault();
    const typed = query.trim();
    if (!typed) return;
    const hit = index.find(typed) ?? (found.length === 1 ? found[0] : undefined);
    if (hit) open(hit, typed);
    // A code that is not in the catalog opens the same window, empty, to register the product.
    else if (/^[0-9A-Za-z-]{3,60}$/.test(typed) && /\d/.test(typed)) open(null, typed);
    else
      setMessage(
        found.length
          ? 'Toca el producto en la lista.'
          : 'No se encontró. Para dar de alta un producto nuevo, escanea o escribe su código de barras.',
      );
  }
  function change(field: 'cost' | 'price' | 'margin', text: string) {
    if (!draft) return;
    const next = { ...draft, [field]: text };
    const cost = parseAmount(field === 'cost' ? text : draft.cost, 3) ?? 0;
    if (field === 'margin') {
      const percent = Number(text.replace(',', '.').replace('%', ''));
      if (text.trim() && Number.isFinite(percent) && cost > 0)
        next.price = priceText(priceFromMargin(cost, percent));
    } else next.margin = marginText(cost, parseAmount(next.price, 2) ?? 0);
    setDraft(next);
  }
  function accept(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const cost = parseAmount(draft.cost || '0', 3),
      price = parseAmount(draft.price || '0', 2),
      clean = draft.pieces.trim().replace(',', '.'),
      ok = draft.bulk ? /^\d{1,6}(\.\d{1,3})?$/.test(clean) : /^\d{1,6}$/.test(clean),
      quantity = ok ? Math.round(Number(clean) * 1000) : 0;
    const problem = !draft.description.trim()
      ? 'Escribe la descripción del producto.'
      : cost === null
        ? 'El precio de compra no es válido (hasta tres decimales).'
        : price === null
          ? 'El precio de venta no es válido.'
          : !draft.product && !price
            ? 'Escribe el precio de venta, o la ganancia que quieres sacarle.'
            : !quantity
              ? draft.bulk
                ? 'Escribe los kilos, por ejemplo 2.5.'
                : 'Escribe cuántas piezas llegaron.'
              : '';
    if (problem) {
      setMessage(problem);
      return;
    }
    const key = draft.product?.id ?? `new:${draft.clave.toLowerCase()}`,
      same = lines.find((l) => l.key === key);
    if (!same && lines.length >= 200) {
      setMessage('Un ticket admite hasta 200 productos distintos.');
      return;
    }
    const line: Line = {
      key,
      product: draft.product,
      clave: draft.clave,
      description: draft.description.trim(),
      bulk: draft.bulk,
      quantity: (same?.quantity ?? 0) + quantity,
      cost: cost!,
      price: price!,
    };
    setLines(same ? lines.map((l) => (l === same ? line : l)) : [...lines, line]);
    setDraft(null);
    setMessage('');
    setConfirming(false);
    setTimeout(() => codeBox.current?.focus(), 0);
  }
  async function save() {
    if (!lines.length || saving) return;
    if (!matched && !confirming) {
      setConfirming(true);
      return;
    }
    setSaving(true);
    setMessage('');
    try {
      const r = await request(`/supplier-tickets/${ticket.id}/capture`, {
        branch_id: branchId,
        items: lines.map((l) => ({
          ...(l.product
            ? { product_id: l.product.id }
            : { clave: l.clave, description: l.description, bulk: l.bulk }),
          quantity_milli: l.quantity,
          cost_mills: l.cost,
          price_cents: l.price,
        })),
      });
      setResult(r);
      onSaved();
    } catch (e) {
      // The device catalog was old: reload it so the product can be scanned again.
      if (e instanceof ApiError && e.code === 'PRODUCT_EXISTS') onSaved();
      setMessage(
        e instanceof ApiError && e.code === 'NETWORK'
          ? 'No se pudo guardar: no hay conexión. Tu captura sigue aquí; intenta de nuevo.'
          : (e as Error).message,
      );
    } finally {
      setSaving(false);
    }
  }
  const changedPrices = lines.filter(
    (l) => l.product && (l.cost !== l.product.cost || l.price !== l.product.price),
  ).length;
  const newProducts = lines.filter((l) => !l.product).length;

  const body = result ? (
    <div className="m-screen" role="dialog" aria-modal="true" aria-label="Ticket capturado">
      <div className="m-screen-head">
        <h2>Ticket capturado</h2>
      </div>
      <div className={`capture-result ${result.matched ? 'ok' : 'off'}`} role="status">
        {result.matched ? <Check size={48} /> : <X size={48} />}
        <strong>{result.matched ? 'Capturado correctamente' : 'Guardado, pero no cuadra'}</strong>
        <p>
          Capturado {pesosOf(result.captured_cents)} · ticket {pesosOf(result.ticket_cents)}
          {!result.matched &&
            ` · diferencia ${pesosOf(Math.abs(Number(result.captured_cents) - Number(result.ticket_cents)))}`}
        </p>
        <p>Las piezas ya se sumaron al inventario.</p>
        {!!(result.created || result.changed) && (
          <p>
            {[
              result.created &&
                `${result.created} ${result.created === 1 ? 'producto nuevo dado de alta' : 'productos nuevos dados de alta'}`,
              result.changed &&
                `${result.changed} ${result.changed === 1 ? 'precio actualizado' : 'precios actualizados'}`,
            ]
              .filter(Boolean)
              .join(' · ')}{' '}
            en el catálogo.
          </p>
        )}
      </div>
      <div className="m-screen-foot">
        <button type="button" className="primary" onClick={onClose}>
          Listo
        </button>
      </div>
    </div>
  ) : (
    <div className="m-screen capture" role="dialog" aria-modal="true" aria-label="Capturar ticket">
      <div className="m-screen-head">
        <button
          type="button"
          className="m-round"
          aria-label="Cerrar captura"
          disabled={saving}
          onClick={onClose}
        >
          <X size={22} />
        </button>
        <div>
          <h2>Capturar ticket</h2>
          <small>
            {ticket.company} · {pesosOf(ticket.amount_cents)}
          </small>
        </div>
      </div>
      <div className="capture-body">
        {draft ? (
          <form
            className="capture-pending"
            onSubmit={accept}
            aria-label={draft.product ? draft.description : 'Producto nuevo'}
          >
            {draft.product ? (
              <h3>{draft.product.description}</h3>
            ) : (
              <>
                <h3>Producto nuevo</h3>
                <p className="inv-hint">
                  Este código no está en el catálogo. Escribe sus datos y quedará dado de alta al
                  guardar la captura.
                </p>
              </>
            )}
            <dl>
              <div>
                <dt>Código de barras</dt>
                <dd>
                  {draft.product?.alt ? `${draft.clave} · ${draft.product.alt}` : draft.clave}
                </dd>
              </div>
              {draft.product && (
                <div>
                  <dt>Precio de venta actual</dt>
                  <dd>{pesosOf(draft.product.price)}</dd>
                </div>
              )}
            </dl>
            {!draft.product && (
              <>
                <label htmlFor={ids.name}>Descripción</label>
                <input
                  id={ids.name}
                  ref={nameBox}
                  className="capture-name"
                  autoComplete="off"
                  maxLength={200}
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
                <label className="capture-check" htmlFor={ids.bulk}>
                  <input
                    id={ids.bulk}
                    type="checkbox"
                    checked={draft.bulk}
                    onChange={(e) => setDraft({ ...draft, bulk: e.target.checked })}
                  />
                  Se vende a granel (por kilo)
                </label>
              </>
            )}
            <div className="capture-prices">
              <label htmlFor={ids.cost}>
                Precio de compra
                <input
                  id={ids.cost}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={draft.cost}
                  onChange={(e) => change('cost', e.target.value)}
                />
              </label>
              <label htmlFor={ids.margin}>
                Ganancia %
                <input
                  id={ids.margin}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="%"
                  value={draft.margin}
                  onChange={(e) => change('margin', e.target.value)}
                />
              </label>
              <label htmlFor={ids.price}>
                Precio de venta
                <input
                  id={ids.price}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={draft.price}
                  onChange={(e) => change('price', e.target.value)}
                />
              </label>
            </div>
            <p className="inv-hint capture-margin" aria-live="polite">
              {(() => {
                const cost = parseAmount(draft.cost || '0', 3) ?? 0,
                  price = parseAmount(draft.price || '0', 2) ?? 0,
                  m = marginOf(cost, price);
                return m === null || !price
                  ? 'Escribe el precio de compra y el de venta, o la ganancia que quieres sacarle.'
                  : `Ganancia de ${pesosOf(Math.round(price - cost / 10))} por ${draft.bulk ? 'kilo' : 'pieza'} (${m.toLocaleString('es-MX', { maximumFractionDigits: 1 })}% sobre el precio de compra).`;
              })()}
            </p>
            <label htmlFor={ids.pieces}>
              {draft.bulk ? '¿Cuántos kilos llegaron?' : '¿Cuántas piezas llegaron?'}
            </label>
            <input
              id={ids.pieces}
              ref={piecesBox}
              className="capture-pieces"
              inputMode={draft.bulk ? 'decimal' : 'numeric'}
              autoComplete="off"
              value={draft.pieces}
              onChange={(e) => setDraft({ ...draft, pieces: e.target.value })}
            />
            <div className="capture-pending-actions">
              <button type="button" className="secondary" onClick={() => setDraft(null)}>
                Cancelar
              </button>
              <button type="submit" className="primary">
                {draft.product ? 'Aceptar' : 'Guardar producto'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <form className="capture-code" onSubmit={submitCode}>
              <label htmlFor={ids.code}>Escanea o escribe el código, o busca por nombre</label>
              <div>
                <input
                  id={ids.code}
                  ref={codeBox}
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setMessage('');
                  }}
                />
                <button
                  type="button"
                  className="primary"
                  aria-label="Escanear con la cámara"
                  onClick={() => setScanning(true)}
                >
                  <Camera size={20} />
                </button>
              </div>
            </form>
            {products && !products.length && (
              <p className="inv-hint">
                Esta sucursal todavía no tiene catálogo. Puedes dar de alta cada producto escaneando
                su código.
              </p>
            )}
            {query.trim() && found.length > 0 && (
              <ul className="inv-results" aria-label="Productos encontrados">
                {found.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => open(p, p.clave)}>
                      <strong>{p.description}</strong>
                      <small>
                        {p.clave} · compra {p.cost ? costLabel(p.cost) : '—'} · venta{' '}
                        {pesosOf(p.price)}
                      </small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {message && (
          <p className="m-toast error" role="alert">
            {message}
          </p>
        )}
        {lines.length > 0 && (
          <ul className="capture-lines" aria-label="Productos del ticket">
            {lines.map((l) => (
              <li key={l.key}>
                <button
                  type="button"
                  className="capture-line-open"
                  aria-label={`Cambiar ${l.description}`}
                  onClick={() => open(l.product, l.clave)}
                >
                  <strong>
                    {l.description}
                    {!l.product && <em> · nuevo</em>}
                  </strong>
                  <small>
                    {quantityText(l.quantity, l.bulk)} × {costLabel(l.cost)} · venta{' '}
                    {pesosOf(l.price)} · {marginLabel(l.cost, l.price)}
                  </small>
                </button>
                <span>{pesosOf(Math.floor((lineMills(l.quantity, l.cost) + 5) / 10))}</span>
                <button
                  type="button"
                  className="m-round"
                  aria-label={`Quitar ${l.description}`}
                  onClick={() => {
                    setLines(lines.filter((x) => x !== l));
                    setConfirming(false);
                  }}
                >
                  <Trash2 size={18} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="m-screen-foot capture-foot">
        <dl aria-live="polite">
          <div>
            <dt>Capturado</dt>
            <dd>{pesosOf(captured)}</dd>
          </div>
          <div>
            <dt>Ticket</dt>
            <dd>{pesosOf(paid)}</dd>
          </div>
          <div className={lines.length ? (matched ? 'ok' : 'off') : ''}>
            <dt>Diferencia</dt>
            <dd>
              {difference > 0 ? '+' : difference < 0 ? '−' : ''}
              {pesosOf(Math.abs(difference))}
            </dd>
          </div>
        </dl>
        {(newProducts > 0 || changedPrices > 0) && (
          <p className="inv-hint">
            Al guardar:{' '}
            {[
              newProducts &&
                `${newProducts} ${newProducts === 1 ? 'producto nuevo' : 'productos nuevos'}`,
              changedPrices &&
                `${changedPrices} ${changedPrices === 1 ? 'precio cambiado' : 'precios cambiados'}`,
            ]
              .filter(Boolean)
              .join(' y ')}{' '}
            en el catálogo.
          </p>
        )}
        {confirming && (
          <p className="m-toast error" role="alert">
            No cuadra por {pesosOf(Math.abs(difference))}: faltan piezas o cambió un precio. Revisa
            la captura o guárdala así; quedará marcada como «no cuadra».
          </p>
        )}
        <button
          type="button"
          className="primary"
          disabled={!lines.length || saving || !!draft}
          onClick={save}
        >
          {saving ? 'Guardando…' : confirming ? 'Guardar aunque no cuadre' : 'Guardar captura'}
        </button>
      </div>
      {scanning && (
        <Suspense fallback={<div className="m-scanner" />}>
          <BarcodeScanner
            onCode={scan}
            onClose={() => setScanning(false)}
            footer={<span>Escanea un producto del ticket.</span>}
          />
        </Suspense>
      )}
    </div>
  );
  return createPortal(<div className="m-pos-layers">{body}</div>, document.body);
}

function CaptureView({
  ticket,
  branchId,
  onClose,
}: {
  ticket: TicketInfo;
  branchId: string;
  onClose: () => void;
}) {
  const [capture, setCapture] = useState<any>(null),
    [error, setError] = useState('');
  useBackButton(true, onClose);
  useEffect(() => {
    request(`/supplier-tickets/${ticket.id}/capture?branch_id=${branchId}`)
      .then(setCapture)
      .catch((e) => setError(e.message));
  }, [branchId, ticket.id]);
  return createPortal(
    <div className="m-pos-layers">
      <div className="m-screen" role="dialog" aria-modal="true" aria-label="Captura del ticket">
        <div className="m-screen-head">
          <button type="button" className="m-round" aria-label="Cerrar" onClick={onClose}>
            <X size={22} />
          </button>
          <div>
            <h2>Captura del ticket</h2>
            <small>
              {ticket.company} · {pesosOf(ticket.amount_cents)}
            </small>
          </div>
        </div>
        <div className="capture-body">
          {error && <p className="m-toast error">{error}</p>}
          {!capture && !error && <p className="inv-hint">Cargando…</p>}
          {capture && (
            <>
              <p className="inv-hint">
                Capturó {capture.user_name} · {pesosOf(capture.captured_cents)} de{' '}
                {pesosOf(capture.ticket_cents)} ·{' '}
                {capture.matched ? 'capturado correctamente' : 'no cuadra'}
              </p>
              <ul className="capture-lines" aria-label="Productos del ticket">
                {capture.items.map((i: any) => (
                  <li key={i.line}>
                    <div>
                      <strong>{i.description}</strong>
                      <small>
                        {i.clave} · {Number(i.quantity_milli) / 1000} ×{' '}
                        {costLabel(Number(i.cost_mills))}
                      </small>
                    </div>
                    <span>
                      {pesosOf(
                        Math.floor(
                          (lineMills(Number(i.quantity_milli), Number(i.cost_mills)) + 5) / 10,
                        ),
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Lets a page without hooks of its own (the big App screen) read the extras of its tickets.
export function WithTicketExtras({
  branchId,
  ids,
  online,
  children,
}: {
  branchId: string;
  ids: string[];
  online: boolean;
  children: (extras: Extras, reload: () => void) => ReactNode;
}) {
  const { extras, reload } = useTicketExtras(branchId, ids, online);
  return <>{children(extras, () => void reload())}</>;
}
