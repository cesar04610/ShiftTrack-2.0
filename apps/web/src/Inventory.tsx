import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Camera, History, Minus, PackageSearch, Plus, Search } from 'lucide-react';
import { ApiError, request, uploadProductPhoto } from './api';
import ProductPhoto, { useProductPhotos } from './ProductPhoto';
import type { CatalogProduct } from './offline';
import { useCatalog } from './Sales';
import { useBackButton } from './MobileSales';
import type { ScanResult } from './BarcodeScanner';

// The camera code is loaded only when someone opens it.
const BarcodeScanner = lazy(() => import('./BarcodeScanner'));

// Inventory: find a product by camera, scanner or name, see its stock and save what was counted.
// Made for fingers first (most counts happen on a phone) but it works the same on a computer.
type Stock = { stock_milli: string; counted_at: string | null; counted_by: string | null };
type Saved = { product_id: string; change_milli: string; stock_milli: string };
type Entry = {
  // count: someone counted the product; receipt: a supplier ticket captured product by product.
  // import: the stock of the whole catalog came from SICAR; change_milli says how many products.
  kind: 'count' | 'receipt' | 'import';
  supplier: string | null;
  voided: boolean;
  occurred_at: string;
  user_name: string;
  clave: string;
  description: string;
  bulk: boolean;
  previous_milli: string | null;
  counted_milli: string | null;
  change_milli: string;
};

const plain = (milli: number) =>
  (milli / 1000).toLocaleString('es-MX', { maximumFractionDigits: 3 });
export function amount(milli: number | string, bulk: boolean) {
  const value = Number(milli);
  if (bulk) return `${plain(value)} kg`;
  return `${plain(value)} ${Math.abs(value) === 1000 ? 'pieza' : 'piezas'}`;
}
// "puso 3 piezas" or "quitó 10 piezas", as the log reads.
export function change(milli: number | string, bulk: boolean) {
  const value = Number(milli);
  if (!value) return 'contó sin cambios';
  return `${value > 0 ? 'puso' : 'quitó'} ${amount(Math.abs(value), bulk)}`;
}
// What was typed in the count box, in thousandths; null when it is not a valid count.
function parseCount(text: string, bulk: boolean) {
  const clean = text.trim().replace(',', '.');
  if (!(bulk ? /^\d{1,7}(\.\d{0,3})?$/ : /^\d{1,7}$/).test(clean)) return null;
  const [whole, fraction = ''] = clean.split('.');
  return Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
}
function daysBefore(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export default function InventoryScreen({
  branchId,
  catalogVersion,
  online,
  isAdmin,
  timezone,
  today,
}: {
  branchId: string;
  catalogVersion?: number;
  online: boolean;
  isAdmin: boolean;
  timezone: string;
  today: string;
}) {
  const [tab, setTab] = useState<'count' | 'log'>('count');
  return (
    <div className="inv">
      {isAdmin && (
        <div className="m-segment inv-tabs" role="tablist" aria-label="Inventario">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'count'}
            className={tab === 'count' ? 'active' : ''}
            onClick={() => setTab('count')}
          >
            <PackageSearch size={18} /> Contar
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'log'}
            className={tab === 'log' ? 'active' : ''}
            onClick={() => setTab('log')}
          >
            <History size={18} /> Bitácora
          </button>
        </div>
      )}
      {!online && (
        <p className="error" role="alert">
          Sin conexión. El inventario necesita Internet para mostrar la existencia actual y guardar
          los conteos.
        </p>
      )}
      {tab === 'count' ? (
        <Count
          branchId={branchId}
          catalogVersion={catalogVersion}
          online={online}
          timezone={timezone}
        />
      ) : (
        <Log branchId={branchId} online={online} timezone={timezone} today={today} />
      )}
    </div>
  );
}

function Count({
  branchId,
  catalogVersion,
  online,
  timezone,
}: {
  branchId: string;
  catalogVersion?: number;
  online: boolean;
  timezone: string;
}) {
  const { products, index } = useCatalog(branchId, catalogVersion);
  const { photos, setPhoto } = useProductPhotos(branchId, online);
  const [query, setQuery] = useState(''),
    [product, setProduct] = useState<CatalogProduct | null>(null),
    [stock, setStock] = useState<Stock | null>(null),
    [counted, setCounted] = useState(''),
    [saving, setSaving] = useState(false),
    [saved, setSaved] = useState<Saved | null>(null),
    [message, setMessage] = useState(''),
    [scanning, setScanning] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null),
    countBox = useRef<HTMLInputElement>(null),
    operation = useRef(crypto.randomUUID());
  const searchId = useId(),
    countId = useId();
  const found = useMemo(() => index.search(query, 30), [index, query]);
  useBackButton(scanning, () => setScanning(false));

  // The stock is read from the server every time a product is opened.
  useEffect(() => {
    if (!product) return;
    let current = true;
    setStock(null);
    setMessage('');
    if (!online) return;
    request(`/inventory/stock?branch_id=${branchId}&ids=${product.id}`)
      .then((r) => current && setStock(r.stock[0] ?? null))
      .catch((e) => current && setMessage(e.message));
    return () => {
      current = false;
    };
  }, [branchId, product, online]);

  function open(next: CatalogProduct) {
    setProduct(next);
    setCounted('');
    setSaved(null);
    setQuery('');
    operation.current = crypto.randomUUID();
    // Phones open the keyboard only when the person taps the box.
    if (!matchMedia('(pointer: coarse)').matches) setTimeout(() => countBox.current?.focus(), 0);
  }
  function closeProduct() {
    setProduct(null);
    setSaved(null);
    setMessage('');
  }
  function scan(code: string): ScanResult {
    const hit = index.find(code);
    if (!hit) return { ok: false, text: `Producto no encontrado: ${code}` };
    open(hit);
    setScanning(false);
    return { ok: true, text: hit.description };
  }
  function submitSearch(event: FormEvent) {
    event.preventDefault();
    // A barcode scanner types the code and Enter; a search with one result opens it too.
    const hit = index.find(query) ?? (found.length === 1 ? found[0] : undefined);
    if (hit) open(hit);
    else if (query.trim())
      setMessage(found.length ? 'Toca el producto en la lista.' : 'No se encontró el producto.');
  }
  function step(delta: number) {
    if (!product) return;
    const value = parseCount(counted, product.bulk) ?? 0,
      next = Math.max(0, value + delta * 1000);
    setCounted(product.bulk ? plain(next).replace(/,/g, '') : String(next / 1000));
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!product || saving) return;
    const value = parseCount(counted, product.bulk);
    if (value === null) {
      setMessage(
        product.bulk
          ? 'Escribe los kilos contados, por ejemplo 2.5.'
          : 'Escribe cuántas piezas contaste, en números enteros.',
      );
      return;
    }
    setSaving(true);
    setMessage('');
    try {
      const result = await request('/inventory/counts', {
        branch_id: branchId,
        operation_id: operation.current,
        product_id: product.id,
        counted_milli: value,
      });
      setSaved(result);
      setStock({
        stock_milli: result.stock_milli,
        counted_at: result.counted_at,
        counted_by: result.counted_by,
      });
      setCounted('');
      operation.current = crypto.randomUUID();
    } catch (e) {
      setMessage(
        e instanceof ApiError && e.code === 'NETWORK'
          ? 'No se pudo guardar: no hay conexión. Intenta de nuevo cuando vuelva el Internet.'
          : (e as Error).message,
      );
    } finally {
      setSaving(false);
    }
  }
  const when = (value: string) =>
    new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(new Date(value));
  const stockValue = stock ? Number(stock.stock_milli) : null;

  if (product)
    return (
      <section className="card inv-product" aria-labelledby={`${countId}-title`}>
        <div className="inv-product-head">
          <div>
            <h2 id={`${countId}-title`}>{product.description}</h2>
            <p>
              Clave {product.clave}
              {product.alt ? ` · ${product.alt}` : ''}
              {product.bulk ? ' · a granel' : ''}
            </p>
          </div>
        </div>
        <div className="inv-stock" aria-live="polite">
          <small>Existencia</small>
          <strong className={stockValue !== null && stockValue < 0 ? 'negative' : ''}>
            {stockValue === null
              ? online
                ? 'Consultando…'
                : '—'
              : amount(stockValue, product.bulk)}
          </strong>
          {stock && (
            <p>
              {stock.counted_at
                ? `Último conteo: ${when(stock.counted_at)} por ${stock.counted_by}`
                : 'Nunca se ha contado este producto.'}
            </p>
          )}
        </div>
        {saved && saved.product_id === product.id && (
          <p className="m-toast ok" role="status">
            {Number(saved.change_milli)
              ? `Conteo guardado: se ${Number(saved.change_milli) < 0 ? 'quitaron' : 'pusieron'} ${amount(Math.abs(Number(saved.change_milli)), product.bulk)}.`
              : 'Conteo guardado: la existencia no cambió.'}
          </p>
        )}
        <form className="inv-count" onSubmit={save}>
          <label htmlFor={countId}>
            {product.bulk ? '¿Cuántos kilos contaste?' : '¿Cuántas piezas contaste?'}
          </label>
          <div className="inv-count-row">
            <button
              type="button"
              aria-label={product.bulk ? 'Un kilo menos' : 'Una pieza menos'}
              onClick={() => step(-1)}
            >
              <Minus size={22} />
            </button>
            <input
              id={countId}
              ref={countBox}
              inputMode={product.bulk ? 'decimal' : 'numeric'}
              autoComplete="off"
              placeholder="0"
              value={counted}
              onChange={(e) => setCounted(e.target.value)}
            />
            <button
              type="button"
              aria-label={product.bulk ? 'Un kilo más' : 'Una pieza más'}
              onClick={() => step(1)}
            >
              <Plus size={22} />
            </button>
          </div>
          {message && (
            <p className="m-toast error" role="alert">
              {message}
            </p>
          )}
          <button
            type="submit"
            className="primary inv-save"
            disabled={!online || saving || !counted.trim() || stock === null}
          >
            {saving ? 'Guardando…' : 'Guardar conteo'}
          </button>
        </form>
        <div className="inv-actions">
          <button type="button" className="secondary" onClick={() => setScanning(true)}>
            <Camera size={18} /> Escanear otro
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              closeProduct();
              setTimeout(() => searchBox.current?.focus(), 0);
            }}
          >
            <Search size={18} /> Buscar otro
          </button>
        </div>
        <InventoryPhoto
          key={product.id}
          branchId={branchId}
          product={product}
          online={online}
          saved={photos[product.id] ?? null}
          onSaved={(photo) => setPhoto(product.id, photo)}
        />
        {scanning && scanner()}
      </section>
    );

  function scanner() {
    return createPortal(
      <div className="m-pos-layers">
        <Suspense fallback={<div className="m-scanner" />}>
          <BarcodeScanner
            onCode={scan}
            onClose={() => setScanning(false)}
            footer={<span>Apunta al código de barras del producto que vas a contar.</span>}
          />
        </Suspense>
      </div>,
      document.body,
    );
  }

  return (
    <section className="card inv-find">
      <button type="button" className="primary inv-scan" onClick={() => setScanning(true)}>
        <Camera size={22} /> Escanear con la cámara
      </button>
      <form onSubmit={submitSearch} className="inv-search">
        <label htmlFor={searchId}>O busca el producto por nombre o clave</label>
        <input
          id={searchId}
          ref={searchBox}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          placeholder="Ej. coca 600"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setMessage('');
          }}
        />
      </form>
      {message && (
        <p className="m-toast error" role="alert">
          {message}
        </p>
      )}
      {products === null ? (
        <p className="inv-hint">Cargando catálogo…</p>
      ) : !products.length ? (
        <p className="inv-hint">
          Esta sucursal todavía no tiene catálogo. Un administrador debe importarlo en Productos.
        </p>
      ) : query.trim() ? (
        found.length ? (
          <ul className="inv-results" aria-label="Productos encontrados">
            {found.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => open(p)}>
                  <strong>{p.description}</strong>
                  <small>
                    {p.clave}
                    {p.bulk ? ' · a granel' : ''}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="inv-hint">No hay productos que coincidan.</p>
        )
      ) : (
        <p className="inv-hint">
          Escanea o busca un producto para ver su existencia y capturar lo que contaste.
        </p>
      )}
      {scanning && scanner()}
    </section>
  );
}

// Adding the photo while the product is in the hand. It is saved apart from the count.
function InventoryPhoto({
  branchId,
  product,
  online,
  saved,
  onSaved,
}: {
  branchId: string;
  product: CatalogProduct;
  online: boolean;
  saved: string | null;
  onSaved: (photo: string) => void;
}) {
  const [photo, setPhoto] = useState<Blob | null>(null),
    [preparing, setPreparing] = useState(false),
    [saving, setSaving] = useState(false),
    [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function save() {
    if (!photo) return;
    setSaving(true);
    setMessage(null);
    try {
      onSaved((await uploadProductPhoto(branchId, product.id, photo)).photo);
      setPhoto(null);
      setMessage({ ok: true, text: 'Foto guardada.' });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="inv-photo">
      <ProductPhoto
        saved={saved}
        value={photo}
        disabled={!online || saving}
        onChange={(next) => {
          setPhoto(next);
          setMessage(null);
        }}
        onBusy={setPreparing}
      />
      {photo && !preparing && (
        <button
          type="button"
          className="primary inv-save"
          disabled={!online || saving}
          onClick={() => void save()}
        >
          {saving ? 'Guardando foto…' : 'Guardar foto'}
        </button>
      )}
      {message && (
        <p
          className={message.ok ? 'm-toast ok' : 'm-toast error'}
          role={message.ok ? 'status' : 'alert'}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}

function Log({
  branchId,
  online,
  timezone,
  today,
}: {
  branchId: string;
  online: boolean;
  timezone: string;
  today: string;
}) {
  const [from, setFrom] = useState(daysBefore(today, 6)),
    [to, setTo] = useState(today),
    [filter, setFilter] = useState(''),
    [entries, setEntries] = useState<Entry[] | null>(null),
    [truncated, setTruncated] = useState(false),
    [error, setError] = useState('');
  const fromId = useId(),
    toId = useId(),
    filterId = useId();
  useEffect(() => {
    let current = true;
    setEntries(null);
    setError('');
    if (!online || !from || !to) return;
    if (from > to) {
      setError('La fecha inicial debe ser anterior a la final.');
      return;
    }
    request(`/inventory/log?branch_id=${branchId}&from=${from}&to=${to}`)
      .then((r) => {
        if (!current) return;
        setEntries(r.entries);
        setTruncated(r.truncated);
      })
      .catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [branchId, from, to, online]);
  const words = filter
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const shown = (entries || []).filter((e) => {
    const text = `${e.user_name} ${e.description} ${e.clave}`
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const when = (value: string) =>
    new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(new Date(value));
  return (
    <section className="card">
      <div className="card-title">
        <h2>Bitácora de inventario</h2>
        <p>
          Cada conteo y cada ticket de proveedor capturado: quién, cuándo, qué producto y cuánto
          puso o quitó.
        </p>
      </div>
      <div className="inv-log-filters">
        <label htmlFor={fromId}>
          Desde
          <input
            id={fromId}
            type="date"
            value={from}
            max={today}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label htmlFor={toId}>
          Hasta
          <input
            id={toId}
            type="date"
            value={to}
            max={today}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <label htmlFor={filterId}>
          Persona o producto
          <input
            id={filterId}
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {entries === null ? (
        !error && <p className="inv-hint">{online ? 'Cargando…' : 'Requiere conexión.'}</p>
      ) : !shown.length ? (
        <p className="inv-hint">No hay movimientos de inventario en estas fechas.</p>
      ) : (
        <ul className="inv-log" aria-label="Movimientos de inventario">
          {shown.map((e, i) =>
            e.kind === 'import' ? (
              <li key={i}>
                <p>
                  <strong>{e.user_name}</strong> importó de SICAR la existencia de{' '}
                  {Number(e.change_milli).toLocaleString('es-MX')} productos
                </p>
                <small>{when(e.occurred_at)}</small>
              </li>
            ) : (
              <li key={i}>
                <p>
                  <strong>{e.user_name}</strong> {change(e.change_milli, e.bulk)} de{' '}
                  <strong>{e.description}</strong>
                </p>
                <small>
                  {when(e.occurred_at)} ·{' '}
                  {e.kind === 'receipt'
                    ? `ticket de ${e.supplier}${e.voided ? ' (anulado: no cuenta)' : ''}`
                    : `conteo de ${amount(e.previous_milli!, e.bulk)} a ${amount(e.counted_milli!, e.bulk)}`}{' '}
                  · clave {e.clave}
                </small>
              </li>
            ),
          )}
        </ul>
      )}
      {truncated && (
        <p className="inv-hint">
          Se muestran los 1,000 movimientos más recientes; acorta las fechas.
        </p>
      )}
    </section>
  );
}
