import { createPortal } from 'react-dom';
import {
  lazy,
  Suspense,
  useState,
  useEffect,
  useId,
  useRef,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  Store,
  LayoutDashboard,
  Users,
  CalendarDays,
  ClipboardCheck,
  BarChart3,
  Bike,
  TrendingUp,
  ShoppingBag,
  Receipt,
  Wallet,
  Tag,
  Timer,
  Trash2,
  PackageX,
  Settings,
  LogOut,
  KeyRound,
  RefreshCw,
  Wifi,
  WifiOff,
  Check,
  Menu,
  ShoppingCart,
  Boxes,
  Package,
  Bell,
  CheckCheck,
  UserX,
  ChevronRight,
  ChevronDown,
  CloudAlert,
} from 'lucide-react';
import {
  cutWarnings,
  money,
  parseMoney,
  localTime,
  shiftBusinessDate,
  auditActions,
  shiftPresence,
  type User,
  type Command,
} from '../../../packages/domain/index.js';
import {
  request,
  ApiError,
  download,
  imageUrl,
  hasOnlineSession,
  probe,
  serverReached,
  isTemporary,
} from './api';
import SupplierImport from './SupplierImport';
import SearchSelect from './SearchSelect';
import AiConnections from './AiConnections';
import Backups from './Backups';
import SalesScreen, { ProductsAdmin, TurnSales, turnSales, usePhone } from './Sales';
import OfflineReadiness, { ReadyLine } from './OfflineReadiness';
import InventoryScreen from './Inventory';
import OrdersScreen, { NewOrderBanner, useOrders } from './Orders';
import ProductList from './Products';
import { shrink, TicketExtras, WithTicketExtras, type TicketInfo } from './SupplierTickets';
import UserBoard from './UserBoard';
import ErrorBoundary from './ErrorBoundary';
import { holdUpdates, updateWhenIdle } from './update';
import TaskBoard, { setupLabel } from './TaskBoard';
import ScheduleBoard, { addDays, monday } from './ScheduleBoard';
import {
  login,
  logout,
  snapshot,
  enqueue,
  sync,
  listPending,
  discardPending,
  getDevice,
  db,
  expiresAt,
  selectRegister,
  leaveRegister,
  preparedRegister,
  suppliersPrepared,
  reconnect,
  reconnectRefused,
  clockIn,
  clockOut,
  type Pending,
} from './offline';
type Field = {
  name: string;
  label: string;
  type?: string;
  options?: { value: string; label: string; hint?: string }[];
  // Long lists: type part of a name instead of scrolling a dropdown.
  searchable?: boolean;
  value?: string;
  optional?: boolean;
  multiline?: boolean;
  placeholder?: string;
  onChange?: (value: string) => void;
};
function Form({
  fields,
  onSubmit,
  label = 'Guardar',
  children,
  review,
}: {
  fields: Field[];
  onSubmit: (data: Record<string, string>) => Promise<void>;
  // Reasons to ask before saving; an empty list saves right away.
  review?: (data: Record<string, string>) => string[];
  label?: string;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [doubts, setDoubts] = useState<string[]>([]),
    formId = useId();
  const operation = useRef(crypto.randomUUID()),
    formRef = useRef<HTMLFormElement>(null);
  async function save(confirmed: boolean) {
    const form = formRef.current!;
    setBusy(true);
    setError('');
    setDoubts([]);
    try {
      const values = {
        ...Object.fromEntries(new FormData(form)),
        operation_id: operation.current,
      } as Record<string, string>;
      const found = confirmed ? [] : review?.(values) || [];
      if (found.length) {
        setDoubts(found);
        return;
      }
      await onSubmit(values);
      operation.current = crypto.randomUUID();
      form.reset();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
      className="form"
    >
      <div className="fields">
        {fields.map((f) => (
          <div className="field" key={f.name}>
            <label htmlFor={`${formId}-${f.name}`}>{f.label}</label>
            {f.options && f.searchable ? (
              <SearchSelect
                id={`${formId}-${f.name}`}
                name={f.name}
                options={f.options}
                required={!f.optional}
                placeholder={f.placeholder}
              />
            ) : f.options ? (
              <select
                id={`${formId}-${f.name}`}
                name={f.name}
                required={!f.optional}
                defaultValue={f.value || ''}
              >
                <option value="" disabled>
                  Seleccionar…
                </option>
                {f.options.map((x) => (
                  <option value={x.value} key={x.value}>
                    {x.label}
                  </option>
                ))}
              </select>
            ) : f.multiline ? (
              <textarea
                id={`${formId}-${f.name}`}
                name={f.name}
                rows={3}
                maxLength={500}
                defaultValue={f.value}
                placeholder={f.placeholder}
                required={!f.optional}
              />
            ) : (
              <input
                id={`${formId}-${f.name}`}
                name={f.name}
                type={f.type || 'text'}
                defaultValue={f.value}
                onChange={(e) => f.onChange?.(e.target.value)}
                placeholder={f.placeholder}
                required={!f.optional}
                step={f.type === 'number' ? '0.01' : undefined}
                autoComplete={f.type === 'password' ? 'current-password' : 'off'}
              />
            )}
          </div>
        ))}
      </div>
      {children}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <button className="primary" disabled={busy}>
        {busy ? 'Guardando…' : label}
      </button>
      {/* Outside the card, whose own layer would cut the dialog. */}
      {doubts.length > 0 &&
        createPortal(
          <div className="modal-backdrop">
            <section
              className="pos-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby={`${formId}-review`}
              aria-describedby={`${formId}-doubts`}
              onKeyDown={(e) => e.key === 'Escape' && setDoubts([])}
            >
              <h2 id={`${formId}-review`}>¿Las cantidades están bien?</h2>
              <ul id={`${formId}-doubts`} className="review-doubts">
                {doubts.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
              <p>Todavía no se guarda. Si así fue el turno, guárdalo igual.</p>
              <div className="review-actions">
                <button type="button" className="primary" autoFocus onClick={() => setDoubts([])}>
                  Corregir
                </button>
                <button type="button" className="secondary" onClick={() => void save(true)}>
                  Sí, guardar así
                </button>
              </div>
            </section>
          </div>,
          document.body,
        )}
    </form>
  );
}
// The amounts of a cut as they are typed in its three forms.
const cutCents = (v: Record<string, string>) => ({
  sales_cents: parseMoney(v.sales),
  card_cents: parseMoney(v.card),
  declared_cents: parseMoney(v.declared),
});
const lastCut = (cuts: any[], userId: string) =>
  cuts
    .filter((c) => c.user_id === userId)
    .sort((x, y) => Date.parse(y.occurred_at) - Date.parse(x.occurred_at))[0];
function Card({
  title,
  children,
  subtitle,
}: {
  title: string;
  children: ReactNode;
  subtitle?: string;
}) {
  return (
    <section className="card">
      <div className="card-title">
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}
function Empty({ text = 'Todavía no hay nada por aquí.' }: { text?: string }) {
  return (
    <div className="empty">
      <ClipboardCheck size={30} />
      <p>{text}</p>
    </div>
  );
}
// "lunes 5": weekday and day of the month only, schedules are read one week at a time.
function dayLabel(date: string) {
  const label = new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date.slice(0, 10)}T12:00:00Z`));
  return label.charAt(0).toUpperCase() + label.slice(1);
}
function ResolveShortage({ onResolve }: { onResolve: () => Promise<void> }) {
  const [asking, setAsking] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function resolve() {
    setBusy(true);
    setError('');
    try {
      await onResolve();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return asking ? (
    <span className="inline-confirm">
      ¿Ya se repuso?
      <button className="primary" disabled={busy} onClick={resolve}>
        Sí
      </button>
      <button className="secondary" disabled={busy} onClick={() => setAsking(false)}>
        No
      </button>
      {error && <small role="alert">{error}</small>}
    </span>
  ) : (
    <button className="secondary" onClick={() => setAsking(true)}>
      Repuesto
    </button>
  );
}
// Each store has its own palette (see :root[data-store] in styles.css).
const storeKeyOf = (name?: string) =>
  /madeira/i.test(name || '') ? 'madeira' : /quates|cuates/i.test(name || '') ? 'quates' : '';
const storeNames: Record<string, string> = { madeira: 'Madeira', quates: 'Quates' };
const storeColors: Record<string, string> = {
  madeira: '#3d2319',
  quates: '#0f3633',
  '': '#111827',
};
function rememberedStore() {
  try {
    return localStorage.getItem('shifttrack-store') || '';
  } catch {
    return '';
  }
}
// "Buenas tardes, César": the home page shows only this, with the date on the right.
function shortGreeting(name: string, zone: string) {
  const hour = Number(
    new Intl.DateTimeFormat('es-MX', { hour: 'numeric', hourCycle: 'h23', timeZone: zone }).format(
      new Date(),
    ),
  );
  const hello = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';
  return `${hello}, ${name.trim().split(/\s+/)[0]}`;
}
function greetingFor(name: string, zone: string) {
  const today = new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: zone,
  }).format(new Date());
  return `${shortGreeting(name, zone)}. Hoy es ${today}.`;
}
// The summary tiles are also the type filter.
const alertGroups = [
  { key: 'absent', label: 'Faltas', kinds: ['absent'] },
  { key: 'time', label: 'Retardos y salidas', kinds: ['late', 'early_exit'] },
  {
    key: 'money',
    label: 'Diferencias de dinero',
    kinds: ['cut_difference', 'supplier_difference'],
  },
  { key: 'pending', label: 'Sin corte o tarea', kinds: ['missing_cut', 'task_incomplete'] },
  { key: 'edits', label: 'Cortes corregidos', kinds: ['cut_edited'] },
  {
    key: 'products',
    label: 'Precios y productos',
    kinds: ['price_changed', 'product_deleted'],
  },
];
const alertKinds: Record<string, string> = {
  late: 'Llegó tarde',
  absent: 'Faltó',
  early_exit: 'Salió antes',
  cut_difference: 'Diferencia en corte',
  missing_cut: 'Sin corte',
  task_incomplete: 'Tarea sin terminar',
  supplier_difference: 'Diferencia proveedores',
  cut_edited: 'Corte corregido',
  backup_failed: 'Respaldo fallido',
  price_changed: 'Precio cambiado',
  product_deleted: 'Producto eliminado',
};
// Money and absences come first within each day; the rest is informative.
const importantAlerts = [
  'absent',
  'cut_difference',
  'supplier_difference',
  'missing_cut',
  'cut_edited',
  'backup_failed',
  'price_changed',
  'product_deleted',
];
const alertIcons: Record<string, typeof Bell> = {
  late: Timer,
  absent: UserX,
  early_exit: LogOut,
  cut_difference: Receipt,
  missing_cut: Receipt,
  task_incomplete: ClipboardCheck,
  supplier_difference: Wallet,
  cut_edited: Receipt,
  backup_failed: CloudAlert,
  price_changed: Tag,
  product_deleted: Trash2,
};
// Where each notification comes from: the page that shows it and the link's text.
const alertSources: Record<string, [string, string]> = {
  late: ['Horarios', 'Ver horario'],
  absent: ['Horarios', 'Ver horario'],
  early_exit: ['Horarios', 'Ver horario'],
  cut_difference: ['Cortes', 'Ver corte'],
  missing_cut: ['Cortes', 'Ver cortes del día'],
  cut_edited: ['Cortes', 'Ver corte'],
  backup_failed: ['Configuración', 'Ver respaldos'],
  price_changed: ['Productos', 'Ver productos'],
  product_deleted: ['Productos', 'Ver productos'],
  task_incomplete: ['Gestionar tareas', 'Ver tareas del día'],
  supplier_difference: ['Actividad caja proveedores', 'Ver caja de proveedores'],
};
// The screen opens with the 10 newest and each "Mostrar más" brings the next 100.
const FIRST_ALERTS = 10,
  MORE_ALERTS = 100;
type AlertPage = {
  items: any[];
  next: string | null;
  total: number;
  unread: number;
  unread_filtered: number;
  people: string[];
  summary: Record<string, number | string>;
};
function AlertsPanel({
  branchId,
  saved,
  latest,
  users,
  today,
  zone,
  since,
  onRead,
  onOpen,
}: {
  branchId: string;
  // The newest notifications kept on this device, shown when there is no connection.
  saved: any[];
  // Newest notification in the last snapshot: when it changes, the list starts again.
  latest?: string;
  users: any[];
  today: string;
  zone: string;
  // First date the other screens keep; older notifications have no link.
  since?: string;
  onRead: () => Promise<void>;
  onOpen: (page: string, date: string) => void;
}) {
  const [group, setGroup] = useState(''),
    [person, setPerson] = useState(''),
    [period, setPeriod] = useState('all'),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [result, setResult] = useState<AlertPage | null>(null),
    [offline, setOffline] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const start =
      period === 'today'
        ? today
        : period === 'week'
          ? addDays(today, -6)
          : period === 'range'
            ? from && to && to < from
              ? to
              : from
            : '',
    end =
      period === 'today' || period === 'week'
        ? today
        : period === 'range'
          ? from && to && to < from
            ? from
            : to
          : '';
  const filter: Record<string, string> = {};
  if (person) filter.user_id = person;
  if (start) filter.from = start;
  if (end) filter.to = end;
  if (group) filter.group = group;
  const filterKey = JSON.stringify(filter);
  const query = (extra: Record<string, string>) =>
    `/alerts?${new URLSearchParams({ branch_id: branchId, ...filter, ...extra })}`;
  function failed(e: unknown) {
    if (e instanceof ApiError && e.code === 'NETWORK') setOffline(true);
    else setError(e instanceof Error ? e.message : String(e));
  }
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    request(query({ limit: String(FIRST_ALERTS) }))
      .then((r) => {
        if (cancelled) return;
        setResult(r);
        setOffline(false);
      })
      .catch((e) => !cancelled && failed(e))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [branchId, filterKey, latest]);
  async function more() {
    if (!result?.next) return;
    setLoading(true);
    setError('');
    try {
      const r: AlertPage = await request(
        query({ limit: String(MORE_ALERTS), before: result.next }),
      );
      // A page that arrives after the filter changed belongs to another list.
      setResult((current) =>
        current && current.next === result.next
          ? { ...r, items: [...current.items, ...r.items] }
          : current,
      );
    } catch (e) {
      failed(e);
    } finally {
      setLoading(false);
    }
  }
  async function read(ids?: string[]) {
    setBusy(true);
    setError('');
    try {
      const { marked } = await request(
        '/alerts/read',
        ids ? { ids, branch_id: branchId } : { ...filter, all: true, branch_id: branchId },
      );
      const at = new Date().toISOString();
      setResult(
        (current) =>
          current && {
            ...current,
            items: current.items.map((a) =>
              !a.read_at && (!ids || ids.includes(a.id)) ? { ...a, read_at: at } : a,
            ),
            unread: Math.max(0, current.unread - marked),
            unread_filtered: Math.max(0, current.unread_filtered - marked),
          },
      );
      await onRead();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  }
  const items = offline ? saved : result?.items || [];
  const filtered = !!group || !!person || period !== 'all';
  const hiddenUnread = offline || !result ? 0 : result.unread - result.unread_filtered;
  const people = users
    .filter((u) => result?.people.includes(u.id))
    .sort((x, y) => x.name.localeCompare(y.name, 'es'));
  const days: { date: string; items: any[] }[] = [];
  for (const a of items) {
    const date = localTime(a.occurred_at, zone).date;
    if (days.at(-1)?.date === date) days.at(-1)!.items.push(a);
    else days.push({ date, items: [a] });
  }
  // The list arrives newest first; within a day the important ones go first, keeping that order.
  for (const d of days)
    d.items = [
      ...d.items.filter((a) => importantAlerts.includes(a.kind)),
      ...d.items.filter((a) => !importantAlerts.includes(a.kind)),
    ];
  const dayLabel = (date: string) =>
    date === today
      ? 'Hoy'
      : date === addDays(today, -1)
        ? 'Ayer'
        : new Intl.DateTimeFormat('es-MX', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            timeZone: 'UTC',
          }).format(new Date(`${date}T12:00:00Z`));
  const clear = () => {
    setGroup('');
    setPerson('');
    setPeriod('all');
  };
  const unread = offline ? saved.filter((a) => !a.read_at).length : result?.unread || 0;
  const remaining = result ? result.total - result.items.length : 0;
  return (
    <Card
      title="Estado de la tienda"
      subtitle={
        unread
          ? `${unread} sin leer. Lo más reciente aparece primero.`
          : 'Todo leído. Lo más reciente aparece primero.'
      }
    >
      {offline && (
        <p className="alert-hidden">
          Sin conexión: se muestran las {saved.length} notificaciones más recientes guardadas en
          este equipo. Conéctate para filtrar, ver más o marcarlas como leídas.
        </p>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {!offline && (
        <>
          <div className="alert-summary" role="group" aria-label="Resumen y filtro por tipo">
            {alertGroups.map((g) => {
              const count = Number(result?.summary[g.key] || 0);
              return (
                <button
                  key={g.key}
                  className={`alert-tile alert-tile-${g.key}`}
                  aria-pressed={group === g.key}
                  onClick={() => setGroup(group === g.key ? '' : g.key)}
                >
                  <strong>{count}</strong>
                  <span>{g.label}</span>
                  {g.key === 'money' && count > 0 && (
                    <small>{money(String(result!.summary.money_cents))} en total</small>
                  )}
                </button>
              );
            })}
          </div>
          <div className="alert-toolbar">
            <div className="cuts-range alert-range">
              <label>
                Persona
                <select value={person} onChange={(e) => setPerson(e.target.value)}>
                  <option value="">Todo el personal</option>
                  {people.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Periodo
                <select value={period} onChange={(e) => setPeriod(e.target.value)}>
                  <option value="all">Todas las fechas</option>
                  <option value="today">Hoy</option>
                  <option value="week">Últimos 7 días</option>
                  <option value="range">Elegir fechas</option>
                </select>
              </label>
              {period === 'range' && (
                <>
                  <label>
                    Desde
                    <input
                      type="date"
                      value={from}
                      max={today}
                      onChange={(e) => setFrom(e.target.value)}
                    />
                  </label>
                  <label>
                    Hasta
                    <input
                      type="date"
                      value={to}
                      max={today}
                      onChange={(e) => setTo(e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            <button
              className="secondary"
              disabled={busy || !result?.unread_filtered}
              onClick={() => read()}
            >
              <CheckCheck size={16} />{' '}
              {filtered ? 'Marcar como leído todo lo filtrado' : 'Marcar todo como leído'}
            </button>
          </div>
          {hiddenUnread > 0 && (
            <p className="alert-hidden">
              {hiddenUnread === 1
                ? 'Hay 1 notificación sin leer fuera de este filtro.'
                : `Hay ${hiddenUnread} notificaciones sin leer fuera de este filtro.`}{' '}
              <button className="link" onClick={clear}>
                Ver todas
              </button>
            </p>
          )}
        </>
      )}
      {!days.length && !loading && !error && (
        <Empty
          text={
            filtered && !offline
              ? 'No hay notificaciones con este filtro.'
              : 'No hay notificaciones.'
          }
        />
      )}
      {!days.length && loading && <p className="muted">Cargando notificaciones…</p>}
      {days.map((d) => (
        <section key={d.date} className="alert-day" aria-label={dayLabel(d.date)}>
          <h3>{dayLabel(d.date)}</h3>
          <ul>
            {d.items.map((a) => {
              const Icon = alertIcons[a.kind] || Bell;
              const name = users.find((u) => u.id === a.user_id)?.name;
              const named = name && a.message.startsWith(name);
              const amount = a.amount_cents == null ? null : BigInt(a.amount_cents);
              const important = importantAlerts.includes(a.kind);
              const source = alertSources[a.kind],
                sourceDate = (a.business_date || '').slice(0, 10);
              return (
                <li
                  key={a.id}
                  className={`alert-card alert-${a.kind}${a.read_at ? '' : ' unread'}${important ? ' important' : ''}`}
                >
                  <span className="alert-icon" aria-hidden="true">
                    <Icon size={18} />
                  </span>
                  <div className="alert-body">
                    <span className="alert-kind">
                      {alertKinds[a.kind] || a.kind}
                      {important && <b>Importante</b>}
                      {!a.read_at && <em>Nueva</em>}
                    </span>
                    <p>
                      {named ? (
                        <>
                          <strong>{name}</strong>
                          {a.message.slice(name.length)}
                        </>
                      ) : (
                        a.message
                      )}
                    </p>
                    {source && sourceDate && (!since || sourceDate >= since) && (
                      <button className="link" onClick={() => onOpen(source[0], sourceDate)}>
                        {source[1]} <ChevronRight size={14} />
                      </button>
                    )}
                  </div>
                  <div className="alert-side">
                    {amount != null && (
                      <strong className="alert-amount">
                        {amount < 0n ? '−' : '+'}
                        {money(amount < 0n ? -amount : amount)}
                      </strong>
                    )}
                    <time dateTime={a.occurred_at}>{clockHour(a.occurred_at, zone)}</time>
                  </div>
                  {!a.read_at && !offline && (
                    <button
                      className="secondary alert-read"
                      disabled={busy}
                      aria-label={`Marcar como leída: ${a.message}`}
                      title="Marcar como leída"
                      onClick={() => read([a.id])}
                    >
                      <Check size={16} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {!offline && result && result.items.length > 0 && (
        <div className="alert-more">
          <span className="muted">
            Mostrando {result.items.length} de {result.total}
          </span>
          {result.next && (
            <button className="secondary" disabled={loading} onClick={more}>
              <ChevronDown size={16} />
              {loading ? 'Cargando…' : `Mostrar ${Math.min(MORE_ALERTS, remaining)} más`}
            </button>
          )}
        </div>
      )}
    </Card>
  );
}
function CutsPanel({
  cuts,
  since,
  users,
  today,
  zone,
  registerCount,
  initialDate,
  branchId,
  online,
  onManual,
  onEdit,
}: {
  cuts: any[];
  branchId: string;
  online: boolean;
  onEdit: (values: Record<string, string>) => Promise<void>;
  since?: string;
  // Opened from a notification: starts on that day instead of yesterday.
  initialDate?: string;
  users: any[];
  today: string;
  zone: string;
  registerCount: number;
  onManual: (values: Record<string, string>) => Promise<void>;
}) {
  const yesterday = addDays(today, -1);
  const [adding, setAdding] = useState(false);
  // The cut being corrected, and the one whose corrections are listed.
  const [editing, setEditing] = useState<string | null>(null),
    [history, setHistory] = useState<{ id: string; items: any[] | null; error: string } | null>(
      null,
    );
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name || '—';
  const pesos = (v: string) => (Number(BigInt(v || '0')) / 100).toFixed(2);
  async function openHistory(id: string) {
    setHistory({ id, items: null, error: '' });
    try {
      const r = await request(`/cuts/${id}/edits?branch_id=${branchId}`);
      setHistory((h) => (h?.id === id ? { id, items: r.items, error: '' } : h));
    } catch (e) {
      setHistory((h) => (h?.id === id ? { id, items: [], error: (e as Error).message } : h));
    }
  }
  const editedCut = cuts.find((c) => c.id === editing);
  const historyCut = cuts.find((c) => c.id === history?.id);
  const people = users
    .filter((u) => u.active && !u.deleted_at && u.role !== 'superadmin')
    .sort((x, y) => x.name.localeCompare(y.name, 'es'));
  const [from, setFrom] = useState(initialDate || ''),
    [to, setTo] = useState(initialDate || '');
  const ranged = !!from && !!to;
  const start = ranged ? (from <= to ? from : to) : yesterday,
    end = ranged ? (from <= to ? to : from) : yesterday;
  const shown = cuts
    .filter((c) => c.business_date.slice(0, 10) >= start && c.business_date.slice(0, 10) <= end)
    .sort(
      (x, y) =>
        y.business_date.localeCompare(x.business_date) || x.label.localeCompare(y.label, 'es'),
    );
  const total = (field: string) =>
    shown.reduce((sum, c) => sum + BigInt(c[field] || c.difference || '0'), 0n);
  const label = (date: string) =>
    new Intl.DateTimeFormat('es-MX', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${date}T12:00:00Z`));
  return (
    <Card
      title="Cortes"
      subtitle={
        start === end ? `Cortes del ${label(start)}` : `Del ${label(start)} al ${label(end)}`
      }
    >
      <div className="manual-cut-toggle">
        <button className="secondary" onClick={() => setAdding(!adding)}>
          {adding ? 'Cancelar captura' : 'Agregar corte pasado'}
        </button>
      </div>
      {adding && (
        <div className="manual-cut">
          <p>
            Para cuando un empleado olvidó capturar su corte. Queda registrado que lo capturaste tú
            y entra a caja general igual que un corte normal.
          </p>
          <Form
            label="Guardar corte"
            fields={[
              {
                name: 'user_id',
                label: 'Empleado',
                options: people.map((u) => ({ value: u.id, label: u.name })),
              },
              { name: 'business_date', label: 'Fecha del turno', type: 'date', value: yesterday },
              {
                name: 'label',
                label: 'Turno',
                options: [
                  { value: 'Mañana', label: 'Mañana' },
                  { value: 'Tarde', label: 'Tarde' },
                ],
              },
              {
                name: 'register_number',
                label: 'Caja',
                options: Array.from({ length: registerCount }, (_, i) => ({
                  value: String(i + 1),
                  label: `Caja ${i + 1}`,
                })),
              },
              { name: 'sales', label: 'Ventas totales · MXN', type: 'number' },
              { name: 'card', label: 'Pagos con tarjeta · MXN', type: 'number' },
              { name: 'declared', label: 'Efectivo contado de ventas · MXN', type: 'number' },
              { name: 'note', label: 'Nota (opcional)', optional: true, multiline: true },
            ]}
            review={(v) => cutWarnings(cutCents(v), lastCut(cuts, v.user_id))}
            onSubmit={async (v) => {
              await onManual(v);
              setAdding(false);
            }}
          />
        </div>
      )}
      {editedCut && (
        <div className="manual-cut cut-edit" key={editedCut.id}>
          <h3>
            Corregir corte de {nameOf(editedCut.user_id)} · {editedCut.business_date.slice(0, 10)} ·{' '}
            {editedCut.label}
          </h3>
          <p>
            Cambia solo lo que esté mal. El corte queda con los datos nuevos, se guarda lo que tenía
            antes, Caja general recibe la diferencia como un movimiento aparte y el
            superadministrador recibe una notificación.
          </p>
          <Form
            label="Guardar corrección"
            fields={[
              {
                name: 'register_number',
                label: 'Caja',
                value: String(editedCut.register_number),
                options: Array.from(
                  { length: Math.max(registerCount, Number(editedCut.register_number)) },
                  // A cut of the administrators' virtual register keeps its number.
                  (_, i) => ({
                    value: String(i + 1),
                    label: i === registerCount ? `Caja virtual ${i + 1}` : `Caja ${i + 1}`,
                  }),
                ),
              },
              {
                name: 'sales',
                label: 'Ventas totales · MXN',
                type: 'number',
                value: pesos(editedCut.sales_cents),
              },
              {
                name: 'card',
                label: 'Pagos con tarjeta · MXN',
                type: 'number',
                value: pesos(editedCut.card_cents),
              },
              {
                name: 'declared',
                label: 'Efectivo contado de ventas · MXN',
                type: 'number',
                value: pesos(editedCut.declared_cents),
              },
              {
                name: 'note',
                label: 'Nota del corte (opcional)',
                optional: true,
                multiline: true,
                value: editedCut.note || '',
              },
              {
                name: 'reason',
                label: 'Motivo de la corrección',
                multiline: true,
                placeholder: 'Ej. el cajero capturó mal la tarjeta',
              },
            ]}
            review={(v) => {
              const now = cutCents(v);
              // Correcting only the register or the note does not question the amounts again.
              return (Object.keys(now) as (keyof typeof now)[]).every(
                (k) => now[k] === String(editedCut[k]),
              )
                ? []
                : cutWarnings(now);
            }}
            onSubmit={async (v) => {
              await onEdit({ ...v, cut_id: editedCut.id });
              setEditing(null);
              if (history?.id === editedCut.id) void openHistory(editedCut.id);
            }}
          >
            <button type="button" className="secondary" onClick={() => setEditing(null)}>
              Cancelar
            </button>
          </Form>
        </div>
      )}
      {historyCut && history && (
        <div className="manual-cut cut-history">
          <h3>
            Correcciones del corte de {nameOf(historyCut.user_id)} ·{' '}
            {historyCut.business_date.slice(0, 10)} · {historyCut.label}
          </h3>
          {history.error && <div className="error">{history.error}</div>}
          {!history.items && <p className="muted">Cargando…</p>}
          {history.items && !history.items.length && !history.error && (
            <p className="muted">Este corte no tiene correcciones.</p>
          )}
          {history.items && history.items.length > 0 && (
            <ol>
              {history.items.map((e) => (
                <li key={e.id}>
                  <strong>
                    {time(e.edited_at, zone)} · {e.actor}
                  </strong>
                  <span>{editSummary(e.before, e.after)}</span>
                  <span className="muted">Motivo: {e.reason}</span>
                </li>
              ))}
            </ol>
          )}
          <button className="secondary" onClick={() => setHistory(null)}>
            Cerrar
          </button>
        </div>
      )}
      <div className="cuts-range">
        <label>
          Desde
          <input
            type="date"
            value={from}
            min={since}
            max={today}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          Hasta
          <input
            type="date"
            value={to}
            min={since}
            max={today}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <button
          className="secondary"
          disabled={!from && !to}
          onClick={() => {
            setFrom('');
            setTo('');
          }}
        >
          Ver solo ayer
        </button>
      </div>
      <p className="muted">
        Aquí se ven los cortes de los últimos 15 días. Los anteriores están en Reportes › Ventas y
        cortes.
      </p>
      {(from || to) && !ranged && (
        <p className="muted">
          Elige las dos fechas para ver el rango. Mientras tanto se muestra ayer.
        </p>
      )}
      <Table
        headers={[
          'Fecha',
          'Turno',
          'Empleado',
          'Ventas',
          'Tarjeta',
          'Contado',
          'Diferencia',
          'Nota',
          '',
        ]}
        rows={shown.map((c) => [
          c.business_date.slice(0, 10),
          c.label,
          nameOf(c.user_id),
          money(c.sales_cents),
          money(c.card_cents),
          money(c.declared_cents),
          money(c.difference_cents || c.difference || '0'),
          <div>
            {c.edited_at && (
              <button
                className="badge amber-badge cut-edited"
                title="Ver correcciones"
                disabled={!online}
                onClick={() => void openHistory(c.id)}
              >
                Corregido
              </button>
            )}
            {c.note || ''}
          </div>,
          <button
            className="secondary cut-fix"
            disabled={!online}
            title={online ? undefined : 'Necesitas conexión para corregir un corte'}
            onClick={() => {
              setAdding(false);
              setEditing(c.id);
            }}
          >
            Corregir
          </button>,
        ])}
      />
      <div className="cuts-total" aria-live="polite">
        <strong>
          Suma de {shown.length} corte{shown.length === 1 ? '' : 's'}
        </strong>
        <span>Ventas {money(total('sales_cents'))}</span>
        <span>Tarjeta {money(total('card_cents'))}</span>
        <span>Contado {money(total('declared_cents'))}</span>
        <span>Diferencia {money(total('difference_cents'))}</span>
      </div>
    </Card>
  );
}
// "ventas $1,000.00 → $1,200.00; tarjeta …" from the values kept by a correction.
function editSummary(before: any, after: any) {
  const parts: string[] = [];
  if (before.register_number !== after.register_number)
    parts.push(`Caja ${before.register_number} → ${after.register_number}`);
  for (const [field, name] of [
    ['sales_cents', 'Ventas'],
    ['card_cents', 'Tarjeta'],
    ['declared_cents', 'Contado'],
    ['difference_cents', 'Diferencia'],
  ])
    if (String(before[field]) !== String(after[field]))
      parts.push(`${name} ${money(before[field])} → ${money(after[field])}`);
  if ((before.note || '') !== (after.note || ''))
    parts.push(`Nota «${before.note || '—'}» → «${after.note || '—'}»`);
  return parts.join(' · ');
}
function Table({
  headers,
  rows,
  empty,
}: {
  headers: string[];
  rows: ReactNode[][];
  empty?: string;
}) {
  return rows.length ? (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <Empty text={empty} />
  );
}
const adminNav = [
  ['Inicio', LayoutDashboard],
  ['Usuarios', Users],
  ['Horarios', CalendarDays],
  ['Gestionar tareas', ClipboardCheck],
  ['Reportes', BarChart3],
  ['Métricas', TrendingUp],
  ['Notificaciones', Bell],
  ['Productos', Package],
  ['Inventario', Boxes],
  ['Pedidos', Bike],
  ['Cortes', Receipt],
  ['Caja general', Wallet],
  ['Configuración', Settings],
] as const;
const employeeNav = [
  ['Horario', CalendarDays],
  ['Ventas', ShoppingCart],
  ['Pedidos', Bike],
  ['Productos', Package],
  ['Inventario', Boxes],
  ['Tareas', ClipboardCheck],
  ['Caja proveedores', Wallet],
  ['Faltantes', PackageX],
  ['Mi corte', Receipt],
] as const;
const labels: Record<string, string> = {
  superadmin: 'Superadministrador',
  admin: 'Administrador',
  employee: 'Empleado',
};
const refusedMessage =
  'Volvió Internet, pero tu usuario o contraseña cambiaron. Cierra sesión y vuelve a entrar para seguir. Lo que ya guardaste se conserva.';
const registerLabel = (number: number | string, count: number) =>
  Number(number) > count ? `Caja virtual ${number}` : `Caja ${number}`;
// Registers someone can pick: the free ones of the store (all of them while nobody holds
// any), and, for administrators, the virtual register after them (4 when the store has 3) only when all are
// taken.
// The one they already hold always stays in the list.
function freeRegisters(
  count: number,
  taken: number[] | null,
  current: number | null,
  offline = false,
) {
  const real = Array.from({ length: count }, (_, i) => i + 1);
  const free = taken ? real.filter((n) => !taken.includes(n) || n === current) : real;
  const full = !!taken && real.every((n) => taken.includes(n));
  const list = free.map((n) => ({ number: n, virtual: false }));
  // Without Internet nobody knows which are taken, so all of them and the virtual one are offered.
  if (offline || (full && !taken.includes(count + 1)) || current === count + 1)
    list.push({ number: count + 1, virtual: true });
  return list;
}
// The employee's register list. Someone else may take a register while it is open: the choice is then
// cleared, never moved to another register.
function RegisterPicker({
  options,
  full,
  onOpen,
  onSubmit,
}: {
  options: { value: string; label: string }[];
  full: boolean;
  onOpen: () => void;
  onSubmit: (number: number) => Promise<void>;
}) {
  const [chosen, setChosen] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    id = useId();
  const value = options.some((o) => o.value === chosen) ? chosen : '';
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await onSubmit(Number(value));
        } catch (e) {
          setError((e as Error).message);
          onOpen();
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="fields">
        <div className="field">
          <label htmlFor={id}>Selecciona tu caja</label>
          <select
            id={id}
            required
            value={value}
            onFocus={onOpen}
            onPointerDown={onOpen}
            onChange={(e) => setChosen(e.target.value)}
          >
            <option value="" disabled>
              Seleccionar…
            </option>
            {options.map((o) => (
              <option value={o.value} key={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {full && !options.length && (
        <div className="notice warning" role="status">
          Todas las cajas están ocupadas. Espera a que se libere una o pide a un administrador que
          la libere en Configuración.
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <button className="primary" disabled={busy || !value}>
        {busy ? 'Guardando…' : 'Entrar a esta caja'}
      </button>
    </form>
  );
}
// Only administrators open these: their code loads the first time, not at every sign-in.
const Reports = lazy(() => import('./Reports')),
  Metrics = lazy(() => import('./Metrics'));
export default function App() {
  const [user, setUser] = useState<User | null>(null),
    [loginBranches, setLoginBranches] = useState<{ id: string; name: string }[]>([]),
    [deletingUser, setDeletingUser] = useState<any>(null),
    [branches, setBranches] = useState<any[]>([]),
    [branchId, setBranchId] = useState(''),
    [registerNumber, setRegisterNumber] = useState<number | null>(null),
    [registerPicked, setRegisterChosen] = useState(false),
    [adminMenuOpen, setAdminMenuOpen] = useState(true),
    [allBranches, setAllBranches] = useState<any[]>([]),
    [deletingBranch, setDeletingBranch] = useState<any>(null),
    [newRegisterCount, setNewRegisterCount] = useState(1),
    [addingSupplier, setAddingSupplier] = useState(false),
    [occupiedRegisters, setOccupiedRegisters] = useState<any[]>([]),
    // Registers that other sessions hold, for the administrator's register list; null if unknown.
    [takenRegisters, setTakenRegisters] = useState<number[] | null>(null),
    // Set while the server has not confirmed the register, chosen without Internet: '' until it is
    // asked, then why it said no. Selling continues either way; null when it is confirmed.
    [unclaimed, setUnclaimed] = useState<string | null>(null),
    [releasingRegister, setReleasingRegister] = useState<number | null>(null),
    [data, setData] = useState<any>(null),
    [page, setPage] = useState('Inicio'),
    [pending, setPending] = useState<Pending[]>([]),
    [online, setOnline] = useState(navigator.onLine),
    [message, setMessage] = useState(''),
    // The ticket just paid at the supplier register, to offer its photo and capture right away.
    [lastTicket, setLastTicket] = useState<TicketInfo | null>(null),
    [busy, setBusy] = useState(false),
    [mobile, setMobile] = useState(false),
    [prepared, setPrepared] = useState(false),
    [deviceId, setDeviceId] = useState(''),
    [loginNotice, setLoginNotice] = useState(''),
    [sessionEnd, setSessionEnd] = useState<number | null>(null),
    [openStaff, setOpenStaff] = useState<string | null>(null),
    [showTasks, setShowTasks] = useState(false),
    [now, setNow] = useState(Date.now()),
    [jump, setJump] = useState<{ page: string; date: string } | null>(null);
  useEffect(() => {
    if (jump && jump.page !== page) setJump(null);
  }, [page]);
  const currentScope = useRef({ user: user?.id, branch: branchId }),
    refreshGeneration = useRef(0);
  currentScope.current = { user: user?.id, branch: branchId };
  const notify = (e: unknown) => {
    // The server ended this session (9 hours, password change or deactivation): go back to sign-in.
    if (e instanceof ApiError && e.code === 'UNAUTHENTICATED' && hasOnlineSession()) {
      void endSession('Tu sesión terminó. Inicia sesión de nuevo.');
      return;
    }
    setMessage(e instanceof Error ? e.message : String(e));
  };
  async function refresh(remote = true) {
    if (!user || !branchId) return;
    const generation = ++refreshGeneration.current,
      userId = user.id;
    const loaded = await snapshot(user, branchId, remote);
    const loadedPending = await listPending();
    if (
      currentScope.current.user !== userId ||
      currentScope.current.branch !== branchId ||
      refreshGeneration.current !== generation
    )
      return;
    setData(loaded);
    setPending(loadedPending);
  }
  const unsent = pending.some((p) => p.state !== 'needs_review' && p.state !== 'confirmed');
  const live = useRef({ online, registerNumber, unclaimed, unsent });
  live.current = { online, registerNumber, unclaimed, unsent };
  const phone = usePhone();
  // After working without Internet: opens the session again and asks the server for the register.
  async function goOnline() {
    if (!user || !branchId) return;
    const mine = () =>
      currentScope.current.user === user.id && currentScope.current.branch === branchId;
    if (!hasOnlineSession()) {
      const session = await reconnect();
      if (!session || !mine()) return;
      setSessionEnd(session.sessionEnd);
      const list = await request('/branches');
      await db.caches.put({ id: `branches:${user.id}`, value: list });
      if (!mine()) return;
      setBranches(list);
    }
    const { registerNumber: register, unclaimed: waiting } = live.current;
    if (waiting === null) return;
    try {
      if (register != null) {
        const result = await selectRegister(register, true, branchId);
        const device = (await getDevice(branchId)).id;
        if (!mine() || live.current.registerNumber !== register) return;
        setPrepared(result.prepared);
        setDeviceId(device);
      } else if (user.role !== 'employee')
        await request('/registers/select', { branch_id: branchId, register_number: null });
      if (mine()) setUnclaimed(null);
    } catch (e) {
      if (!(e instanceof ApiError) || e.code === 'NETWORK') throw e;
      if (mine()) setUnclaimed(e.message);
    }
  }
  async function synchronize() {
    // Offline, syncing falls back to the saved copy without an error; that must not mark the app
    // as connected, or an employee who signed in offline would be asked to sign in again.
    if (!navigator.onLine) {
      setOnline(false);
      return;
    }
    // The modem may be on without Internet: ask first, without holding the screen.
    if (!live.current.online && !(await probe())) return;
    setBusy(true);
    try {
      // What was captured without Internet goes first, the entry among it.
      await sync().catch((e) => {
        if (e instanceof ApiError && e.code === 'NETWORK') throw e;
        notify(e);
      });
      await goOnline();
      await refresh();
      // The connection may have dropped while syncing: report the state it ends in.
      setOnline(navigator.onLine && serverReached());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK') setOnline(false);
      else notify(e);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (user && branchId) {
      // Without Internet, straight to the saved copy instead of waiting for the server.
      refresh(live.current.online).catch(notify);
    }
  }, [user, branchId]);
  useEffect(() => {
    const listener = () => {
      // Back in the network is not yet back online: synchronize finds out.
      if (!navigator.onLine || !user) setOnline(navigator.onLine);
      if (navigator.onLine && user) synchronize();
    };
    window.addEventListener('online', listener);
    window.addEventListener('offline', listener);
    window.addEventListener('focus', listener);
    // Nobody is looking at a hidden window: it keeps sending what is still on the device but
    // does not ask for the data of the screens, and catches up as soon as it is seen again.
    const seen = () => {
      if (document.hidden) return;
      setNow(Date.now());
      listener();
    };
    document.addEventListener('visibilitychange', seen);
    const interval = setInterval(() => {
      setNow(Date.now());
      if (!user) return;
      if (!document.hidden || live.current.unsent) synchronize();
      // The supplier register still answers when an administrator asks for it to be handed over.
      else if (live.current.online) sync().catch(() => {});
    }, 30_000);
    return () => {
      window.removeEventListener('online', listener);
      window.removeEventListener('offline', listener);
      window.removeEventListener('focus', listener);
      document.removeEventListener('visibilitychange', seen);
      clearInterval(interval);
    };
  }, [user, branchId]);
  useEffect(() => {
    if (
      user &&
      user.role !== 'employee' &&
      registerNumber == null &&
      employeeNav.some(([label]) => label === page) &&
      !adminNav.some(([label]) => label === page)
    )
      setPage('Inicio');
  }, [user, registerNumber, page]);
  const store = user
    ? storeKeyOf(branches.find((x) => x.id === branchId)?.name || data?.branch?.name)
    : rememberedStore();
  useEffect(() => {
    document.documentElement.dataset.store = store;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', storeColors[store] || storeColors['']);
    if (user && store)
      try {
        localStorage.setItem('shifttrack-store', store);
      } catch {
        /* La apariencia recordada es solo una comodidad. */
      }
  }, [store, user]);
  useEffect(() => {
    if (!mobile) return;
    const close = (event: KeyboardEvent) => event.key === 'Escape' && setMobile(false);
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [mobile]);
  useEffect(() => {
    if (user?.role === 'superadmin' && page === 'Configuración')
      request('/branches?include_archived=true').then(setAllBranches).catch(notify);
    if (user && user.role !== 'employee' && page === 'Configuración' && branchId)
      request(`/registers?branch_id=${branchId}`).then(setOccupiedRegisters).catch(notify);
  }, [user, page, branchId]);
  async function loadTakenRegisters() {
    if (!user || !branchId || !online || !hasOnlineSession()) return;
    let taken: number[] | null = null;
    try {
      const device = (await getDevice(branchId)).id;
      const rows = await request(`/registers?branch_id=${branchId}&device_id=${device}`);
      taken = rows.filter((r: any) => !r.mine).map((r: any) => Number(r.register_number));
    } catch {
      /* Without the list every register is offered; the server still refuses a taken one. */
    }
    if (currentScope.current.user === user.id && currentScope.current.branch === branchId)
      setTakenRegisters(taken);
  }
  useEffect(() => {
    setTakenRegisters(null);
    // An employee already in a register does not change it here.
    if (user?.role === 'employee' && registerPicked) return;
    loadTakenRegisters();
    const timer = setInterval(() => !document.hidden && loadTakenRegisters(), 30_000);
    return () => clearInterval(timer);
  }, [user, branchId, online, registerPicked]);
  useEffect(() => {
    if (!user || !registerNumber || !online || unclaimed !== null || !hasOnlineSession()) return;
    let cancelled = false;
    const renew = async () => {
      try {
        await request('/registers/heartbeat', {
          register_number: registerNumber,
          branch_id: branchId,
        });
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === 'NETWORK') setOnline(false);
        // Only a real answer takes the register away, not a passing failure of the server.
        else if (!isTemporary(e)) {
          setRegisterNumber(null);
          setRegisterChosen(false);
          setMessage((e as Error).message);
        }
      }
    };
    renew();
    const interval = setInterval(renew, 30_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [user, branchId, registerNumber, online, unclaimed]);
  // A new version of the application enters only while nobody is signed in.
  useEffect(() => (user ? holdUpdates() : updateWhenIdle()), [!user]);
  const orders = useOrders(user ? branchId : undefined, !!data?.delivery_enabled, online);
  async function signIn(values: Record<string, string>) {
    let result;
    try {
      result = await login(values.username, values.password, values.branch_id || undefined);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'BRANCH_REQUIRED')
        setLoginBranches(error.details.branches);
      throw error;
    }
    setLoginBranches([]);
    setLoginNotice('');
    setSessionEnd(result.sessionEnd);
    setRegisterNumber(null);
    setRegisterChosen(false);
    setUnclaimed(null);
    setData(null);
    // Known before the screen loads its data.
    setOnline(!result.offline);
    if (result.offline) await clockIn(result.user, result.user.branch_id!).catch(notify);
    setUser(result.user);
    setPrepared(result.prepared);
    setDeviceId((await getDevice()).id);
    setPage(result.user.role === 'employee' ? 'Horario' : 'Inicio');
    let list;
    if (result.offline) {
      const cached = (await db.caches.get(`branches:${result.user.id}`))?.value;
      list = cached || [];
    } else {
      list = await request('/branches');
      await db.caches.put({ id: `branches:${result.user.id}`, value: list });
    }
    setBranches(list);
    setBranchId(result.user.branch_id || list[0]?.id || '');
    setPending(await listPending());
  }
  async function endSession(notice: string) {
    await signOut();
    setLoginNotice(notice);
  }
  async function signOut() {
    // With Internet the server records the exit; without it, this computer does.
    if (user && !online) await clockOut(user, branchId).catch(() => {});
    await logout();
    setUnclaimed(null);
    setSessionEnd(null);
    setLoginNotice('');
    setRegisterNumber(null);
    setUser(null);
    setData(null);
    setPrepared(false);
    setMessage('');
  }
  async function mutate(path: string, values: any) {
    await request(path, { ...values, branch_id: branchId });
    await refresh();
    setMessage('Registro guardado correctamente.');
  }
  async function openPhoto(mediaId: string) {
    try {
      const local = await db.media.get(mediaId);
      const url = local ? URL.createObjectURL(local.blob) : await imageUrl(mediaId, branchId);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      notify(e);
    }
  }
  async function command(type: Command['type'], values: Record<string, string>, photo?: Blob) {
    if (reconnectRefused()) throw new Error(refusedMessage);
    if (!registerNumber || !prepared)
      throw new Error('Selecciona una caja con conexión para registrar movimientos.');
    await enqueue(type, values, user!, branchId, photo);
    await refresh(false);
    setMessage('Registro guardado correctamente.');
    synchronize();
  }
  // A sale is saved on this device first, like every capture, and sent when there is connection.
  async function sell(values: Record<string, string>) {
    if (reconnectRefused()) throw new Error(refusedMessage);
    if (!registerNumber || !prepared)
      throw new Error('Selecciona una caja con conexión para registrar ventas.');
    await enqueue('sale.create', values, user!, branchId);
    await refresh(false);
    void synchronize();
  }
  const expired = !!expiresAt() && Date.parse(expiresAt()!) <= now;
  // Sessions close by themselves after 9 hours, in case someone forgets to sign out.
  useEffect(() => {
    if (user && sessionEnd && now >= sessionEnd)
      void endSession('Tu sesión se cerró automáticamente después de 9 horas.');
  }, [now, sessionEnd, user]);
  if (!user)
    return (
      <div className="login-page">
        <div className="login-brand">
          <div className="brand-icon">
            <Store size={30} />
          </div>
          <h1>
            Mostrador <span>2.0</span>
          </h1>
          <p>Tu operación, en orden.</p>
          {store && <span className="store-tag">{storeNames[store]}</span>}
        </div>
        <div className="login-card">
          <h2>Bienvenido</h2>
          <p>Ingresa con tu usuario y contraseña. Al iniciar sesión se registra tu entrada.</p>
          {loginNotice && (
            <div className="notice" role="status">
              {loginNotice}
            </div>
          )}
          <Form
            fields={[
              {
                name: 'username',
                label: 'Usuario',
                placeholder: 'Nombre de usuario',
                onChange: () => setLoginBranches([]),
              },
              { name: 'password', label: 'Contraseña', type: 'password' },
              ...(loginBranches.length
                ? [
                    {
                      name: 'branch_id',
                      label: 'Sucursal de trabajo',
                      options: loginBranches.map((b) => ({ value: b.id, label: b.name })),
                    },
                  ]
                : []),
            ]}
            onSubmit={signIn}
            label="Iniciar sesión"
          />
          <div className="login-note">
            <span className={online ? 'dot' : 'dot amber'} />
            {online ? 'Acceso conectado' : 'Sin conexión · acceso previamente preparado'}
          </div>
          <ReadyLine />
        </div>
        <p className="login-footer">Turnos · Tareas · Proveedores · Caja</p>
      </div>
    );
  const isAdmin = user.role !== 'employee',
    // Administrators go straight to the reports; they pick a register from the top bar only when needed.
    registerChosen = isAdmin || registerPicked,
    employeeOptions = (data?.users || [])
      .filter((u: any) => u.active)
      .map((u: any) => ({ value: u.id, label: u.name }));
  // Administrators only see the employee menu while they work at a register.
  const nav = employeeNav.filter(
    ([label]) =>
      (!isAdmin || registerNumber != null) &&
      // Administrators already have these in their own menu.
      (!isAdmin || !['Productos', 'Inventario', 'Pedidos'].includes(label)) &&
      (label !== 'Pedidos' || data?.delivery_enabled) &&
      (label !== 'Caja proveedores' ||
        isAdmin ||
        (prepared && suppliersPrepared() && registerNumber === data?.branch.supplier_register)),
  );
  const managementNav = adminNav.filter(
    ([label]) => label !== 'Notificaciones' || user.role === 'superadmin',
  );
  // A notification opened its source page on a date; leaving that page forgets it.
  const jumpDate = (target: string) => (jump?.page === target ? jump.date : undefined);
  const unreadAlerts: number =
    data?.alerts_unread ?? (data?.alerts || []).filter((a: any) => !a.read_at).length;
  const isManagementPage =
    page === 'Nuevo usuario' ||
    // Productos and Inventario are in both menus: for an employee they are part of the daily work.
    (managementNav.some(([label]) => label === page) &&
      (isAdmin || !nav.some(([label]) => label === page)));
  const b = data?.branch,
    deviceReady = prepared && suppliersPrepared() && registerNumber === b?.supplier_register,
    canCapture = prepared && registerNumber != null,
    // On a computer the sale takes the whole window; the arrow at the top returns to the menu.
    fullSale = page === 'Ventas' && !phone && registerChosen;
  // The balance comes from the server's totals: the list below only carries recent movements.
  const treasury = data?.treasury || [],
    cash = data?.treasury_totals
      ? BigInt(data.treasury_totals.cash_cents)
      : treasury.reduce((s: bigint, t: any) => s + BigInt(t.cash_cents), 0n),
    bank = data?.treasury_totals
      ? BigInt(data.treasury_totals.bank_cents)
      : treasury.reduce((s: bigint, t: any) => s + BigInt(t.bank_cents), 0n);
  const recentHint = 'Últimos 15 días. Lo anterior está en Reportes › Caja general.';
  const date = b ? localTime(new Date(), b.timezone).date : new Date().toISOString().slice(0, 10);
  // Tasks follow the work day (05:00 to 05:00): an afternoon shift past midnight still sees its own.
  const workDay = b ? shiftBusinessDate(new Date(now), b.timezone) : date;
  const visibleTasks = (data?.tasks || []).filter(
    (t: any) => t.user_id === user?.id && t.due_date.slice(0, 10) === workDay,
  );
  const meta: Record<string, string> = {
    Inicio: 'Un vistazo a la operación de tu sucursal.',
    Usuarios: 'Toca a una persona para ver su actividad más reciente.',
    'Nuevo usuario': 'Cuentas, permisos y conservación del historial.',
    Horarios: 'Organiza los turnos de tu equipo.',
    Horario: 'Consulta tus próximos turnos.',
    Tareas: 'Lo que hay que hacer, en un solo lugar.',
    'Gestionar tareas': 'Las tareas de cada caja y turno se asignan solas.',
    Proveedores: 'Directorio y pagos de proveedores.',
    'Caja proveedores': 'Registra pagos y consulta los tickets de proveedores.',
    'Movimientos bancarios': 'Entradas y salidas del saldo bancario por periodo.',
    'Actividad caja proveedores': 'Todos los movimientos de la caja de proveedores del día.',
    Cortes: 'Ventas, efectivo contado y diferencias.',
    Ventas: 'Venta de respaldo para cuando SICAR no está disponible.',
    Productos: isAdmin
      ? 'Alta y cambios de productos, catálogo de SICAR y ventas registradas en Mostrador.'
      : 'Da de alta, modifica o elimina productos de la sucursal.',
    Inventario: 'Escanea o busca un producto, revisa su existencia y captura lo que contaste.',
    Pedidos: 'Pedidos a domicilio de los clientes, desde que llegan hasta que se cobran.',
    'Mi corte': 'Registra el efectivo de ventas de este turno.',
    'Caja general': 'Efectivo y banco, con movimientos trazables.',
    Faltantes: 'Productos que hacen falta en la sucursal.',
    Configuración: 'Sucursales, cajas y accesos preparados.',
    Reportes: 'Elige un periodo y entra al tema que quieras revisar.',
    Métricas: 'Tendencias de la sucursal comparadas con el periodo anterior.',
  };
  const supplierForm = (
    <Form
      fields={[
        { name: 'company', label: 'Empresa' },
        { name: 'representative', label: 'Representante', optional: true },
        { name: 'phone', label: 'Teléfono', optional: true },
        { name: 'product_type', label: 'Tipo de producto', optional: true },
      ]}
      label="Agregar proveedor"
      onSubmit={async (v) => {
        await command('supplier.create', { id: crypto.randomUUID(), ...v });
        setAddingSupplier(false);
      }}
    />
  );
  return (
    <div className={`app ${isAdmin ? '' : 'employee-app'} ${fullSale ? 'full-sale' : ''}`}>
      {mobile && (
        <div className="sidebar-backdrop" aria-hidden="true" onClick={() => setMobile(false)} />
      )}
      {page !== 'Pedidos' && registerChosen && (
        <NewOrderBanner waiting={orders.waiting} onOpen={() => setPage('Pedidos')} />
      )}
      <aside className={mobile ? 'sidebar show' : 'sidebar'}>
        <div className="sidebar-brand">
          <div className="brand-icon">
            <Store size={23} />
          </div>
          <div>
            <strong>
              Mostrador <em>2.0</em>
            </strong>
            <small>{isAdmin ? 'Panel administrativo' : 'Mi espacio de trabajo'}</small>
          </div>
        </div>
        <div className="sidebar-menus">
          <p className="nav-caption">OPERACIÓN</p>
          <nav>
            {nav.map(([label, Icon]) => (
              <button
                key={label}
                className={page === label ? 'selected' : ''}
                onClick={() => {
                  setPage(label);
                  setMobile(false);
                  setMessage('');
                }}
              >
                <Icon size={18} />
                {label}
              </button>
            ))}
          </nav>
          {isAdmin && (
            <>
              <button
                className="admin-menu-toggle"
                aria-expanded={adminMenuOpen}
                onClick={() => setAdminMenuOpen(!adminMenuOpen)}
              >
                <Settings size={18} />{' '}
                {user.role === 'superadmin'
                  ? 'Menú de súper administrador'
                  : 'Menú de administrador'}
                {!adminMenuOpen && unreadAlerts > 0 && (
                  <span
                    className="nav-count"
                    aria-label={`${unreadAlerts} notificaciones sin leer`}
                  >
                    {unreadAlerts > 99 ? '99+' : unreadAlerts}
                  </span>
                )}
              </button>
              {adminMenuOpen && (
                <nav aria-label="Administración">
                  {managementNav.map(([label, Icon]) => (
                    <button
                      key={label}
                      className={
                        page === label || (label === 'Usuarios' && page === 'Nuevo usuario')
                          ? 'selected'
                          : ''
                      }
                      onClick={() => {
                        setPage(label);
                        setMobile(false);
                        setMessage('');
                      }}
                    >
                      <Icon size={18} />
                      {label}
                      {label === 'Notificaciones' && unreadAlerts > 0 && (
                        <span className="nav-count" aria-label={`${unreadAlerts} sin leer`}>
                          {unreadAlerts > 99 ? '99+' : unreadAlerts}
                        </span>
                      )}
                    </button>
                  ))}
                </nav>
              )}
            </>
          )}
        </div>
        <div className="sidebar-bottom">
          <button onClick={() => setPage('Contraseña')}>
            <KeyRound size={17} />
            Cambiar contraseña
          </button>
          <div className="profile">
            <span>
              {user.name
                .split(' ')
                .map((s) => s[0])
                .slice(0, 2)
                .join('')}
            </span>
            <div>
              <strong>{user.name}</strong>
              <small>{labels[user.role]}</small>
            </div>
          </div>
          <button onClick={signOut}>
            <LogOut size={17} />
            Cerrar sesión
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            {fullSale ? (
              <button
                className="icon-button back-to-menu"
                aria-label="Regresar al menú"
                title="Regresar al menú"
                onClick={() => setPage(isAdmin ? 'Inicio' : 'Horario')}
              >
                <ArrowLeft size={22} />
              </button>
            ) : (
              <>
                <button
                  className="icon-button mobile-menu"
                  aria-label="Abrir menú"
                  onClick={() => setMobile(!mobile)}
                >
                  <Menu />
                </button>
                <Store size={18} />
              </>
            )}
            {user.role === 'superadmin' ? (
              <select
                aria-label="Sucursal"
                value={branchId}
                disabled={busy}
                onChange={(e) => {
                  const next = e.target.value;
                  if (!online) {
                    setMessage('Conecta a Internet para cambiar de sucursal.');
                    return;
                  }
                  setBusy(true);
                  leaveRegister(branchId, true)
                    .then(() => {
                      setRegisterNumber(null);
                      setRegisterChosen(false);
                      setUnclaimed(null);
                      setPrepared(false);
                      setBranchId(next);
                      setData(null);
                      setAddingSupplier(false);
                      setMessage('');
                    })
                    .catch(notify)
                    .finally(() => setBusy(false));
                }}
              >
                {branches.map((x) => (
                  <option value={x.id} key={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{branches.find((x) => x.id === branchId)?.name || 'Sucursal'}</strong>
            )}
          </div>
          <div className="topbar-right">
            {!isAdmin && registerNumber && <strong>Caja {registerNumber}</strong>}
            {isAdmin && (
              <select
                aria-label="Caja de trabajo"
                className="register-select"
                value={registerNumber ?? ''}
                disabled={busy && online}
                // The list follows who holds each register right when it is opened.
                onFocus={loadTakenRegisters}
                onPointerDown={loadTakenRegisters}
                onChange={(e) => {
                  const next = e.target.value ? Number(e.target.value) : null;
                  if (!online) {
                    // Any register; the server hears about it when the Internet returns.
                    (next == null ? Promise.resolve() : selectRegister(next, false, branchId))
                      .then(() => {
                        setRegisterNumber(next);
                        setUnclaimed('');
                        if (next != null) setPrepared(true);
                      })
                      .catch(notify);
                    return;
                  }
                  setBusy(true);
                  (async () => {
                    if (registerNumber != null) await leaveRegister(branchId, online);
                    setRegisterNumber(null);
                    setUnclaimed(null);
                    setPrepared(false);
                    if (next != null) {
                      const result = await selectRegister(next, online, branchId);
                      setRegisterNumber(next);
                      setPrepared(result.prepared);
                      setDeviceId((await getDevice(branchId)).id);
                      await refresh(online);
                    }
                  })()
                    .catch(notify)
                    .finally(() => {
                      setBusy(false);
                      loadTakenRegisters();
                    });
                }}
              >
                <option value="">Sin caja</option>
                {freeRegisters(
                  b?.register_count || branches.find((x) => x.id === branchId)?.register_count || 1,
                  takenRegisters,
                  registerNumber,
                  !online,
                ).map((n) => (
                  <option value={n.number} key={n.number}>
                    {n.virtual ? `Caja virtual ${n.number}` : `Caja ${n.number}`}
                    {n.number === b?.supplier_register ? ' · Proveedores' : ''}
                  </option>
                ))}
              </select>
            )}
            <span
              className={`connection ${online ? '' : 'offline'}`}
              title={online ? 'Conectado' : 'Sin conexión'}
            >
              {online ? <Wifi size={15} /> : <WifiOff size={15} />}{' '}
              <span className="connection-label">{online ? 'Conectado' : 'Sin conexión'}</span>
            </span>
            <button
              className="icon-button"
              title="Sincronizar y actualizar"
              aria-label="Sincronizar y actualizar"
              disabled={busy}
              onClick={synchronize}
            >
              <RefreshCw size={17} className={busy ? 'spin' : ''} />
            </button>
          </div>
        </header>
        <ErrorBoundary page={page}>
          {registerChosen && b && page === 'Inicio' ? (
            <div className="page-heading home-heading">
              {/* The page name stays for screen readers; on screen only the greeting and date. */}
              <h1 className="visually-hidden">Inicio</h1>
              <p className="greeting">{shortGreeting(user.name, b.timezone)}</p>
              <span className="today-label">
                {new Intl.DateTimeFormat('es-MX', {
                  day: 'numeric',
                  month: 'long',
                  timeZone: b.timezone,
                }).format(new Date(now))}
              </span>
            </div>
          ) : (
            <div className="page-heading">
              <div>
                <span className="eyebrow">
                  {isManagementPage ? 'ADMINISTRACIÓN' : 'OPERACIÓN DIARIA'}
                </span>
                <h1>{!registerChosen ? 'Selecciona la caja en la que estás' : page}</h1>
                {registerChosen && b && (page === 'Horario' || page === 'Inicio') ? (
                  <p className="greeting">{greetingFor(user.name, b.timezone)}</p>
                ) : (
                  <p>{meta[page]}</p>
                )}
              </div>
              <span className="date-label">
                {new Intl.DateTimeFormat('es-MX', {
                  dateStyle: 'medium',
                  timeZone: b?.timezone || 'America/Chihuahua',
                }).format(new Date())}
              </span>
            </div>
          )}
          {message && (
            <div className="notice" role="status">
              {message}
              <button aria-label="Cerrar aviso" onClick={() => setMessage('')}>
                ×
              </button>
            </div>
          )}
          {b?.active === false && (
            <div className="notice">
              Esta sucursal fue eliminada. Estás consultando su historial; no se permiten nuevas
              operaciones.
            </div>
          )}
          {(b?.pause_token || b?.local_paused) && (
            <div className="notice">
              Caja proveedores detenida para corrección administrativa. Sincroniza para confirmar
              pendientes y recibir la nueva versión.
            </div>
          )}
          {expired && (
            <div className="error">
              Acceso offline vencido. Inicia sesión con conexión para renovarlo. Tus pendientes se
              conservan.
            </div>
          )}
          {reconnectRefused() && (
            <div className="notice warning" role="alert">
              {refusedMessage}
            </div>
          )}
          {!!registerNumber && online && unclaimed && (
            <div className="notice warning" role="status">
              {unclaimed} Tú puedes seguir vendiendo: tus ventas se guardan como Caja{' '}
              {registerNumber}.
            </div>
          )}
          {!!registerNumber && !prepared && (
            <div className="notice">
              Este equipo aún no tiene tu acceso offline preparado. Puedes consultar horarios y
              iniciar sesión con conexión, que registra tu entrada. Para habilitar las capturas
              operativas, usa un equipo registrado por el dueño en tu misma sucursal.
            </div>
          )}
          {pending.length > 0 && (
            <details className="pending-panel">
              <summary>
                {pending.some((x) => x.state === 'needs_review' || x.state === 'blocked')
                  ? 'Hay operaciones que requieren revisión'
                  : `${pending.length} registro(s) guardado(s) correctamente`}
              </summary>
              {pending.map((x) => {
                const label = auditActions[x.command.type] || x.command.type,
                  when = new Intl.DateTimeFormat('es-MX', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                    timeZone: data?.branch?.timezone || 'America/Chihuahua',
                  }).format(new Date(x.command.occurred_at));
                return (
                  <div key={x.id} className="pending-item">
                    <strong>{label}</strong>
                    <span>
                      {x.state === 'needs_review'
                        ? 'Requiere revisión'
                        : x.state === 'blocked'
                          ? 'Dependencia pendiente'
                          : 'Pendiente'}{' '}
                      · {when}
                      {x.message ? ` · ${x.message}` : ''}
                    </span>
                    {x.state === 'needs_review' &&
                      (isAdmin ? (
                        <button
                          className="danger-link"
                          disabled={!online || busy}
                          title={online ? undefined : 'Conecta a Internet para descartar.'}
                          onClick={async () => {
                            if (
                              !window.confirm(
                                `¿Descartar «${label}» del ${when}?\n\nEl servidor la rechazó y no se aplicó. Se descargará un respaldo de esta captura. Si el movimiento sí ocurrió, vuelve a capturarlo.`,
                              )
                            )
                              return;
                            const a = document.createElement('a');
                            a.href = URL.createObjectURL(
                              new Blob([JSON.stringify(x, null, 2)], {
                                type: 'application/json',
                              }),
                            );
                            a.download = `mostrador-descartada-${x.id}.json`;
                            a.click();
                            URL.revokeObjectURL(a.href);
                            setBusy(true);
                            try {
                              await discardPending(x.id);
                              // The server's state replaces this device's projection of the discarded capture.
                              await refresh();
                              setMessage('Captura descartada. Revisa el estado actual de la caja.');
                            } catch (error) {
                              notify(error);
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Descartar
                        </button>
                      ) : (
                        <small>
                          Un administrador puede revisarla y descartarla en este equipo.
                        </small>
                      ))}
                  </div>
                );
              })}
              <button
                className="secondary"
                onClick={() => {
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(
                    new Blob([JSON.stringify(pending, null, 2)], { type: 'application/json' }),
                  );
                  a.download = 'mostrador-pendientes.json';
                  a.click();
                  URL.revokeObjectURL(a.href);
                }}
              >
                Descargar respaldo de comandos pendientes
              </button>
              <p>No incluye claves de acceso. Conserva también los datos de este navegador.</p>
            </details>
          )}
          {!registerChosen ? (
            <Card title="Caja de trabajo">
              <p>
                {online
                  ? 'Selecciona tu caja. Solo aparecen las que están libres.'
                  : 'Sin conexión no se puede comprobar si otra persona ocupa la caja. Elige la caja en la que estás.'}
              </p>
              <RegisterPicker
                options={freeRegisters(
                  b?.register_count || branches.find((x) => x.id === branchId)?.register_count || 1,
                  online ? takenRegisters : null,
                  null,
                )
                  .filter((n) => !n.virtual)
                  .map((n) => ({
                    value: String(n.number),
                    label: `Caja ${n.number}${n.number === b?.supplier_register ? ' · Proveedores' : ''}`,
                  }))}
                full={online}
                onOpen={loadTakenRegisters}
                onSubmit={async (number) => {
                  const result = await selectRegister(number, online, branchId);
                  setUnclaimed(online ? null : '');
                  setRegisterNumber(number);
                  setRegisterChosen(true);
                  setPrepared(result.prepared);
                  setDeviceId((await getDevice(branchId)).id);
                  await refresh(online);
                }}
              />
            </Card>
          ) : (!data || data.branch.id !== branchId) && page !== 'Configuración' ? (
            <Card title="Preparando datos">
              <p>Conecta para descargar la información de tu sucursal.</p>
            </Card>
          ) : (
            <>
              {page === 'Inicio' && (
                <>
                  <div className="stats">
                    <Stat
                      title="Efectivo general"
                      value={money(cash)}
                      foot="Contado de ventas y movimientos"
                      icon={<Wallet />}
                      onClick={() => setPage('Caja general')}
                    />
                    <Stat
                      title="Saldo bancario"
                      value={money(bank)}
                      foot="Tarjeta y movimientos de banco"
                      icon={<Receipt />}
                      onClick={() => setPage('Movimientos bancarios')}
                    />
                    <Stat
                      title="Caja proveedores"
                      value={money(b.balance_cents)}
                      foot={`Caja ${b.supplier_register} · ${b.active_shift ? 'Turno abierto' : 'Sin turno abierto'}`}
                      icon={<ShoppingBag />}
                      onClick={() => setPage('Actividad caja proveedores')}
                    />
                    <Stat
                      title="Tareas pendientes"
                      value={String(
                        data.tasks.filter(
                          (t: any) => !t.completed_at && t.due_date.slice(0, 10) === workDay,
                        ).length,
                      )}
                      foot="Del día de hoy, asignadas al equipo"
                      icon={<ClipboardCheck />}
                      expanded={showTasks}
                      onClick={() => setShowTasks((v) => !v)}
                    />
                  </div>
                  {showTasks && (
                    <Card
                      title="Tareas del día"
                      subtitle="Todas las tareas asignadas hoy, quién las tiene y su estado"
                    >
                      <Table
                        headers={['Tarea', 'Asignada a', 'Estado']}
                        empty="No hay tareas asignadas para hoy."
                        rows={data.tasks
                          .filter((t: any) => t.due_date.slice(0, 10) === workDay)
                          .sort(
                            (x: any, y: any) =>
                              Number(!!x.completed_at) - Number(!!y.completed_at) ||
                              x.title.localeCompare(y.title),
                          )
                          .map((t: any) => [
                            t.title,
                            data.users.find((u: any) => u.id === t.user_id)?.name || t.user_id,
                            t.completed_at ? (
                              <span className="badge">
                                <Check size={14} />
                                Completada · {clockHour(t.completed_at, b.timezone)}
                              </span>
                            ) : (
                              <span className="badge amber-badge">Pendiente</span>
                            ),
                          ])}
                      />
                    </Card>
                  )}
                  <Card
                    title="Turnos del día"
                    subtitle="Quién debe trabajar en este turno, quién ya llegó y el historial de entradas y salidas"
                  >
                    {(() => {
                      const presence = shiftPresence({
                        now: new Date(now),
                        zone: b.timezone,
                        schedules: data.schedules || [],
                        clock: data.clock,
                        users: data.users,
                      });
                      const rows = presence.rows;
                      const startOf = (x: any) => x.schedule?.start_time || '99';
                      const groups: [string, any[], string][] = [
                        [
                          'Activos ahora',
                          rows
                            .filter((x) => x.status === 'active' || x.status === 'unscheduled')
                            .sort(
                              (x, y) =>
                                Date.parse(x.record!.clock_in) - Date.parse(y.record!.clock_in),
                            ),
                          'Nadie está activo en este momento.',
                        ],
                        [
                          'Sin entrada registrada',
                          rows
                            .filter((x) => x.status === 'missing' || x.status === 'upcoming')
                            .sort(
                              (x, y) =>
                                Number(x.status === 'upcoming') - Number(y.status === 'upcoming') ||
                                startOf(x).localeCompare(startOf(y)),
                            ),
                          '',
                        ],
                        ['Ya salieron de este turno', rows.filter((x) => x.status === 'left'), ''],
                      ];
                      const renderRow = (x: any) => {
                        const key = `${x.user_id}:${x.status}`;
                        const lease = (data.occupied_registers || []).find(
                          (o: any) => o.user_id === x.user_id,
                        );
                        const staffTasks = data.tasks.filter(
                          (t: any) =>
                            t.user_id === x.user_id && t.due_date.slice(0, 10) === workDay,
                        );
                        const done = staffTasks.filter((t: any) => t.completed_at).length;
                        const expanded = openStaff === key;
                        const working = x.status === 'active' || x.status === 'unscheduled';
                        return (
                          <li
                            key={key}
                            className={`presence-${x.status}${expanded ? ' open' : ''}`}
                          >
                            <button
                              type="button"
                              className="staff-toggle"
                              aria-expanded={expanded}
                              onClick={() => setOpenStaff(expanded ? null : key)}
                            >
                              <span className="live-dot" aria-hidden="true" />
                              <strong>
                                {data.users.find((u: any) => u.id === x.user_id)?.name || x.user_id}
                              </strong>
                              {working && (
                                <span className="badge">
                                  {lease
                                    ? registerLabel(lease.register_number, b.register_count)
                                    : 'Sin caja'}
                                </span>
                              )}
                              {x.status === 'unscheduled' && (
                                <span className="badge amber-badge">
                                  {x.other_shift
                                    ? `Asignado al turno de la ${x.other_shift.toLowerCase()}`
                                    : 'No asignado en el horario'}
                                </span>
                              )}
                              {x.status === 'missing' && (
                                <span className="badge danger-badge">
                                  No ha registrado su entrada
                                </span>
                              )}
                              {x.status === 'upcoming' && (
                                <span className="badge muted-badge">
                                  Aún no registra su entrada
                                </span>
                              )}
                              <small>
                                {working
                                  ? `activo desde las ${clockHour(x.record.clock_in, b.timezone)}`
                                  : x.status === 'left'
                                    ? `salió a las ${clockHour(x.record.clock_out, b.timezone)}`
                                    : x.status === 'missing'
                                      ? `debía entrar a las ${scheduleHour(x.schedule.start_time)}`
                                      : `entra a las ${scheduleHour(x.schedule.start_time)}`}
                              </small>
                              <span className="staff-progress">
                                {staffTasks.length
                                  ? `${done}/${staffTasks.length} tareas`
                                  : 'Sin tareas'}
                              </span>
                            </button>
                            {expanded && (
                              <ul className="staff-tasks">
                                {staffTasks.length ? (
                                  staffTasks.map((t: any) => (
                                    <li key={t.id}>
                                      <span>{t.title}</span>
                                      {t.completed_at ? (
                                        <span className="badge">
                                          <Check size={14} />
                                          Realizada · {clockHour(t.completed_at, b.timezone)}
                                        </span>
                                      ) : (
                                        <span className="badge amber-badge">Pendiente</span>
                                      )}
                                      {t.note && <small>{t.note}</small>}
                                    </li>
                                  ))
                                ) : (
                                  <li className="muted">No tiene tareas asignadas hoy.</li>
                                )}
                              </ul>
                            )}
                          </li>
                        );
                      };
                      return (
                        <>
                          <p className="shift-now">
                            Turno de la {presence.shift.toLowerCase()} · según el horario de hoy
                          </p>
                          {groups.map(([title, list, empty]) =>
                            list.length || empty ? (
                              <div key={title}>
                                <h3 className="section-label">{title}</h3>
                                {list.length ? (
                                  <ul className="active-staff">{list.map(renderRow)}</ul>
                                ) : (
                                  <p className="muted">{empty}</p>
                                )}
                              </div>
                            ) : null,
                          )}
                        </>
                      );
                    })()}
                    <h3 className="section-label">Historial del día</h3>
                    <Table
                      headers={['Empleado', 'Entrada', 'Salida']}
                      rows={data.clock
                        .filter((r: any) => r.clock_out && r.business_date.slice(0, 10) === date)
                        .sort((x: any, y: any) => Date.parse(y.clock_out) - Date.parse(x.clock_out))
                        .map((r: any) => [
                          data.users.find((u: any) => u.id === r.user_id)?.name || r.user_id,
                          clockHour(r.clock_in, b.timezone),
                          clockHour(r.clock_out, b.timezone),
                        ])}
                    />
                  </Card>
                </>
              )}
              {page === 'Movimientos bancarios' && isAdmin && (
                <BankActivity
                  data={data}
                  today={date}
                  money={money}
                  onBack={() => setPage('Inicio')}
                />
              )}
              {page === 'Actividad caja proveedores' && isAdmin && (
                <SupplierDayActivity
                  data={data}
                  date={jumpDate('Actividad caja proveedores') || date}
                  money={money}
                  onBack={() =>
                    setPage(jumpDate('Actividad caja proveedores') ? 'Notificaciones' : 'Inicio')
                  }
                />
              )}
              {page === 'Usuarios' && (
                <>
                  {deletingUser && deletingUser.role === 'employee' && (
                    <Card title="Eliminar empleado">
                      <p>
                        ¿Eliminar a {deletingUser.name} de esta sucursal? Su cuenta dejará de
                        aparecer en la lista y no podrá entrar aquí. Sus registros anteriores se
                        conservarán.
                      </p>
                      <button
                        className="primary"
                        onClick={async () => {
                          try {
                            await mutate(`/users/${deletingUser.id}/delete`, {});
                            setDeletingUser(null);
                            setMessage('Empleado eliminado. Su historial se conserva.');
                          } catch (e) {
                            notify(e);
                          }
                        }}
                      >
                        Confirmar eliminación
                      </button>
                      <button className="secondary" onClick={() => setDeletingUser(null)}>
                        Cancelar
                      </button>
                    </Card>
                  )}
                  {deletingUser && deletingUser.role !== 'employee' && (
                    <Card title={`Eliminar ${labels[deletingUser.role].toLowerCase()}`}>
                      <p>
                        ¿En realidad deseas eliminar a <strong>{deletingUser.name}</strong> (
                        {labels[deletingUser.role].toLowerCase()})? Su cuenta dejará de existir para
                        entrar al sistema
                        {deletingUser.role === 'superadmin' ? ' en todas las sucursales' : ''} y se
                        cerrarán sus sesiones abiertas. Sus registros anteriores se conservarán.
                      </p>
                      <p>Para confirmar, escribe la contraseña con la que entraste.</p>
                      <Form
                        key={deletingUser.id}
                        fields={[{ name: 'password', label: 'Tu contraseña', type: 'password' }]}
                        label="Sí, eliminar"
                        onSubmit={async (v) => {
                          await request(`/users/${deletingUser.id}/delete`, {
                            branch_id: branchId,
                            password: v.password,
                          });
                          setDeletingUser(null);
                          await refresh();
                          setMessage(
                            `${deletingUser.name} fue eliminado. Su historial se conserva.`,
                          );
                        }}
                      />
                      <button className="secondary" onClick={() => setDeletingUser(null)}>
                        Cancelar
                      </button>
                    </Card>
                  )}
                  <UserBoard
                    data={data}
                    now={now}
                    roleLabels={labels}
                    currentUserId={user.id}
                    canManage={(u) => user.role === 'superadmin' || u.role === 'employee'}
                    onCreate={() => {
                      setMessage('');
                      setPage('Nuevo usuario');
                    }}
                    onDeactivate={(u) => mutate(`/users/${u.id}/deactivate`, {}).catch(notify)}
                    onDelete={(u) => setDeletingUser(u)}
                  />
                </>
              )}
              {page === 'Nuevo usuario' && (
                <>
                  <button className="text-button" onClick={() => setPage('Usuarios')}>
                    ← Volver a Usuarios
                  </button>
                  <Card title="Crear cuenta">
                    <Form
                      fields={[
                        { name: 'name', label: 'Nombre' },
                        {
                          name: 'username',
                          label: 'Usuario',
                          placeholder: 'Único en esta sucursal, sin espacios',
                        },
                        {
                          name: 'role',
                          label: 'Rol',
                          options: (user.role === 'superadmin'
                            ? ['employee', 'admin', 'superadmin']
                            : ['employee']
                          ).map((v) => ({ value: v, label: labels[v] })),
                        },
                        {
                          name: 'password',
                          label: 'Contraseña inicial · mínimo 4 caracteres',
                          type: 'password',
                        },
                      ]}
                      label="Crear usuario"
                      onSubmit={async (v) => {
                        await mutate('/users', v);
                        setPage('Usuarios');
                        setMessage('Usuario creado.');
                      }}
                    />
                  </Card>
                </>
              )}
              {(page === 'Horarios' || page === 'Horario') && (
                <>
                  {isAdmin && page === 'Horarios' && (
                    <ScheduleBoard
                      key={branchId + (jumpDate('Horarios') || '')}
                      initialDate={jumpDate('Horarios')}
                      users={data.users}
                      schedules={data.schedules}
                      since={data.history_since}
                      date={date}
                      online={online}
                      onSave={(v) => mutate('/schedules/board', v)}
                      onRemove={(id) => mutate('/schedules/board/delete', { id })}
                    />
                  )}
                  {isAdmin && page === 'Horarios' && (
                    <Card title="Programar turno">
                      <Form
                        fields={[
                          { name: 'user_id', label: 'Empleado', options: employeeOptions },
                          { name: 'business_date', label: 'Fecha', type: 'date', value: date },
                          { name: 'start_time', label: 'Entrada', type: 'time' },
                          { name: 'end_time', label: 'Salida', type: 'time' },
                        ]}
                        onSubmit={(v) => mutate('/schedules', v)}
                      />
                    </Card>
                  )}
                  {isAdmin && page === 'Horarios' && (
                    <Card title="Copiar semana">
                      <Form
                        fields={[
                          { name: 'source_date', label: 'Inicio de semana origen', type: 'date' },
                          {
                            name: 'target_date',
                            label: 'Inicio de semana destino',
                            type: 'date',
                          },
                        ]}
                        label="Copiar horarios"
                        onSubmit={async (v) => {
                          const r = await request('/schedules/clone', {
                            ...v,
                            branch_id: branchId,
                          });
                          await refresh();
                          setMessage(
                            `Se copiaron ${r.count} turnos.${r.skipped ? ` ${r.skipped} no se copiaron porque esa persona ya tenía un turno a esa hora.` : ''}`,
                          );
                        }}
                      />
                    </Card>
                  )}
                  {page === 'Horario' && (
                    <Card title="Mi horario" subtitle="Semana actual, de lunes a domingo">
                      <Table
                        empty="No tienes turnos esta semana. ¡Disfruta tu descanso!"
                        headers={['Día', 'Entrada', 'Salida']}
                        rows={data.schedules
                          .filter(
                            (s: any) =>
                              s.user_id === user.id &&
                              s.business_date.slice(0, 10) >= monday(date) &&
                              s.business_date.slice(0, 10) <= addDays(monday(date), 6),
                          )
                          .sort(
                            (x: any, y: any) =>
                              x.business_date.localeCompare(y.business_date) ||
                              x.start_time.localeCompare(y.start_time),
                          )
                          .map((s: any) => [
                            dayLabel(s.business_date),
                            s.start_time.slice(0, 5),
                            s.end_time.slice(0, 5),
                          ])}
                      />
                    </Card>
                  )}
                </>
              )}
              {isAdmin && page === 'Gestionar tareas' && (
                <TaskBoard
                  key={branchId + (jumpDate('Gestionar tareas') || '')}
                  initialDay={jumpDate('Gestionar tareas')}
                  items={data.task_setup || []}
                  tasks={data.tasks || []}
                  users={data.users || []}
                  registerCount={data.branch.register_count || 1}
                  occupied={data.occupied_registers || []}
                  workDay={workDay}
                  since={data.history_since}
                  online={online}
                  onSave={async (path, values) => {
                    // Lists are edited row by row: the change itself is the confirmation.
                    await request(path, { ...values, branch_id: branchId });
                    await refresh();
                  }}
                  onPhoto={openPhoto}
                />
              )}
              {page === 'Tareas' && (
                <div className="tasks-list">
                  {visibleTasks.length ? (
                    visibleTasks.map((t: any) => (
                      <Card
                        key={t.id}
                        title={t.title}
                        subtitle={t.setup_item_id ? setupLabel(t) : 'Tarea extra'}
                      >
                        <div className="task-state">
                          {t.completed_at ? (
                            <span className="badge">
                              <Check size={14} />
                              Completada
                            </span>
                          ) : (
                            <span className="badge amber-badge">Pendiente</span>
                          )}
                        </div>
                        {t.note && <p>{t.note}</p>}
                        {canCapture && !t.completed_at && (
                          <PhotoForm
                            onSubmit={(note, photo) =>
                              command('task.complete', { id: t.id, note }, photo)
                            }
                          />
                        )}
                        {t.media_id && (
                          <button className="text-button" onClick={() => openPhoto(t.media_id)}>
                            Ver fotografía
                          </button>
                        )}
                      </Card>
                    ))
                  ) : (
                    <Card title="Tareas">
                      <Empty text="Hoy no tienes tareas pendientes. ¡Buen trabajo!" />
                    </Card>
                  )}
                </div>
              )}
              {page === 'Caja proveedores' && (
                <>
                  {!deviceReady && (
                    <div className="notice">
                      Para registrar pagos y tickets, selecciona la caja de proveedores de esta
                      sucursal.
                    </div>
                  )}
                  {isAdmin && (
                    <div className="supplier-actions">
                      <SupplierImport
                        key={branchId}
                        branchId={branchId}
                        branchName={b.name}
                        online={online}
                        onImported={async () => {
                          setMessage('Registro guardado correctamente.');
                          await refresh();
                        }}
                      />
                    </div>
                  )}
                  {deviceReady && (
                    <div className="supplier-actions">
                      <button className="secondary" onClick={() => setAddingSupplier(true)}>
                        Agregar proveedores
                      </button>
                    </div>
                  )}
                  {addingSupplier && (
                    <div className="modal-backdrop">
                      <section
                        className="supplier-dialog"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="supplier-dialog-title"
                      >
                        <h2 id="supplier-dialog-title">Agregar proveedor</h2>
                        {supplierForm}
                        <button className="secondary" onClick={() => setAddingSupplier(false)}>
                          Cancelar
                        </button>
                      </section>
                    </div>
                  )}
                  {deviceReady && (
                    <Card title="Registrar pago">
                      <Form
                        fields={[
                          {
                            name: 'supplier_id',
                            label: 'Proveedor',
                            searchable: true,
                            placeholder: 'Escribe parte del nombre',
                            options: data.suppliers
                              .filter((s: any) => s.active)
                              .map((s: any) => ({
                                value: s.id,
                                label: s.company,
                                hint: s.product_type || undefined,
                              })),
                          },
                          { name: 'amount', label: 'Importe · MXN', type: 'number' },
                          { name: 'note', label: 'Nota', optional: true },
                        ]}
                        label="Guardar ticket"
                        onSubmit={async (v) => {
                          const id = crypto.randomUUID(),
                            amount = parseMoney(v.amount);
                          await command('supplier.ticket.create', {
                            id,
                            supplier_id: v.supplier_id,
                            amount_cents: amount,
                            note: v.note,
                          });
                          setLastTicket({
                            id,
                            amount_cents: amount,
                            company:
                              data.suppliers.find((s: any) => s.id === v.supplier_id)?.company ||
                              'Proveedor',
                          });
                        }}
                      />
                    </Card>
                  )}
                  {isAdmin && (
                    <>
                      <div className="grid">
                        <Card title="Directorio de proveedores">
                          <Table
                            headers={['Empresa', 'Representante', 'Teléfono', 'Producto']}
                            rows={data.suppliers
                              .filter((s: any) => s.active)
                              .map((s: any) => [
                                s.company,
                                s.representative || s.contact || '—',
                                s.phone || '—',
                                s.product_type || '—',
                              ])}
                          />
                        </Card>
                      </div>
                    </>
                  )}
                  {isAdmin && (
                    <Card title="Corrección después del cierre">
                      <p>
                        Conserva el pago original y registra motivo y compensación. Primero detén la
                        caja y espera confirmación del equipo designado.
                      </p>
                      {!b.pause_token ? (
                        <button
                          className="secondary"
                          onClick={() =>
                            mutate('/supplier-corrections/prepare', {})
                              .then(() => synchronize())
                              .catch(notify)
                          }
                        >
                          Solicitar pausa de caja para corregir
                        </button>
                      ) : (
                        <>
                          <p>
                            {b.pause_ack
                              ? 'Equipo detenido y sincronizado. Puedes registrar la corrección.'
                              : 'Esperando que el equipo designado se conecte, sincronice sus pendientes y confirme la pausa.'}
                          </p>
                          <button
                            className="text-button"
                            onClick={() => mutate('/supplier-corrections/cancel', {}).catch(notify)}
                          >
                            Cancelar pausa
                          </button>
                          {b.pause_ack && (
                            <Form
                              fields={[
                                {
                                  name: 'ticket_id',
                                  label: 'Ticket original',
                                  options: (data.tickets || [])
                                    .filter(
                                      (t: any) =>
                                        !t.voided &&
                                        (data.shifts || []).some(
                                          (sh: any) => sh.id === t.shift_id && sh.closed_at,
                                        ),
                                    )
                                    .map((t: any) => ({
                                      value: t.id,
                                      label: `${data.suppliers.find((s: any) => s.id === t.supplier_id)?.company} · ${money(t.amount_cents)}`,
                                    })),
                                },
                                {
                                  name: 'type',
                                  label: 'Tipo de corrección',
                                  options: [
                                    {
                                      value: 'documentary',
                                      label:
                                        'Rectificación documental: sin ingreso a caja proveedores',
                                    },
                                    {
                                      value: 'refund',
                                      label: 'Devolución física: ingreso a proveedores',
                                    },
                                  ],
                                },
                                {
                                  name: 'amount',
                                  label: 'Importe a corregir · MXN',
                                  type: 'number',
                                },
                                { name: 'reason', label: 'Motivo de corrección' },
                              ]}
                              label="Registrar compensación"
                              onSubmit={(v) =>
                                mutate('/supplier-corrections', {
                                  ticket_id: v.ticket_id,
                                  type: v.type,
                                  amount_cents: parseMoney(v.amount),
                                  reason: v.reason,
                                  pause_token: b.pause_token,
                                })
                              }
                            />
                          )}
                        </>
                      )}
                    </Card>
                  )}
                  <WithTicketExtras
                    branchId={branchId}
                    online={online}
                    ids={[
                      ...new Set(
                        [
                          lastTicket?.id,
                          ...(data.tickets || [])
                            .filter((t: any) => localTime(t.occurred_at, b.timezone).date === date)
                            .map((t: any) => t.id),
                        ].filter(Boolean) as string[],
                      ),
                    ]}
                  >
                    {(extras, reloadExtras) => (
                      <>
                        {lastTicket && deviceReady && (
                          <Card title="Ticket guardado">
                            <p>
                              {lastTicket.company} · {money(lastTicket.amount_cents)}. Si quieres,
                              toma la foto del ticket o captúralo producto por producto; las dos son
                              opcionales.
                            </p>
                            <TicketExtras
                              ticket={lastTicket}
                              branchId={branchId}
                              catalogVersion={data.catalog?.version}
                              online={online}
                              canEdit
                              capture={extras.captures[lastTicket.id]}
                              photo={extras.photos[lastTicket.id]}
                              onChanged={() => {
                                reloadExtras();
                                refresh().catch(() => {});
                              }}
                              onMessage={setMessage}
                            />
                            <button
                              type="button"
                              className="text-button"
                              onClick={() => setLastTicket(null)}
                            >
                              Listo, cerrar
                            </button>
                          </Card>
                        )}
                        <Card title="Tickets de compra y pago · hoy">
                          <Table
                            empty="Aún no hay tickets registrados hoy."
                            headers={[
                              'Fecha',
                              'Proveedor',
                              'Importe',
                              'Estado',
                              'Nota',
                              'Foto y captura',
                              '',
                            ]}
                            rows={(data.tickets || [])
                              .filter(
                                (t: any) => localTime(t.occurred_at, b.timezone).date === date,
                              )
                              .map((t: any) => [
                                time(t.occurred_at, b.timezone),
                                data.suppliers.find((s: any) => s.id === t.supplier_id)?.company,
                                money(t.amount_cents),
                                t.voided ? 'Anulado' : 'Registrado',
                                t.note,
                                <TicketExtras
                                  key={t.id}
                                  ticket={{
                                    id: t.id,
                                    amount_cents: t.amount_cents,
                                    company:
                                      data.suppliers.find((s: any) => s.id === t.supplier_id)
                                        ?.company || 'Proveedor',
                                  }}
                                  branchId={branchId}
                                  catalogVersion={data.catalog?.version}
                                  online={online}
                                  canEdit={!t.voided && (deviceReady || isAdmin)}
                                  capture={extras.captures[t.id]}
                                  photo={extras.photos[t.id]}
                                  onChanged={() => {
                                    reloadExtras();
                                    refresh().catch(() => {});
                                  }}
                                  onMessage={setMessage}
                                />,
                                deviceReady && !t.voided && t.actor_user_id === user.id ? (
                                  <Form
                                    fields={[{ name: 'reason', label: 'Motivo' }]}
                                    label="Anular"
                                    onSubmit={(v) =>
                                      command('supplier.ticket.void', {
                                        id: t.id,
                                        reason: v.reason,
                                      })
                                    }
                                  />
                                ) : null,
                              ])}
                          />
                          <p>
                            <strong>
                              Total de gastos de hoy:{' '}
                              {money(
                                (data.tickets || [])
                                  .filter(
                                    (t: any) =>
                                      !t.voided &&
                                      localTime(t.occurred_at, b.timezone).date === date,
                                  )
                                  .reduce((s: bigint, t: any) => s + BigInt(t.amount_cents), 0n),
                              )}
                            </strong>
                          </p>
                        </Card>
                      </>
                    )}
                  </WithTicketExtras>
                </>
              )}
              {page === 'Caja proveedores' && deviceReady && (
                <>
                  <div className="stats">
                    <Stat
                      title="Saldo esperado"
                      value={money(b.balance_cents)}
                      foot={`Caja ${b.supplier_register} · ${b.name}`}
                      icon={<Wallet />}
                    />
                    <Stat
                      title="Responsable"
                      value={
                        b.active_shift?.actor_user_id === user.id
                          ? user.name
                          : b.active_shift
                            ? 'Otro empleado'
                            : 'Sin turno abierto'
                      }
                      foot={
                        b.active_shift
                          ? 'Cierra con conteo para entregar'
                          : 'El siguiente responsable recibe el último contado'
                      }
                      icon={<Users />}
                    />
                  </div>
                  <div className="grid">
                    {!b.active_shift ? (
                      <Card title="Recibir caja">
                        <p>Recibirás {money(b.balance_cents)} del último conteo.</p>
                        <button
                          className="primary"
                          onClick={() =>
                            command('supplier.shift.open', { id: crypto.randomUUID() }).catch(
                              notify,
                            )
                          }
                        >
                          Abrir mi turno
                        </button>
                      </Card>
                    ) : (
                      <Card
                        title={
                          b.active_shift.business_date.slice(0, 10) < date
                            ? 'Reconciliar cierre pendiente'
                            : 'Cerrar y entregar turno'
                        }
                      >
                        <p>Cuenta el efectivo real. La diferencia se conserva en el historial.</p>
                        <Form
                          fields={[
                            { name: 'counted', label: 'Efectivo contado · MXN', type: 'number' },
                          ]}
                          label="Confirmar conteo y cierre"
                          onSubmit={(v) =>
                            command(
                              b.active_shift.business_date.slice(0, 10) < date
                                ? 'supplier.shift.reconcile'
                                : 'supplier.shift.close',
                              { counted_cents: parseMoney(v.counted) },
                            )
                          }
                        />
                      </Card>
                    )}
                    <Card title="Agregar efectivo a proveedores">
                      <p>Es un traslado interno: no aumenta el efectivo total del negocio.</p>
                      <Form
                        fields={[
                          { name: 'amount', label: 'Importe · MXN', type: 'number' },
                          { name: 'note', label: 'Nota', optional: true },
                        ]}
                        onSubmit={(v) =>
                          command('supplier.balance.add', {
                            amount_cents: parseMoney(v.amount),
                            note: v.note,
                          })
                        }
                      />
                    </Card>
                  </div>
                  <Card
                    title="Cierres y diferencias"
                    subtitle="Últimos 15 días. Lo anterior está en Reportes › Gastos a proveedores."
                  >
                    <Table
                      headers={['Fecha', 'Esperado', 'Contado', 'Diferencia']}
                      rows={(data.shifts || [])
                        .filter((s: any) => s.closed_at)
                        .map((s: any) => [
                          time(s.closed_at, b.timezone),
                          money(s.expected_cents),
                          money(s.counted_cents),
                          money(s.difference_cents),
                        ])}
                    />
                  </Card>
                  <div className="notice">
                    Para relevarte: cierra con conteo, sal de tu sesión y permite que el entrante
                    ingrese con su propio usuario. Su acceso debe estar preparado y vigente.
                  </div>
                </>
              )}
              {page === 'Faltantes' && (
                <>
                  <Card title="Reportar producto faltante">
                    <Form
                      fields={[
                        { name: 'product', label: 'Producto' },
                        { name: 'note', label: 'Nota', optional: true },
                      ]}
                      label="Registrar faltante"
                      onSubmit={(v) =>
                        command('shortage.create', { id: crypto.randomUUID(), ...v })
                      }
                    />
                  </Card>
                  <Card title="Faltantes de la sucursal">
                    <Table
                      headers={['Producto', 'Nota', 'Fecha', '']}
                      rows={data.shortages
                        .filter((s: any) => !s.resolved)
                        .map((s: any) => [
                          s.product,
                          s.note,
                          time(s.occurred_at, b.timezone),
                          <ResolveShortage
                            key={s.id}
                            onResolve={() => mutate(`/shortages/${s.id}/resolve`, {})}
                          />,
                        ])}
                    />
                  </Card>
                </>
              )}
              {page === 'Ventas' && (
                <SalesScreen
                  key={`${branchId}:${user.id}`}
                  branchId={branchId}
                  userId={user.id}
                  catalogVersion={data.catalog?.version}
                  registerNumber={registerNumber}
                  canSell={canCapture}
                  summary={turnSales(data, user.id)}
                  onSell={sell}
                  onOpenCut={() => setPage('Mi corte')}
                />
              )}
              {page === 'Pedidos' && (
                <OrdersScreen
                  key={branchId}
                  branchId={branchId}
                  board={orders.board}
                  error={orders.error}
                  reload={orders.reload}
                  online={online}
                  isAdmin={isAdmin}
                  registerNumber={registerNumber}
                  catalogVersion={data.catalog?.version}
                  timezone={b.timezone}
                  onSettled={() => refresh()}
                />
              )}
              {page === 'Inventario' && (
                <InventoryScreen
                  key={branchId}
                  branchId={branchId}
                  catalogVersion={data.catalog?.version}
                  online={online}
                  isAdmin={isAdmin}
                  timezone={b.timezone}
                  today={date}
                />
              )}
              {page === 'Productos' && !isAdmin && (
                <ProductList
                  key={branchId}
                  branchId={branchId}
                  online={online}
                  catalogVersion={data.catalog?.version}
                  onChanged={() => refresh()}
                />
              )}
              {page === 'Productos' && isAdmin && (
                <ProductsAdmin
                  key={branchId}
                  branchId={branchId}
                  branchName={b.name}
                  online={online}
                  catalog={data.catalog}
                  timezone={b.timezone}
                  today={workDay}
                  onImported={() => refresh()}
                />
              )}
              {page === 'Cortes' && (
                <CutsPanel
                  key={jumpDate('Cortes') || 'cuts'}
                  initialDate={jumpDate('Cortes')}
                  cuts={data.cuts}
                  since={data.history_since}
                  users={data.users}
                  today={date}
                  zone={b.timezone}
                  registerCount={b.register_count}
                  branchId={branchId}
                  online={online}
                  onEdit={(v) =>
                    mutate('/cuts/edit', {
                      operation_id: v.operation_id,
                      cut_id: v.cut_id,
                      register_number: v.register_number,
                      ...cutCents(v),
                      note: (v.note || '').trim(),
                      reason: (v.reason || '').trim(),
                    })
                  }
                  onManual={(v) =>
                    mutate('/cuts/manual', {
                      operation_id: v.operation_id,
                      user_id: v.user_id,
                      business_date: v.business_date,
                      label: v.label,
                      register_number: v.register_number,
                      ...cutCents(v),
                      note: (v.note || '').trim(),
                    })
                  }
                />
              )}
              {page === 'Mi corte' && (
                <>
                  {!canCapture && (
                    <div className="notice">Selecciona una caja para registrar tu corte.</div>
                  )}
                  {turnSales(data, user.id).count > 0 && (
                    <Card
                      title="Ventas registradas en Mostrador"
                      subtitle="Desde tu último corte. Es solo informativo: captura abajo lo que realmente contaste."
                    >
                      <TurnSales summary={turnSales(data, user.id)} />
                    </Card>
                  )}
                  {canCapture && (
                    <Card title="Capturar mi corte">
                      <Form
                        fields={[
                          { name: 'sales', label: 'Ventas totales · MXN', type: 'number' },
                          { name: 'card', label: 'Pagos con tarjeta · MXN', type: 'number' },
                          {
                            name: 'declared',
                            label: 'Efectivo contado de ventas · MXN',
                            type: 'number',
                          },
                          {
                            name: 'note',
                            label: 'Nota (opcional)',
                            optional: true,
                            multiline: true,
                            placeholder:
                              'Ej. Me faltaron $25 de efectivo porque se los presté a Memo',
                          },
                        ]}
                        label="Guardar corte"
                        review={(v) => cutWarnings(cutCents(v), lastCut(data.cuts, user.id))}
                        onSubmit={(v) =>
                          command('cut.create', {
                            id: crypto.randomUUID(),
                            register_number: String(registerNumber),
                            ...cutCents(v),
                            note: (v.note || '').trim(),
                          })
                        }
                      />
                    </Card>
                  )}
                  <Card title="Cortes registrados" subtitle={recentHint}>
                    <Table
                      headers={[
                        'Fecha',
                        'Turno',
                        'Ventas',
                        'Tarjeta',
                        'Contado',
                        'Diferencia',
                        'Nota',
                      ]}
                      rows={data.cuts
                        .filter((c: any) => c.user_id === user.id)
                        .map((c: any) => [
                          c.business_date.slice(0, 10),
                          c.label,
                          money(c.sales_cents),
                          money(c.card_cents),
                          money(c.declared_cents),
                          money(c.difference_cents || c.difference || '0'),
                          c.note || '',
                        ])}
                    />
                  </Card>
                </>
              )}
              {page === 'Caja general' && (
                <>
                  {!b.initialized ? (
                    <Card title="Saldos de arranque">
                      <p>
                        Proveedores es una parte del efectivo total, no un saldo adicional. No se
                        importan movimientos anteriores.
                      </p>
                      <Form
                        fields={[
                          { name: 'cash', label: 'Efectivo total · MXN', type: 'number' },
                          {
                            name: 'supplier',
                            label: 'Parte en caja proveedores · MXN',
                            type: 'number',
                          },
                          { name: 'bank', label: 'Saldo bancario · MXN', type: 'number' },
                        ]}
                        label="Registrar apertura"
                        onSubmit={(v) =>
                          mutate('/treasury/opening', {
                            cash_cents: parseMoney(v.cash),
                            supplier_cents: parseMoney(v.supplier),
                            bank_cents: parseMoney(v.bank),
                          })
                        }
                      />
                    </Card>
                  ) : (
                    <>
                      <div className="stats">
                        <Stat
                          title="Efectivo general"
                          value={money(cash)}
                          foot="Incluye el efectivo de proveedores"
                          icon={<Wallet />}
                        />
                        <Stat
                          title="Banco"
                          value={money(bank)}
                          foot="Tarjetas, retiros y ajustes"
                          icon={<Receipt />}
                        />
                        <Stat
                          title="Total del negocio"
                          value={money(cash + bank)}
                          foot="Efectivo + banco"
                          icon={<BarChart3 />}
                        />
                      </div>
                      <Card title="Nuevo movimiento">
                        <Form
                          fields={[
                            {
                              name: 'kind',
                              label: 'Movimiento',
                              options: [
                                { value: 'expense', label: 'Gasto extraordinario' },
                                { value: 'bank_withdrawal', label: 'Retiro de banco a efectivo' },
                                { value: 'cash_adjustment', label: 'Ajuste de efectivo' },
                                { value: 'bank_adjustment', label: 'Ajuste de banco' },
                              ],
                            },
                            { name: 'amount', label: 'Importe · MXN', type: 'number' },
                            { name: 'note', label: 'Concepto / motivo' },
                          ]}
                          onSubmit={(v) => {
                            const negative = v.amount.startsWith('-');
                            return mutate('/treasury/movements', {
                              kind: v.kind,
                              operation_id: v.operation_id,
                              amount_cents: `${negative ? '-' : ''}${parseMoney(v.amount.replace(/^-/, ''))}`,
                              note: v.note,
                            });
                          }}
                        />
                      </Card>
                    </>
                  )}
                  <Card title="Historial de caja general" subtitle={recentHint}>
                    <Table
                      headers={['Fecha', 'Concepto', 'Efectivo', 'Banco']}
                      rows={[...treasury]
                        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
                        .map((t: any) => [
                          time(t.occurred_at, b.timezone),
                          t.note,
                          money(t.cash_cents),
                          money(t.bank_cents),
                        ])}
                    />
                  </Card>
                </>
              )}
              {page === 'Reportes' && (
                <Suspense fallback={<p className="rp-note">Cargando…</p>}>
                  <Reports
                    key={branchId}
                    branchId={branchId}
                    branchName={b.name}
                    zone={b.timezone}
                    today={date}
                    onError={notify}
                  />
                </Suspense>
              )}
              {page === 'Métricas' && isAdmin && (
                <Suspense fallback={<p className="rp-note">Cargando…</p>}>
                  <Metrics
                    key={branchId}
                    branchId={branchId}
                    branchName={b.name}
                    today={workDay}
                    zone={b.timezone}
                    onError={notify}
                    owner={user.role === 'superadmin'}
                  />
                </Suspense>
              )}
              {page === 'Notificaciones' && (
                <AlertsPanel
                  branchId={branchId}
                  saved={data.alerts || []}
                  latest={data.alerts?.[0]?.id}
                  users={data.users || []}
                  today={date}
                  zone={b.timezone}
                  since={data.history_since}
                  onOpen={(target, day) => {
                    setJump({ page: target, date: day });
                    setPage(target);
                    setMessage('');
                  }}
                  onRead={() => refresh().catch(notify)}
                />
              )}
              {page === 'Configuración' && (
                <>
                  {user.role === 'superadmin' ? (
                    <>
                      <Card title="Sucursales">
                        <Table
                          headers={['Sucursal', 'Cajas', 'Proveedores', 'Estado', '']}
                          rows={allBranches.map((branch) => [
                            branch.name,
                            branch.register_count,
                            `Caja ${branch.supplier_register}`,
                            branch.active ? 'Activa' : 'Eliminada · historial conservado',
                            branch.active ? (
                              <button
                                className="secondary"
                                onClick={() => setDeletingBranch(branch)}
                              >
                                Eliminar sucursal
                              </button>
                            ) : (
                              <button
                                className="secondary"
                                onClick={() => {
                                  setBranches((prev) =>
                                    prev.some((x) => x.id === branch.id) ? prev : [...prev, branch],
                                  );
                                  setBranchId(branch.id);
                                  setPage('Reportes');
                                }}
                              >
                                Ver historial
                              </button>
                            ),
                          ])}
                        />
                      </Card>
                      {deletingBranch && (
                        <Card title={`Eliminar sucursal ${deletingBranch.name}`}>
                          <p>
                            ¿Realmente quieres eliminar esta sucursal? Se bloqueará el acceso de sus
                            usuarios y equipos. Sus movimientos, usuarios y fotografías se
                            conservarán como historial.
                          </p>
                          <Form
                            fields={[
                              {
                                name: 'password',
                                label: 'Tu contraseña de superadministrador',
                                type: 'password',
                              },
                            ]}
                            label="Confirmar eliminación"
                            onSubmit={async (v) => {
                              await request(`/branches/${deletingBranch.id}/deactivate`, {
                                password: v.password,
                              });
                              const list = await request('/branches');
                              setBranches(list);
                              setAllBranches(await request('/branches?include_archived=true'));
                              if (branchId === deletingBranch.id) {
                                setData(null);
                                setBranchId(list[0]?.id || '');
                              }
                              setDeletingBranch(null);
                              setMessage('Sucursal eliminada. Su historial se conserva.');
                            }}
                          />
                          <button className="secondary" onClick={() => setDeletingBranch(null)}>
                            Cancelar
                          </button>
                        </Card>
                      )}
                      <Card title="Crear sucursal">
                        <Form
                          fields={[
                            { name: 'name', label: 'Nombre de sucursal' },
                            {
                              name: 'timezone',
                              label: 'Zona horaria',
                              value: 'America/Chihuahua',
                            },
                            {
                              name: 'register_count',
                              label: 'Cantidad de cajas',
                              type: 'number',
                              value: '1',
                              onChange: (value) =>
                                setNewRegisterCount(
                                  Math.max(1, Math.min(100, Math.floor(Number(value)) || 1)),
                                ),
                            },
                            {
                              name: 'supplier_register',
                              label: 'Caja de proveedores',
                              options: Array.from({ length: newRegisterCount }, (_, i) => ({
                                value: String(i + 1),
                                label: `Caja ${i + 1}`,
                              })),
                              value: '1',
                            },
                          ]}
                          label="Crear sucursal"
                          onSubmit={async (v) => {
                            await request('/branches', {
                              ...v,
                              register_count: Number(v.register_count),
                              supplier_register: Number(v.supplier_register),
                            });
                            const list = await request('/branches');
                            setBranches(list);
                            setAllBranches(await request('/branches?include_archived=true'));
                            if (!branchId) setBranchId(list[0]?.id || '');
                            setNewRegisterCount(1);
                            setMessage('Registro guardado correctamente.');
                          }}
                        />
                      </Card>
                    </>
                  ) : (
                    <Card title="Configuración de sucursal">
                      <p>El dueño administra las sucursales y sus cajas.</p>
                    </Card>
                  )}
                </>
              )}
              {page === 'Configuración' && isAdmin && b?.active && (
                <Card title="Cajas ocupadas">
                  <p>
                    Las cajas permanecen asignadas hasta cerrar sesión. Si un empleado dejó una
                    sesión abierta, puedes liberarla con tu contraseña. Sus movimientos e historial
                    se conservan.
                  </p>
                  <Table
                    headers={['Caja', 'Empleado', 'Acción']}
                    rows={occupiedRegisters.map((r) => [
                      registerLabel(r.register_number, b.register_count),
                      r.name,
                      <button
                        className="secondary"
                        onClick={() => setReleasingRegister(r.register_number)}
                      >
                        Liberar caja {r.register_number}
                      </button>,
                    ])}
                  />
                  {releasingRegister && (
                    <>
                      <div className="notice warning">
                        Vas a liberar la caja {releasingRegister} y cerrar la sesión que la ocupa.
                        Confirma con tu contraseña.
                      </div>
                      <Form
                        fields={[{ name: 'password', label: 'Tu contraseña', type: 'password' }]}
                        label="Confirmar liberación"
                        onSubmit={async (v) => {
                          await mutate(`/registers/${releasingRegister}/release`, v);
                          setReleasingRegister(null);
                          setOccupiedRegisters(await request(`/registers?branch_id=${branchId}`));
                        }}
                      />
                      <button className="secondary" onClick={() => setReleasingRegister(null)}>
                        Cancelar
                      </button>
                    </>
                  )}
                </Card>
              )}
              {page === 'Configuración' && isAdmin && b?.active && (
                <Card title="Vender sin Internet en esta computadora">
                  <OfflineReadiness key={branchId} branchId={branchId} users={data?.users || []} />
                </Card>
              )}
              {page === 'Configuración' && isAdmin && b?.active && (
                <AiConnections
                  key={branchId}
                  branchId={branchId}
                  zone={b.timezone}
                  online={online}
                  isOwner={user.role === 'superadmin'}
                  onError={notify}
                />
              )}
              {page === 'Configuración' && user.role === 'superadmin' && b?.active && (
                <Backups zone={b.timezone} online={online} onError={notify} />
              )}
              {page === 'Contraseña' && (
                <Card title="Cambiar mi contraseña">
                  <Form
                    fields={[
                      { name: 'old_password', label: 'Contraseña actual', type: 'password' },
                      {
                        name: 'password',
                        label: 'Nueva contraseña · mínimo 4 caracteres',
                        type: 'password',
                      },
                    ]}
                    label="Actualizar y salir"
                    onSubmit={async (v) => {
                      await request('/auth/change-password', v);
                      await signOut();
                    }}
                  />
                </Card>
              )}
            </>
          )}
          <footer className="app-footer">
            Mostrador 2.0 · {b?.name || 'Selecciona una sucursal'}
            {prepared && (
              <span>Acceso offline preparado · Caja {registerNumber || preparedRegister()}</span>
            )}
          </footer>
        </ErrorBoundary>
      </div>
    </div>
  );
}
const bankKinds: Record<string, string> = {
  opening: 'Apertura',
  cut: 'Corte de ventas (tarjeta)',
  expense: 'Gasto extraordinario',
  bank_withdrawal: 'Retiro de banco a efectivo',
  bank_adjustment: 'Ajuste de banco',
  cash_adjustment: 'Ajuste de efectivo',
};
function shiftDate(day: string, delta: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
function BankActivity({
  data,
  today,
  money,
  onBack,
}: {
  data: any;
  today: string;
  money: (v: any) => string;
  onBack: () => void;
}) {
  const [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [direction, setDirection] = useState<'all' | 'in' | 'out'>('all');
  const zone = data.branch.timezone,
    start = from || shiftDate(to && to < today ? to : today, -29),
    end = to || today,
    invalid = start > end;
  // The screen only keeps 15 days of history, so the chosen range comes from the server, with the
  // running balance computed over the whole history. A new movement changes the bank total and
  // refreshes the list.
  const [result, setResult] = useState<any>(null),
    [loadError, setLoadError] = useState('');
  const bankTotal = data.treasury_totals?.bank_cents;
  useEffect(() => {
    if (invalid) return;
    let cancelled = false;
    setLoadError('');
    request(`/treasury/bank?branch_id=${data.branch.id}&from=${start}&to=${end}`)
      .then((r) => !cancelled && setResult(r))
      .catch((e) => {
        if (cancelled) return;
        setResult(null);
        setLoadError(
          e instanceof ApiError && e.code === 'NETWORK'
            ? 'Conecta a Internet para ver los movimientos bancarios.'
            : (e as Error).message,
        );
      });
    return () => {
      cancelled = true;
    };
  }, [data.branch.id, start, end, invalid, bankTotal]);
  const inPeriod =
    invalid || !result
      ? []
      : result.entries.map((t: any) => ({ ...t, balance: t.balance_cents })).reverse();
  const matches = (t: any, d: string) =>
    d === 'all' || (d === 'in' ? BigInt(t.bank_cents) > 0n : BigInt(t.bank_cents) < 0n);
  const shown = inPeriod.filter((t: any) => matches(t, direction));
  const incoming = inPeriod.reduce(
      (n: bigint, t: any) => (BigInt(t.bank_cents) > 0n ? n + BigInt(t.bank_cents) : n),
      0n,
    ),
    outgoing = inPeriod.reduce(
      (n: bigint, t: any) => (BigInt(t.bank_cents) < 0n ? n - BigInt(t.bank_cents) : n),
      0n,
    );
  return (
    <>
      <button className="text-button" onClick={onBack}>
        ← Volver a Inicio
      </button>
      <Card
        title="Periodo"
        subtitle={
          from || to
            ? 'Rango seleccionado'
            : 'Sin rango seleccionado: se muestran los últimos 30 días'
        }
      >
        <div className="cuts-range">
          <label>
            Desde
            <input
              type="date"
              value={from}
              max={to || today}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            Hasta
            <input
              type="date"
              value={to}
              max={today}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <button
            className="secondary"
            disabled={!from && !to}
            onClick={() => {
              setFrom('');
              setTo('');
            }}
          >
            Últimos 30 días
          </button>
        </div>
        <div className="alert-filters" role="group" aria-label="Filtrar movimientos">
          {(
            [
              ['all', 'Todos'],
              ['in', 'Depósitos'],
              ['out', 'Retiros'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={direction === key ? 'primary' : 'secondary'}
              aria-pressed={direction === key}
              onClick={() => setDirection(key)}
            >
              {label}
              <span className="count">{inPeriod.filter((t: any) => matches(t, key)).length}</span>
            </button>
          ))}
        </div>
        <p className="muted">
          Mostrando del {start} al {end}.
        </p>
        {invalid && <p className="error">La fecha inicial no puede ser posterior a la final.</p>}
        {loadError && <p className="error">{loadError}</p>}
      </Card>
      <div className="stats">
        <Stat
          title="Saldo bancario actual"
          value={money(result?.current_cents ?? bankTotal ?? '0')}
          foot="Al día de hoy"
          icon={<Receipt />}
        />
        <Stat
          title="Entradas del periodo"
          value={money(incoming)}
          foot="Dinero que entró al banco"
          icon={<Wallet />}
        />
        <Stat
          title="Salidas del periodo"
          value={money(outgoing)}
          foot="Dinero que salió del banco"
          icon={<ShoppingBag />}
        />
      </div>
      <Card title="Movimientos de saldo bancario">
        <Table
          headers={['Fecha', 'Movimiento', 'Monto / saldo']}
          empty={
            !result && !loadError && !invalid
              ? 'Cargando movimientos…'
              : direction === 'in'
                ? 'No hay depósitos en este periodo.'
                : direction === 'out'
                  ? 'No hay retiros en este periodo.'
                  : 'No hay movimientos bancarios en este periodo.'
          }
          rows={shown.map((t: any) => [
            time(t.occurred_at, zone),
            <span key={t.id}>
              <strong>{bankKinds[t.kind] || t.kind}</strong>
              {t.note && <small className="muted"> · {t.note}</small>}
            </span>,
            <span key={`${t.id}-m`}>
              <strong className={BigInt(t.bank_cents) < 0n ? 'negative-amount' : undefined}>
                {BigInt(t.bank_cents) > 0n ? '+' : '−'}
                {money(BigInt(t.bank_cents) > 0n ? t.bank_cents : -BigInt(t.bank_cents))}
              </strong>
              <br />
              <small className="muted">Saldo {money(t.balance)}</small>
            </span>,
          ])}
        />
      </Card>
    </>
  );
}
function SupplierDayActivity({
  data,
  date,
  money,
  onBack,
}: {
  data: any;
  date: string;
  money: (v: any) => string;
  onBack: () => void;
}) {
  const zone = data.branch.timezone,
    name = (id: string) => data.users.find((u: any) => u.id === id)?.name || id,
    shifts = (data.shifts || [])
      .filter((s: any) => s.business_date.slice(0, 10) === date)
      .sort((x: any, y: any) => Date.parse(x.opened_at) - Date.parse(y.opened_at));
  const tickets = data.tickets || [],
    corrections = data.corrections || [],
    adds = data.supplier_events || [];
  const blocks = shifts.map((s: any) => {
    const end = s.closed_at ? Date.parse(s.closed_at) : Infinity;
    const rows: { at: number; label: string; note: string; delta: bigint; voided?: boolean }[] = [];
    for (const t of tickets.filter((t: any) => t.shift_id === s.id)) {
      const supplier =
        data.suppliers.find((x: any) => x.id === t.supplier_id)?.company || 'Proveedor';
      rows.push({
        at: Date.parse(t.occurred_at),
        label: `Gasto · ${supplier}`,
        note: t.voided ? `Anulado: ${t.void_reason || ''}` : t.note,
        delta: t.voided ? 0n : -BigInt(t.amount_cents),
        voided: t.voided,
      });
      for (const c of corrections.filter((c: any) => c.ticket_id === t.id))
        rows.push({
          at: Date.parse(c.occurred_at),
          label: `Corrección · ${supplier}`,
          note: c.reason,
          delta: BigInt(c.supplier_cash_effect_cents),
        });
    }
    for (const e of adds.filter(
      (e: any) =>
        e.actor_user_id === s.actor_user_id &&
        Date.parse(e.occurred_at) >= Date.parse(s.opened_at) &&
        Date.parse(e.occurred_at) <= end,
    ))
      rows.push({
        at: Date.parse(e.occurred_at),
        label: 'Efectivo agregado a la caja',
        note: e.payload?.note || '',
        delta: BigInt(e.amount_cents || 0),
      });
    rows.sort((a, b) => a.at - b.at);
    let running = BigInt(s.opening_cents);
    return {
      s,
      rows: rows.map((r) => ({ ...r, balance: (running += r.delta) })),
      spent: rows.reduce((t, r) => (r.delta < 0n ? t - r.delta : t), 0n),
    };
  });
  const totalSpent = blocks.reduce((t: bigint, x: any) => t + x.spent, 0n),
    last = shifts[shifts.length - 1];
  return (
    <>
      <button className="text-button" onClick={onBack}>
        ← Volver a Inicio
      </button>
      {shifts.length ? (
        <>
          <div className="stats">
            <Stat
              title="Saldo inicial del día"
              value={money(shifts[0].opening_cents)}
              foot={`Recibido por ${name(shifts[0].actor_user_id)}`}
              icon={<Wallet />}
            />
            <Stat
              title="Gastos del día"
              value={money(totalSpent)}
              foot="Pagos a proveedores sin anular"
              icon={<Receipt />}
            />
            <Stat
              title={last.closed_at ? 'Terminó con' : 'Saldo actual'}
              value={money(last.closed_at ? last.counted_cents : data.branch.balance_cents)}
              foot={last.closed_at ? 'Último conteo del día' : 'Turno abierto'}
              icon={<ShoppingBag />}
            />
          </div>
          {blocks.map(({ s, rows }: any, i: number) => (
            <Card
              key={s.id}
              title={`Turno ${i + 1} · ${name(s.actor_user_id)}`}
              subtitle={`${clockHour(s.opened_at, zone)} – ${s.closed_at ? clockHour(s.closed_at, zone) : 'en curso'}`}
            >
              <Table
                headers={['Hora', 'Movimiento', 'Monto', 'Saldo']}
                rows={[
                  [
                    clockHour(s.opened_at, zone),
                    i === 0
                      ? 'Saldo inicial del día'
                      : `Recibió la caja (conteo de ${name(blocks[i - 1].s.actor_user_id)})`,
                    '',
                    money(s.opening_cents),
                  ],
                  ...rows.map((r: any) => [
                    clockHour(new Date(r.at).toISOString(), zone),
                    <span key={r.at}>
                      {r.label}
                      {r.note && <small className="muted"> · {r.note}</small>}
                    </span>,
                    r.voided
                      ? 'Anulado'
                      : `${r.delta < 0n ? '−' : '+'}${money(r.delta < 0n ? -r.delta : r.delta)}`,
                    money(r.balance),
                  ]),
                  ...(s.closed_at
                    ? [
                        [
                          clockHour(s.closed_at, zone),
                          <strong key="c">Cierre de caja</strong>,
                          '',
                          <span key="b">Esperado {money(s.expected_cents)}</span>,
                        ],
                        [
                          '',
                          `Contó ${name(s.actor_user_id)}`,
                          `Diferencia ${BigInt(s.difference_cents) > 0n ? '+' : ''}${money(s.difference_cents)}`,
                          <strong key="t">Terminó con {money(s.counted_cents)}</strong>,
                        ],
                      ]
                    : []),
                ]}
              />
            </Card>
          ))}
        </>
      ) : (
        <Card title="Sin actividad">
          <p>La caja de proveedores no ha tenido turnos hoy.</p>
        </Card>
      )}
    </>
  );
}
function Stat({
  title,
  value,
  foot,
  icon,
  onClick,
  expanded,
}: {
  title: string;
  value: string;
  foot: string;
  icon: ReactNode;
  onClick?: () => void;
  expanded?: boolean;
}) {
  return (
    <div
      className={onClick ? 'stat clickable' : 'stat'}
      {...(onClick
        ? {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': expanded,
            onClick,
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            },
          }
        : {})}
    >
      <div className="stat-top">
        <span>{title}</span>
        <i>{icon}</i>
      </div>
      <strong>{value}</strong>
      <p>{foot}</p>
    </div>
  );
}
// A schedule's wall-clock time ("07:00:00") in the same style as clockHour.
function scheduleHour(value: string) {
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: 'UTC',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(`2000-01-01T${value.slice(0, 5)}:00Z`));
}
function clockHour(value: string, zone: string) {
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}
function time(value: string, zone: string) {
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: zone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value));
}

function PhotoForm({ onSubmit }: { onSubmit: (note: string, photo?: Blob) => Promise<void> }) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    id = useId();
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        const form = e.currentTarget,
          data = new FormData(form),
          photo = data.get('photo') as File;
        try {
          await onSubmit(
            String(data.get('note') || ''),
            photo?.size ? await shrink(photo) : undefined,
          );
          form.reset();
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="fields">
        <div className="field">
          <label htmlFor={`${id}-note`}>Nota de finalización</label>
          <input id={`${id}-note`} name="note" />
        </div>
        <div className="field">
          <label htmlFor={`${id}-photo`}>Fotografía opcional</label>
          <input
            id={`${id}-photo`}
            name="photo"
            type="file"
            accept="image/jpeg,image/png,image/webp"
          />
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <button className="primary" disabled={busy}>
        {busy ? 'Guardando…' : 'Completar tarea'}
      </button>
    </form>
  );
}
