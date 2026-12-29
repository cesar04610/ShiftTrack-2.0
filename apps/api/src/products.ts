import express from 'express';
import type pg from 'pg';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assert } from '../../../packages/domain/index.js';
import { identity } from './security.js';
import { priceChangedAlert, productDeletedAlert } from './alerts.js';
import { writeAudit } from './audit-detail.js';
import { context, transaction } from './db.js';
import { wholesaleProblem, type Wholesale } from './sales.js';

// Products added, changed or withdrawn by hand by anyone of the branch, cashiers included; the
// audit log keeps who did it. Importing SICAR's catalog is still only for administrators. A withdrawn product is only
// deactivated: past sales, counts and tickets still name it. What is touched here is kept by the
// next SICAR import (kept_claves).
const fields = z
  .object({
    clave: z.string().trim().min(1).max(60),
    clave_alterna: z.string().trim().max(60).default(''),
    description: z.string().trim().min(1).max(200),
    price_cents: z.number().int().min(0).max(100_000_000),
    cost_mills: z.number().int().min(0).max(1_000_000_000),
    bulk: z.boolean(),
    vat: z.boolean(),
    ieps: z.boolean(),
    pack_pieces: z.number().int().min(1).max(10_000),
    cost_per_pack: z.boolean(),
    wholesale: z
      .array(
        z.tuple([
          z.number().int().positive().max(9_999_000),
          z.number().int().positive().max(100_000_000),
        ]),
      )
      .max(3)
      .default([]),
    // Left out by a screen that does not know them: an edit then keeps the current ones.
    category: z.string().trim().max(60).optional(),
    department: z.string().trim().max(60).optional(),
  })
  .strict();
type Input = z.infer<typeof fields>;
type Groups = { category: string; department: string };
type Fields = Input & Groups;
const groupName = (value: string) => value.replace(/\s+/g, ' ').replace(/^sin definir$/i, '');
const names = Object.keys(fields.shape) as (keyof Fields)[];
const columns = `id,clave,clave_alterna,description,price_cents::int AS price_cents,
  cost_mills::int AS cost_mills,bulk,vat,ieps,pack_pieces,cost_per_pack,wholesale,category,department,active,
  updated_at::text AS version`;
const plain = (v: unknown) => (Array.isArray(v) ? JSON.stringify(v) : v);
const valuesOf = (p: Fields) => names.map((name) => plain(p[name]));
const pick = (row: any) => Object.fromEntries(names.map((name) => [name, row[name]])) as Fields;

function clean(input: Input, old: Groups = { category: '', department: '' }): Fields {
  const p = {
    ...input,
    description: input.description.replace(/\s+/g, ' '),
    category: groupName(input.category ?? old.category),
    department: groupName(input.department ?? old.department),
    clave_alterna:
      input.clave_alterna.toLowerCase() === input.clave.toLowerCase() ? '' : input.clave_alterna,
  };
  assert(
    !p.bulk || (p.pack_pieces === 1 && !p.cost_per_pack),
    'INVALID_PRODUCT',
    'Un producto a granel no lleva caja.',
    400,
  );
  assert(
    !p.cost_per_pack || p.pack_pieces > 1,
    'INVALID_PRODUCT',
    'Escribe cuántas piezas trae la caja.',
    400,
  );
  const problem = wholesaleProblem(p.wholesale as Wholesale, p.price_cents, p.bulk);
  assert(!problem, 'INVALID_PRICE', problem, 400);
  return p;
}
// Imports and edits of the same catalog are saved one after the other.
async function lockCatalog(db: pg.PoolClient, branch: string) {
  const row = (await db.query('SELECT active FROM branches WHERE id=$1 FOR UPDATE', [branch]))
    .rows[0];
  assert(row?.active, 'BRANCH_INACTIVE', 'Esta sucursal está desactivada.', 403);
}
// «cerveza» and «Cerveza» are the same category: the spelling already in use wins.
async function sameName(
  db: pg.PoolClient,
  column: keyof Groups,
  name: string,
  self?: string,
): Promise<string> {
  if (!name) return '';
  const used = (
    await db.query(
      `SELECT ${column} AS name FROM products WHERE active AND lower(${column})=lower($1)
         AND id IS DISTINCT FROM $2::uuid GROUP BY ${column} ORDER BY count(*) DESC,${column} LIMIT 1`,
      [name, self ?? null],
    )
  ).rows[0];
  return used?.name ?? name;
}
// A scanned code must lead to a single product, whether it is its main or its alternate code.
async function freeCodes(db: pg.PoolClient, codes: string[], self?: string) {
  const wanted = codes.filter(Boolean).map((c) => c.toLowerCase());
  const taken = (
    await db.query(
      `SELECT clave,clave_alterna,description FROM products
       WHERE active AND id IS DISTINCT FROM $2::uuid
         AND (lower(clave)=ANY($1::text[]) OR lower(clave_alterna)=ANY($1::text[])) LIMIT 1`,
      [wanted, self ?? null],
    )
  ).rows[0];
  if (!taken) return;
  const code = wanted.includes(taken.clave.toLowerCase()) ? taken.clave : taken.clave_alterna;
  assert(false, 'PRODUCT_EXISTS', `El código ${code} ya lo tiene «${taken.description}».`, 409);
}
// The devices download the catalog again when its version changes.
const bumpCatalog = (db: pg.PoolClient, branch: string) =>
  db.query(
    `INSERT INTO product_catalogs(branch_id,version,product_count,imported_at,imported_by)
     VALUES($1,1,(SELECT count(*) FROM products WHERE active),now(),NULL)
     ON CONFLICT(branch_id) DO UPDATE SET version=product_catalogs.version+1,
       product_count=EXCLUDED.product_count`,
    [branch],
  );
async function lockedProduct(db: pg.PoolClient, id: string) {
  const row = (await db.query(`SELECT ${columns} FROM products WHERE id=$1 FOR UPDATE`, [id]))
    .rows[0];
  assert(row, 'NOT_FOUND', 'El producto no existe en esta sucursal.', 404);
  return row;
}
const CHANGED = 'Otra persona cambió este producto. Ciérralo y ábrelo de nuevo para ver lo actual.';

export const products = express.Router();
// A short code for products without a barcode. Codes of withdrawn products are not reused: adding
// one of them would bring that product back.
products.get('/products/next-code', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const branch = await context(user, req.query.branch_id as string, true);
  res.json(
    await transaction(branch.id, async (db) => {
      const used = new Set(
        (
          await db.query(
            `SELECT ltrim(code,'0') AS code FROM products,
               unnest(ARRAY[clave,clave_alterna]||coalesce(kept_claves,'{}')) AS code
             WHERE code ~ '^[0-9]{1,8}$'`,
          )
        ).rows.map((r) => r.code),
      );
      let next = 1001;
      while (used.has(String(next))) next++;
      return { clave: String(next) };
    }),
  );
});
// The current data of a product, read before editing it: the copy on the device may be old.
products.get('/products/:id', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const branch = await context(user, req.query.branch_id as string, true),
    id = z.uuid().parse(req.params.id);
  res.json(
    await transaction(branch.id, async (db) => {
      const row = (await db.query(`SELECT ${columns} FROM products WHERE id=$1`, [id])).rows[0];
      assert(row?.active, 'NOT_FOUND', 'Este producto ya no está en el catálogo.', 404);
      return row;
    }),
  );
});
products.post('/products', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const input = z
    .object({ branch_id: z.string().optional(), operation_id: z.uuid(), product: fields })
    .strict()
    .parse(req.body);
  const branch = await context(user, input.branch_id),
    p = clean(input.product);
  assert(p.price_cents > 0, 'INVALID_PRICE', 'Escribe el precio de venta.', 400);
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({ type: 'product.create', branch: branch.id, actor: user.id, p: valuesOf(p) }),
    )
    .digest('hex');
  res.json(
    await transaction(branch.id, async (db) => {
      await lockCatalog(db, branch.id);
      const done = (
        await db.query('SELECT * FROM processed_operations WHERE id=$1', [input.operation_id])
      ).rows[0];
      if (done) {
        assert(
          done.request_hash === requestHash,
          'VERSION_CONFLICT',
          'Este producto ya se guardó con otros datos.',
          409,
        );
        return done.result;
      }
      await freeCodes(db, [p.clave, p.clave_alterna]);
      p.category = await sameName(db, 'category', p.category);
      p.department = await sameName(db, 'department', p.department);
      // A withdrawn product with the same code comes back with the new data and its history.
      const saved = (
        await db.query(
          `INSERT INTO products(branch_id,id,${names.join(',')},kept_claves)
           VALUES($1,gen_random_uuid(),${names.map((_, i) => `$${i + 2}`).join(',')},ARRAY[lower($2::text)])
           ON CONFLICT (branch_id,lower(clave)) DO UPDATE SET
             ${names.map((name) => `${name}=EXCLUDED.${name}`).join(',')},
             kept_claves=ARRAY(SELECT DISTINCT unnest(products.kept_claves||EXCLUDED.kept_claves)),
             active=true,updated_at=now()
           RETURNING ${columns}`,
          [branch.id, ...valuesOf(p)],
        )
      ).rows[0];
      await bumpCatalog(db, branch.id);
      await writeAudit(db, branch.id, user.id, 'product.create', { product_id: saved.id, ...p });
      await db.query('INSERT INTO processed_operations VALUES($1,$2,$3,$4)', [
        branch.id,
        input.operation_id,
        requestHash,
        saved,
      ]);
      return saved;
    }),
  );
});
products.post('/products/:id', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const input = z
    .object({ branch_id: z.string().optional(), version: z.string().max(60), product: fields })
    .strict()
    .parse(req.body);
  const branch = await context(user, input.branch_id),
    id = z.uuid().parse(req.params.id);
  res.json(
    await transaction(branch.id, async (db) => {
      await lockCatalog(db, branch.id);
      const old = await lockedProduct(db, id);
      assert(old.active, 'NOT_FOUND', 'Este producto ya no está en el catálogo.', 404);
      const p = clean(input.product, old);
      p.category = await sameName(db, 'category', p.category, id);
      p.department = await sameName(db, 'department', p.department, id);
      // Nothing to change, or a retry of what was already saved.
      if (names.every((name) => plain(old[name]) === plain(p[name]))) return old;
      assert(old.version === input.version, 'VERSION_CONFLICT', CHANGED, 409);
      // SICAR brings some products without a price: the rest of their data can still be corrected.
      assert(
        p.price_cents > 0 || old.price_cents === 0,
        'INVALID_PRICE',
        'Escribe el precio de venta.',
        400,
      );
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      await freeCodes(
        db,
        [
          same(p.clave, old.clave) ? '' : p.clave,
          same(p.clave_alterna, old.clave_alterna) ? '' : p.clave_alterna,
        ],
        id,
      );
      const withdrawn = (
        await db.query('SELECT description FROM products WHERE lower(clave)=lower($1) AND id<>$2', [
          p.clave,
          id,
        ])
      ).rows[0];
      assert(
        !withdrawn,
        'PRODUCT_EXISTS',
        `La clave ${p.clave} fue de «${withdrawn?.description}», un producto eliminado. Usa otra clave o da de alta esa.`,
        409,
      );
      // SICAR keeps updating a product whose only change here is its category, its department or
      // whether it is sold by piece or by weight, which is remembered apart (bulk_choice).
      const byHand = names.some(
        (name) =>
          !['category', 'department', 'bulk'].includes(name) && plain(old[name]) !== plain(p[name]),
      );
      const saved = (
        await db.query(
          `UPDATE products SET ${names.map((name, i) => `${name}=$${i + 2}`).join(',')},
             kept_claves=${byHand ? 'ARRAY(SELECT DISTINCT unnest(kept_claves||ARRAY[lower(clave),lower($2::text)]))' : 'kept_claves'},
             ${old.bulk !== p.bulk ? `bulk_choice=${p.bulk},` : ''}updated_at=now()
           WHERE id=$1 RETURNING ${columns}`,
          [id, ...valuesOf(p)],
        )
      ).rows[0];
      await bumpCatalog(db, branch.id);
      await writeAudit(db, branch.id, user.id, 'product.update', {
        product_id: id,
        before: pick(old),
        after: p,
      });
      const wholesale = plain(old.wholesale) !== plain(p.wholesale);
      if (old.price_cents !== p.price_cents || wholesale)
        await priceChangedAlert(db, branch.id, { user, timezone: branch.timezone }, [
          {
            description: p.description,
            clave: p.clave,
            before: old.price_cents,
            after: p.price_cents,
            wholesale,
          },
        ]);
      return saved;
    }),
  );
});
products.post('/products/:id/delete', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const input = z
    .object({ branch_id: z.string().optional(), version: z.string().max(60) })
    .strict()
    .parse(req.body);
  const branch = await context(user, input.branch_id),
    id = z.uuid().parse(req.params.id);
  res.json(
    await transaction(branch.id, async (db) => {
      await lockCatalog(db, branch.id);
      const old = await lockedProduct(db, id);
      if (!old.active) return { id, deleted: true };
      assert(old.version === input.version, 'VERSION_CONFLICT', CHANGED, 409);
      await db.query(
        `UPDATE products SET active=false,updated_at=now(),
           kept_claves=ARRAY(SELECT DISTINCT unnest(kept_claves||ARRAY[lower(clave)])) WHERE id=$1`,
        [id],
      );
      await bumpCatalog(db, branch.id);
      await writeAudit(db, branch.id, user.id, 'product.delete', { product_id: id, ...pick(old) });
      await productDeletedAlert(db, branch.id, { user, timezone: branch.timezone }, old);
      return { id, deleted: true };
    }),
  );
});
