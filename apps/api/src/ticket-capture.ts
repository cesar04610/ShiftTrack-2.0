import express from 'express';
import sharp from 'sharp';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { assert } from '../../../packages/domain/index.js';
import { identity } from './security.js';
import { context, transaction } from './db.js';
import { priceChangedAlert } from './alerts.js';
import { writeAudit } from './audit-detail.js';
import { mediaDir as localDir } from './storage.js';

// Optional extras of a supplier ticket at the supplier register: a photo of the paper ticket and
// its capture product by product. The capture adds the pieces to the inventory and compares the
// purchase-price total with what was paid. Both need Internet and a ticket already synced.
export const MAX_CAPTURE_LINES = 200;
// Purchase prices have three decimals; a ticket within 50 cents of the payment counts as matching.
export const CAPTURE_TOLERANCE_CENTS = 50n;

const ticketId = (value: unknown) => z.uuid().parse(value);
async function ticketOf(db: any, id: string) {
  const ticket = (
    await db.query(
      'SELECT t.*,s.company FROM tickets t JOIN suppliers s ON s.branch_id=t.branch_id AND s.id=t.supplier_id WHERE t.id=$1',
      [id],
    )
  ).rows[0];
  assert(
    ticket,
    'TICKET_PENDING',
    'El ticket todavía no llega al servidor. Espera a que se sincronice y vuelve a intentarlo.',
    404,
  );
  return ticket;
}
// Line totals in thousandths of a peso; the ticket total is rounded to cents once at the end.
export const lineMills = (quantity: bigint, cost: bigint) => (quantity * cost + 500n) / 1000n;
export const centsOfMills = (mills: bigint) => (mills + 5n) / 10n;
// Rates used when a ticket comes with taxes, the same as for shelf prices: IVA 16%, IEPS 8%
// (SICAR's catalog only says whether a product carries IEPS, not its rate). IVA goes on top of IEPS.
export const VAT_PERCENT = 16n,
  IEPS_PERCENT = 8n;
// Amount of a line in thousandths of a peso: pieces × purchase price (divided among the pieces of
// the box when the price is per box), plus the taxes the ticket brings.
export function lineTotal(l: {
  quantity_milli: bigint;
  cost_mills: bigint;
  pack_pieces: bigint;
  cost_per_pack: boolean;
  vat: boolean;
  ieps: boolean;
}) {
  const divisor = 1000n * (l.cost_per_pack ? l.pack_pieces : 1n),
    base = (l.quantity_milli * l.cost_mills + divisor / 2n) / divisor,
    factor = (l.vat ? 100n + VAT_PERCENT : 100n) * (l.ieps ? 100n + IEPS_PERCENT : 100n);
  return (base * factor + 5000n) / 10000n;
}

export const ticketCapture = express.Router();

// Capture state and photo of some tickets, for the ticket list of the supplier register.
ticketCapture.get('/supplier-tickets/extras', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const q = z
    .object({
      branch_id: z.string().optional(),
      ids: z
        .string()
        .transform((v) => v.split(',').filter(Boolean))
        .pipe(z.array(z.uuid()).max(200)),
    })
    .parse(req.query);
  const branch = await context(user, q.branch_id, true);
  res.json(
    await transaction(branch.id, async (db) => ({
      captures: (
        await db.query(
          `SELECT c.ticket_id,c.matched,c.ticket_cents::text,c.captured_cents::text,c.occurred_at,u.name AS user_name
           FROM ticket_captures c JOIN users u ON u.id=c.user_id WHERE c.ticket_id=ANY($1::uuid[])`,
          [q.ids],
        )
      ).rows,
      photos: (
        await db.query(
          'SELECT ticket_id,id AS media_id FROM media_objects WHERE ticket_id=ANY($1::uuid[]) AND deleted_at IS NULL',
          [q.ids],
        )
      ).rows,
    })),
  );
});

ticketCapture.get('/supplier-tickets/:id/capture', async (req, res) => {
  const user = await identity(req.headers.authorization),
    branch = await context(user, req.query.branch_id as string, true),
    id = ticketId(req.params.id);
  res.json(
    await transaction(branch.id, async (db) => {
      const capture = (
        await db.query(
          `SELECT c.ticket_id,c.matched,c.ticket_cents::text,c.captured_cents::text,c.occurred_at,c.with_vat,c.with_ieps,u.name AS user_name
           FROM ticket_captures c JOIN users u ON u.id=c.user_id WHERE c.ticket_id=$1`,
          [id],
        )
      ).rows[0];
      assert(capture, 'NOT_FOUND', 'Este ticket no se ha capturado.', 404);
      const items = (
        await db.query(
          `SELECT line,product_id,clave,description,quantity_milli::text,cost_mills::text,price_cents::text,
                  vat,ieps,pack_pieces,cost_per_pack,in_boxes,total_mills::text
           FROM ticket_capture_items WHERE ticket_id=$1 ORDER BY line`,
          [id],
        )
      ).rows;
      return { ...capture, items };
    }),
  );
});

// A line of the capture: a product of the catalog, or one that is not there yet and is created
// with this capture (its barcode, description and whether it is sold by weight). The cashier may
// change the purchase and sale prices, the taxes of the product and its supplier box; the catalog
// keeps the new ones. Quantities are pieces (or kilos): a line counted in boxes sends the pieces.
const itemSchema = z
  .object({
    product_id: z.uuid().optional(),
    clave: z.string().trim().min(1).max(60).optional(),
    description: z.string().trim().min(1).max(200).optional(),
    bulk: z.boolean().optional(),
    quantity_milli: z.number().int().positive().max(9_999_999_000),
    cost_mills: z.number().int().min(0).max(1_000_000_000),
    price_cents: z.number().int().min(0).max(100_000_000),
    vat: z.boolean().default(false),
    ieps: z.boolean().default(false),
    pack_pieces: z.number().int().min(1).max(10_000).default(1),
    cost_per_pack: z.boolean().default(false),
    in_boxes: z.boolean().default(false),
  })
  .strict()
  .refine((i) => (i.product_id ? !i.clave && !i.description : !!i.clave && !!i.description), {
    message: 'Cada producto lleva su identificador, o código y descripción si es nuevo.',
  });
type Item = z.infer<typeof itemSchema>;
// What the catalog keeps of a product, besides its code and description.
const catalogFields = [
  'cost_mills',
  'price_cents',
  'vat',
  'ieps',
  'pack_pieces',
  'cost_per_pack',
] as const;
const fieldsOf = (i: Item) => ({
  cost_mills: String(i.cost_mills),
  price_cents: String(i.price_cents),
  vat: i.vat,
  ieps: i.ieps,
  pack_pieces: i.pack_pieces,
  cost_per_pack: i.cost_per_pack,
});
ticketCapture.post('/supplier-tickets/:id/capture', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const input = z
    .object({
      branch_id: z.string().optional(),
      // The ticket's prices come with IVA, or with IEPS: the products that carry them add them.
      with_vat: z.boolean().default(false),
      with_ieps: z.boolean().default(false),
      items: z.array(itemSchema).min(1).max(MAX_CAPTURE_LINES),
    })
    .strict()
    .parse(req.body);
  const branch = await context(user, input.branch_id),
    id = ticketId(req.params.id);
  const keyOf = (i: Item) => i.product_id ?? `new:${i.clave!.toLowerCase()}`;
  assert(
    new Set(input.items.map(keyOf)).size === input.items.length,
    'INVALID_CAPTURE',
    'Un producto aparece dos veces en la captura.',
    400,
  );
  res.json(
    await transaction(branch.id, async (db) => {
      const ticket = await ticketOf(db, id);
      assert(!ticket.voided, 'TICKET_VOIDED', 'Este ticket fue anulado.', 409);
      // One capture per ticket: two people capturing the same ticket are saved one after the other.
      await db.query('SELECT id FROM tickets WHERE id=$1 FOR UPDATE', [id]);
      const existing = (
        await db.query(
          `SELECT c.user_id,c.with_vat,c.with_ieps,
                  array_agg(concat_ws(':',lower(i.clave),i.quantity_milli,i.cost_mills,i.price_cents,i.vat::text,i.ieps::text,i.pack_pieces,i.cost_per_pack::text,i.in_boxes::text) ORDER BY i.line) AS lines,
                  c.matched,c.ticket_cents::text,c.captured_cents::text
           FROM ticket_captures c JOIN ticket_capture_items i ON i.branch_id=c.branch_id AND i.ticket_id=c.ticket_id
           WHERE c.ticket_id=$1 GROUP BY c.ticket_id,c.user_id,c.with_vat,c.with_ieps,c.matched,c.ticket_cents,c.captured_cents`,
          [id],
        )
      ).rows[0];
      // Products are locked so a price is not changed twice at once. A new code may already be the
      // alternate code of a product, which is found by either.
      const found = (
        await db.query(
          `SELECT id,clave,clave_alterna,description,bulk,active,price_cents::text,cost_mills::text,
                  vat,ieps,pack_pieces,cost_per_pack FROM products
           WHERE id=ANY($1::uuid[]) OR lower(clave)=ANY($2::text[]) OR lower(clave_alterna)=ANY($2::text[])
           ORDER BY active FOR UPDATE`,
          [
            input.items.map((i) => i.product_id).filter(Boolean),
            input.items.filter((i) => i.clave).map((i) => i.clave!.toLowerCase()),
          ],
        )
      ).rows;
      const byId = new Map<string, any>(found.map((r) => [r.id, r]));
      const sameCode = (r: any, code: string) =>
        r.clave.toLowerCase() === code || r.clave_alterna.toLowerCase() === code;
      if (existing) {
        // A retry of the same capture gets its result; anything else is a second capture.
        const sent = input.items.map((i) =>
          [
            (i.clave ?? byId.get(i.product_id!)?.clave ?? '').toLowerCase(),
            i.quantity_milli,
            i.cost_mills,
            i.price_cents,
            i.vat,
            i.ieps,
            i.pack_pieces,
            i.cost_per_pack,
            i.in_boxes,
          ].join(':'),
        );
        assert(
          existing.user_id === user.id &&
            existing.with_vat === input.with_vat &&
            existing.with_ieps === input.with_ieps &&
            existing.lines.join(',') === sent.join(','),
          'ALREADY_CAPTURED',
          'Este ticket ya fue capturado.',
          409,
        );
        return {
          ticket_id: id,
          matched: existing.matched,
          ticket_cents: existing.ticket_cents,
          captured_cents: existing.captured_cents,
          created: 0,
          changed: 0,
        };
      }
      const created: Record<string, unknown>[] = [],
        changed: Record<string, unknown>[] = [],
        repriced: Parameters<typeof priceChangedAlert>[3] = [];
      let total = 0n;
      const lines = [];
      for (const [index, item] of input.items.entries()) {
        let product = item.product_id ? byId.get(item.product_id) : undefined;
        if (item.product_id)
          assert(
            product?.active,
            'NOT_FOUND',
            'Un producto del ticket no está en el catálogo.',
            404,
          );
        const bulk = item.product_id ? product.bulk : !!item.bulk,
          name = item.description ?? product.description;
        assert(
          !bulk || (item.pack_pieces === 1 && !item.in_boxes),
          'INVALID_CAPTURE',
          `«${name}» se vende a granel: no lleva caja.`,
          400,
        );
        assert(
          !item.in_boxes || item.quantity_milli % (item.pack_pieces * 1000) === 0,
          'INVALID_QUANTITY',
          `«${name}» se capturó en cajas: las piezas deben ser cajas completas de ${item.pack_pieces}.`,
          400,
        );
        assert(
          !item.cost_per_pack || item.pack_pieces > 1,
          'INVALID_CAPTURE',
          `Escribe cuántas piezas trae la caja de «${name}».`,
          400,
        );
        if (!item.product_id) {
          // The catalog on the device may be old: a code that is already sold must be scanned again.
          const code = item.clave!.toLowerCase();
          product = found.find((r) => r.active && sameCode(r, code));
          assert(
            !product,
            'PRODUCT_EXISTS',
            `El código ${item.clave} ya está en el catálogo como «${product?.description}». Escanéalo de nuevo.`,
            409,
          );
          assert(
            item.price_cents > 0,
            'INVALID_PRICE',
            `Escribe el precio de venta de «${item.description}».`,
            400,
          );
          // A product withdrawn from the catalog by an import comes back with the new data.
          product = (
            await db.query(
              `INSERT INTO products(branch_id,id,clave,clave_alterna,description,price_cents,cost_mills,bulk,vat,ieps,pack_pieces,cost_per_pack)
               VALUES($1,gen_random_uuid(),$2,'',$3,$4,$5,$6,$7,$8,$9,$10)
               ON CONFLICT (branch_id,lower(clave)) DO UPDATE SET clave=EXCLUDED.clave,clave_alterna='',
                 description=EXCLUDED.description,price_cents=EXCLUDED.price_cents,
                 cost_mills=EXCLUDED.cost_mills,bulk=EXCLUDED.bulk,vat=EXCLUDED.vat,ieps=EXCLUDED.ieps,
                 pack_pieces=EXCLUDED.pack_pieces,cost_per_pack=EXCLUDED.cost_per_pack,wholesale='[]',
                 active=true,updated_at=now()
               RETURNING id,clave,description,bulk`,
              [
                branch.id,
                item.clave,
                item.description,
                item.price_cents,
                item.cost_mills,
                bulk,
                item.vat,
                item.ieps,
                item.pack_pieces,
                item.cost_per_pack,
              ],
            )
          ).rows[0];
          created.push({
            clave: product.clave,
            description: product.description,
            ...fieldsOf(item),
          });
        } else {
          const after = fieldsOf(item),
            before = Object.fromEntries(catalogFields.map((f) => [f, product[f]]));
          if (catalogFields.some((f) => after[f] !== before[f])) {
            await db.query(
              `UPDATE products SET cost_mills=$2,price_cents=$3,vat=$4,ieps=$5,pack_pieces=$6,
                 cost_per_pack=$7,updated_at=now() WHERE id=$1`,
              [
                product.id,
                item.cost_mills,
                item.price_cents,
                item.vat,
                item.ieps,
                item.pack_pieces,
                item.cost_per_pack,
              ],
            );
            changed.push({ clave: product.clave, description: product.description, before, after });
            if (before.price_cents !== after.price_cents)
              repriced.push({
                clave: product.clave,
                description: product.description,
                before: before.price_cents,
                after: after.price_cents,
              });
          }
        }
        assert(
          bulk || item.quantity_milli % 1000 === 0,
          'INVALID_QUANTITY',
          `«${product.description}» se captura en piezas enteras.`,
          400,
        );
        const mills = lineTotal({
          quantity_milli: BigInt(item.quantity_milli),
          cost_mills: BigInt(item.cost_mills),
          pack_pieces: BigInt(item.pack_pieces),
          cost_per_pack: item.cost_per_pack,
          vat: input.with_vat && item.vat,
          ieps: input.with_ieps && item.ieps,
        });
        total += mills;
        lines.push({
          line: index + 1,
          id: product.id,
          clave: product.clave,
          description: product.description,
          item,
          mills,
        });
      }
      const captured = centsOfMills(total),
        paid = BigInt(ticket.amount_cents),
        difference = captured - paid,
        matched = (difference < 0n ? -difference : difference) <= CAPTURE_TOLERANCE_CENTS;
      await db.query(
        `INSERT INTO ticket_captures(branch_id,ticket_id,user_id,ticket_cents,captured_cents,matched,occurred_at,with_vat,with_ieps)
         VALUES($1,$2,$3,$4,$5,$6,now(),$7,$8)`,
        [
          branch.id,
          id,
          user.id,
          paid.toString(),
          captured.toString(),
          matched,
          input.with_vat,
          input.with_ieps,
        ],
      );
      await db.query(
        `INSERT INTO ticket_capture_items(branch_id,ticket_id,line,product_id,clave,description,quantity_milli,cost_mills,price_cents,
           vat,ieps,pack_pieces,cost_per_pack,in_boxes,total_mills)
         SELECT $1,$2,* FROM unnest($3::int[],$4::uuid[],$5::text[],$6::text[],$7::bigint[],$8::bigint[],$9::bigint[],
           $10::boolean[],$11::boolean[],$12::int[],$13::boolean[],$14::boolean[],$15::bigint[])`,
        [
          branch.id,
          id,
          lines.map((l) => l.line),
          lines.map((l) => l.id),
          lines.map((l) => l.clave),
          lines.map((l) => l.description),
          lines.map((l) => l.item.quantity_milli),
          lines.map((l) => l.item.cost_mills),
          lines.map((l) => l.item.price_cents),
          lines.map((l) => l.item.vat),
          lines.map((l) => l.item.ieps),
          lines.map((l) => l.item.pack_pieces),
          lines.map((l) => l.item.cost_per_pack),
          lines.map((l) => l.item.in_boxes),
          lines.map((l) => l.mills.toString()),
        ],
      );
      if (created.length || changed.length) {
        // The devices download the catalog again, so sales use the new products and prices.
        await db.query(
          `INSERT INTO product_catalogs(branch_id,version,product_count,imported_at,imported_by)
           VALUES($1,1,(SELECT count(*) FROM products WHERE active),now(),NULL)
           ON CONFLICT(branch_id) DO UPDATE SET version=product_catalogs.version+1,
             product_count=EXCLUDED.product_count`,
          [branch.id],
        );
        await writeAudit(db, branch.id, user.id, 'ticket.capture.products', {
          ticket_id: id,
          supplier: ticket.company,
          created,
          changed,
        });
        await priceChangedAlert(
          db,
          branch.id,
          { user, timezone: branch.timezone },
          repriced,
          ` al capturar un ticket de ${ticket.company}`,
        );
      }
      return {
        ticket_id: id,
        matched,
        ticket_cents: paid.toString(),
        captured_cents: captured.toString(),
        created: created.length,
        changed: changed.length,
      };
    }),
  );
});

// The photo of the paper ticket. Taking it again replaces the previous one.
ticketCapture.post(
  '/supplier-tickets/:id/photo',
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '6mb' }),
  async (req, res) => {
    const user = await identity(req.headers.authorization),
      branch = await context(user, req.query.branch_id as string),
      id = ticketId(req.params.id),
      file = req.body;
    assert(
      Buffer.isBuffer(file) && file.length > 0 && file.length <= 5 * 1024 * 1024,
      'INVALID_IMAGE',
      'La fotografía debe ser JPG, PNG o WebP de máximo 5 MiB.',
      400,
    );
    let format: string | undefined;
    try {
      format = (await sharp(file, { limitInputPixels: 40_000_000 }).metadata()).format;
      await sharp(file, { limitInputPixels: 40_000_000 }).resize({ width: 1 }).toBuffer();
    } catch {
      format = undefined;
    }
    assert(
      ['jpeg', 'png', 'webp'].includes(format || ''),
      'INVALID_IMAGE',
      'Archivo de imagen inválido. Usa JPG, PNG o WebP.',
      400,
    );
    const media = randomUUID(),
      sha256 = createHash('sha256').update(file).digest('hex');
    const result = await transaction(branch.id, async (db) => {
      const ticket = await ticketOf(db, id);
      assert(!ticket.voided, 'TICKET_VOIDED', 'Este ticket fue anulado.', 409);
      await db.query('SELECT id FROM tickets WHERE id=$1 FOR UPDATE', [id]);
      const previous = (
        await db.query('SELECT id FROM media_objects WHERE ticket_id=$1 AND deleted_at IS NULL', [
          id,
        ])
      ).rows;
      for (const old of previous)
        await db.query('UPDATE media_objects SET deleted_at=now() WHERE id=$1', [old.id]);
      await mkdir(`${localDir}/${branch.id}`, { recursive: true, mode: 0o700 });
      await writeFile(`${localDir}/${branch.id}/${media}`, file, { flag: 'wx', mode: 0o600 });
      await db.query(
        `INSERT INTO media_objects(branch_id,id,task_id,ticket_id,actor_user_id,sha256,size,content_type,object_path)
         VALUES($1,$2,NULL,$3,$4,$5,$6,$7,$8)`,
        [
          branch.id,
          media,
          id,
          user.id,
          sha256,
          file.length,
          `image/${format}`,
          `branches/${branch.id}/tickets/${id}/${media}`,
        ],
      );
      return { previous: previous.map((p: any) => p.id) };
    });
    for (const old of result.previous)
      await unlink(`${localDir}/${branch.id}/${old}`).catch(() => {});
    res.json({ ticket_id: id, media_id: media });
  },
);
