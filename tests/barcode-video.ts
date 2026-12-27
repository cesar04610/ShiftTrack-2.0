import { writeFileSync } from 'node:fs';

// A Y4M video showing one EAN-13 barcode, for Chromium's fake camera
// (--use-file-for-fake-video-capture). The phone sale test scans it like a real product.
export function barcodeVideo(code: string, path: string) {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011'];
  L.push('0110001', '0101111', '0111011', '0110111', '0001011');
  const R = L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
  const G = R.map((p) => [...p].reverse().join(''));
  const parity = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG'];
  parity.push('LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL');
  const d = [...code].map(Number);
  let bits = '101';
  for (let i = 1; i < 7; i++) bits += (parity[d[0]][i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i < 13; i++) bits += R[d[i]];
  bits += '101';
  const width = 640,
    height = 480,
    module = 4,
    left = (width - bits.length * module) >> 1;
  const luma = Buffer.alloc(width * height, 235);
  for (let row = 150; row < 330; row++)
    for (let i = 0; i < bits.length; i++)
      if (bits[i] === '1')
        luma.fill(20, row * width + left + i * module, row * width + left + (i + 1) * module);
  const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma, chroma]);
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from(`YUV4MPEG2 W${width} H${height} F15:1 Ip A1:1 C420jpeg\n`),
      ...Array(15).fill(frame),
    ]),
  );
}
