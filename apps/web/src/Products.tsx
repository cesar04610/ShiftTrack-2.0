import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Camera, Pencil, Plus, Trash2 } from 'lucide-react';
import { ApiError, request } from './api';
import { pesos, useCatalog } from './Sales';
import { useBackButton } from './MobileSales';
import type { ScanResult } from './BarcodeScanner';
import {
  costText,
  marginText,
  packOf,
  parseAmount,
  pieceCost,
  priceFromMargin,
  priceText,
} from './SupplierTickets';

const BarcodeScanner = lazy(() => import('./BarcodeScanner'));

type Values = {
  clave: string;
  clave_alterna: string;
  description: string;
  price_cents: number;
  cost_mills: number;
  bulk: boolean;
  vat: boolean;
  ieps: boolean;
  pack_pieces: number;
  cost_per_pack: boolean;
};
type Saved = Values & { id: string; version: string };
type Draft = {
  clave: string;
  alt: string;
  description: string;
  bulk: boolean;
  vat: boolean;
  ieps: boolean;
  boxed: boolean;
  pack: string;
  costPerPack: boolean;
  cost: string;
  price: string;
  margin: string;
};
type Editor =
  | { mode: 'new'; draft: Draft; operation: string }
  | { mode: 'edit' | 'delete'; saved: Saved; draft: Draft };
const costOf = (d: Draft) => {
  const pack = d.boxed ? packOf(d.pack) : 1;
  return pack
    ? pieceCost(parseAmount(d.cost || '0', 3) ?? 0, pack, d.boxed && d.costPerPack, d.vat, d.ieps)
    : 0;
};
const draftOf = (p?: Values, clave = ''): Draft => {
  const draft: Draft = {
    clave: p?.clave ?? clave,
    alt: p?.clave_alterna ?? '',
    description: p?.description ?? '',
    bulk: p?.bulk ?? false,
    vat: p?.vat ?? false,
    ieps: p?.ieps ?? false,
    boxed: (p?.pack_pieces ?? 1) > 1,
    pack: (p?.pack_pieces ?? 1) > 1 ? String(p!.pack_pieces) : '',
    costPerPack: p?.cost_per_pack ?? false,
    cost: costText(p?.cost_mills ?? 0),
    price: priceText(p?.price_cents ?? 0),
    margin: '',
  };
  return { ...draft, margin: marginText(costOf(draft), p?.price_cents ?? 0) };
};
const ROWS = 50;

// The products of the branch, to add, change or withdraw them. The list is the catalog kept on the
// device; saving needs Internet and every register downloads the change by itself.
export default function ProductList({
  branchId,
  online,
  catalogVersion,
  onChanged,
}: {
  branchId: string;
  online: boolean;
  catalogVersion?: number;
  onChanged: () => Promise<void>;
}) {
  const { products, index } = useCatalog(branchId, catalogVersion);
  const [query, setQuery] = useState(''),
    [editor, setEditor] = useState<Editor | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null),
    [scanning, setScanning] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    title = useId(),
    searchId = useId();
  const found = useMemo(
    () => (query.trim() ? index.search(query, ROWS) : (products || []).slice(0, ROWS)),
    [index, products, query],
  );
  useBackButton(scanning, () => setScanning(false));
  useEffect(() => {
    if (editor && !dialog.current?.open) dialog.current?.showModal();
    else if (!editor) dialog.current?.close();
  }, [editor]);

  function create(clave = '') {
    setError('');
    setNotice(null);
    setEditor({ mode: 'new', draft: draftOf(undefined, clave), operation: crypto.randomUUID() });
  }
  // The form always starts from what the server has now, not from the copy on this device.
  async function open(id: string, mode: 'edit' | 'delete') {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice(null);
    try {
      const saved = await request(`/products/${id}?branch_id=${branchId}`);
      setEditor({ mode, saved, draft: draftOf(saved) });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  function openCode(code: string) {
    if (!online) return setNotice({ ok: false, text: 'Conéctate a Internet para modificarlo.' });
    const hit = index.find(code);
    if (hit) void open(hit.id, 'edit');
    else create(code);
  }
  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const typed = query.trim();
    if (!typed) return;
    const hit = index.find(typed);
    // A barcode scanner types the code and Enter. An unknown code starts a new product.
    if (hit || (!found.length && /^[0-9A-Za-z-]{3,60}$/.test(typed) && /\d/.test(typed)))
      openCode(typed);
  }
  function scan(code: string): ScanResult {
    setScanning(false);
    openCode(code);
    return { ok: true, text: code };
  }
  function close() {
    if (!busy) setEditor(null);
  }
  function update(patch: Partial<Draft>) {
    if (!editor) return;
    setError('');
    const next = { ...editor.draft, ...patch };
    if (next.bulk) next.boxed = false;
    if (!next.boxed) next.costPerPack = false;
    const cost = costOf(next);
    // Typing the profit computes the sale price; any other change recomputes the profit.
    if ('margin' in patch) {
      const pct = Number(next.margin.replace(',', '.').replace('%', ''));
      if (next.margin.trim() && Number.isFinite(pct) && cost > 0)
        next.price = priceText(priceFromMargin(cost, pct));
    } else next.margin = marginText(cost, parseAmount(next.price, 2) ?? 0);
    setEditor({ ...editor, draft: next });
  }
  async function finish(text: string) {
    setEditor(null);
    setQuery('');
    setNotice({ ok: true, text });
    await onChanged().catch(() => {});
  }
  async function send(path: string, body: object, done: (r: any) => string) {
    setBusy(true);
    setError('');
    try {
      const result = await request(path, { branch_id: branchId, ...body });
      await finish(done(result));
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'NETWORK'
          ? 'No se pudo confirmar: no hay conexión. Intenta de nuevo cuando vuelva el Internet.'
          : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!editor || busy) return;
    const d = editor.draft,
      cost = parseAmount(d.cost || '0', 3),
      price = parseAmount(d.price || '0', 2),
      pack = d.boxed ? packOf(d.pack) : 1,
      unpriced = editor.mode !== 'new' && editor.saved.price_cents === 0;
    const problem = !d.clave.trim()
      ? 'Escribe la clave o el código de barras.'
      : !d.description.trim()
        ? 'Escribe la descripción.'
        : d.boxed && (pack < 2 || pack > 10000)
          ? 'Escribe cuántas piezas trae la caja (2 o más).'
          : cost === null || cost > 1_000_000_000
            ? 'El precio de compra no es válido.'
            : price === null || price > 100_000_000
              ? 'El precio de venta no es válido.'
              : !price && !unpriced
                ? 'Escribe el precio de venta.'
                : '';
    if (problem) return setError(problem);
    const product: Values = {
      clave: d.clave.trim(),
      clave_alterna: d.alt.trim(),
      description: d.description.trim(),
      price_cents: price!,
      cost_mills: cost!,
      bulk: d.bulk,
      vat: d.vat,
      ieps: d.ieps,
      pack_pieces: pack,
      cost_per_pack: d.boxed && d.costPerPack,
    };
    if (editor.mode === 'new')
      void send(
        '/products',
        { operation_id: editor.operation, product },
        (r) => `«${r.description}» se dio de alta.`,
      );
    else
      void send(
        `/products/${editor.saved.id}`,
        { version: editor.saved.version, product },
        (r) => `«${r.description}» quedó guardado.`,
      );
  }
  // Scanning a code into its box must not save the form.
  const keepOpen = (e: KeyboardEvent) => e.key === 'Enter' && e.preventDefault();
  const d = editor?.draft;
  const check = (label: string, value: boolean, change: (v: boolean) => void) => (
    <label>
      <input type="checkbox" checked={value} onChange={(e) => change(e.target.checked)} />
      {label}
    </label>
  );
  const offline = online ? undefined : 'Conéctate a Internet para cambiar productos.';
  return (
    <section className="card">
      <div className="card-title">
        <h2>Productos</h2>
        <p>Da de alta, modifica o elimina los productos que se venden en esta sucursal.</p>
      </div>
      <form className="product-tools" onSubmit={submitSearch}>
        <div className="field">
          <label htmlFor={searchId}>Buscar producto</label>
          <input
            id={searchId}
            type="search"
            value={query}
            autoComplete="off"
            placeholder="Escanea, o escribe la descripción o clave"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="secondary"
          aria-label="Escanear con la cámara"
          disabled={!online}
          onClick={() => setScanning(true)}
        >
          <Camera size={18} />
        </button>
        <button
          type="button"
          className="primary"
          disabled={!online}
          title={offline}
          onClick={() => create()}
        >
          <Plus size={18} /> Nuevo producto
        </button>
      </form>
      {!online && <div className="notice">{offline}</div>}
      {notice && (
        <div
          className={notice.ok ? 'import-success' : 'error'}
          role={notice.ok ? 'status' : 'alert'}
        >
          {notice.text}
        </div>
      )}
      {found.length > 0 && (
        <div className="table-wrap product-list">
          <table>
            <thead>
              <tr>
                <th>Clave</th>
                <th>Clave alterna</th>
                <th>Descripción</th>
                <th>Precio al público</th>
                <th>Granel</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {found.map((p) => (
                <tr key={p.id}>
                  <td>{p.clave}</td>
                  <td>{p.alt || '—'}</td>
                  <td>{p.description}</td>
                  <td>{p.price > 0 ? pesos(p.price) : 'Sin precio'}</td>
                  <td>{p.bulk ? 'Sí' : 'No'}</td>
                  <td>
                    <div className="product-actions">
                      <button
                        type="button"
                        className="secondary"
                        aria-label={`Modificar ${p.description}`}
                        disabled={!online || busy}
                        onClick={() => void open(p.id, 'edit')}
                      >
                        <Pencil size={16} /> Modificar
                      </button>
                      <button
                        type="button"
                        className="secondary product-delete"
                        aria-label={`Eliminar ${p.description}`}
                        disabled={!online || busy}
                        onClick={() => void open(p.id, 'delete')}
                      >
                        <Trash2 size={16} /> Eliminar
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {products && !found.length && (
        <p className="pos-empty">
          {query.trim() ? 'Ningún producto coincide.' : 'Todavía no hay productos.'}
        </p>
      )}
      {found.length === ROWS && (
        <p className="muted">Se muestran {ROWS} productos. Escribe para encontrar otro.</p>
      )}
      <dialog
        ref={dialog}
        className="supplier-import-dialog product-dialog"
        aria-labelledby={title}
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        {editor?.mode === 'delete' && (
          <>
            <h2 id={title}>Eliminar producto</h2>
            <p>
              <strong>{editor.saved.description}</strong> ({editor.saved.clave}) dejará de aparecer
              en Ventas, Inventario y la captura de tickets. Sus ventas y conteos anteriores se
              conservan.
            </p>
            <p>Para volver a venderlo, dalo de alta con la misma clave.</p>
          </>
        )}
        {editor && editor.mode !== 'delete' && d && (
          <form id={`${title}-form`} className="product-form" onSubmit={save} noValidate>
            <h2 id={title}>{editor.mode === 'new' ? 'Nuevo producto' : 'Modificar producto'}</h2>
            <label>
              Clave o código de barras
              <input
                value={d.clave}
                maxLength={60}
                autoComplete="off"
                autoFocus={!d.clave}
                onKeyDown={keepOpen}
                onChange={(e) => update({ clave: e.target.value })}
              />
            </label>
            <label>
              Clave alterna (opcional)
              <input
                value={d.alt}
                maxLength={60}
                autoComplete="off"
                onKeyDown={keepOpen}
                onChange={(e) => update({ alt: e.target.value })}
              />
            </label>
            <label className="full">
              Descripción
              <input
                value={d.description}
                maxLength={200}
                autoComplete="off"
                autoFocus={!!d.clave}
                onChange={(e) => update({ description: e.target.value })}
              />
            </label>
            <div className="product-checks full">
              {check('Se vende a granel (por kilo)', d.bulk, (bulk) => update({ bulk }))}
              {check('Lleva IVA', d.vat, (vat) => update({ vat }))}
              {check('Lleva IEPS', d.ieps, (ieps) => update({ ieps }))}
              {!d.bulk &&
                check('El proveedor lo vende en caja', d.boxed, (boxed) =>
                  update({ boxed, costPerPack: boxed }),
                )}
            </div>
            {d.boxed && (
              <>
                <label>
                  Piezas por caja
                  <input
                    value={d.pack}
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => update({ pack: e.target.value })}
                  />
                </label>
                <label>
                  El precio de compra es
                  <select
                    value={d.costPerPack ? 'box' : 'piece'}
                    onChange={(e) => update({ costPerPack: e.target.value === 'box' })}
                  >
                    <option value="box">Por caja</option>
                    <option value="piece">Por pieza</option>
                  </select>
                </label>
              </>
            )}
            <div className="product-prices full">
              <label>
                Precio de compra (sin impuestos)
                <input
                  value={d.cost}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  onChange={(e) => update({ cost: e.target.value })}
                />
              </label>
              <label>
                Ganancia %
                <input
                  value={d.margin}
                  inputMode="decimal"
                  autoComplete="off"
                  onChange={(e) => update({ margin: e.target.value })}
                />
              </label>
              <label>
                {d.bulk ? 'Precio de venta por kilo' : 'Precio de venta'}
                <input
                  value={d.price}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  onChange={(e) => update({ price: e.target.value })}
                />
              </label>
            </div>
            <p className="muted full">
              El precio de venta es lo que paga el cliente, con impuestos incluidos.
            </p>
          </form>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="product-buttons">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            Cancelar
          </button>
          {editor?.mode === 'delete' ? (
            <button
              type="button"
              className="primary danger"
              disabled={busy}
              onClick={() =>
                void send(
                  `/products/${editor.saved.id}/delete`,
                  { version: editor.saved.version },
                  () => `«${editor.saved.description}» se eliminó.`,
                )
              }
            >
              {busy ? 'Eliminando…' : 'Sí, eliminar'}
            </button>
          ) : (
            <button type="submit" form={`${title}-form`} className="primary" disabled={busy}>
              {busy ? 'Guardando…' : 'Guardar producto'}
            </button>
          )}
        </div>
      </dialog>
      {scanning &&
        createPortal(
          <div className="m-pos-layers">
            <Suspense fallback={<div className="m-scanner" />}>
              <BarcodeScanner
                onCode={scan}
                onClose={() => setScanning(false)}
                footer={<span>Apunta al código del producto. Si no existe, lo das de alta.</span>}
              />
            </Suspense>
          </div>,
          document.body,
        )}
    </section>
  );
}
