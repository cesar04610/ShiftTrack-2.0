import express from 'express';
import type pg from 'pg';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AppError,
  assert,
  lineCents,
  localTime,
  unitCents,
} from '../../../packages/domain/index.js';
import { digest, identity } from './security.js';
import { writeAudit } from './audit-detail.js';
import { admin, context, pool, transaction } from './db.js';
import { photoPath } from './product-photos.js';
import { stockOf } from './inventory.js';
import { recordSale } from './sales.js';
import { checkoutStatus, clipOn, createCheckout } from './clip.js';
import { publicBase } from './oauth.js';
import { assistantOn, converse, spend, transcribe, type Group } from './assistant.js';
import {
  DEFAULT_EXCLUDED,
  excluder,
  findProducts,
  fold,
  indexProducts,
  parseAsk,
  quantityFor,
  splitAsks,
  type Indexed,
} from './order-text.js';

// Online orders, delivered or picked up at the store. The customer orders from a public page of the store, without an account: the phone
// keeps a random token per order and only that token reads it. The cashiers prepare it, whoever
// delivers it follows a QR code, and the sale is registered when the money reaches a register.
export type OrderStatus =
  | 'new'
  | 'preparing'
  | 'ready'
  | 'on_way'
  | 'outside'
  | 'delivered'
  | 'rejected'
  | 'cancelled'
  | 'failed';
const MAX_LINES = 60;
const MAX_PIECES = 50_000; // 50 pieces, in thousandths
const MAX_KILOS = 20_000;
const MAX_OPEN_PER_PHONE = 3;
// Goods that left the shelf, or are about to, but are not in a sale yet.
const HOLDS_STOCK = `(o.status IN ('new','preparing','ready','on_way','outside') OR (o.status='delivered' AND o.sale_id IS NULL))`;
// From each status, what the store may do; the second half are corrections of a wrong tap.
const storeMoves: Record<OrderStatus, OrderStatus[]> = {
  new: ['preparing', 'rejected'],
  preparing: ['ready', 'cancelled'],
  ready: ['on_way', 'cancelled', 'preparing'],
  on_way: ['outside', 'delivered', 'failed', 'ready'],
  outside: ['delivered', 'failed', 'on_way'],
  delivered: ['on_way'],
  rejected: [],
  cancelled: [],
  failed: [],
};
// Picked up at the store: nobody takes it anywhere, and it is handed over when it is charged.
const pickupMoves: Record<OrderStatus, OrderStatus[]> = {
  ...storeMoves,
  ready: ['cancelled', 'preparing'],
  on_way: [],
  outside: [],
  delivered: [],
};
const courierMoves: Partial<Record<OrderStatus, OrderStatus[]>> = {
  ready: ['on_way'],
  on_way: ['outside', 'delivered', 'failed'],
  outside: ['delivered', 'failed'],
};
const NEEDS_REASON: OrderStatus[] = ['rejected', 'cancelled', 'failed'];

let ready = false;
export async function deliveryReady(db: Pick<pg.PoolClient, 'query'>) {
  if (ready) return true;
  ready = !!(await db.query("SELECT to_regclass('public.delivery_orders') AS t")).rows[0].t;
  return ready;
}
type Settings = {
  branch_id: string;
  branch_name: string;
  timezone: string;
  enabled: boolean;
  paused: boolean;
  slug: string;
  phone: string;
  colonies: { name: string; fee_cents: number }[];
  min_order_cents: number;
  opens: string;
  closes: string;
  weekdays: number[];
  card: boolean;
  online: boolean;
  excluded_words: string;
  privacy_notice: string;
};
const settingColumns = `s.branch_id,b.name AS branch_name,b.timezone,s.enabled,s.paused,s.slug,s.phone,s.colonies,
  s.min_order_cents::int AS min_order_cents,to_char(s.opens,'HH24:MI') AS opens,to_char(s.closes,'HH24:MI') AS closes,
  s.weekdays,s.card,s.online,s.excluded_words,s.privacy_notice`;

function isOpen(s: Settings, at = new Date()) {
  const { date, minutes } = localTime(at, s.timezone);
  const clock = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return (
    s.weekdays.includes(new Date(`${date}T12:00:00Z`).getUTCDay()) &&
    minutes >= clock(s.opens) &&
    minutes < clock(s.closes)
  );
}

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
// What the assistant may answer about the store. It comes from the same settings that the order
// is checked against, so that it never promises what the page would then refuse.
function storeFacts(s: Settings) {
  const online = s.online && clipOn();
  const call = s.phone ? `llamar a la tienda al ${s.phone}` : 'llamar a la tienda';
  const pesos = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const days =
    s.weekdays.length === 7 ? 'todos los días' : s.weekdays.map((d) => DAY_NAMES[d]).join(', ');
  const now = s.paused
    ? 'los pedidos están en pausa'
    : isOpen(s)
      ? 'está abierto'
      : 'está cerrado y no se puede enviar el pedido';
  const areas = s.colonies.map((c) => `${c.name} (${c.fee_cents ? pesos(c.fee_cents) : 'gratis'})`);
  return [
    `Formas de pago a domicilio: ${s.card ? 'efectivo o tarjeta' : 'efectivo'}, al recibir el pedido. También por transferencia: el cliente le pide el número de cuenta a la persona que le entrega.`,
    ...(online
      ? [
          'Pago en línea: sí, con tarjeta y sin comisión. Se elige «En línea» en «Ver mi pedido» y se paga en la página de Clip. Si lleva productos por kilo, se paga cuando el pedido está listo.',
        ]
      : []),
    `Horario de pedidos: de ${s.opens} a ${s.closes}, ${days}. En este momento ${now}.`,
    `Colonias a las que se entrega y costo de envío: ${areas.join(', ') || 'sin definir'}.`,
    s.min_order_cents
      ? `Pedido mínimo: ${pesos(s.min_order_cents)} en productos, sin contar el envío.`
      : 'Pedido mínimo: no hay.',
    ...(s.phone ? [`Teléfono de la tienda: ${s.phone}.`] : []),
    // What the owner answered; it is the same in every store.
    `Tiempo de entrega: aproximadamente 20 minutos. Si tarda más, el cliente puede ${call} para preguntar por su pedido.`,
    'Cambio: si paga en efectivo con un billete grande, se anota en el pedido y le llevan cambio.',
    ...(s.card ? ['Comisión por pagar con tarjeta: no se cobra.'] : []),
    'Precios: son los mismos que en la tienda.',
    `Promociones: sí hay; para conocerlas puede ${call}.`,
    'Factura: por el momento no se da factura.',
    `Cambiar o cancelar un pedido ya enviado: tiene que ${call} para que lo haga un empleado. Antes de enviarlo, lo cambia aquí mismo o toca «Cancelar pedido».${online ? ' Uno que ya pagó en línea se cancela solo llamando a la tienda.' : ''}`,
    'Pedir para más tarde u otro día: no se programan pedidos; en cuanto se envía, se prepara para llevarlo o para que pase por él ese mismo día.',
    `Recoger en la tienda: sí se puede; se elige «Paso a recogerlo» en «Ver mi pedido». Se prepara en cuanto lo envía y puede pasar ese mismo día, en el horario de la tienda. No tiene costo de envío ni pedido mínimo. Paga en la tienda, en efectivo o con tarjeta${online ? ', o en línea desde que lo pide' : ''}. Si no pasa ese día${online ? ' y no lo ha pagado' : ''}, el pedido se cancela solo.`,
    'Colonia que no está en la lista: lo sentimos, no podemos enviar a esa colonia.',
    'Si falta un producto del pedido: la tienda le llama al teléfono que dejó en sus datos para avisarle y preguntarle si quiere otro.',
    `Si el pedido llega mal o equivocado: puede ${call} y una persona irá a corregirlo.`,
    'Cerveza y cigarros: no se venden en línea, ni a domicilio ni para recoger. Solo se compran en la tienda, y ahí se pide identificación.',
  ];
}

// The products offered online, ready to search. Kept in memory while the catalog, the restricted
// words and the recent sales behind the order of the results are the same.
const cache = new Map<string, { key: string; at: number; products: Map<string, Indexed> }>();
async function catalogOf(db: pg.PoolClient, s: Pick<Settings, 'branch_id' | 'excluded_words'>) {
  const version = (await db.query('SELECT version FROM product_catalogs')).rows[0]?.version ?? 0,
    key = `${version}|${s.excluded_words}`,
    kept = cache.get(s.branch_id);
  if (kept?.key === key && Date.now() - kept.at < 10 * 60_000) return kept.products;
  const rows = (
    await db.query(
      `SELECT p.id,p.clave,p.description,p.category,p.department,p.price_cents::int AS price,p.bulk,p.wholesale,
              coalesce(n.sold,0)::int AS sold
       FROM products p LEFT JOIN (
         SELECT i.product_id,count(*) AS sold FROM sales s
         JOIN sale_items i ON i.branch_id=s.branch_id AND i.sale_id=s.id
         WHERE s.occurred_at>now()-interval '60 days' GROUP BY i.product_id) n ON n.product_id=p.id
       WHERE p.active AND p.price_cents>0`,
    )
  ).rows;
  const out = excluder(s.excluded_words);
  const products = new Map(
    indexProducts(rows)
      .filter((p) => !out(p))
      .map((p) => [p.id, p]),
  );
  cache.set(s.branch_id, { key, at: Date.now(), products });
  return products;
}

export type Offer = {
  id: string;
  description: string;
  price: number;
  bulk: boolean;
  wholesale: [number, number][];
  // ask: nobody has counted it, so the store confirms it when preparing the order.
  available: 'yes' | 'ask' | 'no';
  max_milli: number;
  photo: string | null;
};
// What can still be promised: the stock minus what other orders are waiting for.
async function offers(db: pg.PoolClient, products: Indexed[]): Promise<Map<string, Offer>> {
  const ids = products.map((p) => p.id);
  if (!ids.length) return new Map();
  const stock = new Map((await stockOf(db, ids)).map((s) => [s.product_id, s]));
  const held = new Map(
    (
      await db.query(
        `SELECT i.product_id,sum(i.quantity_milli)::text AS milli FROM delivery_order_items i
         JOIN delivery_orders o ON o.branch_id=i.branch_id AND o.id=i.order_id
         WHERE i.product_id=ANY($1::uuid[]) AND ${HOLDS_STOCK} GROUP BY i.product_id`,
        [ids],
      )
    ).rows.map((r) => [r.product_id, Number(r.milli)]),
  );
  const photos = new Map(
    (
      await db.query(
        'SELECT id,branch_id,photo_id FROM products WHERE id=ANY($1::uuid[]) AND photo_id IS NOT NULL',
        [ids],
      )
    ).rows.map((r) => [r.id, photoPath(r.branch_id, r.photo_id)]),
  );
  return new Map(
    products.map((p) => {
      const s = stock.get(p.id),
        cap = p.bulk ? MAX_KILOS : MAX_PIECES,
        left = Number(s?.stock_milli ?? 0) - (held.get(p.id) ?? 0),
        whole = p.bulk ? left : Math.floor(left / 1000) * 1000,
        available = whole > 0 ? 'yes' : s?.counted_at ? 'no' : 'ask';
      return [
        p.id,
        {
          id: p.id,
          description: p.description,
          price: p.price,
          bulk: p.bulk,
          wholesale: p.wholesale,
          available,
          // The exact stock is not published beyond what one order may take.
          max_milli: available === 'ask' ? cap : Math.max(0, Math.min(cap, whole)),
          photo: photos.get(p.id) ?? null,
        },
      ];
    }),
  );
}

// Paid online and not returned. When it covers the total, there is nothing to charge.
const HELD = '(o.paid_cents-o.refunded_cents)';
// What must be returned from Clip: everything if the order was not sold or was charged at the
// register anyway, and otherwise what is left over after the store took something off.
const REFUND = `CASE WHEN o.status IN ('rejected','cancelled','failed') OR (o.sale_id IS NOT NULL AND o.payment<>'online')
  OR ${HELD}<o.total_cents THEN ${HELD} ELSE ${HELD}-o.total_cents END`;
const covered = (o: any) =>
  Number(o.paid_cents) - Number(o.refunded_cents) >= Number(o.total_cents);
const orderColumns = `o.id,o.number,o.status,o.pickup,o.needs_approval,o.customer_name,o.phone,o.colony,o.street,o.house_number,
  o.reference,o.note,o.payment,o.pays_with_cents::int AS pays_with_cents,o.fee_cents::int AS fee_cents,
  o.total_cents::int AS total_cents,o.paid_cents::int AS paid_cents,
  o.refunded_cents::int AS refunded_cents,${HELD}>=o.total_cents AS paid,(${REFUND})::int AS refund_cents,
  o.sale_id,o.created_at,o.updated_at,
  CASE WHEN o.latitude IS NULL THEN NULL
    ELSE json_build_object('latitude',o.latitude,'longitude',o.longitude,'accuracy_m',o.location_accuracy_m) END AS location`;
async function itemsOf(db: pg.PoolClient, orders: string[]) {
  const by = new Map<string, any[]>(orders.map((id) => [id, []]));
  for (const { order_id, ...item } of (
    await db.query(
      `SELECT order_id,line,product_id,clave,description,bulk,requested_milli::int AS requested_milli,
              quantity_milli::int AS quantity_milli,unit_price_cents::int AS unit_price_cents,total_cents::int AS total_cents
       FROM delivery_order_items WHERE order_id=ANY($1::uuid[]) ORDER BY order_id,line`,
      [orders],
    )
  ).rows)
    by.get(order_id)!.push(item);
  return by;
}
async function eventsOf(db: pg.PoolClient, orders: string[]) {
  const by = new Map<string, any[]>(orders.map((id) => [id, []]));
  for (const { order_id, ...event } of (
    await db.query(
      `SELECT e.order_id,e.kind,e.actor,e.note,e.occurred_at,u.name AS user_name FROM delivery_order_events e
       LEFT JOIN users u ON u.id=e.user_id WHERE e.order_id=ANY($1::uuid[]) ORDER BY e.id`,
      [orders],
    )
  ).rows)
    by.get(order_id)!.push(event);
  return by;
}
const event = (
  db: pg.PoolClient,
  branch: string,
  order: string,
  kind: string,
  actor: 'customer' | 'store' | 'courier' | 'system',
  note = '',
  user: string | null = null,
) =>
  db.query(
    'INSERT INTO delivery_order_events(branch_id,order_id,kind,actor,user_id,note) VALUES($1,$2,$3,$4,$5,$6)',
    [branch, order, kind, actor, user, note],
  );
const sameVersion = (order: any, version: string) =>
  new Date(order.updated_at).getTime() === Date.parse(version);
const CHANGED = 'El pedido cambió mientras lo veías. Revisa cómo está ahora.';
async function move(
  db: pg.PoolClient,
  order: any,
  to: OrderStatus,
  allowed: OrderStatus[] | undefined,
  reason: string,
) {
  assert(allowed?.includes(to), 'VERSION_CONFLICT', CHANGED, 409);
  assert(
    !NEEDS_REASON.includes(to) || reason,
    'REASON_REQUIRED',
    'Escribe el motivo; el cliente lo verá.',
    400,
  );
  assert(
    !order.needs_approval || to === 'cancelled',
    'NEEDS_APPROVAL',
    'Falta que el cliente acepte los cambios del pedido.',
    409,
  );
  assert(!order.sale_id, 'VERSION_CONFLICT', 'Este pedido ya se cobró.', 409);
  await db.query(
    'UPDATE delivery_orders SET status=$2,needs_approval=false,updated_at=now() WHERE id=$1',
    [order.id, to],
  );
}

// ───────────── The customer ─────────────
const testing = ['development', 'test'].includes(process.env.NODE_ENV || '');
const limited = (minutes: number, limit: number) =>
  rateLimit({
    windowMs: minutes * 60_000,
    // Phone companies put many customers behind one address, so these only stop abuse.
    limit: testing ? limit * 50 : limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { code: 'RATE_LIMIT', message: 'Demasiados intentos. Espera unos minutos.' },
  });
export const publicDelivery = express.Router();
publicDelivery.use(limited(5, 900));

// Turning the orders off stops new ones; those already on their way can still be followed.
async function store(slug: unknown, selling = true): Promise<Settings> {
  const missing = new AppError('NOT_FOUND', 'Esta tienda no recibe pedidos en línea.', 404);
  if (typeof slug !== 'string' || !(await deliveryReady(pool))) throw missing;
  const row = (
    await pool.query(
      `SELECT ${settingColumns} FROM delivery_settings s JOIN branches b ON b.id=s.branch_id
       WHERE s.slug=$1 AND (s.enabled OR NOT $2) AND b.active`,
      [slug.toLowerCase(), selling],
    )
  ).rows[0];
  if (!row) throw missing;
  return row;
}
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
function bearer(req: express.Request, scheme: 'Order' | 'Courier') {
  const [kind, value] = (req.headers.authorization || '').split(' ');
  const parsed = token.safeParse(value);
  assert(kind === scheme && parsed.success, 'NOT_FOUND', 'No encontramos ese pedido.', 404);
  return parsed.data;
}
const cartSchema = z
  .array(
    z.object({ product_id: z.uuid(), quantity_milli: z.number().int().positive().max(MAX_PIECES) }),
  )
  .min(1)
  .max(MAX_LINES)
  .refine((items) => new Set(items.map((i) => i.product_id)).size === items.length);

publicDelivery.get('/:slug', async (req, res) => {
  const s = await store(req.params.slug, false);
  res.json({
    enabled: s.enabled,
    name: s.branch_name,
    phone: s.phone,
    open: s.enabled && isOpen(s) && !s.paused,
    paused: s.paused,
    opens: s.opens,
    closes: s.closes,
    weekdays: s.weekdays,
    colonies: s.colonies,
    min_order_cents: s.min_order_cents,
    card: s.card,
    online: s.online && clipOn(),
    privacy_notice: s.privacy_notice,
    assistant: s.enabled && assistantOn(),
  });
});
publicDelivery.get('/:slug/products', async (req, res) => {
  const s = await store(req.params.slug),
    q = z.string().trim().min(1).max(100).parse(req.query.q);
  res.json(
    await transaction(s.branch_id, async (db) => {
      const found = findProducts([...(await catalogOf(db, s)).values()], q, 24),
        offer = await offers(db, found);
      return { products: sorted(found.map((p) => offer.get(p.id)!)) };
    }),
  );
});
const rank = { yes: 0, ask: 1, no: 2 };
const sorted = (list: Offer[]) => [...list].sort((x, y) => rank[x.available] - rank[y.available]);
// What the customer wrote or said, with the products that could be each thing.
publicDelivery.post('/:slug/interpret', async (req, res) => {
  const s = await store(req.params.slug),
    { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body);
  const asks = splitAsks(text)
    .map(parseAsk)
    .filter((a) => a !== null)
    .slice(0, 30);
  res.json(
    await transaction(s.branch_id, async (db) => {
      const catalog = [...(await catalogOf(db, s)).values()];
      const found = asks.map((ask) => findProducts(catalog, ask.text, 12));
      const offer = await offers(db, [...new Map(found.flat().map((p) => [p.id, p])).values()]);
      return {
        asks: asks.map((ask, i) => ({
          text: ask.text,
          options: sorted(found[i].map((p) => offer.get(p.id)!))
            .slice(0, 8)
            .map((p) => {
              const wanted = quantityFor(ask, p);
              return {
                ...p,
                quantity_milli: p.available === 'no' ? 0 : Math.min(wanted, p.max_milli),
                // Sold by weight, and the customer did not say how much.
                choose_weight: p.bulk && ask.unit === 'piece',
              };
            }),
        })),
      };
    }),
  );
});
// One thing the customer said, recorded by the phone until they paused.
publicDelivery.post(
  '/:slug/assistant/voice',
  limited(10, 150),
  express.raw({ type: ['audio/webm', 'audio/mp4', 'audio/ogg'], limit: '1mb' }),
  async (req, res) => {
    const s = await store(req.params.slug);
    assert(assistantOn(), 'ASSISTANT_UNAVAILABLE', 'El asistente no está disponible.', 503);
    assert(
      Buffer.isBuffer(req.body) && req.body.length,
      'VALIDATION_ERROR',
      'No llegó la grabación.',
      400,
    );
    spend(s.branch_id, 'voice');
    res.json({ text: await transcribe(req.body, String(req.headers['content-type'])) });
  },
);
// A conversation with the assistant. The phone keeps the conversation and the cart and sends both
// every time; the answer says what to change in the cart. No database connection waits for it.
publicDelivery.post('/:slug/assistant', limited(10, 150), async (req, res) => {
  const s = await store(req.params.slug);
  assert(assistantOn(), 'ASSISTANT_UNAVAILABLE', 'El asistente no está disponible.', 503);
  const p = z
    .object({
      turns: z
        .array(
          z.object({
            role: z.enum(['user', 'assistant']),
            text: z.string().trim().min(1).max(1000),
          }),
        )
        .min(1)
        .max(20)
        .refine((t) => t[0].role === 'user' && t.at(-1)!.role === 'user'),
      cart: z.union([z.tuple([]), cartSchema]),
      seen: z.array(z.uuid()).max(40).default([]),
    })
    .strict()
    .parse(req.body);
  const look = (texts: string[], ids: string[] = []) =>
    transaction(s.branch_id, async (db) => {
      const catalog = await catalogOf(db, s),
        all = [...catalog.values()],
        found = texts.map((text) => findProducts(all, text, 8)),
        known = ids.flatMap((id) => catalog.get(id) ?? []);
      const offer = await offers(db, [
        ...new Map([...found.flat(), ...known].map((x) => [x.id, x])).values(),
      ]);
      const full = (x: Indexed) => ({ ...offer.get(x.id)!, sold: x.sold });
      return {
        groups: texts.map((text, i): Group => ({ text, products: found[i].map(full) })),
        known: new Map(known.map((x) => [x.id, full(x)])),
      };
    });
  const asks = splitAsks(p.turns.at(-1)!.text)
    .map(parseAsk)
    .filter((a) => a !== null)
    .slice(0, 20);
  const { groups, known } = await look(
    asks.map((a) => a.text),
    [...p.cart.map((l) => l.product_id), ...p.seen],
  );
  const before = p.seen.flatMap((id) => known.get(id) ?? []);
  spend(s.branch_id, 'reply');
  res.json(
    await converse({
      turns: p.turns,
      cart: p.cart.flatMap((l) => {
        const product = known.get(l.product_id);
        return product ? [{ product, quantity_milli: l.quantity_milli }] : [];
      }),
      facts: storeFacts(s),
      first: before.length ? [{ text: 'mencionados antes', products: before }, ...groups] : groups,
      search: async (texts) => (await look(texts)).groups,
    }),
  );
});
// Current price and availability of the cart; a product that is no longer offered is left out.
publicDelivery.post('/:slug/quote', async (req, res) => {
  const s = await store(req.params.slug),
    { product_ids } = z
      .object({ product_ids: z.array(z.uuid()).min(1).max(MAX_LINES) })
      .parse(req.body);
  res.json(
    await transaction(s.branch_id, async (db) => {
      const catalog = await catalogOf(db, s);
      const offer = await offers(
        db,
        product_ids.flatMap((id) => catalog.get(id) ?? []),
      );
      return { products: [...offer.values()] };
    }),
  );
});
// Six decimals are about ten centimetres.
const degrees = (limit: number) =>
  z
    .number()
    .min(-limit)
    .max(limit)
    .transform((v) => Number(v.toFixed(6)));
const locationSchema = z
  .object({
    latitude: degrees(90),
    longitude: degrees(180),
    accuracy_m: z.number().min(0).max(1000).transform(Math.round),
  })
  .strict();
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v.replace(/\s+/g, ' '));
const phoneOf = (value: string) => value.replace(/\D/g, '').replace(/^(?:521?)(?=\d{10}$)/, '');
const phoneSchema = z
  .string()
  .max(30)
  .transform(phoneOf)
  .pipe(z.string().regex(/^\d{10}$/));
publicDelivery.post('/:slug/orders', limited(60, 30), async (req, res) => {
  const s = await store(req.params.slug);
  const p = z
    .object({
      token,
      items: cartSchema,
      total_cents: z.number().int().positive(),
      customer_name: line(80).pipe(z.string().min(2)),
      phone: z.string().max(30),
      // The customer comes for it: there is no address, no fee and nothing to pay at a door.
      pickup: z.boolean().default(false),
      colony: line(80).default(''),
      street: line(120).default(''),
      house_number: line(20).default(''),
      reference: line(200).default(''),
      location: locationSchema.nullable().default(null),
      note: line(300).default(''),
      payment: z.enum(['cash', 'card', 'online']),
      pays_with_cents: z.number().int().positive().max(100_000_000).nullable().default(null),
    })
    .strict()
    .refine((o) => o.pickup || (o.colony && o.street.length >= 2 && o.house_number))
    .parse(req.body);
  const phone = phoneSchema.safeParse(p.phone);
  assert(phone.success, 'INVALID_PHONE', 'Escribe tu teléfono a 10 dígitos.', 400);
  const hash = digest(p.token);
  const result = await transaction(s.branch_id, async (db) => {
    // One order at a time per store: consecutive numbers, and nobody is promised the same piece.
    const { next_number: number } = (
      await db.query('SELECT next_number FROM delivery_settings WHERE branch_id=$1 FOR UPDATE', [
        s.branch_id,
      ])
    ).rows[0];
    const sent = (await db.query('SELECT id FROM delivery_orders WHERE token_hash=$1', [hash]))
      .rows[0];
    // The answer to a previous attempt was lost: the order is already here.
    if (sent) return customerView(db, s, sent.id);
    assert(!s.paused, 'STORE_CLOSED', 'La tienda pausó los pedidos por un momento.', 409);
    assert(isOpen(s), 'STORE_CLOSED', `Recibimos pedidos de ${s.opens} a ${s.closes}.`, 409);
    const colony = p.pickup ? null : s.colonies.find((c) => c.name === p.colony);
    assert(
      colony !== undefined,
      'INVALID_COLONY',
      'Lo sentimos, no podemos enviar a esa colonia.',
      400,
    );
    const fee = colony?.fee_cents ?? 0;
    assert(
      p.payment === 'online' ? s.online && clipOn() : p.pickup || p.payment === 'cash' || s.card,
      'INVALID_PAYMENT',
      p.payment === 'online'
        ? 'El pago en línea no está disponible. Elige otra forma de pago.'
        : 'El pago es en efectivo.',
      400,
    );
    assert(
      !(
        await db.query('SELECT 1 FROM delivery_blocked_phones WHERE phone=$1 AND blocked', [
          phone.data,
        ])
      ).rowCount,
      'PHONE_BLOCKED',
      'No podemos recibir tu pedido en línea. Comunícate con la tienda.',
      403,
    );
    const open = (
      await db.query(
        `SELECT count(*)::int AS n FROM delivery_orders o WHERE phone=$1 AND status IN ('new','preparing','ready','on_way','outside')`,
        [phone.data],
      )
    ).rows[0].n;
    assert(
      open < MAX_OPEN_PER_PHONE,
      'TOO_MANY_ORDERS',
      'Ya tienes varios pedidos abiertos. Espera a recibir uno para hacer otro.',
      409,
    );
    const catalog = await catalogOf(db, s),
      offer = await offers(
        db,
        p.items.flatMap((i) => catalog.get(i.product_id) ?? []),
      );
    let total = 0;
    const lines = p.items.map((i) => {
      const o = offer.get(i.product_id),
        product = catalog.get(i.product_id);
      assert(
        o && product && o.available !== 'no' && i.quantity_milli <= o.max_milli,
        'NOT_AVAILABLE',
        o
          ? `Ya no hay suficiente «${o.description}». Revisa tu pedido.`
          : 'Un producto de tu pedido ya no está a la venta. Revisa tu pedido.',
        409,
      );
      assert(
        o.bulk || i.quantity_milli % 1000 === 0,
        'INVALID_QUANTITY',
        'Pide piezas enteras.',
        400,
      );
      const unit = unitCents(o, i.quantity_milli),
        amount = lineCents(i.quantity_milli, unit);
      total += amount;
      return { product, quantity: i.quantity_milli, unit, amount };
    });
    assert(
      p.pickup || total >= s.min_order_cents,
      'MINIMUM',
      `El pedido mínimo es de $${(s.min_order_cents / 100).toFixed(2)}, sin contar el envío.`,
      400,
    );
    total += fee;
    assert(
      total === p.total_cents,
      'PRICE_CHANGED',
      'Cambió un precio mientras hacías tu pedido. Revisa el nuevo total.',
      409,
    );
    assert(
      p.pickup || p.payment !== 'cash' || p.pays_with_cents === null || p.pays_with_cents >= total,
      'INVALID_PAYMENT',
      'La cantidad con la que pagas no cubre el total.',
      400,
    );
    const id = randomUUID(),
      location = p.pickup ? null : p.location;
    await db.query('UPDATE delivery_settings SET next_number=next_number+1 WHERE branch_id=$1', [
      s.branch_id,
    ]);
    await db.query(
      `INSERT INTO delivery_orders(branch_id,id,number,token_hash,courier_token,customer_name,phone,colony,street,house_number,reference,note,payment,pays_with_cents,fee_cents,total_cents,latitude,longitude,location_accuracy_m,pickup)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        s.branch_id,
        id,
        number,
        hash,
        randomBytes(32).toString('base64url'),
        p.customer_name,
        phone.data,
        colony?.name ?? '',
        p.pickup ? '' : p.street,
        p.pickup ? '' : p.house_number,
        p.pickup ? '' : p.reference,
        p.note,
        p.payment,
        p.payment === 'cash' && !p.pickup ? p.pays_with_cents : null,
        fee,
        total,
        location?.latitude ?? null,
        location?.longitude ?? null,
        location?.accuracy_m ?? null,
        p.pickup,
      ],
    );
    await saveLines(db, s.branch_id, id, lines);
    await event(db, s.branch_id, id, 'new', 'customer');
    return customerView(db, s, id);
  });
  res.status(201).json(result);
});
type NewLine = { product: Indexed; quantity: number; unit: number; amount: number };
const saveLines = (
  db: pg.PoolClient,
  branch: string,
  order: string,
  lines: NewLine[],
  from = 0,
  requested = true,
) =>
  db.query(
    `INSERT INTO delivery_order_items(branch_id,order_id,line,product_id,clave,description,bulk,requested_milli,quantity_milli,unit_price_cents,total_cents)
     SELECT $1,$2,* FROM unnest($3::int[],$4::uuid[],$5::text[],$6::text[],$7::boolean[],$8::bigint[],$9::bigint[],$10::bigint[],$11::bigint[])`,
    [
      branch,
      order,
      lines.map((_, i) => from + i + 1),
      lines.map((l) => l.product.id),
      lines.map((l) => l.product.clave),
      lines.map((l) => l.product.description),
      lines.map((l) => l.product.bulk),
      lines.map((l) => (requested ? l.quantity : 0)),
      lines.map((l) => l.quantity),
      lines.map((l) => l.unit),
      lines.map((l) => l.amount),
    ],
  );
async function customerView(db: pg.PoolClient, s: Settings, id: string) {
  const order = (await db.query(`SELECT ${orderColumns} FROM delivery_orders o WHERE id=$1`, [id]))
    .rows[0];
  const { sale_id: _, ...visible } = order,
    items = (await itemsOf(db, [id])).get(id)!;
  return {
    ...visible,
    pay: payable(s, order, items),
    // Clip has not said yet how the last attempt ended.
    paying: !!(
      await db.query("SELECT 1 FROM delivery_payments WHERE order_id=$1 AND status='pending'", [id])
    ).rowCount,
    items: items.map(({ clave: _c, ...item }) => item),
    // Who did it inside the store is not published.
    events: (await eventsOf(db, [id]))
      .get(id)!
      .map(({ kind, note, occurred_at }) => ({ kind, note, occurred_at })),
  };
}
async function customerOrder(db: pg.PoolClient, req: express.Request) {
  const order = (
    await db.query('SELECT * FROM delivery_orders WHERE token_hash=$1 FOR UPDATE', [
      digest(bearer(req, 'Order')),
    ])
  ).rows[0];
  assert(order, 'NOT_FOUND', 'No encontramos ese pedido.', 404);
  return order;
}
publicDelivery.get('/:slug/order', async (req, res) => {
  const s = await store(req.params.slug, false),
    hash = digest(bearer(req, 'Order'));
  const look = () =>
    transaction(s.branch_id, async (db) => {
      const order = (await db.query('SELECT id FROM delivery_orders WHERE token_hash=$1', [hash]))
        .rows[0];
      assert(order, 'NOT_FOUND', 'No encontramos ese pedido.', 404);
      return customerView(db, s, order.id);
    });
  const view = await look();
  // The customer is back from Clip, or its notice got lost. Clip failing does not hide the order.
  const news =
    view.paying &&
    (await checkPayments(s.branch_id, { order: view.id, every: 10 }).catch(() => false));
  res.json(news ? await look() : view);
});

// ───────────── Paying online, with Clip ─────────────
const PAY_MINUTES = 30;
// Weighed products have their exact price only when the order is ready.
function payable(s: Settings, o: any, items: { bulk: boolean; quantity_milli: number }[]) {
  if (
    !s.online ||
    !clipOn() ||
    o.needs_approval ||
    Number(o.paid_cents) > Number(o.refunded_cents) ||
    !['new', 'preparing', 'ready'].includes(o.status)
  )
    return 'no';
  return o.status !== 'ready' && items.some((i) => i.bulk && i.quantity_milli) ? 'later' : 'now';
}
// Asks Clip about the payments that are still open. No database connection waits for Clip.
// Returns whether something changed; throws if Clip could not answer.
export async function checkPayments(
  branch: string,
  which: { order?: string; payment?: string; every: number },
) {
  if (!clipOn()) return false;
  const pending = await transaction(
    branch,
    async (db) =>
      (
        await db.query(
          `UPDATE delivery_payments SET checked_at=clock_timestamp()
           WHERE status='pending' AND ($1::uuid IS NULL OR order_id=$1) AND ($2::uuid IS NULL OR id=$2)
             AND checked_at<=clock_timestamp()-make_interval(secs=>$3)
           RETURNING id,order_id,checkout_id,amount_cents::int AS amount_cents,
             expires_at<now()-interval '1 hour' AS over`,
          [which.order ?? null, which.payment ?? null, which.every],
        )
      ).rows,
  );
  let changed = false,
    failed: unknown;
  for (const p of pending)
    try {
      const said = await checkoutStatus(p.checkout_id, p.amount_cents);
      if (said === 'unknown' || (said === 'open' && !p.over)) continue;
      const paid = said === 'paid';
      changed =
        (await transaction(branch, async (db) => {
          await db.query('SELECT 1 FROM delivery_orders WHERE id=$1 FOR UPDATE', [p.order_id]);
          const done = await db.query(
            `UPDATE delivery_payments SET status=$2,paid_at=CASE WHEN $3 THEN now() END
             WHERE id=$1 AND status='pending'`,
            [p.id, paid ? 'paid' : 'closed', paid],
          );
          if (done.rowCount && paid) {
            await db.query(
              'UPDATE delivery_orders SET paid_cents=paid_cents+$2,updated_at=now() WHERE id=$1',
              [p.order_id, p.amount_cents],
            );
            await event(db, branch, p.order_id, 'paid', 'customer');
          }
          return !!done.rowCount;
        })) || changed;
    } catch (e) {
      failed = e;
    }
  if (failed) throw failed;
  return changed;
}
// Every minute, for the customers who closed the page and the notices that never arrived.
export async function sweepPayments() {
  if (!clipOn() || !(await deliveryReady(pool))) return;
  const branches = (await pool.query('SELECT branch_id FROM delivery_settings')).rows;
  for (const { branch_id } of branches)
    await checkPayments(branch_id, { every: 50 }).catch(() => {});
}
publicDelivery.post('/:slug/order/pay', limited(10, 60), async (req, res) => {
  const s = await store(req.params.slug, false),
    hash = digest(bearer(req, 'Order')),
    { total_cents } = z.object({ total_cents: z.number().int() }).parse(req.body);
  const read = (db: pg.PoolClient, lock = '') =>
    db
      .query(`SELECT * FROM delivery_orders WHERE token_hash=$1 ${lock}`, [hash])
      .then(async ({ rows: [order] }) => {
        assert(order, 'NOT_FOUND', 'No encontramos ese pedido.', 404);
        assert(
          Number(order.total_cents) === total_cents &&
            payable(s, order, (await itemsOf(db, [order.id])).get(order.id)!) === 'now',
          'VERSION_CONFLICT',
          CHANGED,
          409,
        );
        return order;
      });
  const first = await transaction(s.branch_id, (db) => read(db));
  // Paid a moment ago in another window: it must not be paid twice.
  await checkPayments(s.branch_id, { order: first.id, every: 0 });
  const open = await transaction(s.branch_id, async (db) => {
    await read(db);
    return (
      await db.query(
        `SELECT url FROM delivery_payments WHERE order_id=$1 AND status='pending' AND amount_cents=$2
           AND expires_at>now()+interval '5 minutes' ORDER BY created_at DESC LIMIT 1`,
        [first.id, total_cents],
      )
    ).rows[0];
  });
  if (open) return void res.json({ url: open.url });
  const id = randomUUID(),
    expires = new Date(Date.now() + PAY_MINUTES * 60_000),
    root = publicBase(req),
    page = `${root}/pedir/${s.slug}?pago=`;
  const checkout = await createCheckout({
    reference: id,
    description: `Pedido ${first.number} · ${s.branch_name}`,
    amount_cents: total_cents,
    expires,
    success: `${page}listo`,
    back: `${page}pendiente`,
    webhook: `${root}/api/v1/public/${s.slug}/payments/${id}`,
  });
  await transaction(s.branch_id, async (db) => {
    await read(db, 'FOR UPDATE');
    await db.query(
      `INSERT INTO delivery_payments(branch_id,id,order_id,checkout_id,url,amount_cents,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [s.branch_id, id, first.id, checkout.id, checkout.url, total_cents, expires],
    );
  });
  res.json({ url: checkout.url });
});
// Clip's notice. Whatever it says is not believed: it only makes us ask Clip.
publicDelivery.post('/:slug/payments/:id', async (req, res) => {
  const s = await store(req.params.slug, false);
  await checkPayments(s.branch_id, { payment: z.uuid().parse(req.params.id), every: 0 });
  res.json({ ok: true });
});
publicDelivery.post('/:slug/order/cancel', async (req, res) => {
  const s = await store(req.params.slug, false);
  res.json(
    await transaction(s.branch_id, async (db) => {
      const order = await customerOrder(db, req);
      if (order.status === 'cancelled') return customerView(db, s, order.id);
      assert(
        Number(order.paid_cents) === Number(order.refunded_cents),
        'ALREADY_PAID',
        'Tu pedido ya está pagado. Llama a la tienda para cancelarlo.',
        409,
      );
      assert(
        order.status === 'new' || (order.needs_approval && order.status === 'preparing'),
        'VERSION_CONFLICT',
        'La tienda ya está con tu pedido. Llama para cancelarlo.',
        409,
      );
      await db.query(
        "UPDATE delivery_orders SET status='cancelled',needs_approval=false,updated_at=now() WHERE id=$1",
        [order.id],
      );
      await event(db, s.branch_id, order.id, 'cancelled', 'customer', 'Cancelado por el cliente');
      return customerView(db, s, order.id);
    }),
  );
});
// The customer accepts exactly what they were shown.
publicDelivery.post('/:slug/order/approve', async (req, res) => {
  const s = await store(req.params.slug, false),
    { version } = z.object({ version: z.iso.datetime() }).parse(req.body);
  res.json(
    await transaction(s.branch_id, async (db) => {
      const order = await customerOrder(db, req);
      // The answer to a previous tap was lost.
      if (!order.needs_approval && order.status !== 'cancelled')
        return customerView(db, s, order.id);
      assert(order.needs_approval && sameVersion(order, version), 'VERSION_CONFLICT', CHANGED, 409);
      await db.query(
        'UPDATE delivery_orders SET needs_approval=false,updated_at=now() WHERE id=$1',
        [order.id],
      );
      await event(db, s.branch_id, order.id, 'approved', 'customer');
      return customerView(db, s, order.id);
    }),
  );
});

// ───────────── Whoever delivers it, from the QR code ─────────────
async function courierView(db: pg.PoolClient, s: Settings, id: string) {
  const o = (await db.query(`SELECT ${orderColumns} FROM delivery_orders o WHERE id=$1`, [id]))
    .rows[0];
  const base = {
    number: o.number,
    status: o.status,
    store: s.branch_name,
    store_phone: s.phone,
    payment: o.payment,
    paid: o.paid,
    total_cents: o.total_cents,
    pays_with_cents: o.pays_with_cents,
  };
  // Once it is delivered or closed, the QR no longer shows whose house it was.
  if (!courierMoves[o.status as OrderStatus]) return base;
  return {
    ...base,
    customer_name: o.customer_name,
    phone: o.phone,
    colony: o.colony,
    street: o.street,
    house_number: o.house_number,
    reference: o.reference,
    location: o.location,
    note: o.note,
    items: (await itemsOf(db, [id]))
      .get(id)!
      .filter((i) => i.quantity_milli > 0)
      .map(({ description, bulk, quantity_milli }) => ({ description, bulk, quantity_milli })),
  };
}
async function courierOrder(db: pg.PoolClient, req: express.Request, lock = '') {
  const order = (
    await db.query(`SELECT * FROM delivery_orders WHERE courier_token=$1 AND NOT pickup ${lock}`, [
      bearer(req, 'Courier'),
    ])
  ).rows[0];
  assert(order, 'NOT_FOUND', 'No encontramos ese pedido.', 404);
  return order;
}
publicDelivery.get('/:slug/delivery', async (req, res) => {
  const s = await store(req.params.slug, false);
  res.json(
    await transaction(s.branch_id, async (db) =>
      courierView(db, s, (await courierOrder(db, req)).id),
    ),
  );
});
publicDelivery.post('/:slug/delivery/status', async (req, res) => {
  const s = await store(req.params.slug, false),
    p = z
      .object({
        status: z.enum(['on_way', 'outside', 'delivered', 'failed']),
        reason: line(200).default(''),
      })
      .parse(req.body);
  res.json(
    await transaction(s.branch_id, async (db) => {
      const order = await courierOrder(db, req, 'FOR UPDATE');
      if (order.status !== p.status) {
        await move(db, order, p.status, courierMoves[order.status as OrderStatus], p.reason);
        await event(db, s.branch_id, order.id, p.status, 'courier', p.reason);
      }
      return courierView(db, s, order.id);
    }),
  );
});

// ───────────── Nobody came for it ─────────────
// An order to pick up waits until its day ends in the store, at 5 a.m. like the working day. The
// ones that nobody has paid are then cancelled, and what they were holding is offered again.
export async function expirePickups(at = new Date()) {
  if (!(await deliveryReady(pool))) return 0;
  const branches = (
    await pool.query(
      'SELECT b.id,b.timezone FROM branches b JOIN delivery_settings s ON s.branch_id=b.id',
    )
  ).rows;
  let expired = 0;
  // One paid at the last minute is not cancelled, nor one that Clip has not answered about.
  await sweepPayments();
  for (const branch of branches)
    await transaction(branch.id, async (db) => {
      const orders = (
        await db.query(
          `UPDATE delivery_orders SET status='cancelled',needs_approval=false,updated_at=now()
           WHERE pickup AND sale_id IS NULL AND paid_cents=refunded_cents
             AND status IN ('new','preparing','ready')
             AND NOT EXISTS(SELECT 1 FROM delivery_payments p WHERE p.order_id=delivery_orders.id AND p.status='pending')
             AND $1::timestamptz>=((created_at AT TIME ZONE $2)::date+1+time '05:00') AT TIME ZONE $2
           RETURNING id`,
          [at, branch.timezone],
        )
      ).rows;
      for (const { id } of orders)
        await event(
          db,
          branch.id,
          id,
          'cancelled',
          'system',
          'Se canceló solo: terminó el día y nadie pasó a recogerlo.',
        );
      expired += orders.length;
    });
  return expired;
}

// ───────────── The store ─────────────
export const delivery = express.Router();
const branchBody = z.object({ branch_id: z.string().optional() });
async function settingsOf(db: Pick<pg.PoolClient, 'query'>, branch: string) {
  return (
    await db.query(
      `SELECT ${settingColumns} FROM delivery_settings s JOIN branches b ON b.id=s.branch_id WHERE s.branch_id=$1`,
      [branch],
    )
  ).rows[0] as Settings | undefined;
}
// Open orders, those whose money has not reached a register, and the ones closed in the last day.
delivery.get('/orders', async (req, res) => {
  const user = await identity(req.headers.authorization),
    branch = await context(user, req.query.branch_id as string, true);
  res.json(
    await transaction(branch.id, async (db) => {
      const s = (await deliveryReady(db)) ? await settingsOf(db, branch.id) : undefined;
      if (!s) return { enabled: false, paused: false, orders: [] };
      const orders = (
        await db.query(
          `SELECT ${orderColumns},o.courier_token,
             (SELECT count(*)::int FROM delivery_orders p WHERE p.phone=o.phone AND p.status='delivered' AND p.id<>o.id) AS previous_orders,
             EXISTS(SELECT 1 FROM delivery_blocked_phones k WHERE k.phone=o.phone AND k.blocked) AS blocked
           FROM delivery_orders o WHERE ${HOLDS_STOCK} OR o.updated_at>now()-interval '24 hours' OR (${REFUND})>0
           ORDER BY o.number LIMIT 300`,
        )
      ).rows;
      const ids = orders.map((o) => o.id),
        items = await itemsOf(db, ids),
        events = await eventsOf(db, ids);
      return {
        enabled: s.enabled,
        paused: s.paused,
        slug: s.slug,
        card: s.card,
        orders: orders.map(({ courier_token, ...o }) => ({
          ...o,
          // Only while there is something to deliver.
          courier_token: !o.pickup && courierMoves[o.status as OrderStatus] ? courier_token : null,
          items: items.get(o.id),
          events: events.get(o.id),
        })),
      };
    }),
  );
});
async function storeOrder(db: pg.PoolClient, id: string) {
  const order = (await db.query('SELECT * FROM delivery_orders WHERE id=$1 FOR UPDATE', [id]))
    .rows[0];
  assert(order, 'NOT_FOUND', 'El pedido no existe en esta sucursal.', 404);
  return order;
}
const statuses = Object.keys(storeMoves) as [OrderStatus, ...OrderStatus[]];
delivery.post('/orders/:id/status', async (req, res) => {
  const user = await identity(req.headers.authorization),
    p = branchBody
      .extend({
        // What the person was looking at, so two cashiers do not step on each other.
        from: z.enum(statuses),
        status: z.enum(statuses),
        reason: line(200).default(''),
      })
      .parse(req.body);
  const branch = await context(user, p.branch_id),
    id = z.uuid().parse(req.params.id);
  await transaction(branch.id, async (db) => {
    const order = await storeOrder(db, id);
    if (order.status === p.status) return;
    assert(order.status === p.from, 'VERSION_CONFLICT', CHANGED, 409);
    await move(db, order, p.status, (order.pickup ? pickupMoves : storeMoves)[p.from], p.reason);
    await event(db, branch.id, id, p.status, 'store', p.reason, user.id);
    if (NEEDS_REASON.includes(p.status))
      await writeAudit(db, branch.id, user.id, 'order.status', {
        number: order.number,
        status: p.status,
        reason: p.reason,
      });
  });
  res.json({ ok: true });
});
// What was really found and weighed. Anything the customer did not ask for, or a noticeably higher
// total, waits until they accept it (on their phone, or by telephone with the cashier).
delivery.post('/orders/:id/items', async (req, res) => {
  const user = await identity(req.headers.authorization),
    p = branchBody
      .extend({
        // updated_at of the order that was being edited.
        version: z.iso.datetime(),
        confirmed_by_phone: z.boolean().default(false),
        items: z
          .array(
            z.object({
              product_id: z.uuid(),
              quantity_milli: z.number().int().min(0).max(9_999_000),
            }),
          )
          .min(1)
          .max(MAX_LINES * 2)
          .refine((items) => new Set(items.map((i) => i.product_id)).size === items.length),
      })
      .parse(req.body);
  const branch = await context(user, p.branch_id),
    id = z.uuid().parse(req.params.id);
  const result = await transaction(branch.id, async (db) => {
    const order = await storeOrder(db, id);
    assert(
      ['new', 'preparing'].includes(order.status) && sameVersion(order, p.version),
      'VERSION_CONFLICT',
      CHANGED,
      409,
    );
    const old = new Map<string, any>(
      (await itemsOf(db, [id])).get(id)!.map((i) => [i.product_id, i]),
    );
    const current = new Map(
      (
        await db.query(
          'SELECT id,clave,description,bulk,price_cents::int AS price,wholesale,active FROM products WHERE id=ANY($1::uuid[])',
          [p.items.map((i) => i.product_id)],
        )
      ).rows.map((r) => [r.id, r]),
    );
    const added: NewLine[] = [];
    let total = Number(order.fee_cents),
      pieces = 0,
      asks = false;
    const wanted = new Map(p.items.map((i) => [i.product_id, i.quantity_milli]));
    for (const i of old.values())
      if (!wanted.has(i.product_id)) wanted.set(i.product_id, i.quantity_milli);
    for (const [productId, quantity] of wanted) {
      const was = old.get(productId),
        product = current.get(productId) ?? was;
      assert(product, 'NOT_FOUND', 'Un producto no existe en esta sucursal.', 404);
      assert(
        product.bulk || quantity % 1000 === 0,
        'INVALID_QUANTITY',
        `«${product.description}» se vende en piezas enteras.`,
        400,
      );
      if (quantity) pieces++;
      if (was) {
        // The price they saw stays, unless a different quantity reaches or leaves wholesale.
        const unit =
          was.quantity_milli === quantity || !quantity || !current.has(productId)
            ? was.unit_price_cents
            : unitCents(product, quantity) || was.unit_price_cents;
        const amount = lineCents(quantity, unit);
        total += amount;
        if (was.quantity_milli === quantity) continue;
        // Weighing never gives the exact kilos; pieces, or taking a product off, are a change.
        if (!was.bulk || !quantity) asks = true;
        await db.query(
          'UPDATE delivery_order_items SET quantity_milli=$3,unit_price_cents=$4,total_cents=$5 WHERE order_id=$1 AND product_id=$2',
          [id, productId, quantity, unit, amount],
        );
      } else if (quantity) {
        assert(
          product.active && product.price > 0,
          'NOT_FOUND',
          `«${product.description}» no está a la venta.`,
          400,
        );
        const unit = unitCents(product, quantity),
          amount = lineCents(quantity, unit);
        total += amount;
        asks = true;
        added.push({ product, quantity, unit, amount });
      }
    }
    assert(
      pieces,
      'EMPTY_ORDER',
      'El pedido no puede quedar vacío. Si no hay nada, recházalo o cancélalo.',
      400,
    );
    if (added.length) await saveLines(db, branch.id, id, added, old.size, false);
    const held = Number(order.paid_cents) - Number(order.refunded_cents);
    assert(
      !held || total <= held || total <= Number(order.total_cents),
      'ALREADY_PAID',
      `El cliente ya pagó $${(held / 100).toFixed(2)} en línea y el pedido no puede costar más. Cobra lo demás aparte, como otra venta.`,
      409,
    );
    if (total > Number(order.total_cents) * 1.1) asks = true;
    const waits = (asks || order.needs_approval) && !p.confirmed_by_phone;
    await db.query(
      `UPDATE delivery_orders SET total_cents=$2,needs_approval=$3,status='preparing',updated_at=now() WHERE id=$1`,
      [id, total, waits],
    );
    if (order.status === 'new') await event(db, branch.id, id, 'preparing', 'store', '', user.id);
    await event(
      db,
      branch.id,
      id,
      waits ? 'changed' : asks ? 'approved_by_phone' : 'weighed',
      'store',
      '',
      user.id,
    );
    await writeAudit(db, branch.id, user.id, 'order.items', {
      number: order.number,
      before_cents: Number(order.total_cents),
      after_cents: total,
    });
    return { total_cents: total, needs_approval: waits };
  });
  res.json(result);
});
// The money reached a register: the order becomes a sale of that cashier's shift, which is also
// what takes the products out of the inventory. One picked up is handed over in the same step.
delivery.post('/orders/:id/settle', async (req, res) => {
  const user = await identity(req.headers.authorization),
    p = branchBody
      .extend({ payment: z.enum(['cash', 'card', 'online']), total_cents: z.number().int() })
      .parse(req.body);
  const branch = await context(user, p.branch_id),
    id = z.uuid().parse(req.params.id),
    session = digest(req.headers.authorization!.slice(7));
  // So nobody is charged at the register for what they have just paid on their phone. Without an
  // answer from Clip the register goes on; a payment that shows up later is marked to be returned.
  await checkPayments(branch.id, { order: id, every: 0 }).catch(() => {});
  await transaction(branch.id, async (db) => {
    const order = await storeOrder(db, id);
    if (order.sale_id) return;
    assert(
      covered(order) === (p.payment === 'online'),
      'VERSION_CONFLICT',
      covered(order)
        ? 'El cliente ya pagó este pedido en línea. No le cobres.'
        : 'Este pedido no está pagado en línea. Cóbralo en la caja.',
      409,
    );
    assert(
      order.status === (order.pickup ? 'ready' : 'delivered') &&
        Number(order.total_cents) === p.total_cents,
      'VERSION_CONFLICT',
      CHANGED,
      409,
    );
    const register = (
      await db.query(
        'SELECT register_number FROM register_leases WHERE session_hash=$1 AND branch_id=$2',
        [session, branch.id],
      )
    ).rows[0]?.register_number;
    assert(register, 'REGISTER_REQUIRED', 'Selecciona tu caja para recibir el dinero.', 409);
    const sale = randomUUID(),
      items = (await itemsOf(db, [id])).get(id)!.filter((i) => i.quantity_milli > 0);
    await recordSale(
      db,
      branch,
      {
        actor_user_id: user.id,
        occurred_at: new Date().toISOString(),
        payload: {
          id: sale,
          payment: p.payment,
          register_number: String(register),
          items: JSON.stringify(
            items.map((i) => [i.product_id, i.quantity_milli, i.unit_price_cents]),
          ),
          total_cents: String(order.total_cents),
          received_cents: String(order.total_cents),
        },
      },
      BigInt(order.fee_cents),
      p.payment === 'online',
    );
    await db.query(
      "UPDATE delivery_orders SET status='delivered',sale_id=$2,payment=$3,updated_at=now() WHERE id=$1",
      [id, sale, p.payment],
    );
    if (order.pickup) await event(db, branch.id, id, 'delivered', 'store', '', user.id);
    await event(db, branch.id, id, 'settled', 'store', '', user.id);
    await writeAudit(db, branch.id, user.id, 'order.settle', {
      number: order.number,
      total_cents: Number(order.total_cents),
      payment: p.payment,
      register_number: register,
    });
  });
  res.json({ ok: true });
});
// Money is returned by hand in Clip; this only records that it was done.
delivery.post('/orders/:id/refunded', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const p = branchBody.extend({ refund_cents: z.number().int().positive() }).parse(req.body),
    branch = await context(user, p.branch_id),
    id = z.uuid().parse(req.params.id);
  await transaction(branch.id, async (db) => {
    const order = await storeOrder(db, id);
    const due = (
      await db.query(`SELECT (${REFUND})::int AS due FROM delivery_orders o WHERE id=$1`, [id])
    ).rows[0].due;
    assert(due === p.refund_cents, 'VERSION_CONFLICT', CHANGED, 409);
    await db.query(
      'UPDATE delivery_orders SET refunded_cents=refunded_cents+$2,updated_at=now() WHERE id=$1',
      [id, due],
    );
    await event(db, branch.id, id, 'refunded', 'store', '', user.id);
    await writeAudit(db, branch.id, user.id, 'order.refund', {
      number: order.number,
      refund_cents: due,
    });
  });
  res.json({ ok: true });
});
delivery.post('/orders/pause', async (req, res) => {
  const user = await identity(req.headers.authorization),
    p = branchBody.extend({ paused: z.boolean() }).parse(req.body);
  const branch = await context(user, p.branch_id);
  await transaction(branch.id, async (db) => {
    const done = await db.query(
      'UPDATE delivery_settings SET paused=$2 WHERE branch_id=$1 AND paused<>$2',
      [branch.id, p.paused],
    );
    if (done.rowCount)
      await writeAudit(db, branch.id, user.id, 'order.pause', { paused: p.paused });
  });
  res.json({ ok: true });
});
delivery.post('/orders/block', async (req, res) => {
  const user = await identity(req.headers.authorization),
    p = branchBody.extend({ phone: phoneSchema, blocked: z.boolean() }).parse(req.body);
  const branch = await context(user, p.branch_id);
  await transaction(branch.id, async (db) => {
    await db.query(
      `INSERT INTO delivery_blocked_phones(branch_id,phone,blocked,user_id) VALUES($1,$2,$3,$4)
       ON CONFLICT(branch_id,phone) DO UPDATE SET blocked=EXCLUDED.blocked,user_id=EXCLUDED.user_id,updated_at=now()`,
      [branch.id, p.phone, p.blocked, user.id],
    );
    await writeAudit(db, branch.id, user.id, 'order.block', {
      phone: p.phone,
      blocked: p.blocked,
    });
  });
  res.json({ ok: true });
});

const DEFAULT_PRIVACY =
  'Usamos tu nombre, teléfono, dirección y, si la compartes, tu ubicación solo para preparar, entregar y cobrar tu pedido, y para comunicarnos contigo sobre él. No los compartimos con nadie más. Si usas el asistente de voz, lo que dices sobre tu compra se procesa con un servicio de inteligencia artificial, sin tu nombre, teléfono ni dirección. Si pagas en línea, escribes tu tarjeta en la página de Clip: la tienda no la ve ni la guarda. Para consultar, corregir o eliminar tus datos, comunícate con la tienda.';
delivery.get('/orders/settings', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const branch = await context(user, req.query.branch_id as string, true);
  res.json(
    await transaction(branch.id, async (db) => {
      assert(await deliveryReady(db), 'SCHEMA_NOT_READY', 'Los pedidos aún no están disponibles.');
      const saved = await settingsOf(db, branch.id);
      return {
        saved: !!saved,
        clip: clipOn(),
        settings: saved ?? {
          enabled: false,
          paused: false,
          slug: fold(branch.name)
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 40),
          phone: '',
          colonies: [],
          min_order_cents: 0,
          opens: '09:00',
          closes: '21:00',
          weekdays: [0, 1, 2, 3, 4, 5, 6],
          card: false,
          online: false,
          excluded_words: DEFAULT_EXCLUDED,
          privacy_notice: DEFAULT_PRIVACY,
        },
        blocked: (
          await db.query(
            'SELECT phone FROM delivery_blocked_phones WHERE blocked ORDER BY updated_at DESC LIMIT 200',
          )
        ).rows.map((r) => r.phone),
        // Products that were never counted are offered as «por confirmar».
        uncounted: (
          await db.query(
            'SELECT count(*)::int AS n FROM products p WHERE active AND price_cents>0 AND NOT EXISTS(SELECT 1 FROM inventory_counts c WHERE c.product_id=p.id)',
          )
        ).rows[0].n,
      };
    }),
  );
});
// Which products some restricted words leave out, to check them before saving.
delivery.post('/orders/settings/restricted', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const p = branchBody.extend({ words: z.string().max(3000) }).parse(req.body),
    branch = await context(user, p.branch_id);
  res.json(
    await transaction(branch.id, async (db) => {
      const out = excluder(p.words);
      const hidden = indexProducts(
        (
          await db.query(
            `SELECT id,clave,description,category,department,price_cents::int AS price,bulk,wholesale,0 AS sold
             FROM products WHERE active AND price_cents>0 ORDER BY description`,
          )
        ).rows,
      ).filter(out);
      return { count: hidden.length, products: hidden.slice(0, 300).map((h) => h.description) };
    }),
  );
});
delivery.post('/orders/settings', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
  const p = branchBody
    .extend({
      enabled: z.boolean(),
      slug: z.string().trim().toLowerCase(),
      phone: z.string().max(30),
      colonies: z
        .array(
          z.object({
            name: line(80).pipe(z.string().min(1)),
            fee_cents: z.number().int().min(0).max(100_000),
          }),
        )
        .max(100),
      min_order_cents: z.number().int().min(0).max(1_000_000),
      opens: time,
      closes: time,
      weekdays: z.array(z.number().int().min(0).max(6)).max(7),
      card: z.boolean(),
      online: z.boolean().default(false),
      excluded_words: z.string().max(3000),
      privacy_notice: z.string().trim().max(5000),
    })
    .strict()
    .parse(req.body);
  const branch = await context(user, p.branch_id),
    phone = phoneOf(p.phone);
  assert(
    /^[a-z0-9-]{3,40}$/.test(p.slug),
    'INVALID_SLUG',
    'La dirección lleva de 3 a 40 letras sin acentos, números o guiones.',
    400,
  );
  assert(
    p.opens < p.closes,
    'INVALID_HOURS',
    'La hora de cierre va después de la de apertura.',
    400,
  );
  assert(
    new Set(p.colonies.map((c) => fold(c.name))).size === p.colonies.length,
    'INVALID_COLONY',
    'Hay una colonia repetida.',
    400,
  );
  assert(!phone || /^\d{10}$/.test(phone), 'INVALID_PHONE', 'El teléfono lleva 10 dígitos.', 400);
  assert(
    !p.enabled || (phone && p.colonies.length && p.weekdays.length && p.privacy_notice),
    'INCOMPLETE',
    'Para activar los pedidos falta el teléfono de la tienda, al menos una colonia, un día y el aviso de privacidad.',
    400,
  );
  assert(
    !p.online || clipOn(),
    'INCOMPLETE',
    'Para cobrar en línea falta conectar la cuenta de Clip en el servidor.',
    400,
  );
  await transaction(branch.id, async (db) => {
    assert(await deliveryReady(db), 'SCHEMA_NOT_READY', 'Los pedidos aún no están disponibles.');
    const taken = (
      await db.query('SELECT 1 FROM delivery_settings WHERE slug=$1 AND branch_id<>$2', [
        p.slug,
        branch.id,
      ])
    ).rowCount;
    assert(!taken, 'SLUG_TAKEN', 'Otra sucursal ya usa esa dirección.', 409);
    await db.query(
      `INSERT INTO delivery_settings(branch_id,enabled,slug,phone,colonies,min_order_cents,opens,closes,weekdays,card,excluded_words,privacy_notice,updated_by,online)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT(branch_id) DO UPDATE SET enabled=EXCLUDED.enabled,slug=EXCLUDED.slug,phone=EXCLUDED.phone,
         colonies=EXCLUDED.colonies,min_order_cents=EXCLUDED.min_order_cents,opens=EXCLUDED.opens,closes=EXCLUDED.closes,
         weekdays=EXCLUDED.weekdays,card=EXCLUDED.card,online=EXCLUDED.online,excluded_words=EXCLUDED.excluded_words,
         privacy_notice=EXCLUDED.privacy_notice,updated_by=EXCLUDED.updated_by,updated_at=now()`,
      [
        branch.id,
        p.enabled,
        p.slug,
        phone,
        JSON.stringify(p.colonies),
        p.min_order_cents,
        p.opens,
        p.closes,
        p.weekdays,
        p.card,
        p.excluded_words,
        p.privacy_notice,
        user.id,
        p.online,
      ],
    );
    await writeAudit(db, branch.id, user.id, 'order.settings', {
      enabled: p.enabled,
      slug: p.slug,
      colonies: p.colonies.length,
      min_order_cents: p.min_order_cents,
      opens: p.opens,
      closes: p.closes,
    });
  });
  res.json({ ok: true });
});
