import express from 'express';
import type pg from 'pg';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { AppError, assert } from '../../../packages/domain/index.js';
import { writeAudit } from './audit-detail.js';
import { context, transaction } from './db.js';
import { identity } from './security.js';
import { mediaDir } from './storage.js';

// The photo of a product, so customers see what they are ordering. The phone already removed the
// background and reduced it; here it is only checked and stored in two sizes. Anyone of the branch
// may change it, like the rest of the product.
const SIDE = 700;
const SMALL = 200;
const folder = (branch: string) => `${mediaDir}/products/${branch}`;
const files = (branch: string, photo: string) => [
  `${folder(branch)}/${photo}.webp`,
  `${folder(branch)}/${photo}-small.webp`,
];
const remove = (branch: string, photo: string) =>
  Promise.all(files(branch, photo).map((file) => unlink(file).catch(() => {})));
// Where the pages read it; /small is the one for lists.
export const photoPath = (branch: string, photo: string | null) =>
  photo ? `/api/v1/product-photos/${branch}/${photo}` : null;

async function lockedProduct(db: pg.PoolClient, id: string) {
  const row = (
    await db.query(
      'SELECT id,clave,description,active,photo_id FROM products WHERE id=$1 FOR UPDATE',
      [id],
    )
  ).rows[0];
  assert(row?.active, 'NOT_FOUND', 'Este producto ya no está en el catálogo.', 404);
  return row;
}
async function resized(file: Buffer, side: number, quality: number) {
  return sharp(file, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' })
    .webp({ quality })
    .toBuffer();
}

// For the backup: the large size is the one kept, the small one is made from it again.
export const readPhoto = (branch: string, photo: string) =>
  readFile(files(branch, photo)[0]).catch((e) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
export async function recoverPhoto(branch: string, photo: string, large: Buffer) {
  const small = await resized(large, SMALL, 72);
  const [largeFile, smallFile] = files(branch, photo);
  await mkdir(folder(branch), { recursive: true, mode: 0o700 });
  await writeFile(smallFile, small, { mode: 0o600 });
  await writeFile(largeFile, large, { mode: 0o600 });
}

export const productPhotos = express.Router();
// Which products have a photo, apart from the catalog so that a new photo does not make every
// register download the catalog again.
productPhotos.get('/products/photos', async (req, res) => {
  const user = await identity(req.headers.authorization),
    branch = await context(user, req.query.branch_id as string, true);
  res.json(
    await transaction(branch.id, async (db) => ({
      photos: Object.fromEntries(
        (
          await db.query('SELECT id,photo_id FROM products WHERE active AND photo_id IS NOT NULL')
        ).rows.map((r) => [r.id, photoPath(branch.id, r.photo_id)]),
      ),
    })),
  );
});
productPhotos.post(
  '/products/:id/photo',
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '6mb' }),
  async (req, res) => {
    const user = await identity(req.headers.authorization),
      branch = await context(user, req.query.branch_id as string),
      id = z.uuid().parse(req.params.id);
    let large: Buffer, small: Buffer;
    try {
      const { format } = await sharp(req.body, { limitInputPixels: 40_000_000 }).metadata();
      if (!['jpeg', 'png', 'webp'].includes(format || '')) throw Error();
      large = await resized(req.body, SIDE, 78);
      small = await resized(large, SMALL, 72);
    } catch {
      throw new AppError('INVALID_IMAGE', 'Imagen inválida. Usa JPG, PNG o WebP.', 400);
    }
    const photo = randomUUID(),
      [largeFile, smallFile] = files(branch.id, photo);
    let previous: string | null;
    try {
      previous = await transaction(branch.id, async (db) => {
        const product = await lockedProduct(db, id);
        await mkdir(folder(branch.id), { recursive: true, mode: 0o700 });
        await writeFile(largeFile, large, { flag: 'wx', mode: 0o600 });
        await writeFile(smallFile, small, { flag: 'wx', mode: 0o600 });
        await db.query('UPDATE products SET photo_id=$2 WHERE id=$1', [id, photo]);
        await writeAudit(db, branch.id, user.id, 'product.photo', {
          product_id: id,
          clave: product.clave,
          description: product.description,
          replaced: !!product.photo_id,
        });
        return product.photo_id;
      });
    } catch (e) {
      await remove(branch.id, photo);
      throw e;
    }
    if (previous) await remove(branch.id, previous);
    res.json({ id, photo: photoPath(branch.id, photo) });
  },
);
productPhotos.post('/products/:id/photo/delete', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const input = z.object({ branch_id: z.string().optional() }).strict().parse(req.body);
  const branch = await context(user, input.branch_id),
    id = z.uuid().parse(req.params.id);
  const previous = await transaction(branch.id, async (db) => {
    const product = await lockedProduct(db, id);
    if (!product.photo_id) return null;
    await db.query('UPDATE products SET photo_id=NULL WHERE id=$1', [id]);
    await writeAudit(db, branch.id, user.id, 'product.photo.delete', {
      product_id: id,
      clave: product.clave,
      description: product.description,
    });
    return product.photo_id as string;
  });
  if (previous) await remove(branch.id, previous);
  res.json({ id, photo: null });
});
// Shown to customers without an account. Its name is random and changes with every new photo, so it
// is kept by the browser and never asked again.
productPhotos.get(
  ['/product-photos/:branch/:photo', '/product-photos/:branch/:photo/small'],
  async (req, res) => {
    const { branch, photo } = z.object({ branch: z.uuid(), photo: z.uuid() }).parse(req.params);
    const [large, small] = files(branch, photo);
    const file = await readFile(req.path.endsWith('/small') ? small : large).catch((e) => {
      if (e.code === 'ENOENT') throw new AppError('NOT_FOUND', 'Foto no encontrada.', 404);
      throw e;
    });
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(file);
  },
);
