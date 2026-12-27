import express from 'express';
import { z } from 'zod';
import type pg from 'pg';
import { identity } from './security.js';
import { admin, context, owner, pool, transaction } from './db.js';
import { alertsReady } from './alerts.js';
import { assert, shiftBusinessDate } from '../../../packages/domain/index.js';

// Métricas: tendencias y comparaciones de una sucursal. Reportes lista cada registro;
// aquí cada cifra se compara con el periodo anterior de la misma duración.
export const metrics = express.Router();

const range = z.object({
  branch_id: z.string().optional(),
  from: z.iso.date(),
  to: z.iso.date(),
});
const MAX_DAYS = 400;
const DAY = 86_400_000;
const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

// The period right before the chosen one, with the same number of days.
export function previousPeriod(from: string, to: string) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
  return { from: shift(from, -days), to: shift(from, -1) };
}

function period(req: express.Request) {
  const q = range.parse(req.query);
  assert(q.from <= q.to, 'INVALID_RANGE', 'La fecha inicial debe ser anterior a la final.', 400);
  assert(
    (Date.parse(q.to) - Date.parse(q.from)) / DAY <= MAX_DAYS,
    'INVALID_RANGE',
    'El rango máximo es de 400 días.',
    400,
  );
  return q;
}

// One connection runs one query at a time.
async function serial<T>(queries: (() => Promise<T>)[]) {
  const out: T[] = [];
  for (const q of queries) out.push(await q());
  return out;
}

// The instants of whole local days, so an index on the column can find them.
const inDays = (column: string, from: string, to: string, zone: string) =>
  `${column}>=(${from}::date::timestamp AT TIME ZONE ${zone})
   AND ${column}<((${to}::date+1)::timestamp AT TIME ZONE ${zone})`;
const isoWeekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
const sumOf = (rows: any[], key: string) => rows.reduce((s, r) => s + BigInt(r[key]), 0n);
const countOf = (rows: any[], key: string) => rows.reduce((s, r) => s + r[key], 0);
// Rows that share a key, in the order of the key.
function groupBy<K extends string | number>(rows: any[], key: (r: any) => K) {
  const out = new Map<K, any[]>();
  for (const r of rows) {
    const list = out.get(key(r));
    if (list) list.push(r);
    else out.set(key(r), [r]);
  }
  return [...out].sort(([a], [b]) =>
    typeof a === 'number' ? a - (b as number) : a < b ? -1 : a > b ? 1 : 0,
  );
}
const distinctDays = (rows: any[]) => new Set(rows.map((r) => r.date)).size;

// Sales come from the cuts, dated by their work day (05:00 to 05:00), as in Reportes. One query
// brings a row per day, shift and register, and every view of the sales adds them up.
async function sales(db: pg.PoolClient, from: string, to: string) {
  const { rows } = await db.query(
    `SELECT business_date::text AS date,label,register_number,count(*)::int AS cuts,
       sum(sales_cents)::text AS sales_cents,sum(card_cents)::text AS card_cents
     FROM cuts WHERE business_date BETWEEN $1 AND $2 GROUP BY 1,2,3 ORDER BY 1,2,3`,
    [from, to],
  );
  const measure = (list: any[]) => ({
    cuts: countOf(list, 'cuts'),
    sales_cents: sumOf(list, 'sales_cents').toString(),
  });
  return {
    totals: {
      ...measure(rows),
      card_cents: sumOf(rows, 'card_cents').toString(),
      cash_cents: (sumOf(rows, 'sales_cents') - sumOf(rows, 'card_cents')).toString(),
      days: distinctDays(rows),
    },
    by_day: groupBy(rows, (r) => r.date).map(([date, list]) => ({
      date,
      ...measure(list),
      card_cents: sumOf(list, 'card_cents').toString(),
    })),
    by_shift: groupBy(rows, (r) => r.label).map(([label, list]) => ({
      label,
      ...measure(list),
      days: distinctDays(list),
    })),
    // Average of the days that had cuts: days before the store used the app don't drag it down.
    by_weekday: groupBy(rows, (r) => isoWeekday(r.date)).map(([weekday, list]) => ({
      weekday,
      days: distinctDays(list),
      sales_cents: measure(list).sales_cents,
    })),
    by_register: groupBy(rows, (r) => r.register_number).map(([register_number, list]) => ({
      register_number,
      ...measure(list),
    })),
  };
}

// Purchases are the supplier tickets by local calendar date. Net, like Reportes, is each
// live ticket minus its corrections; voided tickets count apart.
async function purchaseDays(db: pg.PoolClient, zone: string, from: string, to: string) {
  const { rows } = await db.query(
    `SELECT date::text,count(*) FILTER (WHERE NOT voided)::int AS tickets,
       coalesce(sum(amount_cents) FILTER (WHERE NOT voided),0)::text AS gross_cents,
       coalesce(sum(corrected) FILTER (WHERE NOT voided),0)::text AS corrected_cents,
       coalesce(sum(amount_cents-corrected) FILTER (WHERE NOT voided),0)::text AS net_cents,
       count(*) FILTER (WHERE voided)::int AS voided,
       coalesce(sum(amount_cents) FILTER (WHERE voided),0)::text AS voided_cents
     FROM (SELECT t.amount_cents,t.voided,(t.occurred_at AT TIME ZONE $3)::date AS date,
         coalesce((SELECT sum(c.amount_cents) FROM supplier_corrections c WHERE c.ticket_id=t.id),0) AS corrected
       FROM tickets t WHERE ${inDays('t.occurred_at', '$1', '$2', '$3')}) t
     GROUP BY date ORDER BY date`,
    [from, to, zone],
  );
  const live = rows.filter((r) => r.tickets);
  const total = (key: string) => sumOf(rows, key).toString();
  return {
    totals: {
      tickets: countOf(rows, 'tickets'),
      gross_cents: total('gross_cents'),
      corrected_cents: total('corrected_cents'),
      net_cents: total('net_cents'),
      voided: countOf(rows, 'voided'),
      voided_cents: total('voided_cents'),
      days: live.length,
    },
    by_day: live.map(({ date, tickets, net_cents }) => ({ date, tickets, net_cents })),
    by_weekday: groupBy(live, (r) => isoWeekday(r.date)).map(([weekday, list]) => ({
      weekday,
      days: list.length,
      net_cents: sumOf(list, 'net_cents').toString(),
    })),
  };
}
async function purchases(db: pg.PoolClient, zone: string, from: string, to: string) {
  const args = [from, to, zone];
  const days = await purchaseDays(db, zone, from, to);
  const [voids, corrections] = await serial([
    // Only whoever registered a ticket can void it, within five minutes.
    () =>
      db.query(
        `SELECT t.actor_user_id AS user_id,u.name AS employee,count(*)::int AS voided,
         sum(t.amount_cents)::text AS voided_cents
       FROM tickets t JOIN users u ON u.id=t.actor_user_id
       WHERE t.voided AND ${inDays('t.occurred_at', '$1', '$2', '$3')} GROUP BY 1,2`,
        args,
      ),
    // Corrections count on the day they were made.
    () =>
      db.query(
        `SELECT c.actor_user_id AS user_id,u.name AS employee,count(*)::int AS corrections,
         sum(c.amount_cents)::text AS corrections_cents
       FROM supplier_corrections c JOIN users u ON u.id=c.actor_user_id
       WHERE ${inDays('c.occurred_at', '$1', '$2', '$3')} GROUP BY 1,2`,
        args,
      ),
  ]);
  const people = new Map<string, any>();
  for (const r of [...voids.rows, ...corrections.rows]) {
    const p = people.get(r.user_id) || {
      user_id: r.user_id,
      employee: r.employee,
      voided: 0,
      voided_cents: '0',
      corrections: 0,
      corrections_cents: '0',
    };
    people.set(r.user_id, { ...p, ...r });
  }
  const by_person = [...people.values()].sort(
    (a, b) =>
      b.voided + b.corrections - (a.voided + a.corrections) ||
      a.employee.localeCompare(b.employee, 'es'),
  );
  return {
    ...days,
    totals: {
      ...days.totals,
      corrections: countOf(by_person, 'corrections'),
      corrections_cents: sumOf(by_person, 'corrections_cents').toString(),
    },
    by_person,
  };
}

// One line per supplier with live tickets in the period or the one before, with its last
// visit ever (up to the end of the period) to spot those who stopped coming.
async function suppliers(
  db: pg.PoolClient,
  zone: string,
  range: { from: string; to: string },
  previous: { from: string; to: string },
) {
  const day = `(t.occurred_at AT TIME ZONE $5)::date`;
  return (
    await db.query(
      `WITH live AS (
         SELECT t.supplier_id,${day} AS date,
           t.amount_cents-coalesce((SELECT sum(c.amount_cents) FROM supplier_corrections c WHERE c.ticket_id=t.id),0) AS net
         FROM tickets t WHERE NOT t.voided AND ${inDays('t.occurred_at', '$3', '$2', '$5')})
       SELECT s.id,s.company,s.product_type,s.active,
         count(*) FILTER (WHERE l.date>=$1)::int AS tickets,
         count(DISTINCT l.date) FILTER (WHERE l.date>=$1)::int AS days,
         coalesce(sum(l.net) FILTER (WHERE l.date>=$1),0)::text AS net_cents,
         count(*) FILTER (WHERE l.date<=$4)::int AS previous_tickets,
         count(DISTINCT l.date) FILTER (WHERE l.date<=$4)::int AS previous_days,
         coalesce(sum(l.net) FILTER (WHERE l.date<=$4),0)::text AS previous_net_cents,
         ((SELECT max(t.occurred_at) FROM tickets t
           WHERE t.supplier_id=s.id AND NOT t.voided
             AND t.occurred_at<(($2::date+1)::timestamp AT TIME ZONE $5)) AT TIME ZONE $5)::date::text AS last_visit
       FROM suppliers s JOIN live l ON l.supplier_id=s.id
       GROUP BY s.id,s.company,s.product_type,s.active
       ORDER BY sum(l.net) FILTER (WHERE l.date>=$1) DESC NULLS LAST,s.company`,
      [range.from, range.to, previous.from, previous.to, zone],
    )
  ).rows;
}

async function namesOf(db: pg.PoolClient, ids: string[]) {
  const { rows } = await db.query(
    'SELECT id,name,role,deleted_at IS NOT NULL AS deleted FROM users WHERE id=ANY($1)',
    [ids],
  );
  return new Map<string, any>(rows.map((u) => [u.id, u]));
}

// Empleados, with the rules of Reportes and Notificaciones: an absence is a finished schedule
// without an entry from two hours before its start; late arrivals, early exits and shifts
// without a cut come from the alert log; a task is missed once its work day is over.
// `brief` leaves out what only the list of people needs, for comparing totals.
async function employees(db: pg.PoolClient, zone: string, from: string, to: string, brief = false) {
  const args = [from, to, zone];
  const alerts = await alertsReady(db);
  const workDay = shiftBusinessDate(new Date(), zone);
  const [schedules, absences, clocks, incidents, tasks, cuts, rates] = await serial([
    // Only schedules that already ended count: today's afternoon shift is not owed yet.
    () =>
      db.query(
        `SELECT s.user_id,count(*)::int AS scheduled,
           coalesce(sum(extract(epoch FROM (s.end_time-s.start_time))/3600),0)::float AS scheduled_hours
         FROM schedules s
         WHERE s.business_date BETWEEN $1 AND $2 AND ((s.business_date+s.end_time) AT TIME ZONE $3)<now()
         GROUP BY s.user_id`,
        args,
      ),
    () =>
      db.query(
        `SELECT s.user_id,count(*)::int AS absences FROM schedules s
         WHERE s.business_date BETWEEN $1 AND $2 AND ((s.business_date+s.end_time) AT TIME ZONE $3)<now()
           AND NOT EXISTS(SELECT 1 FROM clock_records c WHERE c.user_id=s.user_id
             AND c.clock_in>=((s.business_date+s.start_time) AT TIME ZONE $3)-interval '2 hours'
             AND c.clock_in<((s.business_date+s.end_time) AT TIME ZONE $3))
         GROUP BY s.user_id`,
        args,
      ),
    () =>
      db.query(
        `SELECT user_id,count(DISTINCT business_date)::int AS days,
           coalesce(sum(extract(epoch FROM (clock_out-clock_in))/3600) FILTER (WHERE clock_out IS NOT NULL),0)::float AS hours,
           count(*) FILTER (WHERE clock_out IS NULL)::int AS open
         FROM clock_records WHERE business_date BETWEEN $1 AND $2 GROUP BY user_id`,
        args.slice(0, 2),
      ),
    () =>
      alerts
        ? db.query(
            `SELECT user_id,count(*) FILTER (WHERE kind='late')::int AS late,
               count(*) FILTER (WHERE kind='early_exit')::int AS early_exit,
               count(*) FILTER (WHERE kind='missing_cut')::int AS missing_cut
             FROM alert_log WHERE user_id IS NOT NULL AND kind IN ('late','early_exit','missing_cut')
               AND business_date BETWEEN $1 AND $2 GROUP BY user_id`,
            args.slice(0, 2),
          )
        : Promise.resolve({ rows: [] } as any),
    () =>
      db.query(
        `SELECT user_id,count(*)::int AS tasks,count(*) FILTER (WHERE completed_at IS NOT NULL)::int AS tasks_done,
           count(*) FILTER (WHERE completed_at IS NULL AND due_date<$3)::int AS tasks_missed
         FROM tasks WHERE due_date BETWEEN $1 AND $2 GROUP BY user_id`,
        [from, to, workDay],
      ),
    () =>
      db.query(
        `SELECT user_id,count(*)::int AS cuts,count(*) FILTER (WHERE difference_cents<>0)::int AS cuts_uneven,
           sum(difference_cents)::text AS difference_cents,sum(abs(difference_cents))::text AS abs_difference_cents
         FROM cuts WHERE business_date BETWEEN $1 AND $2 GROUP BY user_id`,
        args.slice(0, 2),
      ),
    // Sales per hour: each cut against the hours of the entry it closed, by shift.
    () =>
      brief
        ? Promise.resolve({ rows: [] } as any)
        : db.query(
            `SELECT c.user_id,c.label,sum(c.sales_cents)::text AS sales_cents,
               sum(extract(epoch FROM (r.clock_out-r.clock_in))/3600)::float AS hours
             FROM cuts c JOIN clock_records r ON r.id=c.clock_record_id AND r.clock_out IS NOT NULL
             WHERE c.business_date BETWEEN $1 AND $2 AND r.clock_out>r.clock_in
             GROUP BY c.user_id,c.label`,
            args.slice(0, 2),
          ),
  ]);
  const people = new Map<string, any>();
  const person = (id: string) => {
    if (!people.has(id))
      people.set(id, {
        user_id: id,
        scheduled: 0,
        scheduled_hours: 0,
        absences: 0,
        days: 0,
        hours: 0,
        open: 0,
        late: 0,
        early_exit: 0,
        missing_cut: 0,
        tasks: 0,
        tasks_done: 0,
        tasks_missed: 0,
        cuts: 0,
        cuts_uneven: 0,
        difference_cents: '0',
        abs_difference_cents: '0',
        rate_sales_cents: '0',
        rate_hours: 0,
        // Sales the hours would bring at the average rate of their shift.
        rate_expected_cents: 0,
      });
    return people.get(id);
  };
  for (const list of [schedules, absences, clocks, incidents, tasks, cuts])
    for (const { user_id, ...r } of list.rows) Object.assign(person(user_id), r);
  const shiftRate = new Map<string, { sales: number; hours: number; people: Set<string> }>();
  for (const r of rates.rows) {
    const t = shiftRate.get(r.label) || { sales: 0, hours: 0, people: new Set<string>() };
    t.sales += Number(r.sales_cents);
    t.hours += r.hours;
    t.people.add(r.user_id);
    shiftRate.set(r.label, t);
  }
  for (const r of rates.rows) {
    const p = person(r.user_id),
      t = shiftRate.get(r.label)!;
    p.rate_sales_cents = (BigInt(p.rate_sales_cents) + BigInt(r.sales_cents)).toString();
    p.rate_hours += r.hours;
    p.rate_expected_cents += t.hours ? (r.hours * t.sales) / t.hours : 0;
    // Whoever is the only one in every shift they worked has no one to compare with.
    p.rate_alone = (p.rate_alone ?? true) && t.people.size === 1;
  }
  const names = brief ? new Map<string, any>() : await namesOf(db, [...people.keys()]);
  const round = (n: number) => Math.round(n * 100) / 100;
  const list = [...people.values()]
    .map((p) => ({
      ...p,
      employee: names.get(p.user_id)?.name ?? '—',
      role: names.get(p.user_id)?.role,
      deleted: names.get(p.user_id)?.deleted ?? false,
      hours: round(p.hours),
      scheduled_hours: round(p.scheduled_hours),
      rate_hours: round(p.rate_hours),
      rate_expected_cents: Math.round(p.rate_expected_cents).toString(),
      rate_alone: p.rate_alone ?? false,
    }))
    .sort((a, b) => a.employee.localeCompare(b.employee, 'es'));
  const sum = (key: string) => list.reduce((s, p) => s + Number(p[key]), 0);
  return {
    totals: {
      people: list.length,
      scheduled: sum('scheduled'),
      scheduled_hours: round(sum('scheduled_hours')),
      hours: round(sum('hours')),
      absences: sum('absences'),
      late: sum('late'),
      early_exit: sum('early_exit'),
      missing_cut: sum('missing_cut'),
      tasks: sum('tasks'),
      tasks_done: sum('tasks_done'),
      tasks_missed: sum('tasks_missed'),
      cuts: sum('cuts'),
      cuts_uneven: sum('cuts_uneven'),
      difference_cents: list.reduce((s, p) => s + BigInt(p.difference_cents), 0n).toString(),
      abs_difference_cents: list
        .reduce((s, p) => s + BigInt(p.abs_difference_cents), 0n)
        .toString(),
    },
    shift_rates: [...shiftRate].map(([label, { people, ...t }]) => ({
      label,
      sales_cents: String(t.sales),
      hours: round(t.hours),
    })),
    people: list,
  };
}

// Extraordinary expenses registered in Caja general (cash out, stored as negative).
async function expenses(db: pg.PoolClient, zone: string, from: string, to: string) {
  const day = `(t.occurred_at AT TIME ZONE $3)::date`;
  const entries = (
    await db.query(
      `SELECT t.id,${day}::text AS date,t.occurred_at,t.note,(-(t.cash_cents+t.bank_cents))::text AS amount_cents,
         u.name AS employee
       FROM treasury_entries t JOIN users u ON u.id=t.actor_user_id
       WHERE t.kind='expense' AND ${inDays('t.occurred_at', '$1', '$2', '$3')} ORDER BY t.occurred_at DESC`,
      [from, to, zone],
    )
  ).rows;
  const byDay = new Map<string, bigint>();
  for (const e of entries) byDay.set(e.date, (byDay.get(e.date) ?? 0n) + BigInt(e.amount_cents));
  return {
    totals: {
      entries: entries.length,
      amount_cents: entries.reduce((s, e) => s + BigInt(e.amount_cents), 0n).toString(),
    },
    by_day: [...byDay]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, cents]) => ({ date, amount_cents: cents.toString() })),
    entries,
  };
}

// Control de efectivo: every count against what was expected, from the sales cuts and the
// supplier cash closes. Shortages and overages stay apart, so one never hides the other.
async function counts(db: pg.PoolClient, from: string, to: string) {
  const { rows } = await db.query(
    `SELECT source,user_id,register,label,date::text,count(*)::int AS counts,
       count(*) FILTER (WHERE diff<0)::int AS short,
       coalesce(-sum(diff) FILTER (WHERE diff<0),0)::text AS short_cents,
       count(*) FILTER (WHERE diff>0)::int AS over,
       coalesce(sum(diff) FILTER (WHERE diff>0),0)::text AS over_cents
     FROM (SELECT 'cut' AS source,user_id,register_number::text AS register,label,business_date AS date,
         difference_cents AS diff FROM cuts WHERE business_date BETWEEN $1 AND $2
       UNION ALL
       SELECT 'supplier',actor_user_id,'supplier',NULL,business_date,difference_cents FROM supplier_shifts
       WHERE closed_at IS NOT NULL AND difference_cents IS NOT NULL AND business_date BETWEEN $1 AND $2) d
     GROUP BY 1,2,3,4,5`,
    [from, to],
  );
  return rows;
}
const countSums = (list: any[]) => ({
  counts: countOf(list, 'counts'),
  short: countOf(list, 'short'),
  short_cents: sumOf(list, 'short_cents').toString(),
  over: countOf(list, 'over'),
  over_cents: sumOf(list, 'over_cents').toString(),
});
const bySource = (rows: any[]) => ({
  cut: countSums(rows.filter((r) => r.source === 'cut')),
  supplier: countSums(rows.filter((r) => r.source === 'supplier')),
});
async function cash(db: pg.PoolClient, zone: string, from: string, to: string) {
  const rows = await counts(db, from, to);
  // Manual adjustments to Caja general: money that appeared or vanished without a count.
  const adjustments = (
    await db.query(
      `SELECT t.id,(t.occurred_at AT TIME ZONE $3)::date::text AS date,t.kind,t.note,
         t.cash_cents::text,t.bank_cents::text,u.name AS employee
       FROM treasury_entries t JOIN users u ON u.id=t.actor_user_id
       WHERE t.kind IN ('cash_adjustment','bank_adjustment')
         AND ${inDays('t.occurred_at', '$1', '$2', '$3')}
       ORDER BY t.occurred_at DESC`,
      [from, to, zone],
    )
  ).rows;
  const people = groupBy(rows, (r) => r.user_id as string);
  const names = await namesOf(
    db,
    people.map(([id]) => id),
  );
  const group = (list: any[], name: string) =>
    groupBy(list, (r) => r[name] as string).map(([value, list]) => ({
      [name]: value,
      ...countSums(list),
    }));
  return {
    totals: {
      ...bySource(rows),
      adjustments: adjustments.length,
      adjustments_cash_cents: sumOf(adjustments, 'cash_cents').toString(),
    },
    by_day: group(rows, 'date'),
    by_person: people
      .map(([id, list]) => ({
        user_id: id,
        employee: (names.get(id)?.name ?? '—') as string,
        deleted: names.get(id)?.deleted ?? false,
        ...bySource(list),
      }))
      .sort((a, b) => a.employee.localeCompare(b.employee, 'es')),
    by_register: group(rows, 'register'),
    by_shift: group(
      rows.filter((r) => r.source === 'cut'),
      'label',
    ),
    adjustments,
  };
}

// Productos: purchase prices that rose, stock below zero and what sells most. Only what Mostrador
// knows: tickets captured product by product, and the sales charged here and not in SICAR.
const PRODUCT_LIST = 50;
async function products(db: pg.PoolClient, zone: string, { from, to }: Range) {
  const args = [from, to, zone];
  const [rises, negative, sellers, charged] = await serial([
    // Price per piece without taxes: the last one of the period against the last one before it or,
    // if the product had none, the first of the period.
    () =>
      db.query(
        `WITH prices AS (
           SELECT i.product_id,c.occurred_at,s.company,
             i.cost_mills::numeric/CASE WHEN i.cost_per_pack THEN i.pack_pieces ELSE 1 END AS cost
           FROM ticket_capture_items i
           JOIN ticket_captures c ON c.branch_id=i.branch_id AND c.ticket_id=i.ticket_id
           JOIN tickets t ON t.branch_id=c.branch_id AND t.id=c.ticket_id AND NOT t.voided
           JOIN suppliers s ON s.branch_id=t.branch_id AND s.id=t.supplier_id
           WHERE i.cost_mills>0 AND c.occurred_at<(($2::date+1)::timestamp AT TIME ZONE $3)),
         now AS (
           SELECT DISTINCT ON (product_id) * FROM prices
           WHERE occurred_at>=($1::date::timestamp AT TIME ZONE $3)
           ORDER BY product_id,occurred_at DESC)
         SELECT p.id,p.clave,p.description,p.bulk,p.price_cents::text,n.company,
           (n.occurred_at AT TIME ZONE $3)::date::text AS date,
           round(n.cost)::text AS cost_mills,round(b.cost)::text AS before_mills
         FROM now n JOIN products p ON p.id=n.product_id
         CROSS JOIN LATERAL (
           SELECT cost FROM prices x WHERE x.product_id=n.product_id AND x.occurred_at<n.occurred_at
           ORDER BY x.occurred_at<($1::date::timestamp AT TIME ZONE $3) DESC,
             CASE WHEN x.occurred_at<($1::date::timestamp AT TIME ZONE $3) THEN x.occurred_at END DESC,
             x.occurred_at LIMIT 1) b
         WHERE round(n.cost)>round(b.cost) ORDER BY n.cost/b.cost DESC,p.description`,
        args,
      ),
    // The same stock as Inventario, right now: the last count, less what was sold after it, plus
    // what captured tickets brought in.
    () =>
      db.query(
        `WITH last AS (
           SELECT DISTINCT ON (product_id) product_id,counted_milli,occurred_at
           FROM inventory_counts ORDER BY product_id,occurred_at DESC,id DESC),
         moves AS (
           SELECT i.product_id,-i.quantity_milli AS milli,s.occurred_at FROM sale_items i
           JOIN sales s ON s.branch_id=i.branch_id AND s.id=i.sale_id
           UNION ALL
           SELECT r.product_id,r.quantity_milli,c.occurred_at FROM ticket_capture_items r
           JOIN ticket_captures c ON c.branch_id=r.branch_id AND c.ticket_id=r.ticket_id
           JOIN tickets t ON t.branch_id=c.branch_id AND t.id=c.ticket_id AND NOT t.voided),
         stock AS (
           SELECT m.product_id,l.occurred_at AS counted_at,
             coalesce(l.counted_milli,0)+sum(m.milli) AS milli
           FROM moves m LEFT JOIN last l ON l.product_id=m.product_id
           WHERE l.occurred_at IS NULL OR m.occurred_at>l.occurred_at
           GROUP BY m.product_id,l.occurred_at,l.counted_milli)
         SELECT p.id,p.clave,p.description,p.bulk,k.milli::text AS stock_milli,
           (k.counted_at AT TIME ZONE $1)::date::text AS counted_at
         FROM stock k JOIN products p ON p.id=k.product_id
         WHERE p.active AND k.milli<0 ORDER BY k.counted_at IS NULL,k.milli,p.description`,
        [zone],
      ),
    () =>
      db.query(
        `SELECT p.id,p.clave,p.description,p.bulk,sum(i.quantity_milli)::text AS quantity_milli,
           sum(i.total_cents)::text AS total_cents
         FROM sales s JOIN sale_items i ON i.branch_id=s.branch_id AND i.sale_id=s.id
         JOIN products p ON p.id=i.product_id
         WHERE ${inDays('s.occurred_at', '$1', '$2', '$3')}
         GROUP BY p.id,p.clave,p.description,p.bulk
         ORDER BY sum(i.total_cents) DESC,p.description LIMIT 20`,
        args,
      ),
    () =>
      db.query(
        `SELECT count(*)::int AS sales,coalesce(sum(total_cents),0)::text AS total_cents
         FROM sales s WHERE ${inDays('s.occurred_at', '$1', '$2', '$3')}`,
        args,
      ),
  ]);
  const counted = negative.rows.filter((r) => r.counted_at);
  return {
    rises: rises.rows.slice(0, PRODUCT_LIST),
    rises_total: rises.rows.length,
    negative: counted.slice(0, PRODUCT_LIST),
    negative_total: counted.length,
    // Sold here but never counted: their stock starts at zero, so below zero is expected.
    uncounted: negative.rows.length - counted.length,
    sellers: sellers.rows,
    charged: charged.rows[0],
  };
}

// What each topic needs, with the period before it. A screen asks only for the topics it shows.
type Range = { from: string; to: string };
const topics = {
  sales: async (db: pg.PoolClient, _zone: string, now: Range, before: Range) => {
    const p = await sales(db, before.from, before.to);
    return {
      ...(await sales(db, now.from, now.to)),
      previous: { totals: p.totals, by_day: p.by_day },
    };
  },
  purchases: async (db: pg.PoolClient, zone: string, now: Range, before: Range) => {
    const p = await purchaseDays(db, zone, before.from, before.to);
    return {
      ...(await purchases(db, zone, now.from, now.to)),
      previous: { totals: p.totals, by_day: p.by_day },
    };
  },
  suppliers,
  products,
  employees: async (db: pg.PoolClient, zone: string, now: Range, before: Range) => ({
    ...(await employees(db, zone, now.from, now.to)),
    previous: { totals: (await employees(db, zone, before.from, before.to, true)).totals },
  }),
  expenses: async (db: pg.PoolClient, zone: string, now: Range, before: Range) => {
    const p = await expenses(db, zone, before.from, before.to);
    return {
      ...(await expenses(db, zone, now.from, now.to)),
      previous: { totals: p.totals, by_day: p.by_day },
    };
  },
  cash: async (db: pg.PoolClient, zone: string, now: Range, before: Range) => ({
    ...(await cash(db, zone, now.from, now.to)),
    previous: { totals: bySource(await counts(db, before.from, before.to)) },
  }),
};
type Topic = keyof typeof topics;
const topicNames = Object.keys(topics) as [Topic, ...Topic[]];
const topicList = z
  .string()
  .transform((v) => [...new Set(v.split(','))])
  .pipe(z.array(z.enum(topicNames)).min(1))
  .optional();

// Without `topics` it answers all of them but the products, which only their own tab shows.
metrics.get('/metrics', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const { branch_id, from, to } = period(req);
  const wanted = topicList.parse(req.query.topics) ?? topicNames.filter((t) => t !== 'products');
  const b = await context(user, branch_id, true);
  const previous = previousPeriod(from, to);
  res.json(
    await transaction(b.id, async (db) => {
      const out: Record<string, unknown> = { range: { from, to }, previous };
      for (const topic of wanted)
        out[topic] = await topics[topic](db, b.timezone, { from, to }, previous);
      return out;
    }),
  );
});

// The work day in progress, apart from the comparisons: half a day against whole days always
// looks like a drop.
metrics.get('/metrics/today', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const b = await context(user, z.string().optional().parse(req.query.branch_id), true);
  const date = shiftBusinessDate(new Date(), b.timezone);
  res.json(
    await transaction(b.id, async (db) => {
      const s = (await sales(db, date, date)).totals;
      // Tickets carry the calendar date: those paid after midnight still belong to this work day.
      const tickets = await purchaseDays(db, b.timezone, date, shift(date, 1));
      const spent = await expenses(db, b.timezone, date, shift(date, 1));
      const c = bySource(await counts(db, date, date));
      return {
        date,
        cuts: s.cuts,
        sales_cents: s.sales_cents,
        tickets: tickets.totals.tickets,
        purchases_cents: tickets.totals.net_cents,
        expenses: spent.totals.entries,
        expenses_cents: spent.totals.amount_cents,
        short_counts: c.cut.short + c.supplier.short,
        short_cents: (BigInt(c.cut.short_cents) + BigInt(c.supplier.short_cents)).toString(),
      };
    }),
  );
});

// The few figures that compare one branch with another, for one period.
async function branchSummary(db: pg.PoolClient, zone: string, from: string, to: string) {
  const s = (await sales(db, from, to)).totals,
    p = (await purchaseDays(db, zone, from, to)).totals,
    x = (await expenses(db, zone, from, to)).totals,
    c = bySource(await counts(db, from, to)),
    e = (await employees(db, zone, from, to, true)).totals;
  return {
    sales_cents: s.sales_cents,
    card_cents: s.card_cents,
    cuts: s.cuts,
    sale_days: s.days,
    purchases_cents: p.net_cents,
    tickets: p.tickets,
    expenses_cents: x.amount_cents,
    counts: c.cut.counts + c.supplier.counts,
    short_counts: c.cut.short + c.supplier.short,
    short_cents: (BigInt(c.cut.short_cents) + BigInt(c.supplier.short_cents)).toString(),
    over_cents: (BigInt(c.cut.over_cents) + BigInt(c.supplier.over_cents)).toString(),
    scheduled: e.scheduled,
    absences: e.absences,
    late: e.late,
    tasks_done: e.tasks_done,
    tasks_missed: e.tasks_missed,
    hours: e.hours,
  };
}

// Comparación entre sucursales: only the owner sees every branch. Each branch is read in its own
// transaction, so row-level isolation still applies to every query.
metrics.get('/metrics/branches', async (req, res) => {
  const user = await identity(req.headers.authorization);
  owner(user);
  const { from, to } = period(req);
  const previous = previousPeriod(from, to);
  const branches = (
    await pool.query('SELECT id,name,timezone FROM branches WHERE active ORDER BY name')
  ).rows;
  const out = [];
  for (const b of branches)
    out.push(
      await transaction(b.id, async (db) => ({
        id: b.id,
        name: b.name,
        current: await branchSummary(db, b.timezone, from, to),
        previous: await branchSummary(db, b.timezone, previous.from, previous.to),
      })),
    );
  res.json({ range: { from, to }, previous, branches: out });
});

// Tendencia de alertas: the store alerts of one branch, counted by day, type and person. Like
// Notificaciones, only the owner sees them.
async function alertCounts(db: pg.PoolClient, zone: string, from: string, to: string) {
  if (!(await alertsReady(db))) return { by_kind: [], by_day: [], by_person: [] };
  const day = `coalesce(a.business_date,(a.occurred_at AT TIME ZONE $3)::date)`;
  const args = [from, to, zone];
  // A corrected cut, a price change or a failed backup is not a problem of the people in the store.
  const where = `WHERE ${day} BETWEEN $1 AND $2 AND a.kind NOT IN ('cut_edited','backup_failed','price_changed','product_deleted')`;
  const [byKind, byDay, byPerson] = await serial([
    () =>
      db.query(
        `SELECT a.kind,count(*)::int AS alerts,coalesce(sum(abs(a.amount_cents)),0)::text AS amount_cents
         FROM alert_log a ${where} GROUP BY 1 ORDER BY 1`,
        args,
      ),
    () =>
      db.query(
        `SELECT ${day}::text AS date,a.kind,count(*)::int AS alerts FROM alert_log a ${where}
         GROUP BY 1,2 ORDER BY 1,2`,
        args,
      ),
    () =>
      db.query(
        `SELECT a.user_id,u.name AS employee,u.deleted_at IS NOT NULL AS deleted,a.kind,count(*)::int AS alerts
         FROM alert_log a JOIN users u ON u.id=a.user_id ${where} GROUP BY 1,2,3,4 ORDER BY 2,4`,
        args,
      ),
  ]);
  return { by_kind: byKind.rows, by_day: byDay.rows, by_person: byPerson.rows };
}

metrics.get('/metrics/alerts', async (req, res) => {
  const user = await identity(req.headers.authorization);
  owner(user);
  const q = period(req);
  const b = await context(user, q.branch_id, true);
  const previous = previousPeriod(q.from, q.to);
  res.json(
    await transaction(b.id, async (db) => {
      const current = await alertCounts(db, b.timezone, q.from, q.to),
        before = await alertCounts(db, b.timezone, previous.from, previous.to);
      return {
        range: { from: q.from, to: q.to },
        previous,
        // The alert log started in October 2026: earlier days have no alerts recorded.
        first_alert: (await alertsReady(db))
          ? ((
              await db.query(
                "SELECT min(occurred_at) AS at FROM alert_log WHERE kind NOT IN ('cut_edited','backup_failed','price_changed','product_deleted')",
              )
            ).rows[0].at ?? null)
          : null,
        current,
        before: { by_kind: before.by_kind, by_day: before.by_day },
      };
    }),
  );
});
