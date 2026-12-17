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

type Line = { product: CatalogProduct; quantity: number };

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
    [pending, setPending] = useState<CatalogProduct | null>(null),
    [pieces, setPieces] = useState(''),
    [lines, setLines] = useState<Line[]>([]),
    [message, setMessage] = useState(''),
    [scanning, setScanning] = useState(false),
    [confirming, setConfirming] = useState(false),
    [saving, setSaving] = useState(false),
    [result, setResult] = useState<Capture | null>(null);
  const codeBox = useRef<HTMLInputElement>(null),
    piecesBox = useRef<HTMLInputElement>(null);
  const codeId = useId(),
    piecesId = useId();
  const found = useMemo(() => (pending ? [] : index.search(query, 30)), [index, query, pending]);
  useBackButton(true, () => {
    if (scanning) setScanning(false);
    else if (!saving) onClose();
  });
  useEffect(() => {
    codeBox.current?.focus();
  }, []);
  useEffect(() => {
    if (pending) piecesBox.current?.focus();
  }, [pending]);

  const paid = Number(ticket.amount_cents),
    capturedMills = lines.reduce((sum, l) => sum + lineMills(l.quantity, l.product.cost), 0),
    captured = Math.floor((capturedMills + 5) / 10),
    difference = captured - paid,
    matched = Math.abs(difference) <= TOLERANCE_CENTS;

  function choose(product: CatalogProduct) {
    setPending(product);
    setPieces('');
    setQuery('');
    setMessage('');
    setConfirming(false);
  }
  function scan(code: string): ScanResult {
    const hit = index.find(code);
    if (!hit) return { ok: false, text: `Producto no encontrado: ${code}` };
    choose(hit);
    setScanning(false);
    return { ok: true, text: hit.description };
  }
  function submitCode(event: FormEvent) {
    event.preventDefault();
    const hit = index.find(query) ?? (found.length === 1 ? found[0] : undefined);
    if (hit) choose(hit);
    else if (query.trim())
      setMessage(
        found.length
          ? 'Toca el producto en la lista.'
          : `Producto no encontrado: ${query.trim()}. Solo se capturan productos del catálogo.`,
      );
  }
  function accept(event: FormEvent) {
    event.preventDefault();
    if (!pending) return;
    const clean = pieces.trim().replace(',', '.'),
      ok = pending.bulk ? /^\d{1,6}(\.\d{1,3})?$/.test(clean) : /^\d{1,6}$/.test(clean),
      quantity = ok ? Math.round(Number(clean) * 1000) : 0;
    if (!quantity) {
      setMessage(
        pending.bulk ? 'Escribe los kilos, por ejemplo 2.5.' : 'Escribe cuántas piezas llegaron.',
      );
      return;
    }
    const same = lines.find((l) => l.product.id === pending.id);
    if (!same && lines.length >= 200) {
      setMessage('Un ticket admite hasta 200 productos distintos.');
      return;
    }
    setLines(
      same
        ? lines.map((l) => (l === same ? { ...l, quantity: l.quantity + quantity } : l))
        : [...lines, { product: pending, quantity }],
    );
    setPending(null);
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
        items: lines.map((l) => [l.product.id, l.quantity]),
      });
      setResult(r);
      onSaved();
    } catch (e) {
      setMessage(
        e instanceof ApiError && e.code === 'NETWORK'
          ? 'No se pudo guardar: no hay conexión. Tu captura sigue aquí; intenta de nuevo.'
          : (e as Error).message,
      );
    } finally {
      setSaving(false);
    }
  }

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
        {pending ? (
          <form className="capture-pending" onSubmit={accept}>
            <h3>{pending.description}</h3>
            <dl>
              <div>
                <dt>Código</dt>
                <dd>{pending.alt ? `${pending.clave} · ${pending.alt}` : pending.clave}</dd>
              </div>
              <div>
                <dt>Precio de compra</dt>
                <dd>{pending.cost ? costLabel(pending.cost) : 'Sin precio de compra'}</dd>
              </div>
              <div>
                <dt>Precio de venta</dt>
                <dd>{pesosOf(pending.price)}</dd>
              </div>
            </dl>
            <label htmlFor={piecesId}>
              {pending.bulk ? '¿Cuántos kilos llegaron?' : '¿Cuántas piezas llegaron?'}
            </label>
            <input
              id={piecesId}
              ref={piecesBox}
              inputMode={pending.bulk ? 'decimal' : 'numeric'}
              autoComplete="off"
              value={pieces}
              onChange={(e) => setPieces(e.target.value)}
            />
            <div className="capture-pending-actions">
              <button type="button" className="secondary" onClick={() => setPending(null)}>
                Cancelar
              </button>
              <button type="submit" className="primary">
                Aceptar
              </button>
            </div>
          </form>
        ) : (
          <>
            <form className="capture-code" onSubmit={submitCode}>
              <label htmlFor={codeId}>Escanea o escribe el código, o busca por nombre</label>
              <div>
                <input
                  id={codeId}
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
                Esta sucursal todavía no tiene catálogo. Un administrador debe importarlo en
                Productos.
              </p>
            )}
            {query.trim() && found.length > 0 && (
              <ul className="inv-results" aria-label="Productos encontrados">
                {found.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => choose(p)}>
                      <strong>{p.description}</strong>
                      <small>
                        {p.clave} · compra {p.cost ? costLabel(p.cost) : '—'}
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
              <li key={l.product.id}>
                <div>
                  <strong>{l.product.description}</strong>
                  <small>
                    {quantityText(l.quantity, l.product.bulk)} ×{' '}
                    {l.product.cost ? costLabel(l.product.cost) : 'sin precio de compra'}
                  </small>
                </div>
                <span>{pesosOf(Math.floor((lineMills(l.quantity, l.product.cost) + 5) / 10))}</span>
                <button
                  type="button"
                  className="m-round"
                  aria-label={`Quitar ${l.product.description}`}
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
        {confirming && (
          <p className="m-toast error" role="alert">
            No cuadra por {pesosOf(Math.abs(difference))}: faltan piezas o cambió un precio. Revisa
            la captura o guárdala así; quedará marcada como «no cuadra».
          </p>
        )}
        <button type="button" className="primary" disabled={!lines.length || saving} onClick={save}>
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
