import express from 'express';
import sharp from 'sharp';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { assert } from '../../../packages/domain/index.js';
import { identity } from './security.js';
import { context, transaction } from './db.js';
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
          `SELECT c.ticket_id,c.matched,c.ticket_cents::text,c.captured_cents::text,c.occurred_at,u.name AS user_name
           FROM ticket_captures c JOIN users u ON u.id=c.user_id WHERE c.ticket_id=$1`,
          [id],
        )
      ).rows[0];
      assert(capture, 'NOT_FOUND', 'Este ticket no se ha capturado.', 404);
      const items = (
        await db.query(
          `SELECT line,product_id,clave,description,quantity_milli::text,cost_mills::text,price_cents::text
           FROM ticket_capture_items WHERE ticket_id=$1 ORDER BY line`,
          [id],
        )
      ).rows;
      return { ...capture, items };
    }),
  );
});

ticketCapture.post('/supplier-tickets/:id/capture', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const input = z
    .object({
      branch_id: z.string().optional(),
      items: z
        .array(z.tuple([z.uuid(), z.number().int().positive().max(9_999_999_000)]))
        .min(1)
        .max(MAX_CAPTURE_LINES),
    })
    .strict()
    .parse(req.body);
  const branch = await context(user, input.branch_id),
    id = ticketId(req.params.id);
  res.json(
    await transaction(branch.id, async (db) => {
      const ticket = await ticketOf(db, id);
      assert(!ticket.voided, 'TICKET_VOIDED', 'Este ticket fue anulado.', 409);
      // One capture per ticket: two people capturing the same ticket are saved one after the other.
      await db.query('SELECT id FROM tickets WHERE id=$1 FOR UPDATE', [id]);
      const existing = (
        await db.query(
          `SELECT c.user_id,array_agg(i.product_id::text||':'||i.quantity_milli ORDER BY i.line) AS lines,
                  c.matched,c.ticket_cents::text,c.captured_cents::text
           FROM ticket_captures c JOIN ticket_capture_items i ON i.branch_id=c.branch_id AND i.ticket_id=c.ticket_id
           WHERE c.ticket_id=$1 GROUP BY c.ticket_id,c.user_id,c.matched,c.ticket_cents,c.captured_cents`,
          [id],
        )
      ).rows[0];
      if (existing) {
        // A retry of the same capture gets its result; anything else is a second capture.
        assert(
          existing.user_id === user.id &&
            existing.lines.join(',') === input.items.map(([p, q]) => `${p}:${q}`).join(','),
          'ALREADY_CAPTURED',
          'Este ticket ya fue capturado.',
          409,
        );
        return {
          ticket_id: id,
          matched: existing.matched,
          ticket_cents: existing.ticket_cents,
          captured_cents: existing.captured_cents,
        };
      }
      const known = new Map<string, any>(
        (
          await db.query(
            'SELECT id,clave,description,bulk,active,price_cents,cost_mills FROM products WHERE id=ANY($1::uuid[])',
            [input.items.map((i) => i[0])],
          )
        ).rows.map((r) => [r.id, r]),
      );
      let total = 0n;
      const lines = input.items.map(([productId, quantity], index) => {
        const product = known.get(productId);
        assert(product?.active, 'NOT_FOUND', 'Un producto del ticket no está en el catálogo.', 404);
        assert(
          product.bulk || quantity % 1000 === 0,
          'INVALID_QUANTITY',
          `«${product.description}» se captura en piezas enteras.`,
          400,
        );
        total += lineMills(BigInt(quantity), BigInt(product.cost_mills));
        return { line: index + 1, quantity, ...product };
      });
      const captured = centsOfMills(total),
        paid = BigInt(ticket.amount_cents),
        difference = captured - paid,
        matched = (difference < 0n ? -difference : difference) <= CAPTURE_TOLERANCE_CENTS;
      await db.query(
        'INSERT INTO ticket_captures(branch_id,ticket_id,user_id,ticket_cents,captured_cents,matched,occurred_at) VALUES($1,$2,$3,$4,$5,$6,now())',
        [branch.id, id, user.id, paid.toString(), captured.toString(), matched],
      );
      await db.query(
        `INSERT INTO ticket_capture_items(branch_id,ticket_id,line,product_id,clave,description,quantity_milli,cost_mills,price_cents)
         SELECT $1,$2,* FROM unnest($3::int[],$4::uuid[],$5::text[],$6::text[],$7::bigint[],$8::bigint[],$9::bigint[])`,
        [
          branch.id,
          id,
          lines.map((l) => l.line),
          lines.map((l) => l.id),
          lines.map((l) => l.clave),
          lines.map((l) => l.description),
          lines.map((l) => l.quantity),
          lines.map((l) => l.cost_mills),
          lines.map((l) => l.price_cents),
        ],
      );
      return {
        ticket_id: id,
        matched,
        ticket_cents: paid.toString(),
        captured_cents: captured.toString(),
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
