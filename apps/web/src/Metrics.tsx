import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Minus,
  Table2,
} from 'lucide-react';
import { money, treasuryKinds } from '../../../packages/domain/index.js';
import { request } from './api';
import Reports, { type Records } from './Reports';
import { addDays } from './ScheduleBoard';

// Métricas compara la sucursal elegida al iniciar sesión con el periodo anterior de igual
// duración. Reportes lista cada registro; aquí se ven tendencias.
type Tab =
  'resumen' | 'ventas' | 'compras' | 'productos' | 'personal' | 'dinero' | 'sucursales' | 'alertas';
// Tabs only the owner sees.
const ownerTabs: Tab[] = ['sucursales', 'alertas'];
const tabs: [Tab, string][] = [
  ['resumen', 'Resumen'],
  ['ventas', 'Ventas'],
  ['compras', 'Compras'],
  ['productos', 'Productos'],
  ['personal', 'Personal'],
  ['dinero', 'Dinero'],
  // Only the owner sees every branch.
  ['sucursales', 'Sucursales'],
  ['alertas', 'Alertas'],
];
// Tabs with charts over time, grouped by day, week or month.
const grainTabs: Tab[] = ['ventas', 'compras', 'dinero', 'alertas'];
type Preset = '7' | '30' | 'month' | 'last-month' | '90' | 'year' | 'custom';
const presets: [Preset, string][] = [
  ['7', '7 días'],
  ['30', '30 días'],
  ['month', 'Este mes'],
  ['last-month', 'Mes pasado'],
  ['90', '90 días'],
  ['year', 'Este año'],
  ['custom', 'Otro'],
];
// Periods end on the last finished work day. Today is still short of sales, and comparing it with
// whole days would show a drop that is not there; it is shown apart, as «en curso».
// On the first day of a month or year there is no finished day yet: the period is today alone.
function period(preset: Preset, today: string): [string, string] {
  const last = addDays(today, -1),
    monthStart = `${today.slice(0, 8)}01`,
    since = (start: string): [string, string] => (start > last ? [today, today] : [start, last]);
  if (preset === '7') return [addDays(today, -7), last];
  if (preset === '90') return [addDays(today, -90), last];
  if (preset === 'month') return since(monthStart);
  if (preset === 'year') return since(`${today.slice(0, 4)}-01-01`);
  if (preset === 'last-month') {
    const end = addDays(monthStart, -1);
    return [`${end.slice(0, 8)}01`, end];
  }
  return [addDays(today, -30), last];
}
// Chosen dates that reach today also stop at yesterday, unless today is all that was asked for.
const finished = ([from, to]: [string, string], today: string): [string, string] =>
  from < today && to >= today ? [from, addDays(today, -1)] : [from, to];

// Each tab asks only for what it draws, and what was already fetched is reused for a while.
type Topic =
  | 'sales'
  | 'purchases'
  | 'suppliers'
  | 'products'
  | 'employees'
  | 'expenses'
  | 'cash'
  | 'today'
  | 'branches'
  | 'alerts';
const tabTopics: Record<Tab, Topic[]> = {
  resumen: ['sales', 'purchases', 'suppliers', 'employees', 'expenses', 'cash'],
  ventas: ['sales'],
  compras: ['purchases', 'sales', 'suppliers'],
  productos: ['products', 'sales'],
  personal: ['employees'],
  dinero: ['sales', 'purchases', 'expenses', 'cash'],
  sucursales: ['branches'],
  alertas: ['alerts'],
};
// Topics with an address of their own; the rest travel together in one request.
const ownPath: Partial<Record<Topic, (branch: string, dates: string) => string>> = {
  today: (branch) => `/metrics/today?branch_id=${branch}`,
  branches: (_branch, dates) => `/metrics/branches?${dates}`,
  alerts: (branch, dates) => `/metrics/alerts?branch_id=${branch}&${dates}`,
};
const FRESH = 5 * 60_000;
function useMetrics(branchId: string, from: string, to: string, wanted: Topic[]) {
  const cache = useRef(new Map<string, { at: number; value: any }>()).current;
  const [, redraw] = useState(0),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false);
  const key = (t: Topic) => (t === 'today' ? t : `${t}|${from}|${to}`);
  const valid = !!from && !!to && from <= to;
  useEffect(() => {
    setError('');
    setLoading(false);
    if (!valid) return;
    const missing = wanted.filter(
      (t) => !((cache.get(key(t))?.at ?? 0) > Date.now() - (t === 'today' ? 60_000 : FRESH)),
    );
    if (!missing.length) return;
    let current = true;
    const dates = `from=${from}&to=${to}`;
    const save = (t: Topic, value: any) => cache.set(key(t), { at: Date.now(), value });
    const shared = missing.filter((t) => !ownPath[t]);
    const jobs = missing
      .filter((t) => ownPath[t])
      .map((t) => request(ownPath[t]!(branchId, dates)).then((r) => save(t, r)));
    if (shared.length)
      jobs.push(
        request(`/metrics?branch_id=${branchId}&${dates}&topics=${shared.join(',')}`).then((r) => {
          for (const t of shared) save(t, { range: r.range, previous: r.previous, [t]: r[t] });
        }) as any,
      );
    setLoading(true);
    Promise.all(jobs)
      .then(() => current && redraw((n) => n + 1))
      .catch((e) => current && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [branchId, from, to, wanted.join()]);
  // Only drawn when everything the tab needs is here, for the dates on screen.
  const parts = wanted.map((t) => cache.get(key(t))?.value);
  const main = wanted.filter((t) => t !== 'today');
  const ready =
    valid && main.every((t) => cache.has(key(t)))
      ? Object.assign({}, ...main.map((t) => cache.get(key(t))!.value))
      : null;
  return { ready, today: parts[wanted.indexOf('today')] ?? null, loading, error };
}
const dayCount = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

// Grouping of the trend charts.
type Grain = 'day' | 'week' | 'month';
const grains: [Grain, string][] = [
  ['day', 'Día'],
  ['week', 'Semana'],
  ['month', 'Mes'],
];
const MAX_DAILY = 92;
const defaultGrain = (days: number): Grain => (days <= 31 ? 'day' : days <= 120 ? 'week' : 'month');
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
// A day belongs to the week that starts on its Monday, and to its calendar month.
function bucketOf(date: string, grain: Grain) {
  if (grain === 'month') return date.slice(0, 7);
  if (grain === 'week') return addDays(date, -((weekday(date) + 6) % 7));
  return date;
}
const fmt = (options: Intl.DateTimeFormatOptions, date: string) =>
  new Intl.DateTimeFormat('es-MX', { ...options, timeZone: 'UTC' })
    .format(new Date(`${date.length === 7 ? `${date}-01` : date}T12:00:00Z`))
    .replace('.', '');
function bucketLabel(key: string, grain: Grain) {
  if (grain === 'month') return fmt({ month: 'short' }, key);
  if (grain === 'week') return fmt({ day: 'numeric', month: 'short' }, key);
  return fmt({ day: 'numeric' }, key);
}
function bucketTitle(key: string, grain: Grain, from: string, to: string) {
  if (grain === 'month') return fmt({ month: 'long', year: 'numeric' }, key);
  if (grain === 'week') {
    // The first and last weeks may be cut by the range.
    const start = key < from ? from : key,
      end = addDays(key, 6) < to ? addDays(key, 6) : to;
    return `Semana del ${fmt({ day: 'numeric', month: 'short' }, start)} al ${fmt({ day: 'numeric', month: 'short' }, end)}`;
  }
  return fmt({ weekday: 'long', day: 'numeric', month: 'long' }, key);
}
const shortDate = (date: string) => fmt({ day: 'numeric', month: 'short', year: 'numeric' }, date);
const weekdays = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const weekdayNames = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];

// Every key of the range, so a day without cuts still shows as an empty slot.
function bucketKeys(from: string, to: string, grain: Grain) {
  const keys: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const k = bucketOf(d, grain);
    if (keys[keys.length - 1] !== k) keys.push(k);
  }
  return keys;
}
// Sums daily rows into buckets. The previous period is moved forward by its length first,
// so each bucket faces the same stretch of the period before.
function bucketize<T extends { date: string }>(
  rows: T[],
  grain: Grain,
  pick: (row: T) => Record<string, number>,
  offset = 0,
) {
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const k = bucketOf(offset ? addDays(r.date, offset) : r.date, grain);
    const sum = out.get(k) || {};
    for (const [name, v] of Object.entries(pick(r))) sum[name] = (sum[name] || 0) + v;
    out.set(k, sum);
  }
  return out;
}

const pesos = (cents: number) => money(BigInt(Math.round(cents)));
const compact = (cents: number) => {
  const sign = cents < 0 ? '-' : '',
    v = Math.abs(cents) / 100;
  if (v >= 1_000_000)
    return `${sign}$${(v / 1_000_000).toLocaleString('es-MX', { maximumFractionDigits: 1 })} M`;
  if (v >= 1_000)
    return `${sign}$${(v / 1_000).toLocaleString('es-MX', { maximumFractionDigits: 1 })} mil`;
  return `${sign}$${v.toLocaleString('es-MX', { maximumFractionDigits: 0 })}`;
};
const percent = (ratio: number, digits = 1) =>
  `${(ratio * 100).toLocaleString('es-MX', { maximumFractionDigits: digits })}%`;
const num = (cents: string | number | undefined) => Number(cents ?? 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// --- Indicadores ----------------------------------------------------------------------
type Tone = 'good' | 'bad' | 'neutral';
// Opens the records behind a figure, over this screen, and comes back to it.
const OpenRecords = createContext<(r: Records) => void>(() => {});
// A name or figure that opens its records.
function Linked({ record, children }: { record?: Records; children: ReactNode }) {
  const open = useContext(OpenRecords);
  if (!record) return <>{children}</>;
  return (
    <button className="mt-link" title="Ver sus registros" onClick={() => open(record)}>
      {children}
    </button>
  );
}
// False while the period is today alone: a day in progress is not compared.
const Comparable = createContext(true);
// How a figure moved against the previous period. `upIs` says which direction is good news.
function Change({
  now,
  before,
  upIs = 'good',
  points,
  brief,
}: {
  now: number;
  before: number;
  upIs?: Tone;
  points?: boolean;
  // Without «que el periodo anterior», for a table cell.
  brief?: boolean;
}) {
  if (!useContext(Comparable))
    return brief ? null : <small className="mt-change">Día en curso: aún no se compara</small>;
  if (!points && !before)
    return (
      <small className="mt-change">
        {brief ? 'Sin datos antes' : 'Sin datos del periodo anterior'}
      </small>
    );
  const delta = points ? now - before : (now - before) / Math.abs(before);
  const flat = Math.abs(delta) < 0.0005;
  const up = delta > 0;
  const tone: Tone =
    flat || upIs === 'neutral' ? 'neutral' : up === (upIs === 'good') ? 'good' : 'bad';
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  const amount = points
    ? `${(Math.abs(delta) * 100).toLocaleString('es-MX', { maximumFractionDigits: 1 })} pts`
    : percent(Math.abs(delta));
  return (
    <small className={`mt-change ${tone}`}>
      <Icon size={13} aria-hidden />
      {flat ? 'Igual' : `${up ? 'Sube' : 'Baja'} ${amount}`}
      {!brief && ' que el periodo anterior'}
    </small>
  );
}
// A comparison with few days on record (the app was new, or the store closed) deserves a note.
function Coverage({ now, before, what }: { now: number; before: number; what: string }) {
  if (!useContext(Comparable) || !before || before >= now * 0.8) return null;
  return (
    <small>
      El periodo anterior solo tiene {plural(before, `día con ${what}`, `días con ${what}`)}
    </small>
  );
}
function Stat({
  label,
  value,
  onOpen,
  children,
}: {
  label: string;
  value: string;
  // Makes the whole figure a shortcut to its detail.
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const inside = (
    <>
      <span>
        {label}
        {onOpen && <ChevronRight size={14} aria-hidden />}
      </span>
      <strong>{value}</strong>
      {children}
    </>
  );
  return onOpen ? (
    <button className="mt-stat" onClick={onOpen}>
      {inside}
    </button>
  ) : (
    <div className="mt-stat">{inside}</div>
  );
}
const NARROW = '(max-width: 720px)';
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const change = () => setNarrow(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return narrow;
}

// --- Gráficas -------------------------------------------------------------------------
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
// Round axis steps: 1, 2 or 5 times a power of ten.
function niceMax(max: number, ticks = 4) {
  if (max <= 0) return { top: 1, step: 1 };
  const raw = max / ticks,
    pow = 10 ** Math.floor(Math.log10(raw)),
    step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  return { top: Math.ceil(max / step) * step, step };
}
const SERIES = { cash: '#2a78d6', card: '#eb6834' };
type Segment = { name: string; value: number; color: string };
type Bar = {
  key: string;
  label: string;
  title: string;
  value: number | null;
  segments?: Segment[];
  previous?: number | null;
  // A second amount drawn below zero in red, such as the shortages under the overages.
  below?: number;
  tip: [string, string][];
  // The records this bar adds up.
  record?: Records;
};
// Vertical bars from a zero baseline, with an optional dashed line for the previous period.
function BarChart({
  bars,
  axis,
  top: fixedTop,
  height = 200,
}: {
  bars: Bar[];
  axis: (v: number) => string;
  top?: number;
  height?: number;
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null),
    // A tap or click holds the tip in place, with its link to the records.
    [held, setHeld] = useState(false);
  const openRecords = useContext(OpenRecords);
  const values = bars.flatMap((b) => [b.value ?? 0, b.previous ?? 0, -(b.below ?? 0)]);
  // The axis always holds zero; a negative value (a loss) extends it below.
  const high = Math.max(0, ...values),
    low = Math.min(0, ...values);
  const { step } = fixedTop ? { step: fixedTop / 4 } : niceMax(high - low);
  const top = fixedTop ?? Math.max(step, Math.ceil(high / step) * step),
    floor = fixedTop ? 0 : Math.floor(low / step) * step;
  const left = 58,
    right = 8,
    pad = 8,
    bottom = 24;
  const plot = Math.max(0, width - left - right);
  const band = bars.length ? plot / bars.length : 0;
  const barW = Math.max(1, Math.min(36, band - 2, band * 0.72));
  const y = (v: number) =>
    pad + ((height - pad - bottom) * (top - Math.max(floor, Math.min(v, top)))) / (top - floor);
  const x = (i: number) => left + band * i + band / 2;
  // Labels thin out so they never collide.
  const labelWidth = Math.max(...bars.map((b) => b.label.length), 1) * 6.5 + 12;
  const every = Math.max(1, Math.ceil(bars.length / Math.max(1, Math.floor(plot / labelWidth))));
  const ticks: number[] = [];
  for (let i = 0; floor + i * step <= top + step / 2; i++) ticks.push(floor + i * step);
  const prev = bars.map((b, i) => (b.previous == null ? null : ([x(i), y(b.previous)] as const)));
  const prevPath = prev
    .map((p, i) => (p ? `${i && prev[i - 1] ? 'L' : 'M'}${p[0]},${p[1]}` : ''))
    .join('');
  const radius = Math.min(4, barW / 2);
  // Rounded on top only: the bar stands on the baseline.
  const column = (cx: number, y0: number, y1: number, round: boolean) => {
    const h = y0 - y1,
      r = round ? Math.min(radius, h) : 0,
      l = cx - barW / 2,
      rr = l + barW;
    return `M${l},${y0}V${y1 + r}Q${l},${y1} ${l + r},${y1}H${rr - r}Q${rr},${y1} ${rr},${y1 + r}V${y0}Z`;
  };
  const tip = hover != null ? bars[hover] : null;
  return (
    <div className="mt-chart" ref={ref} onMouseLeave={() => !held && setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Gráfica de barras">
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={left}
                x2={width - right}
                y1={y(t)}
                y2={y(t)}
                className={t ? 'grid' : 'base'}
              />
              <text x={left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tick">
                {axis(t)}
              </text>
            </g>
          ))}
          {bars.map((b, i) => {
            const base = y(0);
            let acc = 0;
            const segs = b.segments || (b.value ? [{ name: '', value: b.value, color: '' }] : []);
            const shown = segs.filter((s) => s.value > 0);
            const down = b.below
              ? b.below
              : !b.segments && (b.value ?? 0) < 0
                ? -(b.value as number)
                : 0;
            const loss = down > 0;
            return (
              <g key={b.key} className={hover != null && hover !== i ? 'dim' : ''}>
                {loss && (
                  // Hangs from the baseline, rounded at its lower end.
                  <path
                    d={(() => {
                      const y0 = base,
                        y1 = y(-down),
                        r = Math.min(radius, y1 - y0),
                        l = x(i) - barW / 2,
                        rr = l + barW;
                      return `M${l},${y0}V${y1 - r}Q${l},${y1} ${l + r},${y1}H${rr - r}Q${rr},${y1} ${rr},${y1 - r}V${y0}Z`;
                    })()}
                    className="bar negative"
                  />
                )}
                {shown.map((s, j) => {
                  const y0 = y(acc) - (j ? 1 : 0),
                    y1 = y(acc + s.value) + (j < shown.length - 1 ? 1 : 0);
                  acc += s.value;
                  return (
                    <path
                      key={s.name || j}
                      d={column(x(i), y0, Math.min(y1, y0), j === shown.length - 1)}
                      style={s.color ? { fill: s.color } : undefined}
                      className="bar"
                    />
                  );
                })}
                {i % every === 0 && (
                  <text x={x(i)} y={height - 6} textAnchor="middle" className="tick">
                    {b.label}
                  </text>
                )}
              </g>
            );
          })}
          {prevPath && <path d={prevPath} className="previous" />}
          {prev.map(
            (p, i) =>
              p &&
              hover === i && <circle key={i} cx={p[0]} cy={p[1]} r={4} className="previous-dot" />,
          )}
          {bars.map((b, i) => (
            <rect
              key={b.key}
              x={left + band * i}
              y={0}
              width={band}
              height={height}
              fill="transparent"
              className={b.record ? 'mt-hit' : undefined}
              onMouseEnter={() => !held && setHover(i)}
              onClick={() => {
                const release = held && hover === i;
                setHeld(!release && !!b.record);
                setHover(i);
              }}
            />
          ))}
        </svg>
      )}
      {tip && hover != null && (
        <div
          className={held ? 'mt-tip held' : 'mt-tip'}
          style={{
            left: Math.min(Math.max(x(hover), 90), width - 90),
          }}
        >
          <strong>{tip.title}</strong>
          {tip.tip.map(([k, v]) => (
            <span key={k}>
              {k}
              <b>{v}</b>
            </span>
          ))}
          {held && tip.record && (
            <button onClick={() => openRecords(tip.record!)}>
              Ver registros <ChevronRight size={14} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
// Horizontal bars for a few named groups (turnos, cajas): name, bar, value.
function Rows({
  items,
  scale,
  danger,
}: {
  items: {
    key: string;
    label: string;
    sub?: string;
    value: number;
    text: string;
    record?: Records;
  }[];
  // A fixed full bar, such as 1 for percentages; otherwise the largest value.
  scale?: number;
  // Bars that measure something bad, such as shortages, are drawn in red.
  danger?: boolean;
}) {
  const max = scale ?? Math.max(0, ...items.map((i) => i.value));
  return (
    <ul className={danger ? 'mt-rows danger' : 'mt-rows'}>
      {items.map((i) => (
        <li key={i.key}>
          <div>
            <strong>
              <Linked record={i.record}>{i.label}</Linked>
            </strong>
            {i.sub && <small>{i.sub}</small>}
          </div>
          <span className="mt-track">
            <i
              style={{
                width: `${max > 0 && i.value > 0 ? Math.max(2, (i.value / max) * 100) : 0}%`,
              }}
            />
          </span>
          <b>{i.text}</b>
        </li>
      ))}
    </ul>
  );
}
type Legend = { label: string; color?: string; dashed?: boolean; negative?: boolean };
// One chart with its title, legend and a table view of the same numbers. Each one folds: on a
// phone only the `main` ones start open, and on a computer all but the `minor` ones.
function Panel({
  title,
  main,
  minor,
  note,
  legend,
  table,
  children,
}: {
  title: string;
  main?: boolean;
  minor?: boolean;
  note?: string;
  legend?: Legend[];
  table?: { headers: string[]; rows: string[][]; records?: (Records | undefined)[] };
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false),
    [open, setOpen] = useState(() => (window.matchMedia(NARROW).matches ? !!main : !minor));
  const id = useId();
  return (
    <section className={open ? 'card mt-panel' : 'card mt-panel closed'}>
      <header>
        <div>
          <h2>
            <button
              className="mt-fold"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
            >
              {title}
              <ChevronDown size={16} aria-hidden />
            </button>
          </h2>
          {note && open && <p>{note}</p>}
        </div>
        {table && open && (
          <button
            className="mt-toggle"
            onClick={() => setAsTable(!asTable)}
            aria-pressed={asTable}
            title={asTable ? 'Ver gráfica' : 'Ver como tabla'}
          >
            {asTable ? <BarChart3 size={15} /> : <Table2 size={15} />}
            {asTable ? 'Gráfica' : 'Tabla'}
          </button>
        )}
      </header>
      <div id={id}>
        {open && (
          <>
            {legend && !asTable && (
              <ul className="mt-legend">
                {legend.map((l) => (
                  <li key={l.label}>
                    <i
                      className={l.dashed ? 'dashed' : l.negative ? 'negative' : ''}
                      style={l.color ? { background: l.color } : undefined}
                    />
                    {l.label}
                  </li>
                ))}
              </ul>
            )}
            {asTable && table ? (
              <div className="table-wrap">
                <table className="rp-table mt-table">
                  <thead>
                    <tr>
                      {table.headers.map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((r, i) => (
                      <tr key={i}>
                        {r.map((c, j) => (
                          <td key={j} data-label={table.headers[j]}>
                            {j ? c : <Linked record={table.records?.[i]}>{c}</Linked>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              children
            )}
          </>
        )}
      </div>
    </section>
  );
}
const Empty = ({ text }: { text: string }) => <p className="mt-empty">{text}</p>;

// --- Pantalla -------------------------------------------------------------------------
export default function Metrics({
  branchId,
  branchName,
  today,
  zone,
  owner = false,
  onError,
}: {
  zone: string;
  onError: (e: unknown) => void;
  branchId: string;
  branchName: string;
  today: string;
  owner?: boolean;
}) {
  const [tab, setTab] = useState<Tab>('resumen'),
    [preset, setPreset] = useState<Preset>('30'),
    [custom, setCustom] = useState<[string, string]>([addDays(today, -30), addDays(today, -1)]),
    [chosenGrain, setGrain] = useState<Grain | null>(null);
  const [from, to] = preset === 'custom' ? finished(custom, today) : period(preset, today);
  const days = dayCount(from, to);
  const grain =
    chosenGrain && !(chosenGrain === 'day' && days > MAX_DAILY) ? chosenGrain : defaultGrain(days);
  // The screen stays as it was under the records, so going back returns to the same place.
  const [records, setRecords] = useState<Records | null>(null),
    place = useRef(0);
  const openRecords = (r: Records) => {
    place.current = window.scrollY;
    setRecords(r);
    window.scrollTo({ top: 0 });
  };
  useLayoutEffect(() => {
    if (!records && place.current) window.scrollTo({ top: place.current });
  }, [records]);
  const narrow = useNarrow();
  const choose = (key: Preset) => {
    if (key === 'custom') setCustom([from, to]);
    setPreset(key);
  };
  const go = (key: Tab) => {
    place.current = 0;
    setTab(key);
    window.scrollTo({ top: 0 });
  };
  const onlyToday = from === today;
  const withToday = !onlyToday && ['resumen', 'ventas', 'compras', 'dinero'].includes(tab);
  const {
    ready,
    today: current,
    loading,
    error,
  } = useMetrics(branchId, from, to, withToday ? [...tabTopics[tab], 'today'] : tabTopics[tab]);
  return (
    <OpenRecords value={openRecords}>
      {records && (
        <Reports
          branchId={branchId}
          branchName={branchName}
          zone={zone}
          today={today}
          onError={onError}
          records={records}
          onBack={() => setRecords(null)}
        />
      )}
      <div className="metrics" hidden={!!records}>
        <div className="rp-bar">
          {narrow ? (
            <>
              <label className="mt-pick">
                Periodo
                <select value={preset} onChange={(e) => choose(e.target.value as Preset)}>
                  {presets.map(([key, text]) => (
                    <option key={key} value={key}>
                      {key === 'custom' ? 'Otras fechas' : text}
                    </option>
                  ))}
                </select>
              </label>
              {grainTabs.includes(tab) && (
                <label className="mt-pick">
                  Agrupar por
                  <select value={grain} onChange={(e) => setGrain(e.target.value as Grain)}>
                    {grains.map(([key, text]) => (
                      <option key={key} value={key} disabled={key === 'day' && days > MAX_DAILY}>
                        {text}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          ) : (
            <div className="rp-periods" role="group" aria-label="Periodo">
              {presets.map(([key, text]) => (
                <button
                  key={key}
                  className={preset === key ? 'selected' : ''}
                  aria-pressed={preset === key}
                  onClick={() => choose(key)}
                >
                  {text}
                </button>
              ))}
            </div>
          )}
        </div>
        {preset === 'custom' && (
          <div className="rp-dates">
            <label>
              Desde
              <input
                type="date"
                value={custom[0]}
                max={custom[1]}
                onChange={(e) => setCustom([e.target.value, custom[1]])}
              />
            </label>
            <label>
              Hasta
              <input
                type="date"
                value={custom[1]}
                min={custom[0]}
                max={today}
                onChange={(e) => setCustom([custom[0], e.target.value])}
              />
            </label>
          </div>
        )}
        <div className="mt-head">
          <div className="rp-choice mt-tabs" role="group" aria-label="Tema">
            {tabs
              .filter(([key]) => !ownerTabs.includes(key) || owner)
              .map(([key, text]) => (
                <button
                  key={key}
                  className={tab === key ? 'selected' : ''}
                  aria-pressed={tab === key}
                  onClick={() => go(key)}
                >
                  {text}
                </button>
              ))}
          </div>
          {!narrow && grainTabs.includes(tab) && (
            <div className="rp-choice mt-grain" role="group" aria-label="Agrupar por">
              {grains.map(([key, text]) => (
                <button
                  key={key}
                  className={grain === key ? 'selected' : ''}
                  aria-pressed={grain === key}
                  disabled={key === 'day' && days > MAX_DAILY}
                  title={key === 'day' && days > MAX_DAILY ? 'Disponible hasta 92 días' : undefined}
                  onClick={() => setGrain(key)}
                >
                  {text}
                </button>
              ))}
            </div>
          )}
        </div>
        <p className="rp-context">
          {tab === 'sucursales' ? 'Todas las sucursales activas' : branchName} ·{' '}
          <strong>
            {onlyToday ? `Hoy, ${shortDate(from)}` : `${shortDate(from)} – ${shortDate(to)}`}
          </strong>
          {onlyToday && (
            <>
              {' '}
              · el día sigue en curso
              {preset === 'month' || preset === 'year'
                ? ` y es el primero ${preset === 'month' ? 'del mes' : 'del año'}`
                : ''}
            </>
          )}
          {ready && !onlyToday && (
            <>
              {' '}
              · comparado con {shortDate(ready.previous.from)} – {shortDate(ready.previous.to)}
            </>
          )}
          {loading && ready && <span> · Actualizando…</span>}
        </p>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {preset === 'custom' && custom[1] >= today && !onlyToday && (
          <p className="rp-note mt-caveat">
            Hoy sigue en curso: el periodo llega hasta ayer y lo de hoy se muestra aparte.
          </p>
        )}
        {withToday && current && <Today t={current} />}
        <Comparable value={!onlyToday}>
          {!ready ? (
            !error && <p className="rp-note">Cargando métricas…</p>
          ) : tab === 'resumen' ? (
            <Overview m={ready} days={days} go={go} />
          ) : tab === 'ventas' ? (
            <SalesMetrics m={ready} grain={grain} days={days} />
          ) : tab === 'compras' ? (
            <>
              <PurchaseMetrics m={ready} grain={grain} days={days} />
              <h2 className="mt-section">Proveedores</h2>
              <SupplierMetrics m={ready} days={days} />
            </>
          ) : tab === 'productos' ? (
            <ProductMetrics m={ready} />
          ) : tab === 'personal' ? (
            <EmployeeMetrics m={ready} />
          ) : tab === 'dinero' ? (
            <>
              <ProfitMetrics m={ready} grain={grain} />
              <h2 className="mt-section">Faltantes y sobrantes</h2>
              <CashMetrics m={ready} grain={grain} />
            </>
          ) : tab === 'alertas' ? (
            <AlertMetrics a={ready} grain={grain} />
          ) : (
            <BranchMetrics c={ready} current={branchId} />
          )}
        </Comparable>
      </div>
    </OpenRecords>
  );
}

// Resumen: the figures that matter, and in plain words what changed or needs a look.
type Finding = {
  key: string;
  tone: Tone;
  text: string;
  detail?: string;
  to: Tab;
  record?: Records;
};
const SHOWN = 6;
// Moves smaller than this happen every period.
const SALES_MOVE = 0.05,
  SHARE_MOVE = 0.03;
function findings(m: any, days: number, compare: boolean): Finding[] {
  const bad: Finding[] = [],
    rest: Finding[] = [];
  const s = m.sales.totals,
    ps = m.sales.previous.totals;
  const sales = num(s.sales_cents),
    salesBefore = num(ps.sales_cents),
    bought = num(m.purchases.totals.net_cents),
    boughtBefore = num(m.purchases.previous.totals.net_cents);
  // Without most of the days on record before, a change says little.
  const comparable = compare && ps.days >= s.days * 0.8 && salesBefore > 0;
  const change = comparable ? sales / salesBefore - 1 : 0;
  if (Math.abs(change) >= SALES_MOVE)
    (change < 0 ? bad : rest).push({
      key: 'sales',
      tone: change < 0 ? 'bad' : 'good',
      text: `Las ventas ${change < 0 ? 'bajaron' : 'subieron'} ${percent(Math.abs(change))}`,
      detail: `${pesos(Math.abs(sales - salesBefore))} ${change < 0 ? 'menos' : 'más'} que en el periodo anterior`,
      to: 'ventas',
    });
  if (comparable && sales && Math.abs(bought / sales - boughtBefore / salesBefore) >= SHARE_MOVE) {
    const up = bought / sales > boughtBefore / salesBefore;
    (up ? bad : rest).push({
      key: 'share',
      tone: up ? 'bad' : 'good',
      text: `De cada $100 vendidos, ${pesos((bought / sales) * 10_000)} se fueron a proveedores`,
      detail: `Antes eran ${pesos((boughtBefore / salesBefore) * 10_000)}`,
      to: 'compras',
    });
  }
  const spent = num(m.expenses.totals.amount_cents),
    spentBefore = num(m.expenses.previous.totals.amount_cents);
  if (compare && spentBefore && spent >= spentBefore * 1.5 && spent >= sales * 0.01)
    bad.push({
      key: 'expenses',
      tone: 'bad',
      text: `Los gastos extraordinarios subieron ${percent(spent / spentBefore - 1, 0)}`,
      detail: `${pesos(spent)} contra ${pesos(spentBefore)} del periodo anterior`,
      record: inPeriod(m, 'general', { query: treasuryKinds.expense }),
      to: 'dinero',
    });
  const people = (m.cash.by_person as any[])
    .map((p) => ({ ...p, all: joinCounts(p.cut, p.supplier) }))
    .filter((p) => pattern(p.all))
    .sort((a, b) => b.all.shortCents - a.all.shortCents);
  for (const p of people)
    bad.push({
      key: `short-${p.user_id}`,
      tone: 'bad',
      text: `${p.employee} lleva ${p.all.short} faltantes en ${p.all.counts} conteos`,
      detail: `Suman ${pesos(p.all.shortCents)}`,
      record: shortRecords(m, p),
      to: 'dinero',
    });
  const staff = m.employees.people as any[];
  for (const p of staff) {
    if (p.absences >= 2 && p.absences >= p.scheduled * 0.1)
      bad.push({
        key: `absent-${p.user_id}`,
        tone: 'bad',
        text: `${p.employee} lleva ${p.absences} faltas`,
        detail: `De ${plural(p.scheduled, 'turno programado', 'turnos programados')}`,
        record: inPeriod(m, 'personal', { view: 'incidents', person: p.user_id }),
        to: 'personal',
      });
    if (p.late >= 3 && p.late >= p.scheduled * 0.15)
      bad.push({
        key: `late-${p.user_id}`,
        tone: 'bad',
        text: `${p.employee} lleva ${p.late} retardos`,
        detail: `De ${plural(p.scheduled, 'turno programado', 'turnos programados')}`,
        record: inPeriod(m, 'personal', { view: 'incidents', person: p.user_id }),
        to: 'personal',
      });
    if (p.tasks_missed >= 5 && taskRate(p)! < 0.7)
      bad.push({
        key: `tasks-${p.user_id}`,
        tone: 'bad',
        text: `${p.employee} dejó ${p.tasks_missed} tareas sin hacer`,
        detail: `Cumplió ${percent(taskRate(p)!, 0)}`,
        record: inPeriod(m, 'tareas', { filter: 'missed', query: p.employee }),
        to: 'personal',
      });
  }
  if (m.employees.totals.missing_cut)
    bad.push({
      key: 'missing',
      tone: 'bad',
      text: `Hubo ${plural(m.employees.totals.missing_cut, 'turno sin corte', 'turnos sin corte')}`,
      record: inPeriod(m, 'personal', { view: 'incidents' }),
      to: 'personal',
    });
  const { rising, stopped } = readSuppliers(m, days);
  if (compare)
    for (const x of [...rising].sort((a, b) => b.net - a.net).slice(0, 3))
      rest.push({
        key: `rise-${x.id}`,
        tone: 'neutral',
        text: `El ticket promedio de ${x.company} subió ${percent(x.change, 0)}`,
        detail: `De ${pesos(x.avgBefore)} a ${pesos(x.avg)}`,
        record: inBoth(m, 'gastos', { view: 'tickets', query: x.company }),
        to: 'compras',
      });
  for (const x of stopped.filter((x) => x.active).slice(0, 3))
    rest.push({
      key: `stopped-${x.id}`,
      tone: 'neutral',
      text: `${x.company} no viene desde hace ${x.away} días`,
      detail:
        x.usual <= 1.05
          ? 'Venía a diario'
          : `Venía cada ${x.usual.toLocaleString('es-MX', { maximumFractionDigits: 1 })} días`,
      record: inBoth(m, 'gastos', { view: 'tickets', query: x.company }),
      to: 'compras',
    });
  return [...bad, ...rest];
}
function Overview({ m, days, go }: { m: any; days: number; go: (tab: Tab) => void }) {
  const [all, setAll] = useState(false);
  const openRecords = useContext(OpenRecords);
  const compare = useContext(Comparable);
  const now = {
      sales: num(m.sales.totals.sales_cents),
      bought: num(m.purchases.totals.net_cents),
      spent: num(m.expenses.totals.amount_cents),
    },
    before = {
      sales: num(m.sales.previous.totals.sales_cents),
      bought: num(m.purchases.previous.totals.net_cents),
      spent: num(m.expenses.previous.totals.amount_cents),
    };
  const result = now.sales - now.bought - now.spent,
    resultBefore = before.sales - before.bought - before.spent;
  const cash = joinCounts(m.cash.totals.cut, m.cash.totals.supplier),
    cashBefore = joinCounts(m.cash.previous.totals.cut, m.cash.previous.totals.supplier);
  const staff = m.employees.totals,
    staffBefore = m.employees.previous.totals;
  const punctual = onTime(staff),
    punctualBefore = onTime(staffBefore),
    tasks = taskRate(staff),
    tasksBefore = taskRate(staffBefore);
  const list = findings(m, days, compare);
  return (
    <>
      <div className="mt-stats six">
        <Stat label="Ventas" value={pesos(now.sales)} onOpen={() => go('ventas')}>
          <Change now={now.sales} before={before.sales} />
          <Coverage now={m.sales.totals.days} before={m.sales.previous.totals.days} what="cortes" />
        </Stat>
        <Stat label="Compras" value={pesos(now.bought)} onOpen={() => go('compras')}>
          <Change now={now.bought} before={before.bought} upIs="neutral" />
          {now.sales > 0 && <small>{percent(now.bought / now.sales)} de las ventas</small>}
        </Stat>
        <Stat label="Resultado de caja" value={pesos(result)} onOpen={() => go('dinero')}>
          <Change now={result} before={resultBefore} />
          <small>Ventas menos compras y gastos extraordinarios</small>
        </Stat>
        <Stat label="Faltantes" value={pesos(cash.shortCents)} onOpen={() => go('dinero')}>
          <Change now={cash.shortCents} before={cashBefore.shortCents} upIs="bad" />
          <small>
            {cash.short} de {plural(cash.counts, 'conteo', 'conteos')}
          </small>
        </Stat>
        <Stat
          label="Turnos a tiempo"
          value={punctual == null ? '—' : percent(punctual)}
          onOpen={() => go('personal')}
        >
          {punctual != null && punctualBefore != null && (
            <Change now={punctual} before={punctualBefore} points />
          )}
          <small>
            {plural(staff.absences, 'falta', 'faltas')} ·{' '}
            {plural(staff.late, 'retardo', 'retardos')}
          </small>
        </Stat>
        <Stat
          label="Tareas cumplidas"
          value={tasks == null ? '—' : percent(tasks)}
          onOpen={() => go('personal')}
        >
          {tasks != null && tasksBefore != null && (
            <Change now={tasks} before={tasksBefore} points />
          )}
          <small>{plural(staff.tasks_missed, 'no realizada', 'no realizadas')}</small>
        </Stat>
      </div>
      <section className="card mt-panel">
        <header>
          <div>
            <h2>Lo que cambió</h2>
            <p>Lo que conviene revisar de este periodo. Toca un renglón para ver el detalle.</p>
          </div>
        </header>
        {list.length ? (
          <ul className="mt-findings">
            {(all ? list : list.slice(0, SHOWN)).map((f) => (
              <li key={f.key}>
                <button onClick={() => (f.record ? openRecords(f.record) : go(f.to))}>
                  <i className={f.tone} aria-hidden />
                  <span>
                    <strong>{f.text}</strong>
                    {f.detail && <small>{f.detail}</small>}
                  </span>
                  <ChevronRight size={16} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rp-calm">
            <CheckCircle2 size={16} /> Nada fuera de lo normal en este periodo.
          </p>
        )}
        {list.length > SHOWN && (
          <button className="secondary rp-more" onClick={() => setAll(!all)}>
            {all ? 'Ver menos' : `Ver todo (${list.length})`}
          </button>
        )}
      </section>
    </>
  );
}

// The day in progress, apart from every comparison.
function Today({ t }: { t: any }) {
  return (
    <p className="mt-today">
      <strong>Hoy, en curso</strong>
      <span>
        Ventas <b>{pesos(num(t.sales_cents))}</b>{' '}
        {t.cuts ? `en ${plural(t.cuts, 'corte', 'cortes')}` : 'todavía sin cortes'}
      </span>
      <span>
        Compras <b>{pesos(num(t.purchases_cents))}</b>
        {t.tickets ? ` en ${plural(t.tickets, 'ticket', 'tickets')}` : ''}
      </span>
      {num(t.expenses_cents) > 0 && (
        <span>
          Gastos <b>{pesos(num(t.expenses_cents))}</b>
        </span>
      )}
    </p>
  );
}

// The records of one topic: of the whole period, or of one bar of a chart.
const inPeriod = (m: any, key: Records['key'], target?: Records['target']): Records => ({
  key,
  from: m.range.from,
  to: m.range.to,
  target,
});
function inBucket(
  m: any,
  bucket: string,
  grain: Grain,
  key: Records['key'],
  target?: Records['target'],
): Records {
  const start = grain === 'month' ? `${bucket}-01` : bucket;
  const end =
    grain === 'month'
      ? addDays(`${addDays(start, 31).slice(0, 7)}-01`, -1)
      : grain === 'week'
        ? addDays(start, 6)
        : start;
  return {
    key,
    from: start < m.range.from ? m.range.from : start,
    to: end > m.range.to ? m.range.to : end,
    target,
  };
}
// This period and the one before, within what Reportes can show at once.
const inBoth = (m: any, key: Records['key'], target?: Records['target']): Records => {
  const oldest = addDays(m.range.to, -400);
  return {
    ...inPeriod(m, key, target),
    from: m.previous.from < oldest ? oldest : m.previous.from,
  };
};

// The trend of one daily measure, with the previous period aligned bucket by bucket.
function trend(
  m: any,
  rows: any[],
  previousRows: any[],
  grain: Grain,
  pick: (r: any) => Record<string, number>,
) {
  const offset = dayCount(m.previous.from, m.previous.to);
  const now = bucketize(rows, grain, pick),
    before = bucketize(previousRows, grain, pick, offset);
  return bucketKeys(m.range.from, m.range.to, grain).map((key) => ({
    key,
    now: now.get(key),
    before: before.get(key),
  }));
}
function weekdayRows(rows: any[], field: string) {
  return weekdays.map((name, i) => {
    const r = rows.find((w) => w.weekday === i + 1);
    return { name, full: weekdayNames[i], days: r?.days ?? 0, avg: r ? num(r[field]) / r.days : 0 };
  });
}

function SalesMetrics({ m, grain, days }: { m: any; grain: Grain; days: number }) {
  const s = m.sales,
    t = s.totals,
    p = s.previous.totals;
  const sales = num(t.sales_cents),
    before = num(p.sales_cents);
  const card = sales ? num(t.card_cents) / sales : 0,
    cardBefore = before ? num(p.card_cents) / before : 0;
  if (!t.cuts)
    return (
      <section className="card mt-panel">
        <Empty text="No hay cortes en este periodo. Las ventas salen de los cortes de cada turno." />
      </section>
    );
  const series = trend(m, s.by_day, s.previous.by_day, grain, (r) => ({
    sales: num(r.sales_cents),
    card: num(r.card_cents),
    cuts: r.cuts,
  }));
  const grainName = { day: 'día', week: 'semana', month: 'mes' }[grain];
  const bars: Bar[] = series.map(({ key, now, before }) => ({
    key,
    label: bucketLabel(key, grain),
    title: bucketTitle(key, grain, m.range.from, m.range.to),
    value: now?.sales ?? 0,
    // A stretch without records is a gap in the line, not a zero.
    previous: before?.sales ?? null,
    tip: [
      ['Ventas', pesos(now?.sales ?? 0)],
      ['Periodo anterior', before ? pesos(before.sales) : 'Sin registros'],
      ['Cortes', String(now?.cuts ?? 0)],
    ],
    record: now && inBucket(m, key, grain, 'ventas'),
  }));
  const mix: Bar[] = series.map(({ key, now }) => {
    const total = now?.sales ?? 0,
      cardShare = total ? (now?.card ?? 0) / total : 0;
    return {
      key,
      label: bucketLabel(key, grain),
      title: bucketTitle(key, grain, m.range.from, m.range.to),
      value: total ? 1 : null,
      segments: total
        ? [
            { name: 'Efectivo', value: 1 - cardShare, color: SERIES.cash },
            { name: 'Tarjeta', value: cardShare, color: SERIES.card },
          ]
        : [],
      tip: total
        ? [
            ['Efectivo', `${pesos(total - (now?.card ?? 0))} · ${percent(1 - cardShare)}`],
            ['Tarjeta', `${pesos(now?.card ?? 0)} · ${percent(cardShare)}`],
          ]
        : [['Sin cortes', '']],
      record: now && inBucket(m, key, grain, 'ventas'),
    };
  });
  const week = weekdayRows(s.by_weekday, 'sales_cents');
  const shifts = ['Mañana', 'Tarde'].map((label) => {
    const r = s.by_shift.find((x: any) => x.label === label);
    return { label, cuts: r?.cuts ?? 0, sales: num(r?.sales_cents) };
  });
  const registers = s.by_register.map((r: any) => ({
    n: r.register_number,
    cuts: r.cuts,
    sales: num(r.sales_cents),
  }));
  return (
    <>
      <div className="mt-stats">
        <Stat label="Ventas" value={pesos(sales)}>
          <Change now={sales} before={before} />
          <Coverage now={t.days} before={p.days} what="cortes" />
        </Stat>
        <Stat label="Promedio por día" value={pesos(sales / t.days)}>
          <small>{plural(t.days, 'día con cortes', 'días con cortes')}</small>
        </Stat>
        <Stat label="Venta promedio por turno" value={pesos(sales / t.cuts)}>
          <Change now={sales / t.cuts} before={p.cuts ? before / p.cuts : 0} />
        </Stat>
        <Stat label="Pagado con tarjeta" value={percent(card)}>
          <Change now={card} before={cardBefore} upIs="neutral" points />
        </Stat>
      </div>
      <Panel
        main
        title={`Ventas por ${grainName}`}
        note="Cada barra suma los cortes de ese periodo. La línea punteada es el periodo anterior, alineado día por día."
        legend={[{ label: 'Este periodo' }, { label: 'Periodo anterior', dashed: true }]}
        table={{
          headers: ['Periodo', 'Ventas', 'Periodo anterior', 'Cortes'],
          rows: bars.map((b) => [b.title, ...b.tip.map(([, v]) => v)]),
          records: bars.map((b) => b.record),
        }}
      >
        <BarChart bars={bars} axis={compact} />
      </Panel>
      <div className="mt-pair">
        <Panel
          title="Mañana contra tarde"
          note="Total vendido en cada turno y su venta promedio por corte."
        >
          <Rows
            items={shifts.map((x) => ({
              key: x.label,
              label: `Turno ${x.label.toLowerCase()}`,
              sub: x.cuts
                ? `${plural(x.cuts, 'corte', 'cortes')} · ${pesos(x.sales / x.cuts)} por corte`
                : 'Sin cortes',
              value: x.sales,
              record: x.cuts ? inPeriod(m, 'ventas', { query: x.label }) : undefined,
              text: pesos(x.sales),
            }))}
          />
        </Panel>
        <Panel title="Por caja" note="Total vendido en cada caja y su venta promedio por corte.">
          <Rows
            items={registers.map((r: any) => ({
              key: String(r.n),
              label: `Caja ${r.n}`,
              sub: `${plural(r.cuts, 'corte', 'cortes')} · ${pesos(r.sales / r.cuts)} por corte`,
              value: r.sales,
              record: inPeriod(m, 'ventas', { query: `caja ${r.n}` }),
              text: pesos(r.sales),
            }))}
          />
        </Panel>
      </div>
      <Panel
        title="Por día de la semana"
        note="Venta promedio de cada día de la semana, contando solo los días con cortes."
        table={{
          headers: ['Día', 'Venta promedio', 'Días con cortes'],
          rows: week.map((w) => [w.full, pesos(w.avg), String(w.days)]),
        }}
      >
        <BarChart
          bars={week.map((w) => ({
            key: w.name,
            label: w.name,
            title: `Los ${w.full}`,
            value: w.avg,
            tip: [
              ['Venta promedio', pesos(w.avg)],
              ['Días con cortes', String(w.days)],
            ],
          }))}
          axis={compact}
        />
      </Panel>
      <Panel
        title="Efectivo y tarjeta"
        note={`Qué parte de lo vendido en cada ${grainName} se pagó con tarjeta.`}
        legend={[
          { label: 'Efectivo', color: SERIES.cash },
          { label: 'Tarjeta', color: SERIES.card },
        ]}
        table={{
          headers: ['Periodo', 'Efectivo', 'Tarjeta'],
          rows: mix.filter((b) => b.value).map((b) => [b.title, ...b.tip.map(([, v]) => v)]),
        }}
      >
        <BarChart bars={mix} axis={(v) => percent(v, 0)} top={1} />
      </Panel>
      {days < 7 && (
        <p className="rp-note">
          Con menos de una semana, las comparaciones por día de la semana dicen poco: elige 30 o 90
          días.
        </p>
      )}
    </>
  );
}

// A plain table that stacks into cards on a phone.
function Table({
  headers,
  rows,
}: {
  headers: string[];
  rows: { key: string; cells: ReactNode[]; record?: Records }[];
}) {
  return (
    <div className="table-wrap">
      <table className="rp-table mt-table">
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => (
                <td key={i} data-label={headers[i]}>
                  <div>{i ? c : <Linked record={r.record}>{c}</Linked>}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const RANKED = 5;
// A rise in the average ticket this large is worth a look.
const RISE = 0.1;
const STOPPED_TIMES = 3,
  STOPPED_DAYS = 7;
// The suppliers of the period with their average ticket, those whose ticket rose and those who
// stopped coming.
function readSuppliers(m: any, days: number) {
  const list = (m.suppliers as any[]).map((x) => ({
    ...x,
    net: num(x.net_cents),
    before: num(x.previous_net_cents),
    avg: x.tickets ? num(x.net_cents) / x.tickets : 0,
    avgBefore: x.previous_tickets ? num(x.previous_net_cents) / x.previous_tickets : 0,
  }));
  const current = list.filter((x) => x.tickets > 0);
  // Comparable: at least two tickets in each period, so one big order doesn't decide it.
  const comparable = current.filter((x) => x.tickets >= 2 && x.previous_tickets >= 2);
  const rising = comparable
    .map((x) => ({ ...x, change: x.avg / x.avgBefore - 1 }))
    .filter((x) => x.change >= RISE)
    .sort((a, b) => b.change - a.change);
  // A supplier stopped coming when it has been away at least three times its usual gap
  // (and a week): a weekly supplier missing from a 7-day period is not news.
  const stopped = list
    .map((x) => {
      const visits = x.days + x.previous_days;
      const usual = (days * 2) / visits;
      const away = dayCount(x.last_visit, m.range.to) - 1;
      return { ...x, usual, away, total: x.net + x.before };
    })
    .filter((x) => x.away >= Math.max(STOPPED_DAYS, x.usual * STOPPED_TIMES))
    .sort((a, b) => b.total - a.total);
  return { list, current, comparable, rising, stopped };
}
// Proveedores: who takes the money, how often they come and who stopped coming.
function SupplierMetrics({ m, days }: { m: any; days: number }) {
  const [all, setAll] = useState(false);
  const { list, current, comparable, rising, stopped } = readSuppliers(m, days);
  const previousCount = list.filter((x) => x.previous_tickets > 0).length;
  const total = current.reduce((sum, x) => sum + x.net, 0);
  const share = (cents: number) => (total > 0 ? cents / total : 0);
  const top5 = share(current.slice(0, 5).reduce((sum, x) => sum + x.net, 0));
  // How often a supplier comes: the days of the period over the days it came.
  const frequency = (x: any) =>
    x.days >= 2
      ? `cada ${(days / x.days).toLocaleString('es-MX', { maximumFractionDigits: 1 })} días`
      : x.days === 1
        ? '1 visita'
        : 'sin visitas';
  const types = new Map<string, { label: string; net: number; suppliers: number }>();
  for (const x of current) {
    const label = x.product_type.trim() || 'Sin tipo';
    const key = label.toLocaleLowerCase('es-MX');
    const t = types.get(key) || { label, net: 0, suppliers: 0 };
    t.net += x.net;
    t.suppliers++;
    types.set(key, t);
  }
  const byType = [...types.values()].sort((a, b) => b.net - a.net);
  if (!current.length && !stopped.length)
    return (
      <section className="card mt-panel">
        <Empty text="No hay tickets de proveedores en este periodo ni en el anterior." />
      </section>
    );
  const ranked = all ? current : current.slice(0, RANKED);
  return (
    <>
      <div className="mt-stats">
        <Stat label="Proveedores con compras" value={String(current.length)}>
          <Change now={current.length} before={previousCount} upIs="neutral" />
        </Stat>
        <Stat label="Los 5 principales" value={total > 0 ? percent(top5) : '—'}>
          <small>
            {current.length <= 5
              ? `Solo ${plural(current.length, 'proveedor tuvo', 'proveedores tuvieron')} compras`
              : 'del gasto neto del periodo'}
          </small>
        </Stat>
        <Stat label="Ticket promedio al alza" value={String(rising.length)}>
          <small>
            {comparable.length
              ? `de ${plural(comparable.length, 'proveedor comparable', 'proveedores comparables')}`
              : 'Sin proveedores comparables'}
          </small>
        </Stat>
        <Stat label="Dejaron de venir" value={String(stopped.length)}>
          <small>Sin venir mucho más de lo habitual</small>
        </Stat>
      </div>
      <Panel
        main
        title="Ranking por gasto"
        note="Compras netas de cada proveedor, su parte del gasto y cada cuántos días vino en promedio."
        table={{
          headers: [
            'Proveedor',
            'Compras netas',
            'Parte del gasto',
            'Tickets',
            'Ticket promedio',
            'Días con visita',
            'Periodo anterior',
          ],
          rows: current.map((x) => [
            x.company,
            pesos(x.net),
            percent(share(x.net)),
            String(x.tickets),
            pesos(x.avg),
            String(x.days),
            pesos(x.before),
          ]),
          records: current.map((x) => inPeriod(m, 'gastos', { view: 'tickets', query: x.company })),
        }}
      >
        {current.length ? (
          <>
            <Rows
              items={ranked.map((x) => ({
                key: x.id,
                label: x.company,
                sub: `${percent(share(x.net))} del gasto · ${plural(x.tickets, 'ticket', 'tickets')} de ${pesos(x.avg)} · ${frequency(x)}`,
                value: x.net,
                record: inPeriod(m, 'gastos', { view: 'tickets', query: x.company }),
                text: pesos(x.net),
              }))}
            />
            {current.length > RANKED && (
              <button className="secondary rp-more" onClick={() => setAll(!all)}>
                {all ? `Ver los ${RANKED} principales` : `Ver todos (${current.length})`}
              </button>
            )}
          </>
        ) : (
          <Empty text="Ningún proveedor tuvo compras en este periodo." />
        )}
      </Panel>
      <Panel
        minor
        title="Por tipo de producto"
        note="Gasto neto agrupado por el tipo de producto del directorio de proveedores."
      >
        {byType.length ? (
          <Rows
            items={byType.map((t) => ({
              key: t.label,
              label: t.label,
              sub: `${percent(share(t.net))} del gasto · ${plural(t.suppliers, 'proveedor', 'proveedores')}`,
              value: t.net,
              text: pesos(t.net),
            }))}
          />
        ) : (
          <Empty text="Sin compras en el periodo." />
        )}
        {types.has('sin tipo') && (
          <p className="rp-note">
            Para separar «Sin tipo», completa el tipo de producto en el directorio de Caja
            proveedores.
          </p>
        )}
      </Panel>
      <Panel
        title="Ticket promedio al alza"
        note={`Proveedores cuyo ticket promedio subió ${percent(RISE, 0)} o más contra el periodo anterior. Puede ser aumento de precios o pedidos más grandes: toca un proveedor para ver sus tickets de ambos periodos.`}
      >
        {rising.length ? (
          <Table
            headers={['Proveedor', 'Ticket promedio', 'Antes', 'Cambio', 'Tickets (antes)']}
            rows={rising.map((x) => ({
              key: x.id,
              record: inBoth(m, 'gastos', { view: 'tickets', query: x.company }),
              cells: [
                x.company,
                pesos(x.avg),
                pesos(x.avgBefore),
                <span className="badge amber-badge">Sube {percent(x.change)}</span>,
                `${x.tickets} (${x.previous_tickets})`,
              ],
            }))}
          />
        ) : (
          <Empty
            text={
              comparable.length
                ? 'Ningún ticket promedio subió 10% o más.'
                : 'Hace falta que un proveedor tenga al menos dos tickets en cada periodo para compararlo.'
            }
          />
        )}
      </Panel>
      <Panel
        title="Dejaron de venir"
        note="Proveedores que llevan sin venir al menos tres veces lo que solían tardar entre visitas (y como mínimo una semana), contando este periodo y el anterior."
      >
        {stopped.length ? (
          <Table
            headers={['Proveedor', 'Última visita', 'Venía', 'Compras en ambos periodos']}
            rows={stopped.map((x) => ({
              key: x.id,
              record: inBoth(m, 'gastos', { view: 'tickets', query: x.company }),
              cells: [
                <>
                  {x.company}
                  {!x.active && <span className="badge muted-badge mt-inline">Inactivo</span>}
                </>,
                `${shortDate(x.last_visit)} · hace ${plural(x.away, 'día', 'días')}`,
                x.usual <= 1.05
                  ? 'Diario'
                  : `Cada ${x.usual.toLocaleString('es-MX', { maximumFractionDigits: 1 })} días`,
                pesos(x.total),
              ],
            }))}
          />
        ) : (
          <Empty text="Todos los proveedores siguen viniendo con su frecuencia habitual." />
        )}
      </Panel>
    </>
  );
}

// Productos: purchase prices that rose, stock below zero and what sells most.
const perPiece = (mills: string | number) => pesos(Number(mills) / 10);
const quantity = (milli: string, bulk: boolean) =>
  `${(Number(milli) / 1000).toLocaleString('es-MX', { maximumFractionDigits: 3 })} ${bulk ? 'kg' : 'pzas'}`;
function ProductMetrics({ m }: { m: any }) {
  const p = m.products,
    charged = num(p.charged.total_cents),
    sold = num(m.sales.totals.sales_cents);
  const name = (x: any) => (
    <>
      {x.description}
      <small className="rp-sub">{x.clave}</small>
    </>
  );
  const more = (shown: any[], total: number) =>
    total > shown.length && (
      <p className="rp-note">
        Se muestran los {shown.length} de mayor cambio, de {total}.
      </p>
    );
  return (
    <>
      <div className="mt-stats">
        <Stat label="Subieron de precio de compra" value={String(p.rises_total)}>
          <small>En los tickets capturados del periodo</small>
        </Stat>
        <Stat label="Con existencia negativa" value={String(p.negative_total)}>
          <small>Ahora, entre los ya contados</small>
        </Stat>
        <Stat label="Vendidos sin contar" value={String(p.uncounted)}>
          <small>Falta su primer conteo en Inventario</small>
        </Stat>
        <Stat label="Cobrado en Mostrador" value={pesos(charged)}>
          <small>
            {sold > 0
              ? `${percent(charged / sold)} de lo vendido según los cortes`
              : plural(p.charged.sales, 'venta', 'ventas')}
          </small>
        </Stat>
      </div>
      <Panel
        main
        title="Subió su precio de compra"
        note="Precio por pieza o kilo, sin impuestos, del último ticket capturado contra el que tenía antes del periodo (o el primero del periodo, si es nuevo). Solo aparecen los productos de tickets capturados producto por producto."
      >
        {p.rises.length ? (
          <>
            <Table
              headers={['Producto', 'Proveedor', 'Antes', 'Ahora', 'Cambio', 'Precio de venta']}
              rows={(p.rises as any[]).map((x) => ({
                key: x.id,
                record: {
                  key: 'gastos',
                  from: x.date,
                  to: x.date,
                  target: { view: 'tickets', query: x.company },
                },
                cells: [
                  name(x),
                  `${x.company} · ${shortDate(x.date)}`,
                  perPiece(x.before_mills),
                  perPiece(x.cost_mills),
                  <span className="badge amber-badge">
                    Sube {percent(num(x.cost_mills) / num(x.before_mills) - 1)}
                  </span>,
                  pesos(num(x.price_cents)),
                ],
              }))}
            />
            {more(p.rises, p.rises_total)}
          </>
        ) : (
          <Empty text="Ningún producto capturado subió de precio de compra en este periodo." />
        )}
      </Panel>
      <Panel
        main
        title="Existencia negativa"
        note="Se vendió más de lo que se contó o recibió: falta capturar un ticket o hacer un conteo. Es la existencia de este momento, no la del periodo."
      >
        {p.negative.length ? (
          <>
            <Table
              headers={['Producto', 'Existencia', 'Último conteo']}
              rows={(p.negative as any[]).map((x) => ({
                key: x.id,
                cells: [
                  name(x),
                  <span className="badge danger-badge">{quantity(x.stock_milli, x.bulk)}</span>,
                  shortDate(x.counted_at),
                ],
              }))}
            />
            {more(p.negative, p.negative_total)}
          </>
        ) : (
          <Empty text="Ningún producto contado está por debajo de cero." />
        )}
      </Panel>
      <Panel
        title="Los más vendidos en Mostrador"
        note="Solo lo que se cobró en Mostrador. Lo que se cobró en SICAR no trae el detalle por producto, así que no aparece aquí."
      >
        {p.sellers.length ? (
          <Rows
            items={(p.sellers as any[]).map((x) => ({
              key: x.id,
              label: x.description,
              sub: `${quantity(x.quantity_milli, x.bulk)} · ${percent(num(x.total_cents) / charged)} de lo cobrado en Mostrador`,
              value: num(x.total_cents),
              text: pesos(num(x.total_cents)),
            }))}
          />
        ) : (
          <Empty text="No se cobró nada en Mostrador en este periodo." />
        )}
      </Panel>
    </>
  );
}

// A cut difference reads as what happened to the cash.
const gap = (cents: number) =>
  !cents ? 'Sin diferencia' : `${cents < 0 ? 'Faltan' : 'Sobran'} ${pesos(Math.abs(cents))}`;
const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);
// On time: scheduled shifts that already ended, minus absences and late arrivals.
const onTime = (p: any) => ratio(Math.max(0, p.scheduled - p.absences - p.late), p.scheduled);
// Done against what could still be done: today's pending tasks don't count yet.
const taskRate = (p: any) => ratio(p.tasks_done, p.tasks_done + p.tasks_missed);
const hoursText = (n: number) => `${n.toLocaleString('es-MX', { maximumFractionDigits: 1 })} h`;
// Fewer hours than this in a register say little about a person's sales per hour.
const MIN_RATE_HOURS = 8;

function EmployeeMetrics({ m }: { m: any }) {
  const e = m.employees,
    t = e.totals,
    p = e.previous.totals;
  const people: any[] = e.people;
  if (!people.length)
    return (
      <section className="card mt-panel">
        <Empty text="No hay horarios, entradas, tareas ni cortes en este periodo." />
      </section>
    );
  const punctual = onTime(t),
    punctualBefore = onTime(p);
  const tasksNow = taskRate(t),
    tasksBefore = taskRate(p);
  const hoursNow = ratio(t.hours, t.scheduled_hours);
  const scheduled = people.filter((x) => x.scheduled > 0);
  const withTasks = people.filter((x) => x.tasks_done + x.tasks_missed > 0);
  const cashiers = people.filter((x) => x.cuts > 0 || x.missing_cut > 0);
  const rated = people
    .filter((x) => x.rate_hours >= MIN_RATE_HOURS && num(x.rate_expected_cents) > 0)
    .map((x) => ({
      ...x,
      perHour: num(x.rate_sales_cents) / x.rate_hours,
      index: num(x.rate_sales_cents) / num(x.rate_expected_cents) - 1,
    }))
    .sort((a, b) => b.index - a.index);
  const name = (x: any) => (
    <>
      {x.employee}
      {x.deleted && <span className="badge muted-badge mt-inline">Eliminado</span>}
    </>
  );
  const shiftRates = (e.shift_rates as any[])
    .filter((r) => r.hours > 0)
    .map((r) => `${r.label.toLowerCase()} ${pesos(num(r.sales_cents) / r.hours)} por hora`)
    .join(' · ');
  return (
    <>
      <div className="mt-stats">
        <Stat label="Turnos a tiempo" value={punctual == null ? '—' : percent(punctual)}>
          {punctual != null && punctualBefore != null ? (
            <Change now={punctual} before={punctualBefore} points />
          ) : (
            <small>{plural(t.scheduled, 'turno programado', 'turnos programados')}</small>
          )}
        </Stat>
        <Stat label="Horas trabajadas" value={hoursText(t.hours)}>
          <small>
            {hoursNow == null
              ? 'Sin horarios terminados'
              : `${percent(hoursNow, 0)} de ${hoursText(t.scheduled_hours)} programadas`}
          </small>
        </Stat>
        <Stat label="Tareas cumplidas" value={tasksNow == null ? '—' : percent(tasksNow)}>
          {tasksNow != null && tasksBefore != null ? (
            <Change now={tasksNow} before={tasksBefore} points />
          ) : (
            <small>{plural(t.tasks_missed, 'tarea no realizada', 'tareas no realizadas')}</small>
          )}
        </Stat>
        <Stat label="Diferencia en cortes" value={gap(num(t.difference_cents))}>
          <small>
            {plural(t.cuts_uneven, 'corte', 'cortes')} con diferencia de {t.cuts} ·{' '}
            {plural(t.missing_cut, 'turno sin corte', 'turnos sin corte')}
          </small>
        </Stat>
      </div>
      <Panel
        main
        title="Puntualidad"
        note="Turnos programados que ya terminaron y en los que la persona llegó a tiempo. Primero quien tuvo más incidencias."
        table={{
          headers: ['Persona', 'A tiempo', 'Turnos', 'Retardos', 'Faltas', 'Salidas anticipadas'],
          rows: scheduled.map((x) => [
            x.employee,
            percent(onTime(x)!),
            String(x.scheduled),
            String(x.late),
            String(x.absences),
            String(x.early_exit),
          ]),
          records: scheduled.map((x) =>
            inPeriod(m, 'personal', { view: 'incidents', person: x.user_id }),
          ),
        }}
      >
        {scheduled.length ? (
          <Rows
            items={[...scheduled]
              .sort((a, b) => onTime(a)! - onTime(b)! || b.early_exit - a.early_exit)
              .map((x) => ({
                key: x.user_id,
                label: x.employee,
                sub: [
                  plural(x.scheduled, 'turno', 'turnos'),
                  x.late && plural(x.late, 'retardo', 'retardos'),
                  x.absences && plural(x.absences, 'falta', 'faltas'),
                  x.early_exit && plural(x.early_exit, 'salida anticipada', 'salidas anticipadas'),
                ]
                  .filter(Boolean)
                  .join(' · '),
                value: onTime(x)!,
                record: inPeriod(m, 'personal', { view: 'incidents', person: x.user_id }),
                text: `${percent(onTime(x)!, 0)} a tiempo`,
              }))}
            scale={1}
          />
        ) : (
          <Empty text="Nadie tuvo horario terminado en este periodo." />
        )}
      </Panel>
      <Panel
        title="Horas trabajadas contra programadas"
        note="Horas de las entradas ya cerradas contra las de los horarios que ya terminaron. Las horas de más pueden ser dobles turnos o entradas sin horario."
      >
        <Table
          headers={['Persona', 'Programadas', 'Trabajadas', 'Diferencia', 'Días trabajados']}
          rows={people
            .filter((x) => x.hours > 0 || x.scheduled_hours > 0)
            .map((x) => ({
              key: x.user_id,
              record: inPeriod(m, 'personal', { view: 'attendance', person: x.user_id }),
              cells: [
                name(x),
                hoursText(x.scheduled_hours),
                <>
                  {hoursText(x.hours)}
                  {x.open > 0 && <span className="badge muted-badge mt-inline">En curso</span>}
                </>,
                `${x.hours - x.scheduled_hours >= 0 ? '+' : '−'}${hoursText(Math.abs(x.hours - x.scheduled_hours))}`,
                String(x.days),
              ],
            }))}
        />
      </Panel>
      <Panel
        title="Tareas cumplidas"
        note="Tareas realizadas contra las que ya no se pueden hacer; las de hoy aún pendientes no cuentan. Primero quien cumplió menos."
        table={{
          headers: ['Persona', 'Cumplidas', 'Realizadas', 'No realizadas', 'Pendientes de hoy'],
          rows: withTasks.map((x) => [
            x.employee,
            percent(taskRate(x)!),
            String(x.tasks_done),
            String(x.tasks_missed),
            String(x.tasks - x.tasks_done - x.tasks_missed),
          ]),
          records: withTasks.map((x) => inPeriod(m, 'tareas', { query: x.employee })),
        }}
      >
        {withTasks.length ? (
          <Rows
            items={[...withTasks]
              .sort((a, b) => taskRate(a)! - taskRate(b)! || b.tasks_missed - a.tasks_missed)
              .map((x) => ({
                key: x.user_id,
                label: x.employee,
                sub: `${x.tasks_done} de ${x.tasks_done + x.tasks_missed} · ${plural(x.tasks_missed, 'no realizada', 'no realizadas')}`,
                value: taskRate(x)!,
                record: inPeriod(m, 'tareas', { query: x.employee }),
                text: percent(taskRate(x)!, 0),
              }))}
            scale={1}
          />
        ) : (
          <Empty text="No hubo tareas que vencieran en este periodo." />
        )}
      </Panel>
      <Panel
        title="Precisión de cortes"
        note="Diferencia entre lo contado y lo esperado en los cortes de cada persona. Una diferencia pequeña que se repite pesa más que una grande aislada."
      >
        {cashiers.length ? (
          <Table
            headers={[
              'Persona',
              'Cortes',
              'Con diferencia',
              'Diferencia promedio',
              'Acumulado',
              'Turnos sin corte',
            ]}
            rows={[...cashiers]
              .sort((a, b) => num(b.abs_difference_cents) - num(a.abs_difference_cents))
              .map((x) => ({
                key: x.user_id,
                record: inPeriod(m, 'ventas', { query: x.employee }),
                cells: [
                  name(x),
                  String(x.cuts),
                  String(x.cuts_uneven),
                  x.cuts ? pesos(num(x.abs_difference_cents) / x.cuts) : '—',
                  num(x.difference_cents) ? (
                    <span
                      className={`badge ${num(x.difference_cents) < 0 ? 'danger-badge' : 'amber-badge'}`}
                    >
                      {gap(num(x.difference_cents))}
                    </span>
                  ) : (
                    'Sin diferencia'
                  ),
                  x.missing_cut ? <span className="badge amber-badge">{x.missing_cut}</span> : '0',
                ],
              }))}
          />
        ) : (
          <Empty text="No hubo cortes en este periodo." />
        )}
      </Panel>
      <Panel
        minor
        title="Venta por hora trabajada"
        note={`Lo vendido en cada corte entre las horas de la entrada que cerró, comparado con el promedio de su mismo turno (${shiftRates || 'sin datos'}). Quien es el único en su turno no tiene con quién compararse. Solo personas con al menos ${MIN_RATE_HOURS} horas en caja. Depende también de la caja y del día: úsalo como referencia, no como calificación.`}
      >
        {rated.length ? (
          <Table
            headers={['Persona', 'Vendido', 'Horas en caja', 'Venta por hora', 'Contra su turno']}
            rows={rated.map((x) => ({
              key: x.user_id,
              cells: [
                name(x),
                pesos(num(x.rate_sales_cents)),
                hoursText(x.rate_hours),
                pesos(x.perHour),
                x.rate_alone
                  ? 'Único en su turno'
                  : Math.abs(x.index) < 0.005
                    ? 'Igual al promedio'
                    : `${x.index > 0 ? 'Arriba' : 'Abajo'} ${percent(Math.abs(x.index))}`,
              ],
            }))}
          />
        ) : (
          <Empty
            text={`Nadie tiene ${MIN_RATE_HOURS} horas o más en caja con corte ligado a su entrada en este periodo.`}
          />
        )}
      </Panel>
    </>
  );
}

// Rentabilidad: what came in from sales minus what went out to suppliers and extraordinary
// expenses. Cash flow, not profit: payroll, rent and inventory are not here.
function ProfitMetrics({ m, grain }: { m: any; grain: Grain }) {
  const sales = num(m.sales.totals.sales_cents),
    salesBefore = num(m.sales.previous.totals.sales_cents);
  const bought = num(m.purchases.totals.net_cents),
    boughtBefore = num(m.purchases.previous.totals.net_cents);
  const spent = num(m.expenses.totals.amount_cents),
    spentBefore = num(m.expenses.previous.totals.amount_cents);
  const result = sales - bought - spent,
    resultBefore = salesBefore - boughtBefore - spentBefore;
  const hadBefore = salesBefore > 0 || boughtBefore > 0 || spentBefore > 0;
  const margin = sales ? result / sales : null,
    marginBefore = salesBefore ? resultBefore / salesBefore : null;
  const grainName = { day: 'día', week: 'semana', month: 'mes' }[grain];
  const pick = (field: string) => (r: any) => ({ [field]: num(r[field]) });
  const series = [
    trend(m, m.sales.by_day, m.sales.previous.by_day, grain, pick('sales_cents')),
    trend(m, m.purchases.by_day, m.purchases.previous.by_day, grain, pick('net_cents')),
    trend(m, m.expenses.by_day, m.expenses.previous.by_day, grain, pick('amount_cents')),
  ];
  const bars: Bar[] = series[0].map(({ key }, i) => {
    const [s, p, x] = series.map((list) => list[i]);
    const now = (s.now?.sales_cents ?? 0) - (p.now?.net_cents ?? 0) - (x.now?.amount_cents ?? 0);
    const any = s.before || p.before || x.before;
    const before =
      (s.before?.sales_cents ?? 0) - (p.before?.net_cents ?? 0) - (x.before?.amount_cents ?? 0);
    const sold = s.now?.sales_cents ?? 0;
    return {
      key,
      label: bucketLabel(key, grain),
      title: bucketTitle(key, grain, m.range.from, m.range.to),
      value: now,
      // A stretch without any record is a gap in the line, not a zero.
      previous: any ? before : null,
      tip: [
        ['Ventas', pesos(sold)],
        ['Compras', pesos(p.now?.net_cents ?? 0)],
        ['Gastos extraordinarios', pesos(x.now?.amount_cents ?? 0)],
        ['Resultado', pesos(now)],
        ['Margen', sold ? percent(now / sold) : 'Sin ventas'],
      ],
    };
  });
  if (!sales && !bought && !spent)
    return (
      <section className="card mt-panel">
        <Empty text="No hay cortes, compras ni gastos extraordinarios en este periodo." />
      </section>
    );
  const entries: any[] = m.expenses.entries;
  return (
    <>
      <div className="mt-stats">
        <Stat label="Resultado de caja" value={pesos(result)}>
          {hadBefore ? (
            <Change now={result} before={resultBefore} />
          ) : (
            <small className="mt-change">Sin datos del periodo anterior</small>
          )}
        </Stat>
        <Stat label="Margen sobre ventas" value={margin == null ? 'Sin ventas' : percent(margin)}>
          {margin != null && marginBefore != null ? (
            <Change now={margin} before={marginBefore} points />
          ) : (
            <small className="mt-change">Sin ventas del periodo anterior</small>
          )}
        </Stat>
        <Stat label="Entró por ventas" value={pesos(sales)}>
          <Change now={sales} before={salesBefore} />
        </Stat>
        <Stat label="Salió" value={pesos(bought + spent)}>
          <small>
            {pesos(bought)} a proveedores · {pesos(spent)} en gastos extraordinarios
          </small>
        </Stat>
      </div>
      <p className="rp-note mt-caveat">
        Es flujo de efectivo, no utilidad: no incluye nómina, renta, servicios ni el valor del
        inventario, salvo lo que se haya registrado como gasto extraordinario en Caja general.
      </p>
      <Panel
        main
        title={`Resultado por ${grainName}`}
        note="Ventas menos compras a proveedores y gastos extraordinarios. La línea punteada es el periodo anterior."
        legend={[
          { label: 'Este periodo' },
          ...(bars.some((b) => (b.value ?? 0) < 0)
            ? [{ label: 'Salió más de lo que entró', negative: true }]
            : []),
          { label: 'Periodo anterior', dashed: true },
        ]}
        table={{
          headers: [
            'Periodo',
            'Ventas',
            'Compras',
            'Gastos extraordinarios',
            'Resultado',
            'Margen',
          ],
          rows: bars.map((b) => [b.title, ...b.tip.map(([, v]) => v)]),
        }}
      >
        <BarChart bars={bars} axis={compact} />
      </Panel>
      <Panel
        minor
        title="De cada $100 vendidos"
        note="A dónde se fue lo que entró por ventas en el periodo."
      >
        {sales > 0 ? (
          <Rows
            scale={sales}
            items={[
              {
                key: 'compras',
                label: 'Compras a proveedores',
                sub: `${plural(m.purchases.totals.tickets, 'ticket', 'tickets')}`,
                value: bought,
                record: inPeriod(m, 'gastos'),
                text: `${percent(bought / sales)} · ${pesos(bought)}`,
              },
              {
                key: 'gastos',
                label: 'Gastos extraordinarios',
                sub: plural(m.expenses.totals.entries, 'gasto', 'gastos'),
                value: spent,
                text: `${percent(spent / sales)} · ${pesos(spent)}`,
              },
              {
                key: 'queda',
                label: result >= 0 ? 'Queda' : 'Falta para cubrir las salidas',
                value: Math.abs(result),
                text: `${percent(Math.abs(result) / sales)} · ${pesos(Math.abs(result))}`,
              },
            ]}
          />
        ) : (
          <Empty text="No hay cortes de ventas en el periodo para calcular la proporción." />
        )}
      </Panel>
      <Panel
        title="Gastos extraordinarios"
        note="Salidas registradas en Caja general como gasto extraordinario."
      >
        {entries.length ? (
          <Table
            headers={['Fecha', 'Concepto', 'Registró', 'Importe']}
            rows={entries.map((x) => ({
              key: x.id,
              record: {
                key: 'general',
                from: x.date,
                to: x.date,
                target: { query: treasuryKinds.expense },
              },
              cells: [shortDate(x.date), x.note, x.employee, pesos(num(x.amount_cents))],
            }))}
          />
        ) : (
          <Empty text="No hubo gastos extraordinarios en el periodo." />
        )}
      </Panel>
    </>
  );
}

// Counts against what was expected: sales cuts plus supplier cash closes.
type Counts = {
  counts: number;
  short: number;
  short_cents: string;
  over: number;
  over_cents: string;
};
const joinCounts = (...list: Counts[]) => ({
  counts: list.reduce((s, c) => s + c.counts, 0),
  short: list.reduce((s, c) => s + c.short, 0),
  shortCents: list.reduce((s, c) => s + num(c.short_cents), 0),
  over: list.reduce((s, c) => s + c.over, 0),
  overCents: list.reduce((s, c) => s + num(c.over_cents), 0),
});
// Repeated shortages: at least three, in a quarter or more of a person's counts.
const PATTERN_COUNT = 3,
  PATTERN_SHARE = 0.25;
const pattern = (x: ReturnType<typeof joinCounts>) =>
  x.short >= PATTERN_COUNT && x.short / x.counts >= PATTERN_SHARE;
const adjustmentKinds: Record<string, string> = {
  cash_adjustment: 'Ajuste de efectivo',
  bank_adjustment: 'Ajuste de banco',
};

// The counts of a person that did not match: the sales cuts, or the supplier register if that is
// the only place where they came up short.
const shortRecords = (m: any, p: any) =>
  p.supplier.short && !p.cut.short
    ? inPeriod(m, 'proveedores', { query: p.employee })
    : inPeriod(m, 'ventas', { filter: 'uneven', query: p.employee });
// Control de efectivo: where the cash came up short or over, and whether it repeats.
function CashMetrics({ m, grain }: { m: any; grain: Grain }) {
  const c = m.cash;
  const all = joinCounts(c.totals.cut, c.totals.supplier),
    before = joinCounts(c.previous.totals.cut, c.previous.totals.supplier);
  const share = all.counts ? all.short / all.counts : null,
    shareBefore = before.counts ? before.short / before.counts : null;
  const grainName = { day: 'día', week: 'semana', month: 'mes' }[grain];
  const series = trend(m, c.by_day, [], grain, (r) => ({
    short: num(r.short_cents),
    over: num(r.over_cents),
    shortN: r.short,
    counts: r.counts,
  }));
  const bars: Bar[] = series.map(({ key, now }) => ({
    key,
    label: bucketLabel(key, grain),
    title: bucketTitle(key, grain, m.range.from, m.range.to),
    value: now?.over ?? 0,
    below: now?.short ?? 0,
    tip: [
      ['Faltantes', pesos(now?.short ?? 0)],
      ['Sobrantes', pesos(now?.over ?? 0)],
      ['Conteos con faltante', `${now?.shortN ?? 0} de ${now?.counts ?? 0}`],
    ],
    record: now && inBucket(m, key, grain, 'ventas', { filter: 'uneven' }),
  }));
  const people = (c.by_person as any[])
    .map((p) => ({ ...p, all: joinCounts(p.cut, p.supplier) }))
    .sort((a, b) => b.all.shortCents - a.all.shortCents || b.all.short - a.all.short);
  const flagged = people.filter((p) => pattern(p.all)).length;
  const place = (r: any) =>
    r.register === 'supplier' ? 'Caja de proveedores' : `Caja ${r.register}`;
  const summary = (x: ReturnType<typeof joinCounts>) =>
    `${plural(x.counts, 'conteo', 'conteos')} · ${x.short} con faltante · sobrantes ${pesos(x.overCents)}`;
  const adjustments: any[] = c.adjustments;
  if (!all.counts && !adjustments.length)
    return (
      <section className="card mt-panel">
        <Empty text="No hay cortes, cierres de caja de proveedores ni ajustes en este periodo." />
      </section>
    );
  return (
    <>
      <div className="mt-stats">
        <Stat label="Faltantes" value={pesos(all.shortCents)}>
          <Change now={all.shortCents} before={before.shortCents} upIs="bad" />
        </Stat>
        <Stat label="Sobrantes" value={pesos(all.overCents)}>
          <small>{plural(all.over, 'conteo con sobrante', 'conteos con sobrante')}</small>
        </Stat>
        <Stat label="Conteos con faltante" value={share == null ? '—' : percent(share)}>
          {share != null && shareBefore != null ? (
            <Change now={share} before={shareBefore} upIs="bad" points />
          ) : (
            <small>
              {all.short} de {plural(all.counts, 'conteo', 'conteos')}
            </small>
          )}
        </Stat>
        <Stat label="Faltantes repetidos" value={String(flagged)}>
          <small>
            {flagged === 1 ? 'persona' : 'personas'} con {PATTERN_COUNT} o más faltantes en al menos{' '}
            {percent(PATTERN_SHARE, 0)} de sus conteos
          </small>
        </Stat>
      </div>
      <p className="rp-note mt-caveat">
        Cuenta los cortes de ventas y los cierres de la caja de proveedores. Faltantes y sobrantes
        se muestran por separado: un sobrante no compensa un faltante.
      </p>
      <Panel
        title={`Faltantes y sobrantes por ${grainName}`}
        note="Hacia arriba lo que sobró; hacia abajo, en rojo, lo que faltó."
        legend={[{ label: 'Sobrantes' }, { label: 'Faltantes', negative: true }]}
        table={{
          headers: ['Periodo', 'Faltantes', 'Sobrantes', 'Conteos con faltante'],
          rows: bars.map((b) => [b.title, ...b.tip.map(([, v]) => v)]),
          records: bars.map((b) => b.record),
        }}
      >
        {all.shortCents || all.overCents ? (
          <BarChart bars={bars} axis={compact} />
        ) : (
          <Empty text="Todos los conteos del periodo cuadraron: sin faltantes ni sobrantes." />
        )}
      </Panel>
      <Panel
        main
        title="Por persona"
        note="Cortes y cierres de caja de proveedores de cada persona. Primero quien acumula más faltantes."
      >
        {people.length ? (
          <Table
            headers={['Persona', 'Conteos', 'Con faltante', 'Faltantes', 'Sobrantes', 'Neto']}
            rows={people.map((p) => {
              const x = p.all,
                net = x.overCents - x.shortCents;
              return {
                key: p.user_id,
                record: shortRecords(m, p),
                cells: [
                  <>
                    {p.employee}
                    {p.deleted && <span className="badge muted-badge mt-inline">Eliminado</span>}
                    {pattern(x) && (
                      <span className="badge danger-badge mt-inline">Faltantes repetidos</span>
                    )}
                  </>,
                  p.supplier.counts
                    ? `${x.counts} (${p.supplier.counts} de proveedores)`
                    : String(x.counts),
                  x.counts ? `${x.short} · ${percent(x.short / x.counts, 0)}` : '—',
                  pesos(x.shortCents),
                  pesos(x.overCents),
                  gap(net),
                ],
              };
            })}
          />
        ) : (
          <Empty text="No hubo conteos en este periodo." />
        )}
      </Panel>
      <div className="mt-pair">
        <Panel title="Por caja" note="Faltantes acumulados en cada caja.">
          <Rows
            items={(c.by_register as any[]).map((r) => {
              const x = joinCounts(r);
              return {
                key: r.register,
                label: place(r),
                sub: summary(x),
                value: x.shortCents,
                record:
                  r.register === 'supplier'
                    ? inPeriod(m, 'proveedores')
                    : inPeriod(m, 'ventas', { filter: 'uneven', query: `caja ${r.register}` }),
                text: x.shortCents ? `Faltan ${pesos(x.shortCents)}` : 'Sin faltantes',
              };
            })}
            danger
          />
        </Panel>
        <Panel title="Por turno" note="Faltantes acumulados en los cortes de cada turno.">
          {(c.by_shift as any[]).length ? (
            <Rows
              items={(c.by_shift as any[]).map((r) => {
                const x = joinCounts(r);
                return {
                  key: r.label,
                  label: `Turno ${r.label.toLowerCase()}`,
                  sub: summary(x),
                  value: x.shortCents,
                  record: inPeriod(m, 'ventas', { filter: 'uneven', query: r.label }),
                  text: x.shortCents ? `Faltan ${pesos(x.shortCents)}` : 'Sin faltantes',
                };
              })}
              danger
            />
          ) : (
            <Empty text="No hubo cortes en este periodo." />
          )}
        </Panel>
      </div>
      <Panel
        title="Ajustes manuales en Caja general"
        note="Efectivo o banco que se agregó o quitó a mano, sin un conteo detrás. Revisa que cada uno tenga explicación."
      >
        {adjustments.length ? (
          <Table
            headers={['Fecha', 'Tipo', 'Concepto', 'Registró', 'Efectivo', 'Banco']}
            rows={adjustments.map((a) => ({
              key: a.id,
              record: {
                key: 'general',
                from: a.date,
                to: a.date,
                target: { query: treasuryKinds[a.kind] },
              },
              cells: [
                shortDate(a.date),
                adjustmentKinds[a.kind] ?? a.kind,
                a.note,
                a.employee,
                num(a.cash_cents) ? pesos(num(a.cash_cents)) : '—',
                num(a.bank_cents) ? pesos(num(a.bank_cents)) : '—',
              ],
            }))}
          />
        ) : (
          <Empty text="No hubo ajustes manuales en el periodo." />
        )}
      </Panel>
    </>
  );
}

// One indicator of the comparison: how to read it from a branch summary and which way is good.
type Indicator = {
  label: string;
  value: (x: any) => number | null;
  format: (v: number) => string;
  upIs: Tone;
  points?: boolean;
};
const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);
const indicators: Indicator[] = [
  { label: 'Ventas', value: (x) => num(x.sales_cents), format: pesos, upIs: 'good' },
  {
    label: 'Promedio por día con cortes',
    value: (x) => (x.sale_days ? num(x.sales_cents) / x.sale_days : null),
    format: pesos,
    upIs: 'good',
  },
  {
    label: 'Pagado con tarjeta',
    value: (x) => share(num(x.card_cents), num(x.sales_cents)),
    format: (v) => percent(v),
    upIs: 'neutral',
    points: true,
  },
  { label: 'Compras netas', value: (x) => num(x.purchases_cents), format: pesos, upIs: 'neutral' },
  {
    label: 'Compras sobre ventas',
    value: (x) => share(num(x.purchases_cents), num(x.sales_cents)),
    format: (v) => percent(v),
    upIs: 'bad',
    points: true,
  },
  {
    label: 'Gastos extraordinarios',
    value: (x) => num(x.expenses_cents),
    format: pesos,
    upIs: 'bad',
  },
  {
    label: 'Resultado de caja',
    value: (x) => num(x.sales_cents) - num(x.purchases_cents) - num(x.expenses_cents),
    format: pesos,
    upIs: 'good',
  },
  {
    label: 'Margen sobre ventas',
    value: (x) =>
      share(
        num(x.sales_cents) - num(x.purchases_cents) - num(x.expenses_cents),
        num(x.sales_cents),
      ),
    format: (v) => percent(v),
    upIs: 'good',
    points: true,
  },
  { label: 'Faltantes en conteos', value: (x) => num(x.short_cents), format: pesos, upIs: 'bad' },
  {
    label: 'Conteos con faltante',
    value: (x) => share(x.short_counts, x.counts),
    format: (v) => percent(v),
    upIs: 'bad',
    points: true,
  },
  {
    label: 'Turnos a tiempo',
    value: (x) => share(Math.max(0, x.scheduled - x.absences - x.late), x.scheduled),
    format: (v) => percent(v),
    upIs: 'good',
    points: true,
  },
  {
    label: 'Tareas cumplidas',
    value: (x) => share(x.tasks_done, x.tasks_done + x.tasks_missed),
    format: (v) => percent(v),
    upIs: 'good',
    points: true,
  },
];

// Comparación entre sucursales: the same figures side by side, each against its own past.
function BranchMetrics({ c, current }: { c: any; current: string }) {
  const list: any[] = c.branches;
  if (list.length < 2)
    return (
      <section className="card mt-panel">
        <Empty text="Hace falta más de una sucursal activa para comparar." />
      </section>
    );
  const result = (x: any) => num(x.sales_cents) - num(x.purchases_cents) - num(x.expenses_cents);
  return (
    <>
      <p className="rp-note mt-caveat">
        Todas las sucursales activas en el mismo periodo, cada una contra su propio periodo
        anterior. En cada indicador se resalta la mejor.
      </p>
      <Panel
        main
        title="Lado a lado"
        note="Las mismas reglas de las demás pestañas, aplicadas a cada sucursal."
      >
        <Table
          headers={['Indicador', ...list.map((b) => b.name)]}
          rows={indicators.map((ind) => {
            const values = list.map((b) => ind.value(b.current));
            const known = values.filter((v): v is number => v != null);
            const best =
              ind.upIs === 'neutral' || known.length < 2 || new Set(known).size < 2
                ? null
                : ind.upIs === 'good'
                  ? Math.max(...known)
                  : Math.min(...known);
            return {
              key: ind.label,
              cells: [
                ind.label,
                ...list.map((b, i) => {
                  const v = values[i],
                    before = ind.value(b.previous);
                  if (v == null) return '—';
                  return (
                    <span className="mt-cell">
                      {v === best ? <strong>{ind.format(v)}</strong> : ind.format(v)}
                      {before != null && (
                        <Change now={v} before={before} upIs={ind.upIs} points={ind.points} brief />
                      )}
                    </span>
                  );
                }),
              ],
            };
          })}
        />
      </Panel>
      <div className="mt-pair">
        <Panel title="Ventas" note="Lo vendido en el periodo por sucursal.">
          <Rows
            items={list.map((b) => ({
              key: b.id,
              label: b.name,
              sub: `${plural(b.current.cuts, 'corte', 'cortes')}${b.id === current ? ' · sucursal actual' : ''}`,
              value: num(b.current.sales_cents),
              text: pesos(num(b.current.sales_cents)),
            }))}
          />
        </Panel>
        <Panel title="Resultado de caja" note="Ventas menos compras y gastos extraordinarios.">
          <Rows
            items={list.map((b) => ({
              key: b.id,
              label: b.name,
              sub: num(b.current.sales_cents)
                ? `Margen ${percent(result(b.current) / num(b.current.sales_cents))}`
                : 'Sin ventas',
              value: Math.max(0, result(b.current)),
              text: pesos(result(b.current)),
            }))}
          />
        </Panel>
      </div>
      <Panel title="Faltantes" note="Faltantes acumulados en cortes y cierres de proveedores.">
        <Rows
          danger
          items={list.map((b) => ({
            key: b.id,
            label: b.name,
            sub: `${b.current.short_counts} de ${plural(b.current.counts, 'conteo', 'conteos')} con faltante`,
            value: num(b.current.short_cents),
            text: num(b.current.short_cents)
              ? `Faltan ${pesos(num(b.current.short_cents))}`
              : 'Sin faltantes',
          }))}
        />
      </Panel>
    </>
  );
}

// The groups of Notificaciones, each with its slot of the validated categorical palette.
const alertGroupList = [
  { key: 'absent', label: 'Faltas', kinds: ['absent'], color: '#2a78d6' },
  { key: 'time', label: 'Retardos y salidas', kinds: ['late', 'early_exit'], color: '#eb6834' },
  {
    key: 'money',
    label: 'Diferencias de dinero',
    kinds: ['cut_difference', 'supplier_difference'],
    color: '#1baf7a',
  },
  {
    key: 'pending',
    label: 'Sin corte o tarea',
    kinds: ['missing_cut', 'task_incomplete'],
    color: '#eda100',
  },
];
const alertKindNames: Record<string, string> = {
  late: 'Llegó tarde',
  absent: 'Faltó',
  early_exit: 'Salió antes',
  cut_difference: 'Diferencia en corte',
  missing_cut: 'Sin corte',
  task_incomplete: 'Tarea sin terminar',
  supplier_difference: 'Diferencia proveedores',
};
const groupOf = (kind: string) =>
  alertGroupList.find((g) => g.kinds.includes(kind))?.key ?? 'pending';
const countText = (n: number) => (Number.isInteger(n) ? n.toLocaleString('es-MX') : '');

// Tendencia de alertas: whether absences, late arrivals, money differences and missing cuts
// go up or down over time.
function AlertMetrics({ a, grain }: { a: any; grain: Grain }) {
  const sumBy = (rows: any[], pick: (r: any) => boolean) =>
    rows.filter(pick).reduce((s, r) => s + r.alerts, 0);
  const now = a.current.by_kind as any[],
    before = a.before.by_kind as any[];
  const total = sumBy(now, () => true),
    totalBefore = sumBy(before, () => true);
  const grainName = { day: 'día', week: 'semana', month: 'mes' }[grain];
  const m = { range: a.range, previous: a.previous };
  const pick = (r: any) => ({ [groupOf(r.kind)]: r.alerts, total: r.alerts });
  const series = trend(m, a.current.by_day, a.before.by_day, grain, pick);
  // The alert log started in October 2026: a period before that cannot be compared.
  const firstAlert = a.first_alert ? String(a.first_alert).slice(0, 10) : null;
  const partial = firstAlert != null && firstAlert > a.previous.from;
  const bars: Bar[] = series.map(({ key, now: n, before: b }) => ({
    key,
    label: bucketLabel(key, grain),
    title: bucketTitle(key, grain, a.range.from, a.range.to),
    value: n?.total ?? 0,
    segments: alertGroupList.map((g) => ({
      name: g.label,
      value: n?.[g.key] ?? 0,
      color: g.color,
    })),
    previous: b && !partial ? b.total : null,
    tip: [
      ...alertGroupList.map((g) => [g.label, String(n?.[g.key] ?? 0)] as [string, string]),
      ['Total', String(n?.total ?? 0)],
      ['Periodo anterior', b ? String(b.total) : 'Sin registros'],
    ],
  }));
  // People with alerts, most first.
  const people = new Map<string, any>();
  for (const r of a.current.by_person as any[]) {
    const p = people.get(r.user_id) || {
      id: r.user_id,
      name: r.employee,
      total: 0,
      absent: 0,
      time: 0,
      money: 0,
      pending: 0,
    };
    p[groupOf(r.kind)] += r.alerts;
    p.total += r.alerts;
    people.set(r.user_id, p);
  }
  const ranked = [...people.values()].sort((x, y) => y.total - x.total);
  if (!total && !totalBefore)
    return (
      <section className="card mt-panel">
        <Empty text="No hay alertas en este periodo ni en el anterior." />
      </section>
    );
  const kinds = Object.keys(alertKindNames).filter(
    (k) => now.some((r) => r.kind === k) || before.some((r) => r.kind === k),
  );
  const count = (rows: any[], kind: string) => rows.find((r) => r.kind === kind)?.alerts ?? 0;
  // Within the period: alerts per day in its second half against its first. It works even when
  // the period before has no records.
  // If the log started inside the period, the halves start with it.
  const start = firstAlert && firstAlert > a.range.from ? firstAlert : a.range.from;
  const length = dayCount(start, a.range.to);
  const mid = addDays(start, Math.floor(length / 2));
  const halves = (pick: (kind: string) => boolean) => {
    const rows = (a.current.by_day as any[]).filter((r) => pick(r.kind));
    const first = rows
      .filter((r) => r.date >= start && r.date < mid)
      .reduce((s, r) => s + r.alerts, 0);
    const second = rows.filter((r) => r.date >= mid).reduce((s, r) => s + r.alerts, 0);
    const firstDays = dayCount(start, mid) - 1,
      secondDays = length - firstDays;
    return { first: firstDays ? first / firstDays : 0, second: second / secondDays };
  };
  const split = length >= 4;
  return (
    <>
      <div className="mt-stats">
        {alertGroupList.map((g) => {
          const n = sumBy(now, (r) => g.kinds.includes(r.kind)),
            b = sumBy(before, (r) => g.kinds.includes(r.kind));
          const amount = now
            .filter((r) => g.kinds.includes(r.kind))
            .reduce((s, r) => s + num(r.amount_cents), 0);
          return (
            <Stat key={g.key} label={g.label} value={String(n)}>
              {partial ? (
                <small className="mt-change">Sin comparación con el periodo anterior</small>
              ) : (
                <Change now={n} before={b} upIs="bad" />
              )}
              {split &&
                (() => {
                  const h = halves((k) => g.kinds.includes(k));
                  return h.first || h.second ? (
                    <small className="mt-split">
                      Segunda mitad contra la primera:{' '}
                      <Change now={h.second} before={h.first} upIs="bad" brief />
                    </small>
                  ) : null;
                })()}
              {g.key === 'money' && amount > 0 && <small>Suman {pesos(amount)}</small>}
            </Stat>
          );
        })}
      </div>
      <p className="rp-note mt-caveat">
        {plural(total, 'alerta', 'alertas')} en el periodo
        {totalBefore && !partial ? ` contra ${totalBefore} del anterior` : ''}. Son los mismos
        avisos de Notificaciones. «Segunda mitad contra la primera» compara las alertas por día de
        cada mitad del periodo: muestra si van subiendo o bajando.
        {partial &&
          ` Las alertas se registran desde el ${shortDate(firstAlert!)}: el periodo anterior está incompleto y no se compara.`}
      </p>
      <Panel
        main
        title={`Alertas por ${grainName}`}
        note={`Cada barra suma las alertas de ese periodo por grupo.${partial ? '' : ' La línea punteada es el total del periodo anterior.'}`}
        legend={[
          ...alertGroupList.map((g) => ({ label: g.label, color: g.color })),
          ...(partial ? [] : [{ label: 'Periodo anterior', dashed: true }]),
        ]}
        table={{
          headers: ['Periodo', ...alertGroupList.map((g) => g.label), 'Total', 'Periodo anterior'],
          rows: bars.map((b) => [b.title, ...b.tip.map(([, v]) => v)]),
        }}
      >
        <BarChart bars={bars} axis={countText} />
      </Panel>
      <div className="mt-pair">
        <Panel
          title="Por tipo"
          note={
            partial
              ? 'Cada tipo de alerta y si subió o bajó dentro del periodo.'
              : 'Cada tipo de alerta contra el periodo anterior y dentro del periodo.'
          }
        >
          <Table
            headers={[
              'Tipo',
              'Este periodo',
              ...(partial ? [] : ['Anterior', 'Contra el anterior']),
              'Tendencia en el periodo',
            ]}
            rows={kinds.map((k) => {
              const n = count(now, k),
                b = count(before, k);
              return {
                key: k,
                cells: [
                  alertKindNames[k],
                  String(n),
                  ...(partial ? [] : [String(b), <Change now={n} before={b} upIs="bad" brief />]),
                  split
                    ? (() => {
                        const h = halves((x) => x === k);
                        return <Change now={h.second} before={h.first} upIs="bad" brief />;
                      })()
                    : '—',
                ],
              };
            })}
          />
        </Panel>
        <Panel title="Por persona" note="Quién acumula más alertas en el periodo.">
          {ranked.length ? (
            <Rows
              danger
              items={ranked.map((p) => ({
                key: p.id,
                label: p.name,
                sub: alertGroupList
                  .filter((g) => p[g.key])
                  .map((g) => `${g.label.toLowerCase()} ${p[g.key]}`)
                  .join(' · '),
                value: p.total,
                record: inPeriod(a, 'personal', { view: 'incidents', person: p.id }),
                text: plural(p.total, 'alerta', 'alertas'),
              }))}
            />
          ) : (
            <Empty text="Ninguna alerta de este periodo es de una persona." />
          )}
        </Panel>
      </div>
    </>
  );
}

function PurchaseMetrics({ m, grain, days }: { m: any; grain: Grain; days: number }) {
  const openRecords = useContext(OpenRecords);
  const c = m.purchases,
    t = c.totals,
    p = c.previous.totals;
  const net = num(t.net_cents),
    before = num(p.net_cents),
    sales = num(m.sales.totals.sales_cents),
    salesBefore = num(m.sales.previous.totals.sales_cents);
  const ratio = sales ? net / sales : null,
    ratioBefore = salesBefore ? before / salesBefore : null;
  const grainName = { day: 'día', week: 'semana', month: 'mes' }[grain];
  const series = trend(m, c.by_day, c.previous.by_day, grain, (r) => ({
    net: num(r.net_cents),
    tickets: r.tickets,
  }));
  const salesSeries = new Map(
    trend(m, m.sales.by_day, [], grain, (r) => ({ sales: num(r.sales_cents) })).map((x) => [
      x.key,
      x.now?.sales ?? 0,
    ]),
  );
  const bars: Bar[] = series.map(({ key, now, before }) => ({
    key,
    label: bucketLabel(key, grain),
    title: bucketTitle(key, grain, m.range.from, m.range.to),
    value: now?.net ?? 0,
    // A stretch without records is a gap in the line, not a zero.
    previous: before?.net ?? null,
    tip: [
      ['Compras netas', pesos(now?.net ?? 0)],
      ['Periodo anterior', before ? pesos(before.net) : 'Sin registros'],
      ['Tickets', String(now?.tickets ?? 0)],
    ],
    record: now && inBucket(m, key, grain, 'gastos', { view: 'tickets' }),
  }));
  const shares: Bar[] = series.map(({ key, now }) => {
    const sold = salesSeries.get(key) ?? 0,
      spent = now?.net ?? 0;
    return {
      key,
      label: bucketLabel(key, grain),
      title: bucketTitle(key, grain, m.range.from, m.range.to),
      value: sold ? spent / sold : null,
      tip: sold
        ? [
            ['Compras / ventas', percent(spent / sold)],
            ['Compras netas', pesos(spent)],
            ['Ventas', pesos(sold)],
          ]
        : [
            ['Sin cortes de ventas', ''],
            ['Compras netas', pesos(spent)],
          ],
    };
  });
  const shareTop = niceMax(Math.max(0.1, ...shares.map((b) => b.value ?? 0)), 4).top;
  const week = weekdayRows(c.by_weekday, 'net_cents');
  if (!t.tickets && !t.voided && !t.corrections)
    return (
      <section className="card mt-panel">
        <Empty text="No hay tickets de proveedores en este periodo." />
      </section>
    );
  return (
    <>
      <div className="mt-stats">
        <Stat label="Compras netas" value={pesos(net)}>
          <Change now={net} before={before} upIs="neutral" />
          <Coverage now={t.days} before={p.days} what="compras" />
        </Stat>
        <Stat label="Compras sobre ventas" value={ratio == null ? 'Sin ventas' : percent(ratio)}>
          {ratio != null && ratioBefore != null ? (
            <Change now={ratio} before={ratioBefore} upIs="bad" points />
          ) : (
            <small className="mt-change">
              {ratio == null ? 'No hay cortes en el periodo' : 'Sin ventas del periodo anterior'}
            </small>
          )}
        </Stat>
        <Stat label="Promedio por día" value={pesos(t.days ? net / t.days : 0)}>
          <small>{plural(t.days, 'día con compras', 'días con compras')}</small>
        </Stat>
        <Stat label="Ticket promedio" value={pesos(t.tickets ? net / t.tickets : 0)}>
          <small>{plural(t.tickets, 'ticket', 'tickets')}</small>
        </Stat>
      </div>
      <Panel
        main
        title={`Compras por ${grainName}`}
        note="Tickets de proveedores menos sus correcciones; los anulados no cuentan. La línea punteada es el periodo anterior."
        legend={[{ label: 'Este periodo' }, { label: 'Periodo anterior', dashed: true }]}
        table={{
          headers: ['Periodo', 'Compras netas', 'Periodo anterior', 'Tickets'],
          rows: bars.map((b) => [b.title, ...b.tip.map(([, v]) => v)]),
          records: bars.map((b) => b.record),
        }}
      >
        <BarChart bars={bars} axis={compact} />
      </Panel>
      <Panel
        title="Compras como porcentaje de las ventas"
        note={`De cada $100 vendidos en ${grain === 'week' ? 'la' : 'el'} ${grainName}, cuánto se pagó a proveedores. Es flujo de efectivo, no utilidad.`}
        table={{
          headers: ['Periodo', 'Compras / ventas', 'Compras netas', 'Ventas'],
          rows: shares.map((b) => [
            b.title,
            ...(b.value == null ? ['Sin cortes', b.tip[1][1], '—'] : b.tip.map(([, v]) => v)),
          ]),
        }}
      >
        <BarChart bars={shares} axis={(v) => percent(v, 0)} top={shareTop} />
      </Panel>
      <Panel
        minor
        title="Por día de la semana"
        note="Compra promedio de cada día de la semana, contando solo los días con tickets. Sirve para saber cuánto efectivo dejar en la caja de proveedores."
        table={{
          headers: ['Día', 'Compra promedio', 'Días con compras'],
          rows: week.map((w) => [w.full, pesos(w.avg), String(w.days)]),
        }}
      >
        <BarChart
          bars={week.map((w) => ({
            key: w.name,
            label: w.name,
            title: `Los ${w.full}`,
            value: w.avg,
            tip: [
              ['Compra promedio', pesos(w.avg)],
              ['Días con compras', String(w.days)],
            ],
          }))}
          axis={compact}
        />
      </Panel>
      <Panel
        minor
        title="Anulaciones y correcciones"
        note="Tickets anulados por quien los registró y correcciones hechas en el periodo."
      >
        <div className="mt-stats inner">
          <Stat
            label="Tickets anulados"
            value={String(t.voided)}
            onOpen={
              t.voided
                ? () => openRecords(inPeriod(m, 'gastos', { view: 'tickets', filter: 'voided' }))
                : undefined
            }
          >
            <small>{pesos(num(t.voided_cents))}</small>
          </Stat>
          <Stat
            label="Correcciones"
            value={String(t.corrections)}
            onOpen={
              t.corrections
                ? () => openRecords(inPeriod(m, 'gastos', { view: 'corrections' }))
                : undefined
            }
          >
            <small>{pesos(num(t.corrections_cents))}</small>
          </Stat>
        </div>
        {c.by_person.length ? (
          <div className="table-wrap">
            <table className="rp-table mt-table">
              <thead>
                <tr>
                  <th>Persona</th>
                  <th>Anulados</th>
                  <th>Importe anulado</th>
                  <th>Correcciones</th>
                  <th>Importe corregido</th>
                </tr>
              </thead>
              <tbody>
                {c.by_person.map((r: any) => (
                  <tr key={r.user_id}>
                    <td data-label="Persona">{r.employee}</td>
                    <td data-label="Anulados">{r.voided}</td>
                    <td data-label="Importe anulado">{pesos(num(r.voided_cents))}</td>
                    <td data-label="Correcciones">{r.corrections}</td>
                    <td data-label="Importe corregido">{pesos(num(r.corrections_cents))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="Sin anulaciones ni correcciones en el periodo." />
        )}
      </Panel>
      {days < 7 && (
        <p className="rp-note">
          Con menos de una semana, las comparaciones por día de la semana dicen poco: elige 30 o 90
          días.
        </p>
      )}
    </>
  );
}
