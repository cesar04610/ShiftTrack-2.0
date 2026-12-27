import express from 'express';
import type pg from 'pg';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assert } from '../../../packages/domain/index.js';
import { identity } from './security.js';
import { admin, context, hasColumn, transaction } from './db.js';

// Inventory of the products in the SICAR catalog. A count sets a product's stock to what was
// counted at that moment; the sales registered after it subtract. A product never counted starts
// at 0, so selling it leaves a negative stock, which is expected until someone counts it.
let ready = false;
async function inventoryReady(db: Pick<pg.PoolClient, 'query'>) {
  if (ready) return true;
  ready = !!(await db.query("SELECT to_regclass('public.inventory_counts') AS t")).rows[0].t;
  return ready;
}
const MAX_STOCK_QUERY = 60;
const MAX_LOG = 1000;

// Current stock of some products, in thousandths (1000 is one piece or one kilo): the last count,
// minus what was sold after it, plus what supplier tickets captured after it brought in.
export async function stockOf(db: pg.PoolClient, ids: string[]) {
  return (
    await db.query(
      `WITH last AS (
         SELECT DISTINCT ON (product_id) product_id,counted_milli,occurred_at,user_id
         FROM inventory_counts WHERE product_id=ANY($1::uuid[])
         ORDER BY product_id,occurred_at DESC,id DESC)
       SELECT p.id AS product_id,
         (coalesce(l.counted_milli,0) - coalesce((
           SELECT sum(i.quantity_milli) FROM sale_items i
           JOIN sales s ON s.branch_id=i.branch_id AND s.id=i.sale_id
           WHERE i.product_id=p.id AND (l.occurred_at IS NULL OR s.occurred_at>l.occurred_at)),0)
         + coalesce((
           SELECT sum(r.quantity_milli) FROM ticket_capture_items r
           JOIN ticket_captures c ON c.branch_id=r.branch_id AND c.ticket_id=r.ticket_id
           JOIN tickets t ON t.branch_id=c.branch_id AND t.id=c.ticket_id
           WHERE r.product_id=p.id AND NOT t.voided
             AND (l.occurred_at IS NULL OR c.occurred_at>l.occurred_at)),0))::text
           AS stock_milli,
         l.occurred_at AS counted_at,u.name AS counted_by
       FROM products p LEFT JOIN last l ON l.product_id=p.id LEFT JOIN users u ON u.id=l.user_id
       WHERE p.id=ANY($1::uuid[])`,
      [ids],
    )
  ).rows;
}

export const inventory = express.Router();
inventory.get('/inventory/stock', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const q = z
    .object({
      branch_id: z.string().optional(),
      ids: z
        .string()
        .transform((v) => v.split(',').filter(Boolean))
        .pipe(z.array(z.uuid()).min(1).max(MAX_STOCK_QUERY)),
    })
    .parse(req.query);
  const branch = await context(user, q.branch_id, true);
  res.json(
    await transaction(branch.id, async (db) => {
      assert(await inventoryReady(db), 'SCHEMA_NOT_READY', 'El inventario aún no está disponible.');
      return { stock: await stockOf(db, q.ids) };
    }),
  );
});

// Saves what was counted. It needs Internet: the stock shown must be the current one.
inventory.post('/inventory/counts', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const input = z
    .object({
      branch_id: z.string().optional(),
      operation_id: z.uuid(),
      product_id: z.uuid(),
      counted_milli: z.number().int().min(0).max(9_999_999_000),
    })
    .strict()
    .parse(req.body);
  const branch = await context(user, input.branch_id);
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({ type: 'inventory.count', branch: branch.id, actor: user.id, ...input }),
    )
    .digest('hex');
  res.json(
    await transaction(branch.id, async (db) => {
      assert(await inventoryReady(db), 'SCHEMA_NOT_READY', 'El inventario aún no está disponible.');
      const done = (
        await db.query('SELECT request_hash,result FROM processed_operations WHERE id=$1', [
          input.operation_id,
        ])
      ).rows[0];
      if (done) {
        assert(
          done.request_hash === requestHash,
          'VERSION_CONFLICT',
          'UUID reutilizado con otro contenido.',
          409,
        );
        return done.result;
      }
      // Two people counting the same product at once are saved one after the other.
      const product = (
        await db.query('SELECT id,bulk,active FROM products WHERE id=$1 FOR UPDATE', [
          input.product_id,
        ])
      ).rows[0];
      assert(product, 'NOT_FOUND', 'El producto no existe en esta sucursal.', 404);
      assert(
        product.active,
        'NOT_FOUND',
        'Este producto ya no está en el catálogo de la sucursal.',
        404,
      );
      assert(
        product.bulk || input.counted_milli % 1000 === 0,
        'INVALID_QUANTITY',
        'Este producto se cuenta en piezas enteras.',
        400,
      );
      const previous = BigInt((await stockOf(db, [product.id]))[0].stock_milli);
      const occurred = (
        await db.query(
          `INSERT INTO inventory_counts(branch_id,id,product_id,user_id,previous_milli,counted_milli,occurred_at)
           VALUES($1,gen_random_uuid(),$2,$3,$4,$5,now()) RETURNING occurred_at`,
          [branch.id, product.id, user.id, previous.toString(), input.counted_milli],
        )
      ).rows[0].occurred_at;
      const result = {
        product_id: product.id,
        previous_milli: previous.toString(),
        stock_milli: String(input.counted_milli),
        change_milli: (BigInt(input.counted_milli) - previous).toString(),
        counted_at: occurred,
        counted_by: user.name,
      };
      await db.query('INSERT INTO processed_operations VALUES($1,$2,$3,$4)', [
        branch.id,
        input.operation_id,
        requestHash,
        result,
      ]);
      return result;
    }),
  );
});

// Every change of stock made by a count. Only administrators see who changed what.
inventory.get('/inventory/log', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  const q = z
    .object({
      branch_id: z.string().optional(),
      from: z.iso.date(),
      to: z.iso.date(),
      product_id: z.uuid().optional(),
    })
    .refine((v) => v.from <= v.to, 'La fecha inicial debe ser anterior a la final.')
    .parse(req.query);
  const branch = await context(user, q.branch_id, true);
  res.json(
    await transaction(branch.id, async (db) => {
      if (!(await inventoryReady(db))) return { entries: [], truncated: false };
      // Importing SICAR's stock counts every product at once: the log tells it in a single line,
      // unless one product is being followed.
      const sourced = await hasColumn(db, 'inventory_counts', 'source');
      // Counts and supplier tickets captured product by product, newest first.
      const rows = (
        await db.query(
          `SELECT * FROM (
             SELECT 'count' AS kind,c.occurred_at,c.id::text AS ref,u.name AS user_name,p.clave,p.description,p.bulk,
                    c.previous_milli::text,c.counted_milli::text,
                    (c.counted_milli-c.previous_milli)::text AS change_milli,NULL AS supplier,false AS voided
             FROM inventory_counts c JOIN users u ON u.id=c.user_id JOIN products p ON p.id=c.product_id
             WHERE ($4::uuid IS NULL OR c.product_id=$4)${sourced ? " AND ($4::uuid IS NOT NULL OR c.source='count')" : ''}
             UNION ALL
             ${
               sourced
                 ? `SELECT 'import',c.occurred_at,c.occurred_at::text,u.name,'','',false,
                    NULL,NULL,count(*)::text,NULL,false
             FROM inventory_counts c JOIN users u ON u.id=c.user_id
             WHERE $4::uuid IS NULL AND c.source='sicar' GROUP BY c.occurred_at,u.name
             UNION ALL`
                 : ''
             }
             SELECT 'receipt',c.occurred_at,c.ticket_id::text||':'||i.line,u.name,i.clave,i.description,p.bulk,
                    NULL,NULL,i.quantity_milli::text,s.company,t.voided
             FROM ticket_capture_items i
             JOIN ticket_captures c ON c.branch_id=i.branch_id AND c.ticket_id=i.ticket_id
             JOIN tickets t ON t.branch_id=c.branch_id AND t.id=c.ticket_id
             JOIN suppliers s ON s.branch_id=t.branch_id AND s.id=t.supplier_id
             JOIN users u ON u.id=c.user_id JOIN products p ON p.id=i.product_id
             WHERE ($4::uuid IS NULL OR i.product_id=$4)
           ) e
           WHERE (e.occurred_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
           ORDER BY e.occurred_at DESC,e.ref DESC LIMIT $5`,
          [branch.timezone, q.from, q.to, q.product_id ?? null, MAX_LOG + 1],
        )
      ).rows;
      return { entries: rows.slice(0, MAX_LOG), truncated: rows.length > MAX_LOG };
    }),
  );
});
