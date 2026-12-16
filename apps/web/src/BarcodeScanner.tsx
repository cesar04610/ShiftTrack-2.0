import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Flashlight, FlashlightOff, X } from 'lucide-react';

// Reads product barcodes with the phone camera. Chrome on Android has a built-in reader
// (BarcodeDetector); elsewhere, such as Safari on iPhone, a JavaScript reader is loaded only when
// the camera opens, so the computer screen never downloads it.
export type ScanResult = { ok: boolean; text: string };
type Detect = (video: HTMLVideoElement) => Promise<string | null>;

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'];
// The same code is ignored for a moment, so holding the product in front of the camera adds
// it once; showing it again after that adds another piece.
const SAME_CODE_MS = 1800,
  ANY_CODE_MS = 600;

async function nativeReader(): Promise<Detect | null> {
  const Detector = (window as any).BarcodeDetector;
  if (!Detector) return null;
  try {
    const supported: string[] = await Detector.getSupportedFormats();
    const formats = FORMATS.filter((f) => supported.includes(f));
    if (!formats.includes('ean_13')) return null;
    const detector = new Detector({ formats });
    return async (video) => {
      const found = await detector.detect(video);
      return found[0]?.rawValue ?? null;
    };
  } catch {
    return null;
  }
}
async function scriptReader(): Promise<Detect> {
  const z = await import('@zxing/library');
  const reader = new z.MultiFormatReader();
  const hints = new Map();
  hints.set(z.DecodeHintType.POSSIBLE_FORMATS, [
    z.BarcodeFormat.EAN_13,
    z.BarcodeFormat.EAN_8,
    z.BarcodeFormat.UPC_A,
    z.BarcodeFormat.UPC_E,
    z.BarcodeFormat.CODE_128,
    z.BarcodeFormat.CODE_39,
  ]);
  hints.set(z.DecodeHintType.TRY_HARDER, true);
  reader.setHints(hints);
  const canvas = document.createElement('canvas'),
    context = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (video) => {
    const width = video.videoWidth,
      height = video.videoHeight;
    if (!width || !height) return null;
    // Only the band in the middle of the frame, where the guide is, scaled down: faster and
    // enough for a barcode held in front of the camera.
    const cropW = width,
      cropH = Math.round(height * 0.5),
      scale = Math.min(1, 800 / cropW);
    canvas.width = Math.round(cropW * scale);
    canvas.height = Math.round(cropH * scale);
    context.drawImage(
      video,
      0,
      (height - cropH) / 2,
      cropW,
      cropH,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const luminance = new Uint8ClampedArray(canvas.width * canvas.height);
    for (let i = 0, j = 0; i < data.length; i += 4, j++)
      luminance[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    try {
      const source = new z.RGBLuminanceSource(luminance, canvas.width, canvas.height);
      return reader.decodeWithState(new z.BinaryBitmap(new z.HybridBinarizer(source))).getText();
    } catch {
      return null;
    } finally {
      reader.reset();
    }
  };
}

// A short beep and a vibration confirm each read without looking at the screen.
let audio: AudioContext | null = null;
function feedback(ok: boolean) {
  try {
    navigator.vibrate?.(ok ? 60 : [40, 60, 40]);
    audio ??= new AudioContext();
    const tone = audio.createOscillator(),
      gain = audio.createGain();
    tone.frequency.value = ok ? 1250 : 330;
    gain.gain.value = 0.08;
    tone.connect(gain).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + (ok ? 0.08 : 0.22));
  } catch {
    /* Sound and vibration are optional. */
  }
}

function cameraError(error: any) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
    return 'La cámara solo funciona cuando Mostrador se abre con https.';
  if (error?.name === 'NotAllowedError')
    return 'No hay permiso para usar la cámara. Permítelo en los ajustes del navegador para este sitio y vuelve a intentarlo.';
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError')
    return 'No se encontró una cámara en este teléfono.';
  if (error?.name === 'NotReadableError')
    return 'Otra aplicación está usando la cámara. Ciérrala y vuelve a intentarlo.';
  return 'No se pudo abrir la cámara.';
}

export default function BarcodeScanner({
  onCode,
  onClose,
  footer,
}: {
  onCode: (code: string) => ScanResult;
  onClose: () => void;
  footer: ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null),
    handler = useRef(onCode);
  handler.current = onCode;
  const [status, setStatus] = useState<'starting' | 'ready' | 'error'>('starting'),
    [error, setError] = useState(''),
    [last, setLast] = useState<(ScanResult & { at: number }) | null>(null),
    [torch, setTorch] = useState<boolean | null>(null),
    track = useRef<MediaStreamTrack | null>(null);

  useEffect(() => {
    let stopped = false,
      stream: MediaStream | null = null,
      timer = 0;
    const seen = { code: '', at: 0 };
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('insecure');
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const element = video.current!;
        element.srcObject = stream;
        await element.play().catch(() => {});
        track.current = stream.getVideoTracks()[0] ?? null;
        const capabilities: any = track.current?.getCapabilities?.() ?? {};
        if (capabilities.torch) setTorch(false);
        // Continuous autofocus helps with small barcodes when the phone supports it.
        if (capabilities.focusMode?.includes?.('continuous'))
          track
            .current!.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] })
            .catch(() => {});
        const detect = (await nativeReader()) ?? (await scriptReader());
        if (stopped) return;
        setStatus('ready');
        const loop = async () => {
          if (stopped) return;
          let code: string | null = null;
          if (element.readyState >= 2 && !document.hidden)
            code = await detect(element).catch(() => null);
          const now = Date.now();
          if (
            code &&
            now - seen.at > ANY_CODE_MS &&
            (code !== seen.code || now - seen.at > SAME_CODE_MS)
          ) {
            seen.code = code;
            seen.at = now;
            const result = handler.current(code);
            feedback(result.ok);
            setLast({ ...result, at: now });
          } else if (code === seen.code) seen.at = Math.max(seen.at, now - SAME_CODE_MS + 400);
          if (!stopped) timer = window.setTimeout(loop, 120);
        };
        loop();
      } catch (e) {
        if (stopped) return;
        setStatus('error');
        setError(cameraError(e));
      }
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      track.current = null;
    };
  }, []);

  async function toggleTorch() {
    if (!track.current || torch === null) return;
    try {
      await track.current.applyConstraints({ advanced: [{ torch: !torch } as any] });
      setTorch(!torch);
    } catch {
      setTorch(null);
    }
  }
  const recent = last && Date.now() - last.at < 4000 ? last : null;
  return (
    <div className="m-scanner" role="dialog" aria-modal="true" aria-label="Escanear con la cámara">
      <video ref={video} playsInline muted aria-hidden="true" />
      <div className="m-scanner-top">
        <button type="button" className="m-round" aria-label="Cerrar cámara" onClick={onClose}>
          <X size={24} />
        </button>
        {torch !== null && (
          <button
            type="button"
            className="m-round"
            aria-label={torch ? 'Apagar linterna' : 'Encender linterna'}
            aria-pressed={torch}
            onClick={toggleTorch}
          >
            {torch ? <FlashlightOff size={22} /> : <Flashlight size={22} />}
          </button>
        )}
      </div>
      {status !== 'error' && (
        <div className="m-scanner-guide" aria-hidden="true">
          <span />
        </div>
      )}
      <div className="m-scanner-message" role="status" aria-live="polite">
        {status === 'starting' && <p>Abriendo cámara…</p>}
        {status === 'error' && <p className="m-scan-error">{error}</p>}
        {status === 'ready' &&
          (recent ? (
            <p key={recent.at} className={recent.ok ? 'm-scan-ok' : 'm-scan-error'}>
              {recent.text}
            </p>
          ) : (
            <p>Apunta al código de barras del producto</p>
          ))}
      </div>
      <div className="m-scanner-footer">{footer}</div>
    </div>
  );
}
