import express from 'express';
import type pg from 'pg';
import sharp from 'sharp';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { AppError, assert } from '../../../packages/domain/index.js';
import { writeAudit } from './audit-detail.js';
import { admin, context, pool, transaction } from './db.js';
import { digest, identity } from './security.js';
import { mediaDir } from './storage.js';

// Promotions shown on the televisions of a branch. The administrator uploads and orders the images;
// each television opens /tv, is linked once with a code and then asks for the list by itself.
const MOST = 40;
const PAIRING_MINUTES = 15;
const folder = (branch: string) => `${mediaDir}/promotions/${branch}`;
const files = (branch: string, id: string) => [
  `${folder(branch)}/${id}.webp`,
  `${folder(branch)}/${id}-small.webp`,
];
const remove = (branch: string, id: string) =>
  Promise.all(files(branch, id).map((file) => unlink(file).catch(() => {})));
const imagePath = (branch: string, id: string) => `/api/v1/promotion-images/${branch}/${id}`;

async function manager(req: express.Request, requested: unknown, readOnly = false) {
  const user = await identity(req.headers.authorization);
  admin(user);
  return { user, branch: await context(user, requested as string | undefined, readOnly) };
}
// Changes to the list go one at a time, so two people do not leave it half ordered.
const lockBranch = (db: pg.PoolClient, id: string) =>
  db.query('SELECT id FROM branches WHERE id=$1 FOR UPDATE', [id]);
const list = async (db: pg.PoolClient, branch: string) =>
  (
    await db.query('SELECT id,name,seconds FROM promotions ORDER BY position,created_at,id')
  ).rows.map((p) => ({ ...p, image: imagePath(branch, p.id) }));

export const promotions = express.Router();
promotions.get('/promotions', async (req, res) => {
  const { branch } = await manager(req, req.query.branch_id, true);
  res.json(
    await transaction(branch.id, async (db) => ({
      promotions: await list(db, branch.id),
      screens: (
        await db.query(
          `SELECT id,name,orders,last_seen_at,coalesce(last_seen_at>now()-interval '3 minutes',false) AS online
           FROM promotion_screens ORDER BY name,created_at`,
        )
      ).rows,
    })),
  );
});
promotions.post(
  '/promotions/image',
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '12mb' }),
  async (req, res) => {
    const { user, branch } = await manager(req, req.query.branch_id);
    const name = z.string().trim().min(1).max(80).catch('Promoción').parse(req.query.name);
    let large: Buffer, small: Buffer;
    try {
      const { format } = await sharp(req.body, { limitInputPixels: 40_000_000 }).metadata();
      if (!['jpeg', 'png', 'webp'].includes(format || '')) throw Error();
      const fitted = (file: Buffer, width: number, height: number, quality: number) =>
        sharp(file, { limitInputPixels: 40_000_000 })
          .rotate()
          .resize({ width, height, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#fff' })
          .webp({ quality })
          .toBuffer();
      large = await fitted(req.body, 1920, 1080, 85);
      small = await fitted(large, 480, 270, 72);
    } catch {
      throw new AppError('INVALID_IMAGE', 'Imagen inválida. Usa JPG, PNG o WebP.', 400);
    }
    const id = randomUUID(),
      [largeFile, smallFile] = files(branch.id, id);
    try {
      await transaction(branch.id, async (db) => {
        await lockBranch(db, branch.id);
        const { n, last } = (
          await db.query(
            'SELECT count(*)::int AS n,coalesce(max(position),0) AS last FROM promotions',
          )
        ).rows[0];
        assert(
          n < MOST,
          'TOO_MANY',
          `Ya hay ${MOST} promociones. Elimina alguna para agregar otra.`,
          409,
        );
        await mkdir(folder(branch.id), { recursive: true, mode: 0o700 });
        await writeFile(largeFile, large, { flag: 'wx', mode: 0o600 });
        await writeFile(smallFile, small, { flag: 'wx', mode: 0o600 });
        await db.query(
          'INSERT INTO promotions(branch_id,id,name,position,created_by) VALUES($1,$2,$3,$4,$5)',
          [branch.id, id, name, last + 1, user.id],
        );
        await writeAudit(db, branch.id, user.id, 'promotion.create', { name });
      });
    } catch (e) {
      await remove(branch.id, id);
      throw e;
    }
    res.status(201).json({ id });
  },
);
promotions.post('/promotions/order', async (req, res) => {
  const input = z
    .object({ branch_id: z.string().optional(), ids: z.array(z.uuid()).max(MOST) })
    .strict()
    .parse(req.body);
  const { user, branch } = await manager(req, input.branch_id);
  await transaction(branch.id, async (db) => {
    await lockBranch(db, branch.id);
    const current = (await list(db, branch.id)).map((p) => p.id);
    assert(
      current.length === input.ids.length &&
        new Set(input.ids).size === current.length &&
        current.every((id) => input.ids.includes(id)),
      'VERSION_CONFLICT',
      'La lista de promociones cambió. Revísala e intenta de nuevo.',
      409,
    );
    if (current.every((id, i) => id === input.ids[i])) return;
    await db.query(
      `UPDATE promotions p SET position=o.n FROM unnest($1::uuid[]) WITH ORDINALITY o(id,n)
       WHERE p.id=o.id`,
      [input.ids],
    );
    await writeAudit(db, branch.id, user.id, 'promotion.order', {
      names: (await list(db, branch.id)).map((p) => p.name).join(' · '),
    });
  });
  res.json({ ok: true });
});
// The code on the television says which one it is; from here on it belongs to this branch.
promotions.post(
  '/promotions/screens',
  rateLimit({ windowMs: 15 * 60_000, limit: 60 }),
  async (req, res) => {
    const input = z
      .object({
        branch_id: z.string().optional(),
        code: z.string().transform((v) => v.replace(/\D/g, '')),
        name: z.string().trim().min(1).max(60),
      })
      .strict()
      .parse(req.body);
    const { user, branch } = await manager(req, input.branch_id);
    await transaction(branch.id, async (db) => {
      const pairing = (
        await db.query(
          `UPDATE promotion_pairings SET branch_id=$2
           WHERE code=$1 AND branch_id IS NULL AND expires_at>now() RETURNING token_hash`,
          [input.code, branch.id],
        )
      ).rows[0];
      assert(
        pairing,
        'INVALID_CODE',
        'Ese código no es válido o ya venció. Escribe el que muestra ahora la televisión.',
        404,
      );
      await db.query(
        'INSERT INTO promotion_screens(branch_id,id,name,token_hash,created_by) VALUES($1,$2,$3,$4,$5)',
        [branch.id, randomUUID(), input.name, pairing.token_hash, user.id],
      );
      await writeAudit(db, branch.id, user.id, 'promotion.screen.link', { name: input.name });
    });
    res.status(201).json({ ok: true });
  },
);
// Turns the notices of new orders on or off in one television, or makes it show one as a test.
promotions.post('/promotions/screens/:id', async (req, res) => {
  const input = z
    .object({
      branch_id: z.string().optional(),
      orders: z.boolean().optional(),
      test: z.literal(true).optional(),
    })
    .strict()
    .parse(req.body);
  const { user, branch } = await manager(req, input.branch_id);
  await transaction(branch.id, async (db) => {
    const screen = (
      await db.query(
        `UPDATE promotion_screens SET orders=coalesce($2,orders),
           test_at=CASE WHEN $3 THEN now() ELSE test_at END WHERE id=$1 RETURNING name`,
        [z.uuid().parse(req.params.id), input.orders ?? null, !!input.test],
      )
    ).rows[0];
    assert(screen, 'NOT_FOUND', 'Esa televisión ya no está vinculada.', 404);
    if (input.orders !== undefined)
      await writeAudit(db, branch.id, user.id, 'promotion.screen.orders', {
        name: screen.name,
        orders: input.orders,
      });
  });
  res.json({ ok: true });
});
promotions.post('/promotions/screens/:id/delete', async (req, res) => {
  const input = z.object({ branch_id: z.string().optional() }).strict().parse(req.body);
  const { user, branch } = await manager(req, input.branch_id);
  await transaction(branch.id, async (db) => {
    const screen = (
      await db.query('DELETE FROM promotion_screens WHERE id=$1 RETURNING name', [
        z.uuid().parse(req.params.id),
      ])
    ).rows[0];
    assert(screen, 'NOT_FOUND', 'Esa televisión ya no está vinculada.', 404);
    await writeAudit(db, branch.id, user.id, 'promotion.screen.unlink', { name: screen.name });
  });
  res.json({ ok: true });
});
promotions.post('/promotions/:id', async (req, res) => {
  const input = z
    .object({ branch_id: z.string().optional(), seconds: z.number().int().min(3).max(300) })
    .strict()
    .parse(req.body);
  const { user, branch } = await manager(req, input.branch_id);
  await transaction(branch.id, async (db) => {
    const row = (
      await db.query('UPDATE promotions SET seconds=$2 WHERE id=$1 RETURNING name', [
        z.uuid().parse(req.params.id),
        input.seconds,
      ])
    ).rows[0];
    assert(row, 'NOT_FOUND', 'Esa promoción ya no existe.', 404);
    await writeAudit(db, branch.id, user.id, 'promotion.update', {
      name: row.name,
      seconds: input.seconds,
    });
  });
  res.json({ ok: true });
});
promotions.post('/promotions/:id/delete', async (req, res) => {
  const input = z.object({ branch_id: z.string().optional() }).strict().parse(req.body);
  const { user, branch } = await manager(req, input.branch_id),
    id = z.uuid().parse(req.params.id);
  await transaction(branch.id, async (db) => {
    const row = (await db.query('DELETE FROM promotions WHERE id=$1 RETURNING name', [id])).rows[0];
    assert(row, 'NOT_FOUND', 'Esa promoción ya no existe.', 404);
    await writeAudit(db, branch.id, user.id, 'promotion.delete', { name: row.name });
  });
  await remove(branch.id, id);
  res.json({ ok: true });
});
// Its name is random and never changes content, so the television downloads each image once.
promotions.get(
  ['/promotion-images/:branch/:id', '/promotion-images/:branch/:id/small'],
  async (req, res) => {
    const { branch, id } = z.object({ branch: z.uuid(), id: z.uuid() }).parse(req.params);
    const [large, small] = files(branch, id);
    const file = await readFile(req.path.endsWith('/small') ? small : large).catch((e) => {
      if (e.code === 'ENOENT') throw new AppError('NOT_FOUND', 'Imagen no encontrada.', 404);
      throw e;
    });
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(file);
  },
);

// What a television uses, without an account. Every television of a store shares its address.
export const promotionScreens = express.Router();
promotionScreens.post(
  '/start',
  rateLimit({ windowMs: 15 * 60_000, limit: 60 }),
  async (_req, res) => {
    const token = randomBytes(32).toString('base64url');
    await pool.query('DELETE FROM promotion_pairings WHERE expires_at<now()');
    for (;;) {
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const made = await pool.query(
        `INSERT INTO promotion_pairings(code,token_hash,expires_at)
         VALUES($1,$2,now()+make_interval(mins => $3)) ON CONFLICT(code) DO NOTHING`,
        [code, digest(token), PAIRING_MINUTES],
      );
      if (made.rowCount) return void res.json({ code, token });
    }
  },
);
promotionScreens.post(
  '/status',
  rateLimit({ windowMs: 15 * 60_000, limit: 2000 }),
  async (req, res) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(req.body);
    const row = (
      await pool.query(
        'SELECT branch_id FROM promotion_pairings WHERE token_hash=$1 AND expires_at>now()',
        [digest(token)],
      )
    ).rows[0];
    res.json({ status: !row ? 'expired' : row.branch_id ? 'linked' : 'waiting', ...row });
  },
);
promotionScreens.get('/promotions', async (req, res) => {
  const branch = z.uuid().parse(req.query.branch_id),
    token = /^Screen ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1];
  const unlinked = () =>
    new AppError('SCREEN_UNLINKED', 'Esta televisión ya no está vinculada.', 401);
  if (!token) throw unlinked();
  res.json(
    await transaction(branch, async (db) => {
      const screen = (
        await db.query(
          `SELECT s.id,s.orders,b.name AS branch,
             CASE WHEN s.test_at>now()-interval '1 minute' THEN s.test_at::text END AS test,coalesce(s.last_seen_at<now()-interval '1 minute',true) AS stale
           FROM promotion_screens s JOIN branches b ON b.id=s.branch_id AND b.active
           WHERE s.token_hash=$1`,
          [digest(token)],
        )
      ).rows[0];
      if (!screen) throw unlinked();
      if (screen.stale)
        await db.query('UPDATE promotion_screens SET last_seen_at=now() WHERE id=$1', [screen.id]);
      // Customers see this screen: of an order only its number leaves the server. It is shown until
      // someone in the store accepts or rejects it; an old one is not announced when turning on.
      const orders = screen.orders
        ? (
            await db.query(
              `SELECT number FROM delivery_orders
               WHERE status='new' AND created_at>now()-interval '10 minutes' ORDER BY number`,
            )
          ).rows.map((o) => o.number)
        : [];
      return {
        branch: screen.branch,
        promotions: await list(db, branch),
        orders,
        test: screen.test,
      };
    }),
  );
});
