// Finds the product in a photo, on the device itself: nothing is sent to any service. It runs in a
// worker so the screen keeps answering, and ends after each photo to give its memory back.
// Model: U²-Netp (Apache 2.0, see u2netp.LICENSE). Runtime: ONNX Runtime Web (MIT).
import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import runtime from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import model from './u2netp.onnx?url';
import { MODEL_SIDE } from './cutout';

env.wasm.numThreads = 1;
env.wasm.wasmPaths = { wasm: runtime };

async function find(data: Uint8ClampedArray) {
  const points = MODEL_SIDE * MODEL_SIDE,
    input = new Float32Array(points * 3),
    // The normalisation the model was trained with.
    mean = [0.485, 0.456, 0.406],
    spread = [0.229, 0.224, 0.225];
  let brightest = 1;
  for (let i = 0; i < points * 4; i++) if (i % 4 < 3) brightest = Math.max(brightest, data[i]);
  for (let i = 0; i < points; i++)
    for (let c = 0; c < 3; c++)
      input[c * points + i] = (data[i * 4 + c] / brightest - mean[c]) / spread[c];
  const session = await InferenceSession.create(model);
  const result = await session.run({
    [session.inputNames[0]]: new Tensor('float32', input, [1, 3, MODEL_SIDE, MODEL_SIDE]),
  });
  return result[session.outputNames[0]].data;
}
self.onmessage = ({ data }: MessageEvent<Uint8ClampedArray>) =>
  find(data).then(
    (cut) => self.postMessage(cut),
    // Null: this phone cannot run it, or the model could not be downloaded.
    (e) => {
      console.warn('No se pudo quitar el fondo:', e);
      self.postMessage(null);
    },
  );
