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
import { useCatalog, wholesaleText } from './Sales';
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
export async function shrink(file: File, side = 1600, quality = 0.82): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height)),
      canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const paint = canvas.getContext('2d')!;
    // JPEG has no transparency: without this it would turn black.
    paint.fillStyle = '#fff';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality),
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
// when the capture is saved. Prices, taxes and box are the ones the cashier confirmed. The
// quantity is always pieces (or kilos); `inBoxes` says it was counted in boxes.
type Line = {
  key: string;
  product: CatalogProduct | null;
  clave: string;
  description: string;
  bulk: boolean;
  quantity: number;
  cost: number;
  price: number;
  vat: boolean;
  ieps: boolean;
  pack: number;
  costPerPack: boolean;
  inBoxes: boolean;
};
// What the product window holds while the cashier fills it in.
type Draft = {
  product: CatalogProduct | null;
  clave: string;
  description: string;
  bulk: boolean;
  vat: boolean;
  ieps: boolean;
  boxed: boolean;
  pack: string;
  costPerPack: boolean;
  inBoxes: boolean;
  cost: string;
  price: string;
  margin: string;
  count: string;
};
// Same rates as the server and as shelf prices: IVA 16% on top of IEPS 8%.
const VAT = 16,
  IEPS = 8;
// Purchase prices in thousandths of a peso, sale prices in cents.
export function parseAmount(text: string, decimals: number) {
  const clean = text.trim().replace(/[$,\s]/g, '');
  if (!new RegExp(`^\\d{1,7}(\\.\\d{0,${decimals}})?$`).test(clean)) return null;
  const [whole, fraction = ''] = clean.split('.');
  return Number(whole) * 10 ** decimals + Number(fraction.padEnd(decimals, '0') || 0);
}
export const costText = (mills: number) => (mills ? String(mills / 1000) : '');
export const priceText = (cents: number) => (cents ? (cents / 100).toFixed(2) : '');
export const packOf = (text: string) => (/^\d{1,5}$/.test(text.trim()) ? Number(text.trim()) : 0);
// Amount of a line in thousandths of a peso, as the server computes it: pieces × purchase price
// (shared among the pieces of the box when the price is per box), plus the ticket's taxes.
export function lineTotal(l: {
  quantity: number;
  cost: number;
  pack: number;
  costPerPack: boolean;
  vat: boolean;
  ieps: boolean;
}) {
  const divisor = 1000n * BigInt(l.costPerPack ? l.pack : 1),
    base = (BigInt(l.quantity) * BigInt(l.cost) + divisor / 2n) / divisor,
    factor = BigInt((l.vat ? 100 + VAT : 100) * (l.ieps ? 100 + IEPS : 100));
  return Number((base * factor + 5000n) / 10000n);
}
// What one piece really costs the store: the purchase price per piece with the product's taxes,
// which the sale price also includes. Compared like this, the profit is the one SICAR calls
// utilidad (sale price before taxes over purchase price).
export function pieceCost(
  cost: number,
  pack: number,
  costPerPack: boolean,
  vat: boolean,
  ieps: boolean,
) {
  return (
    (cost / (costPerPack ? pack : 1)) * (vat ? 1 + VAT / 100 : 1) * (ieps ? 1 + IEPS / 100 : 1)
  );
}
// Profit over that cost: bought at $50 without taxes and sold at $60 is 20%.
export function marginOf(costMills: number, priceCents: number) {
  return costMills > 0 ? ((priceCents * 10 - costMills) / costMills) * 100 : null;
}
export function priceFromMargin(costMills: number, percent: number) {
  return Math.round((costMills * (1 + percent / 100)) / 10);
}
export const marginText = (costMills: number, priceCents: number) => {
  const m = marginOf(costMills, priceCents);
  return m === null || !priceCents ? '' : String(Math.round(m * 10) / 10);
};
const percent = (m: number) => `${m.toLocaleString('es-MX', { maximumFractionDigits: 1 })}%`;
const lineCost = (l: Line) => pieceCost(l.cost, l.pack, l.costPerPack, l.vat, l.ieps);
const marginLabel = (l: Line) => {
  const m = marginOf(lineCost(l), l.price);
  return m === null || !l.price ? 'ganancia —' : `ganancia ${percent(m)}`;
};
const taxesLabel = (vat: boolean, ieps: boolean) =>
  [vat && 'IVA', ieps && 'IEPS'].filter(Boolean).join(' e ');
function countText(l: Pick<Line, 'quantity' | 'bulk' | 'pack' | 'inBoxes'>) {
  if (!l.inBoxes) return quantityText(l.quantity, l.bulk);
  const boxes = l.quantity / 1000 / l.pack;
  return `${boxes} ${boxes === 1 ? 'caja' : 'cajas'} (${quantityText(l.quantity, false)})`;
}
function draftCost(d: Draft) {
  return {
    cost: parseAmount(d.cost || '0', 3) ?? 0,
    pack: d.boxed ? packOf(d.pack) : 1,
    costPerPack: d.boxed && d.costPerPack,
  };
}
const draftPieceCost = (d: Draft) => {
  const c = draftCost(d);
  return c.pack ? pieceCost(c.cost, c.pack, c.costPerPack, d.vat, d.ieps) : 0;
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
    [withVat, setWithVat] = useState(false),
    [withIeps, setWithIeps] = useState(false),
    [message, setMessage] = useState(''),
    [scanning, setScanning] = useState(false),
    [confirming, setConfirming] = useState(false),
    [saving, setSaving] = useState(false),
    [result, setResult] = useState<(Capture & { created?: number; changed?: number }) | null>(null);
  const codeBox = useRef<HTMLInputElement>(null),
    countBox = useRef<HTMLInputElement>(null),
    nameBox = useRef<HTMLInputElement>(null);
  const ids = {
    code: useId(),
    name: useId(),
    cost: useId(),
    price: useId(),
    margin: useId(),
    count: useId(),
    bulk: useId(),
    vat: useId(),
    ieps: useId(),
    boxed: useId(),
    pack: useId(),
    perPack: useId(),
    ticketVat: useId(),
    ticketIeps: useId(),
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
  // Known products go straight to the quantity, as with SICAR; new ones start with the description.
  const draftKey = draft ? `${draft.product?.id ?? 'new'}:${draft.clave}` : '';
  useEffect(() => {
    if (!draftKey) return;
    (draftKey.startsWith('new:') ? nameBox : countBox).current?.focus();
  }, [draftKey]);

  const paid = Number(ticket.amount_cents),
    amountOf = (l: Line) => lineTotal({ ...l, vat: withVat && l.vat, ieps: withIeps && l.ieps }),
    capturedMills = lines.reduce((sum, l) => sum + amountOf(l), 0),
    captured = Math.floor((capturedMills + 5) / 10),
    difference = captured - paid,
    matched = Math.abs(difference) <= TOLERANCE_CENTS;

  function open(product: CatalogProduct | null, code: string) {
    // A product already in the capture keeps what was typed for it.
    const same = lines.find((l) =>
      product ? l.product?.id === product.id : l.clave.toLowerCase() === code.toLowerCase(),
    );
    const base = same ?? {
      product,
      clave: product?.clave ?? code.trim(),
      description: product?.description ?? '',
      bulk: product?.bulk ?? false,
      cost: product?.cost ?? 0,
      price: product?.price ?? 0,
      vat: product?.vat ?? false,
      ieps: product?.ieps ?? false,
      pack: product?.pack ?? 1,
      costPerPack: product?.costPerPack ?? false,
      inBoxes: (product?.pack ?? 1) > 1,
    };
    const next: Draft = {
      product: base.product,
      clave: base.clave,
      description: base.description,
      bulk: base.bulk,
      vat: base.vat,
      ieps: base.ieps,
      boxed: base.pack > 1,
      pack: base.pack > 1 ? String(base.pack) : '',
      costPerPack: base.costPerPack,
      inBoxes: base.inBoxes,
      cost: costText(base.cost),
      price: priceText(base.price),
      margin: '',
      count: '',
    };
    next.margin = marginText(draftPieceCost(next), base.price);
    setDraft(next);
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
  // Any change that moves the cost per piece keeps the sale price and recomputes the profit;
  // typing the profit computes the sale price.
  function update(patch: Partial<Draft>) {
    if (!draft) return;
    const next = { ...draft, ...patch };
    if (next.bulk) Object.assign(next, { boxed: false, inBoxes: false });
    if (!next.boxed) Object.assign(next, { inBoxes: false, costPerPack: false });
    const cost = draftPieceCost(next);
    if ('margin' in patch) {
      const pct = Number(next.margin.replace(',', '.').replace('%', ''));
      if (next.margin.trim() && Number.isFinite(pct) && cost > 0)
        next.price = priceText(priceFromMargin(cost, pct));
    } else next.margin = marginText(cost, parseAmount(next.price, 2) ?? 0);
    setDraft(next);
  }
  function accept(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const cost = parseAmount(draft.cost || '0', 3),
      price = parseAmount(draft.price || '0', 2),
      pack = draft.boxed ? packOf(draft.pack) : 1,
      clean = draft.count.trim().replace(',', '.'),
      ok = draft.bulk ? /^\d{1,6}(\.\d{1,3})?$/.test(clean) : /^\d{1,6}$/.test(clean),
      quantity = ok ? Math.round(Number(clean) * 1000) * (draft.inBoxes ? pack : 1) : 0;
    const problem = !draft.description.trim()
      ? 'Escribe la descripción del producto.'
      : draft.boxed && (pack < 2 || pack > 10000)
        ? 'Escribe cuántas piezas trae la caja (2 o más).'
        : cost === null
          ? 'El precio de compra no es válido (hasta tres decimales).'
          : price === null
            ? 'El precio de venta no es válido.'
            : !draft.product && !price
              ? 'Escribe el precio de venta, o la ganancia que quieres sacarle.'
              : !quantity
                ? draft.inBoxes
                  ? 'Escribe cuántas cajas llegaron.'
                  : draft.bulk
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
    // Scanning a product again adds to its line; it stays in boxes only if both were boxes.
    const total = (same?.quantity ?? 0) + quantity;
    const line: Line = {
      key,
      product: draft.product,
      clave: draft.clave,
      description: draft.description.trim(),
      bulk: draft.bulk,
      quantity: total,
      cost: cost!,
      price: price!,
      vat: draft.vat,
      ieps: draft.ieps,
      pack,
      costPerPack: draft.boxed && draft.costPerPack,
      inBoxes: draft.inBoxes && (!same || same.inBoxes) && total % (pack * 1000) === 0,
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
        with_vat: withVat,
        with_ieps: withIeps,
        items: lines.map((l) => ({
          ...(l.product
            ? { product_id: l.product.id }
            : { clave: l.clave, description: l.description, bulk: l.bulk }),
          quantity_milli: l.quantity,
          cost_mills: l.cost,
          price_cents: l.price,
          vat: l.vat,
          ieps: l.ieps,
          pack_pieces: l.pack,
          cost_per_pack: l.costPerPack,
          in_boxes: l.inBoxes,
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
  const changedProducts = lines.filter(
    (l) =>
      l.product &&
      (l.cost !== l.product.cost ||
        l.price !== l.product.price ||
        l.vat !== l.product.vat ||
        l.ieps !== l.product.ieps ||
        l.pack !== l.product.pack ||
        l.costPerPack !== l.product.costPerPack),
  ).length;
  const newProducts = lines.filter((l) => !l.product).length;

  const draftView = (d: Draft) => {
    const c = draftCost(d),
      price = parseAmount(d.price || '0', 2) ?? 0,
      unitCost = draftPieceCost(d),
      m = marginOf(unitCost, price),
      unit = d.bulk ? 'kilo' : 'pieza';
    return (
      <form
        className="capture-pending"
        onSubmit={accept}
        aria-label={d.product ? d.description : 'Producto nuevo'}
      >
        {d.product ? (
          <h3>{d.product.description}</h3>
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
            <dd>{d.product?.alt ? `${d.clave} · ${d.product.alt}` : d.clave}</dd>
          </div>
          {d.product && (
            <div>
              <dt>Precio de venta actual</dt>
              <dd>{pesosOf(d.product.price)}</dd>
            </div>
          )}
        </dl>
        {!!d.product?.wholesale.length && (
          <p className="inv-hint">
            Mayoreo: {wholesaleText(d.product)}. No cambia al capturar; se ajusta en Productos.
          </p>
        )}
        {!d.product && (
          <>
            <label htmlFor={ids.name}>Descripción</label>
            <input
              id={ids.name}
              ref={nameBox}
              className="capture-name"
              autoComplete="off"
              maxLength={200}
              value={d.description}
              onChange={(e) => update({ description: e.target.value })}
            />
            <label className="capture-check" htmlFor={ids.bulk}>
              <input
                id={ids.bulk}
                type="checkbox"
                checked={d.bulk}
                onChange={(e) => update({ bulk: e.target.checked })}
              />
              Se vende a granel (por kilo)
            </label>
          </>
        )}
        <div className="capture-checks">
          <label className="capture-check" htmlFor={ids.vat}>
            <input
              id={ids.vat}
              type="checkbox"
              checked={d.vat}
              onChange={(e) => update({ vat: e.target.checked })}
            />
            Lleva IVA
          </label>
          <label className="capture-check" htmlFor={ids.ieps}>
            <input
              id={ids.ieps}
              type="checkbox"
              checked={d.ieps}
              onChange={(e) => update({ ieps: e.target.checked })}
            />
            Lleva IEPS
          </label>
          {!d.bulk && (
            <label className="capture-check" htmlFor={ids.boxed}>
              <input
                id={ids.boxed}
                type="checkbox"
                checked={d.boxed}
                onChange={(e) =>
                  update({
                    boxed: e.target.checked,
                    inBoxes: e.target.checked,
                    costPerPack: e.target.checked,
                  })
                }
              />
              Viene en caja
            </label>
          )}
        </div>
        {d.boxed && (
          <div className="capture-box">
            <label htmlFor={ids.pack}>
              Piezas por caja
              <input
                id={ids.pack}
                inputMode="numeric"
                autoComplete="off"
                placeholder="24"
                value={d.pack}
                onChange={(e) => update({ pack: e.target.value })}
              />
            </label>
            <label htmlFor={ids.perPack}>
              El precio de compra es
              <select
                id={ids.perPack}
                value={d.costPerPack ? 'box' : 'piece'}
                onChange={(e) => update({ costPerPack: e.target.value === 'box' })}
              >
                <option value="box">Por caja</option>
                <option value="piece">Por pieza</option>
              </select>
            </label>
          </div>
        )}
        <div className="capture-prices">
          <label htmlFor={ids.cost}>
            {d.boxed && d.costPerPack ? 'Precio de compra por caja' : 'Precio de compra'}
            <input
              id={ids.cost}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={d.cost}
              onChange={(e) => update({ cost: e.target.value })}
            />
          </label>
          <label htmlFor={ids.margin}>
            Ganancia %
            <input
              id={ids.margin}
              inputMode="decimal"
              autoComplete="off"
              placeholder="%"
              value={d.margin}
              onChange={(e) => update({ margin: e.target.value })}
            />
          </label>
          <label htmlFor={ids.price}>
            {d.boxed ? 'Precio de venta por pieza' : 'Precio de venta'}
            <input
              id={ids.price}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={d.price}
              onChange={(e) => update({ price: e.target.value })}
            />
          </label>
        </div>
        <p className="inv-hint capture-margin" aria-live="polite">
          {m === null || !price
            ? 'Escribe el precio de compra y el de venta, o la ganancia que quieres sacarle.'
            : [
                c.costPerPack ? `Cuesta ${costLabel(Math.round(c.cost / c.pack))} por pieza` : '',
                d.vat || d.ieps
                  ? `${costLabel(Math.round(unitCost))} por ${unit} con ${taxesLabel(d.vat, d.ieps)}`
                  : '',
                `Ganancia de ${pesosOf(Math.round(price - unitCost / 10))} por ${unit} (${percent(m)} sobre el precio de compra)`,
              ]
                .filter(Boolean)
                .join(' · ') + '.'}
        </p>
        {d.boxed && (
          <div className="capture-unit" role="group" aria-label="Capturar en">
            <button
              type="button"
              className={d.inBoxes ? 'primary' : 'secondary'}
              aria-pressed={d.inBoxes}
              onClick={() => update({ inBoxes: true })}
            >
              Cajas
            </button>
            <button
              type="button"
              className={d.inBoxes ? 'secondary' : 'primary'}
              aria-pressed={!d.inBoxes}
              onClick={() => update({ inBoxes: false })}
            >
              Piezas sueltas
            </button>
          </div>
        )}
        <label htmlFor={ids.count}>
          {d.inBoxes
            ? '¿Cuántas cajas llegaron?'
            : d.bulk
              ? '¿Cuántos kilos llegaron?'
              : '¿Cuántas piezas llegaron?'}
        </label>
        <input
          id={ids.count}
          ref={countBox}
          className="capture-pieces"
          inputMode={d.bulk ? 'decimal' : 'numeric'}
          autoComplete="off"
          value={d.count}
          onChange={(e) => update({ count: e.target.value })}
        />
        {d.inBoxes && packOf(d.count) > 0 && c.pack > 1 && (
          <p className="inv-hint capture-margin">
            Entran {(packOf(d.count) * c.pack).toLocaleString('es-MX')} piezas al inventario.
          </p>
        )}
        <div className="capture-pending-actions">
          <button type="button" className="secondary" onClick={() => setDraft(null)}>
            Cancelar
          </button>
          <button type="submit" className="primary">
            {d.product ? 'Aceptar' : 'Guardar producto'}
          </button>
        </div>
      </form>
    );
  };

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
                `${result.changed} ${result.changed === 1 ? 'producto actualizado' : 'productos actualizados'}`,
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
          draftView(draft)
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
                        {p.clave} · compra {p.cost ? costLabel(p.cost) : '—'}
                        {p.costPerPack ? ` caja de ${p.pack}` : ''} · venta {pesosOf(p.price)}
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
            {lines.map((l) => {
              const taxed = taxesLabel(withVat && l.vat, withIeps && l.ieps);
              return (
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
                      {countText(l)} × {costLabel(l.cost)}
                      {l.costPerPack ? ' la caja' : ''}
                      {taxed ? ` + ${taxed}` : ''} · venta {pesosOf(l.price)} · {marginLabel(l)}
                    </small>
                  </button>
                  <span>{pesosOf(Math.floor((amountOf(l) + 5) / 10))}</span>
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
              );
            })}
          </ul>
        )}
      </div>
      <div className="m-screen-foot capture-foot">
        <div className="capture-taxes" role="group" aria-label="Impuestos del ticket">
          <span>Los precios del ticket traen:</span>
          <label className="capture-check" htmlFor={ids.ticketVat}>
            <input
              id={ids.ticketVat}
              type="checkbox"
              checked={withVat}
              onChange={(e) => {
                setWithVat(e.target.checked);
                setConfirming(false);
              }}
            />
            Con IVA ({VAT}%)
          </label>
          <label className="capture-check" htmlFor={ids.ticketIeps}>
            <input
              id={ids.ticketIeps}
              type="checkbox"
              checked={withIeps}
              onChange={(e) => {
                setWithIeps(e.target.checked);
                setConfirming(false);
              }}
            />
            Con IEPS ({IEPS}%)
          </label>
        </div>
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
        {(newProducts > 0 || changedProducts > 0) && (
          <p className="inv-hint">
            Al guardar:{' '}
            {[
              newProducts &&
                `${newProducts} ${newProducts === 1 ? 'producto nuevo' : 'productos nuevos'}`,
              changedProducts &&
                `${changedProducts} ${changedProducts === 1 ? 'producto cambiado' : 'productos cambiados'}`,
            ]
              .filter(Boolean)
              .join(' y ')}{' '}
            en el catálogo.
          </p>
        )}
        {confirming && (
          <p className="m-toast error" role="alert">
            No cuadra por {pesosOf(Math.abs(difference))}: faltan piezas, cambió un precio o el
            ticket trae impuestos. Revisa la captura o guárdala así; quedará marcada como «no
            cuadra».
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
  const taxes = capture && taxesLabel(capture.with_vat, capture.with_ieps);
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
                {taxes ? ` · ticket con ${taxes}` : ''}
              </p>
              <ul className="capture-lines" aria-label="Productos del ticket">
                {capture.items.map((i: any) => {
                  const line = {
                    quantity: Number(i.quantity_milli),
                    cost: Number(i.cost_mills),
                    pack: Number(i.pack_pieces ?? 1),
                    costPerPack: !!i.cost_per_pack,
                    vat: !!(capture.with_vat && i.vat),
                    ieps: !!(capture.with_ieps && i.ieps),
                  };
                  const mills = i.total_mills == null ? lineTotal(line) : Number(i.total_mills);
                  return (
                    <li key={i.line}>
                      <div>
                        <strong>{i.description}</strong>
                        <small>
                          {i.clave} ·{' '}
                          {countText({
                            quantity: line.quantity,
                            bulk: line.quantity % 1000 !== 0,
                            pack: line.pack,
                            inBoxes: !!i.in_boxes,
                          })}{' '}
                          × {costLabel(line.cost)}
                          {line.costPerPack ? ' la caja' : ''}
                          {taxesLabel(line.vat, line.ieps)
                            ? ` + ${taxesLabel(line.vat, line.ieps)}`
                            : ''}
                        </small>
                      </div>
                      <span>{pesosOf(Math.floor((mills + 5) / 10))}</span>
                    </li>
                  );
                })}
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
