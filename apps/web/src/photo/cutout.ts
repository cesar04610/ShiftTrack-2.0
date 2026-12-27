// What to do with the answer of the model: pure numbers, without a canvas, so tests can run it.
export const MODEL_SIDE = 320;
export type Box = { x: number; y: number; width: number; height: number };
export type Cutout = {
  // Opacity of each point, MODEL_SIDE by MODEL_SIDE.
  alpha: Uint8ClampedArray<ArrayBuffer>;
  // The product inside the photo, in fractions of its sides.
  box: Box;
  // Whether the cut can be proposed. A photo of only a part of the product, or a dark one, leaves
  // pieces of it out: then the photo keeps its background unless the person says otherwise.
  reliable: boolean;
};
const SOLID = 128;

export function readCutout(raw: ArrayLike<number>): Cutout | null {
  const side = MODEL_SIDE,
    alpha = new Uint8ClampedArray(side * side);
  let doubt = 0,
    solid = 0;
  for (let i = 0; i < alpha.length; i++) {
    const v = raw[i];
    if (v > 0.1 && v < 0.9) doubt++;
    // The faint halo goes and what is nearly sure becomes whole.
    alpha[i] = ((v - 0.25) / 0.5) * 255;
    if (alpha[i] >= SOLID) solid++;
  }
  if (solid < alpha.length * 0.01) return null;
  // A white label inside the product is not background: only what is reached from the border is.
  const outside = new Uint8Array(alpha.length),
    pending: number[] = [];
  const visit = (i: number) => {
    if (outside[i] || alpha[i] >= SOLID) return;
    outside[i] = 1;
    pending.push(i);
  };
  for (let i = 0; i < side; i++) {
    visit(i);
    visit((side - 1) * side + i);
    visit(i * side);
    visit(i * side + side - 1);
  }
  while (pending.length) {
    const i = pending.pop()!,
      x = i % side;
    if (x) visit(i - 1);
    if (x < side - 1) visit(i + 1);
    if (i >= side) visit(i - side);
    if (i < side * (side - 1)) visit(i + side);
  }
  let left = side,
    top = side,
    right = -1,
    bottom = -1,
    edge = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (!outside[i]) {
      if (alpha[i] < SOLID) alpha[i] = 255;
      const x = i % side,
        y = (i - x) / side;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (!x || !y || x === side - 1 || y === side - 1) edge++;
    }
  }
  return {
    alpha,
    box: {
      x: left / side,
      y: top / side,
      width: (right - left + 1) / side,
      height: (bottom - top + 1) / side,
    },
    reliable: doubt < solid * 0.25 && edge < side * 0.5,
  };
}

// Automatic light: the darkest and lightest tones of the product are stretched, and a dark photo is
// lifted. Each colour gets the same curve, so a red can stays red. Without AI.
export function lightCurve(pixels: ArrayLike<number>, counts: (pixel: number) => boolean) {
  const tones = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < pixels.length / 4; i++) {
    if (!counts(i)) continue;
    const at = i * 4;
    tones[Math.round(pixels[at] * 0.299 + pixels[at + 1] * 0.587 + pixels[at + 2] * 0.114)]++;
    total++;
  }
  const tone = (share: number) => {
    let sum = 0;
    for (let v = 0; v < 256; v++) if ((sum += tones[v]) >= total * share) return v;
    return 255;
  };
  // Never more than what a dim store needs: beyond that only the noise grows.
  const low = Math.min(tone(0.01), 50),
    high = Math.max(tone(0.99), 110),
    middle = Math.max(0.02, (tone(0.5) - low) / (high - low)),
    gamma = Math.min(1, Math.max(0.65, Math.log(0.45) / Math.log(Math.min(0.98, middle))));
  return Uint8ClampedArray.from(
    { length: 256 },
    (_, v) => 255 * Math.pow(Math.min(1, Math.max(0, (v - low) / (high - low))), gamma),
  );
}
