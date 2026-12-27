import { lightCurve, MODEL_SIDE, readCutout, type Cutout } from './cutout';

const SIDE = 700;
// The work is done a little larger, because the product is cropped from it.
const WORK = 1400;
const MARGIN = 0.05;
// A slow phone with a slow connection downloads the model (8 MB) only the first time.
const PATIENCE = 90_000;
export type Prepared = {
  // The photo as taken, with better light.
  plain: Blob;
  // Only the product, on white; null when this phone could not do it or found no product.
  cut: Blob | null;
  reliable: boolean;
};

function canvas(width: number, height: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  const paint = c.getContext('2d', { willReadFrequently: true })!;
  paint.imageSmoothingQuality = 'high';
  return { c, paint };
}
const jpeg = (c: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(Error('JPEG'))), 'image/jpeg', 0.88),
  );
function findProduct(photo: HTMLCanvasElement): Promise<Cutout | null> {
  const { paint } = canvas(MODEL_SIDE, MODEL_SIDE);
  paint.drawImage(photo, 0, 0, MODEL_SIDE, MODEL_SIDE);
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Cutout | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('TIMEOUT')), PATIENCE);
    worker.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      clearTimeout(timer);
      resolve(data && readCutout(data));
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      reject(Error(e.message));
    };
    worker.postMessage(paint.getImageData(0, 0, MODEL_SIDE, MODEL_SIDE).data);
  }).finally(() => worker.terminate());
}
function lighten(target: HTMLCanvasElement, counts?: Uint8ClampedArray) {
  const paint = target.getContext('2d')!,
    image = paint.getImageData(0, 0, target.width, target.height),
    data = image.data,
    curve = lightCurve(data, (i) => !counts || counts[i * 4 + 3] >= 128);
  for (let i = 0; i < data.length; i += 4)
    for (let c = 0; c < 3; c++) data[i + c] = curve[data[i + c]];
  paint.putImageData(image, 0, 0);
}

export async function preparePhoto(file: Blob): Promise<Prepared> {
  const bitmap = await createImageBitmap(file),
    scale = Math.min(1, WORK / Math.max(bitmap.width, bitmap.height)),
    { c: photo, paint } = canvas(bitmap.width * scale, bitmap.height * scale);
  paint.fillStyle = '#fff';
  paint.fillRect(0, 0, photo.width, photo.height);
  paint.drawImage(bitmap, 0, 0, photo.width, photo.height);
  bitmap.close();
  const found = await findProduct(photo).catch((e) => {
    console.warn('No se pudo quitar el fondo:', e);
    return null;
  });

  const fit = Math.min(1, SIDE / Math.max(photo.width, photo.height)),
    whole = canvas(photo.width * fit, photo.height * fit);
  whole.paint.drawImage(photo, 0, 0, whole.c.width, whole.c.height);
  lighten(whole.c);
  const plain = await jpeg(whole.c);
  if (!found) return { plain, cut: null, reliable: false };

  // The product, centred in a white square and as large as it fits.
  const box = {
      x: found.box.x * photo.width,
      y: found.box.y * photo.height,
      width: found.box.width * photo.width,
      height: found.box.height * photo.height,
    },
    inner = SIDE * (1 - 2 * MARGIN),
    zoom = Math.min(2, inner / Math.max(box.width, box.height)),
    left = (SIDE - box.width * zoom) / 2 - box.x * zoom,
    top = (SIDE - box.height * zoom) / 2 - box.y * zoom,
    place = [left, top, photo.width * zoom, photo.height * zoom] as const;
  const mask = canvas(MODEL_SIDE, MODEL_SIDE),
    points = mask.paint.createImageData(MODEL_SIDE, MODEL_SIDE);
  for (let i = 0; i < found.alpha.length; i++) points.data[i * 4 + 3] = found.alpha[i];
  mask.paint.putImageData(points, 0, 0);
  const shape = canvas(SIDE, SIDE);
  shape.paint.drawImage(mask.c, ...place);
  const product = canvas(SIDE, SIDE);
  product.paint.drawImage(photo, ...place);
  lighten(product.c, shape.paint.getImageData(0, 0, SIDE, SIDE).data);
  product.paint.globalCompositeOperation = 'destination-in';
  product.paint.drawImage(shape.c, 0, 0);
  product.paint.globalCompositeOperation = 'destination-over';
  product.paint.fillStyle = '#fff';
  product.paint.fillRect(0, 0, SIDE, SIDE);
  return { plain, cut: await jpeg(product.c), reliable: found.reliable };
}
