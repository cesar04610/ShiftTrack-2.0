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
import { ApiError, request, uploadProductPhoto } from './api';
import ProductPhoto, { useProductPhotos } from './ProductPhoto';
import { pesos, useCatalog, wholesaleText } from './Sales';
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
  wholesale: [number, number][];
  category: string;
  department: string;
};
type Saved = Values & { id: string; version: string };
// Price 1 is the normal one; 2 to 4 are charged from `units` on, as in SICAR.
type Price = { price: string; margin: string; units: string };
type Draft = {
  clave: string;
  alt: string;
  description: string;
  category: string;
  department: string;
  bulk: boolean;
  vat: boolean;
  ieps: boolean;
  boxed: boolean;
  pack: string;
  costPerPack: boolean;
  // The purchase price as typed, with taxes when `net`; `base` is what is saved, without them.
  cost: string;
  net: boolean;
  base: number | null;
  prices: Price[];
};
type Editor =
  | { mode: 'new'; draft: Draft; operation: string }
  | { mode: 'edit' | 'delete'; saved: Saved; draft: Draft };
const taxes = (d: Pick<Draft, 'vat' | 'ieps'>) => pieceCost(1, 1, false, d.vat, d.ieps);
// What one piece (or kilo) costs with taxes, the base of the profit.
const costOf = (d: Draft) => {
  const pack = d.boxed ? packOf(d.pack) : 1;
  return pack ? pieceCost(d.base ?? 0, pack, d.boxed && d.costPerPack, d.vat, d.ieps) : 0;
};
const baseOf = (d: Draft) => {
  const typed = parseAmount(d.cost || '0', 3);
  return typed === null ? null : Math.round(d.net ? typed / taxes(d) : typed);
};
const withMargins = (d: Draft): Draft => ({
  ...d,
  prices: d.prices.map((p) => ({
    ...p,
    margin: marginText(costOf(d), parseAmount(p.price, 2) ?? 0),
  })),
});
const draftOf = (p?: Values, clave = ''): Draft => {
  const base = p?.cost_mills ?? 0,
    kind = { vat: p?.vat ?? false, ieps: p?.ieps ?? false },
    tiers = p?.wholesale ?? [];
  return withMargins({
    clave: p?.clave ?? clave,
    alt: p?.clave_alterna ?? '',
    description: p?.description ?? '',
    category: p?.category ?? '',
    department: p?.department ?? '',
    bulk: p?.bulk ?? false,
    ...kind,
    boxed: (p?.pack_pieces ?? 1) > 1,
    pack: (p?.pack_pieces ?? 1) > 1 ? String(p!.pack_pieces) : '',
    costPerPack: p?.cost_per_pack ?? false,
    cost: costText(Math.round(base * taxes(kind))),
    net: true,
    base,
    prices: [
      { price: priceText(p?.price_cents ?? 0), margin: '', units: '' },
      ...[0, 1, 2].map((i) => ({
        price: tiers[i] ? priceText(tiers[i][1]) : '',
        margin: '',
        units: tiers[i] ? String(tiers[i][0] / 1000) : '',
      })),
    ],
  });
};
// The wholesale prices of the form, or what is missing in them.
function wholesaleOf(d: Draft, normal: number): [number, number][] | string {
  const tiers: [number, number][] = [];
  for (const [i, p] of d.prices.entries()) {
    if (!i) continue;
    const name = `Precio ${i + 1}`,
      price = parseAmount(p.price || '0', 2),
      units = parseAmount(p.units.replace(',', '.') || '0', 3);
    if (price === null) return `${name}: el precio no es válido.`;
    if (units === null || units > 9_999_000) return `${name}: las unidades no son válidas.`;
    if (!price && !units) continue;
    if (!price) return `${name}: escribe el precio de venta.`;
    if (!units) return `${name}: escribe desde cuántas unidades se cobra.`;
    if (!d.bulk && (units % 1000 || units < 2000))
      return `${name}: las unidades por mayoreo van en piezas enteras, desde 2.`;
    if (price > normal) return `${name}: no puede ser mayor que el precio 1.`;
    if (tiers.length && units <= tiers.at(-1)![0])
      return `${name}: debe pedir más unidades que el precio anterior.`;
    tiers.push([units, price]);
  }
  return tiers;
}
const ROWS = 50;
// A filter is '' for all, 'none' for the products without a name, or '=' and the name.
const fits = (name: string, filter: string) =>
  !filter || (filter === 'none' ? !name : `=${name}` === filter);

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
  const { photos, setPhoto } = useProductPhotos(branchId, online);
  const [query, setQuery] = useState(''),
    [category, setCategory] = useState(''),
    [department, setDepartment] = useState(''),
    [editor, setEditor] = useState<Editor | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null),
    [scanning, setScanning] = useState(false),
    [withPhoto, setWithPhoto] = useState(''),
    // The photo of the open form, saved together with it: a new one, or the current one removed.
    [newPhoto, setNewPhoto] = useState<Blob | null>(null),
    [noPhoto, setNoPhoto] = useState(false),
    [preparing, setPreparing] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    title = useId(),
    searchId = useId();
  const [categories, departments] = useMemo(
    () =>
      (['category', 'department'] as const).map((key) =>
        [...new Set((products || []).map((p) => p[key]).filter(Boolean))].sort((x, y) =>
          x.localeCompare(y, 'es'),
        ),
      ),
    [products],
  );
  const found = useMemo(() => {
    if (!category && !department && !withPhoto)
      return query.trim() ? index.search(query, ROWS) : (products || []).slice(0, ROWS);
    const list = query.trim() ? index.search(query, products?.length) : products || [];
    return list
      .filter(
        (p) =>
          fits(p.category, category) &&
          fits(p.department, department) &&
          (!withPhoto || (withPhoto === 'yes') === !!photos[p.id]),
      )
      .slice(0, ROWS);
  }, [index, products, query, category, department, withPhoto, photos]);
  // In SICAR the category decides the department: choosing one that is in use brings its own.
  function chooseCategory(value: string) {
    const name = value.trim().toLowerCase(),
      known = (products || []).find((p) => p.department && p.category.toLowerCase() === name);
    update(known && name ? { category: value, department: known.department } : { category: value });
  }
  useBackButton(scanning, () => setScanning(false));
  useEffect(() => {
    if (editor && !dialog.current?.open) dialog.current?.showModal();
    else if (!editor) {
      dialog.current?.close();
      setNewPhoto(null);
      setNoPhoto(false);
      setPreparing(false);
    }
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
    // The number typed stays; what changes is how much of it are taxes.
    if ('cost' in patch || 'net' in patch || 'vat' in patch || 'ieps' in patch)
      next.base = baseOf(next);
    setEditor({ ...editor, draft: withMargins(next) });
  }
  // Typing the profit computes the sale price, and typing the price computes the profit.
  function updatePrice(at: number, patch: Partial<Price>) {
    if (!editor) return;
    setError('');
    const d = editor.draft,
      cost = costOf(d),
      next = { ...d.prices[at], ...patch };
    if ('margin' in patch) {
      const pct = Number(next.margin.replace(',', '.').replace('%', ''));
      if (next.margin.trim() && Number.isFinite(pct) && cost > 0)
        next.price = priceText(priceFromMargin(cost, pct));
    } else if ('price' in patch) next.margin = marginText(cost, parseAmount(next.price, 2) ?? 0);
    setEditor({
      ...editor,
      draft: { ...d, prices: d.prices.map((p, i) => (i === at ? next : p)) },
    });
  }
  async function generateCode() {
    setBusy(true);
    try {
      const { clave } = await request(`/products/next-code?branch_id=${branchId}`);
      update({ clave });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // The product is already saved: a photo that fails is told, and the product stays.
  async function savePhoto(id: string) {
    try {
      if (newPhoto) setPhoto(id, (await uploadProductPhoto(branchId, id, newPhoto)).photo);
      else if (noPhoto) {
        await request(`/products/${id}/photo/delete`, { branch_id: branchId });
        setPhoto(id, null);
      }
      return '';
    } catch (e) {
      return ` Pero la foto no se guardó: ${(e as Error).message} Ábrelo con Modificar para intentar de nuevo.`;
    }
  }
  async function finish(text: string, problem = '') {
    setEditor(null);
    setQuery('');
    setNotice({ ok: !problem, text: text + problem });
    await onChanged().catch(() => {});
  }
  async function send(path: string, body: object, done: (r: any) => string) {
    setBusy(true);
    setError('');
    try {
      const result = await request(path, { branch_id: branchId, ...body });
      await finish(done(result), editor?.mode === 'delete' ? '' : await savePhoto(result.id));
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
    if (!editor || busy || preparing) return;
    const d = editor.draft,
      cost = d.base,
      price = parseAmount(d.prices[0].price || '0', 2),
      pack = d.boxed ? packOf(d.pack) : 1,
      unpriced = editor.mode !== 'new' && editor.saved.price_cents === 0;
    const problem = !d.clave.trim()
      ? 'Escribe la clave o el código de barras.'
      : !d.description.trim()
        ? 'Escribe la descripción.'
        : d.boxed && (pack < 2 || pack > 10000)
          ? 'Escribe en Factor cuántas piezas trae la caja (2 o más).'
          : cost === null || cost > 1_000_000_000
            ? 'El precio de compra no es válido.'
            : price === null || price > 100_000_000
              ? 'El precio de venta no es válido.'
              : !price && !unpriced
                ? 'Escribe el precio 1.'
                : '';
    if (problem) return setError(problem);
    const wholesale = wholesaleOf(d, price!);
    if (typeof wholesale === 'string') return setError(wholesale);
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
      wholesale,
      category: d.category.trim(),
      department: d.department.trim(),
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
  const filter = (
    label: string,
    all: string,
    none: string,
    names: string[],
    value: string,
    change: (value: string) => void,
  ) => (
    <div className="field product-filter">
      <label htmlFor={`${searchId}-${label}`}>{label}</label>
      <select id={`${searchId}-${label}`} value={value} onChange={(e) => change(e.target.value)}>
        <option value="">{all}</option>
        <option value="none">{none}</option>
        {names.map((name) => (
          <option key={name} value={`=${name}`}>
            {name}
          </option>
        ))}
      </select>
    </div>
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
        {filter('Categoría', 'Todas', 'Sin categoría', categories, category, setCategory)}
        {filter(
          'Departamento',
          'Todos',
          'Sin departamento',
          departments,
          department,
          setDepartment,
        )}
        <div className="field product-filter">
          <label htmlFor={`${searchId}-photo`}>Foto</label>
          <select
            id={`${searchId}-photo`}
            value={withPhoto}
            onChange={(e) => setWithPhoto(e.target.value)}
          >
            <option value="">Todas</option>
            <option value="no">Sin foto</option>
            <option value="yes">Con foto</option>
          </select>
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
                <th>Foto</th>
                <th>Clave</th>
                <th>Clave alterna</th>
                <th>Descripción</th>
                <th>Precio al público</th>
                <th>Categoría y departamento</th>
                <th>Mayoreo</th>
                <th>Granel</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {found.map((p) => (
                <tr key={p.id}>
                  <td>
                    {photos[p.id] ? (
                      <img
                        className="product-thumb"
                        src={`${photos[p.id]}/small`}
                        alt=""
                        loading="lazy"
                      />
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{p.clave}</td>
                  <td>{p.alt || '—'}</td>
                  <td>{p.description}</td>
                  <td>{p.price > 0 ? pesos(p.price) : 'Sin precio'}</td>
                  <td>
                    {p.category || '—'}
                    {p.department && <small className="product-department">{p.department}</small>}
                  </td>
                  <td>{wholesaleText(p) || '—'}</td>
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
            <ProductPhoto
              saved={editor.mode === 'edit' && !noPhoto ? (photos[editor.saved.id] ?? null) : null}
              value={newPhoto}
              disabled={busy}
              onChange={setNewPhoto}
              onRemove={() => setNoPhoto(true)}
              onBusy={setPreparing}
            />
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
            <label>
              Categoría (opcional)
              <input
                value={d.category}
                maxLength={60}
                autoComplete="off"
                placeholder="Elige una o escribe una nueva"
                list={`${title}-categories`}
                onChange={(e) => chooseCategory(e.target.value)}
              />
              <datalist id={`${title}-categories`}>
                {categories.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>
            <label>
              Departamento (opcional)
              <input
                value={d.department}
                maxLength={60}
                autoComplete="off"
                placeholder="Elige uno o escribe uno nuevo"
                list={`${title}-departments`}
                onChange={(e) => update({ department: e.target.value })}
              />
              <datalist id={`${title}-departments`}>
                {departments.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>
            <div className="product-units full">
              <label>
                Unidad de compra
                <select
                  value={d.bulk ? 'KG' : d.boxed ? 'CAJA' : 'PZA'}
                  disabled={d.bulk}
                  onChange={(e) => {
                    const boxed = e.target.value === 'CAJA';
                    update({ boxed, costPerPack: boxed });
                  }}
                >
                  {d.bulk && <option value="KG">KG</option>}
                  <option value="PZA">PZA</option>
                  <option value="CAJA">CAJA</option>
                </select>
              </label>
              <label>
                Unidad de venta
                <select
                  value={d.bulk ? 'KG' : 'PZA'}
                  onChange={(e) => update({ bulk: e.target.value === 'KG' })}
                >
                  <option value="PZA">PZA</option>
                  <option value="KG">KG (a granel)</option>
                </select>
              </label>
              <label>
                {d.boxed ? 'Factor (piezas por caja)' : 'Factor'}
                <input
                  value={d.boxed ? d.pack : '1'}
                  disabled={!d.boxed}
                  inputMode="numeric"
                  autoComplete="off"
                  onChange={(e) => update({ pack: e.target.value })}
                />
              </label>
            </div>
            <h3 className="full">Precios de venta</h3>
            <fieldset className="product-taxes">
              <legend>Impuestos</legend>
              {check('IVA', d.vat, (vat) => update({ vat }))}
              {check('IEPS', d.ieps, (ieps) => update({ ieps }))}
            </fieldset>
            <div className="product-cost">
              <label htmlFor={`${title}-cost`}>Precio de compra</label>
              <div>
                <input
                  id={`${title}-cost`}
                  value={d.cost}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  onChange={(e) => update({ cost: e.target.value })}
                />
                {d.boxed ? (
                  <select
                    aria-label="El precio de compra es"
                    value={d.costPerPack ? 'box' : 'piece'}
                    onChange={(e) => update({ costPerPack: e.target.value === 'box' })}
                  >
                    <option value="box">x CAJA</option>
                    <option value="piece">x PZA</option>
                  </select>
                ) : (
                  <span>x {d.bulk ? 'KG' : 'PZA'}</span>
                )}
                {check('Neto', d.net, (net) => update({ net }))}
              </div>
              <small>
                {d.net ? 'Neto: con impuestos. ' : ''}Sin impuestos: $
                {((d.base ?? 0) / 1000).toFixed(3)}
              </small>
            </div>
            <div className="product-prices full">
              {d.prices.map((p, i) => (
                <fieldset key={i}>
                  <legend>Precio {i + 1}</legend>
                  <label>
                    % Utilidad
                    <input
                      aria-label={`% Utilidad del precio ${i + 1}`}
                      value={p.margin}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      onChange={(e) => updatePrice(i, { margin: e.target.value })}
                    />
                  </label>
                  <p>
                    Precio venta
                    <output>
                      {((parseAmount(p.price || '0', 2) ?? 0) / 100 / taxes(d)).toFixed(2)}
                    </output>
                  </p>
                  <label>
                    Precio venta neto
                    <input
                      aria-label={`Precio venta neto ${i + 1}`}
                      value={p.price}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0.00"
                      onChange={(e) => updatePrice(i, { price: e.target.value })}
                    />
                  </label>
                  <label>
                    Unidades por mayoreo
                    <input
                      aria-label={`Unidades por mayoreo ${i + 1}`}
                      value={p.units}
                      disabled={!i}
                      inputMode={d.bulk ? 'decimal' : 'numeric'}
                      autoComplete="off"
                      placeholder="0"
                      onChange={(e) => updatePrice(i, { units: e.target.value })}
                    />
                  </label>
                </fieldset>
              ))}
            </div>
            <p className="muted full">
              Precio venta neto es lo que paga el cliente, con impuestos. Al vender las unidades por
              mayoreo o más, todas se cobran a ese precio.
            </p>
          </form>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="product-buttons">
          {editor?.mode === 'new' && (
            <button
              type="button"
              className="secondary product-generate"
              disabled={busy}
              onClick={() => void generateCode()}
            >
              Generar clave
            </button>
          )}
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
            <button
              type="submit"
              form={`${title}-form`}
              className="primary"
              disabled={busy || preparing}
            >
              {busy ? 'Guardando…' : 'Guardar'}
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
