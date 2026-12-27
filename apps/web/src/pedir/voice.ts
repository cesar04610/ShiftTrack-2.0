// Listening and speaking for the assistant. The browser's own dictation is not used: it turns
// itself off at the first pause and on iPhone it stops answering after the first time, so the
// phone records what is said and notices by itself when the person finished.

// How long a pause ends what someone is saying: long enough to think of the next product.
const PAUSE = 1400,
  // Nobody said anything: the microphone does not stay open.
  NOBODY = 10_000,
  LONGEST = 30_000,
  // Shorter than this is a cough or a door.
  SHORTEST = 200;

export const canRecord = () =>
  !!navigator.mediaDevices?.getUserMedia &&
  typeof MediaRecorder !== 'undefined' &&
  typeof AudioContext !== 'undefined' &&
  !!recordingType();
const recordingType = () =>
  ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );

// Decides, from how loud each moment is, whether someone is talking. The background noise of a
// street or a television is learned as it goes.
export function speechDetector() {
  let floor = 0.01,
    spoken = 0,
    quiet = 0,
    total = 0;
  return (level: number, ms: number): 'waiting' | 'talking' | 'done' | 'nobody' => {
    total += ms;
    const loud = level > Math.max(0.015, floor * 2.5);
    if (loud) {
      spoken += ms;
      quiet = 0;
      // A constant noise stops counting as a voice after some seconds.
      floor += (level - floor) * Math.min(1, ms / 15_000);
    } else {
      quiet += ms;
      floor += (level - floor) * Math.min(1, ms / 500);
      if (spoken < SHORTEST && quiet > 400) spoken = 0;
    }
    const heard = spoken >= SHORTEST;
    if (heard && (quiet >= PAUSE || total >= LONGEST)) return 'done';
    if (!heard && total >= NOBODY) return 'nobody';
    return heard ? 'talking' : 'waiting';
  };
}

export class Microphone {
  private stream?: MediaStream;
  private context?: AudioContext;
  private stopNow?: (send: boolean) => void;

  // Must be called from a tap, or iPhone does not allow the sound.
  async open() {
    this.context ??= new AudioContext();
    void this.context.resume();
    if (!this.stream?.getTracks().every((t) => t.readyState === 'live'))
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
  }

  // One turn of the customer: resolves with the recording, or null if nobody spoke.
  listen(onTalking: () => void): Promise<Blob | null> {
    const stream = this.stream!,
      context = this.context!;
    return new Promise((resolve) => {
      const type = recordingType()!,
        recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 }),
        source = context.createMediaStreamSource(stream),
        analyser = context.createAnalyser(),
        samples = new Float32Array(1024),
        parts: Blob[] = [],
        detect = speechDetector();
      analyser.fftSize = 1024;
      source.connect(analyser);
      let last = performance.now(),
        send = false,
        ended = false;
      const finish = (keep: boolean) => {
        if (ended) return;
        ended = true;
        send = keep;
        clearInterval(timer);
        source.disconnect();
        this.stopNow = undefined;
        if (recorder.state === 'inactive') resolve(null);
        else recorder.stop();
      };
      this.stopNow = finish;
      recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
      recorder.onstop = () => {
        finish(false);
        resolve(send && parts.length ? new Blob(parts, { type: type.split(';')[0] }) : null);
      };
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const now = performance.now(),
          level = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length),
          state = detect(level, now - last);
        last = now;
        if (state === 'talking') onTalking();
        if (state === 'done') finish(true);
        if (state === 'nobody') finish(false);
      }, 50);
      recorder.start();
    });
  }
  // «Ya terminé»: sends what was said without waiting for the pause.
  finish() {
    this.stopNow?.(true);
  }
  cancel() {
    this.stopNow?.(false);
  }
  close() {
    this.cancel();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
    void this.context?.close();
    this.context = undefined;
  }
}

const synth = () => window.speechSynthesis as SpeechSynthesis | undefined;
const voice = () => {
  const spanish =
    synth()
      ?.getVoices()
      .filter((v) => /^es/i.test(v.lang)) ?? [];
  return spanish.find((v) => /^es[-_]MX/i.test(v.lang)) ?? spanish[0];
};
// iPhone only speaks if the first time comes from a tap.
export function allowSpeech() {
  synth()?.speak(new SpeechSynthesisUtterance(''));
}
export const hush = () => synth()?.cancel();
// Resolves when it finishes, is interrupted, or the phone never reports the end.
export function say(text: string): Promise<void> {
  return new Promise((resolve) => {
    const s = synth();
    if (!s) return resolve();
    s.cancel();
    const u = new SpeechSynthesisUtterance(text),
      limit = setTimeout(resolve, 4000 + text.length * 110),
      end = () => {
        clearTimeout(limit);
        resolve();
      };
    u.lang = 'es-MX';
    const v = voice();
    if (v) u.voice = v;
    u.onend = end;
    u.onerror = end;
    s.speak(u);
  });
}
