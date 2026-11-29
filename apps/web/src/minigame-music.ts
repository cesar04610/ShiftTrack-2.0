// Cheerful Nintendo-inspired cozy shop background music (100% Web Audio API, zero external files)

const NOTE_FREQ: Record<string, number> = {
  G2: 98.0,
  A2: 110.0,
  B2: 123.47,
  C3: 130.81,
  D3: 146.83,
  E3: 164.81,
  F3: 174.61,
  G3: 196.0,
  A3: 220.0,
  B3: 246.94,
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  F4: 349.23,
  G4: 392.0,
  A4: 440.0,
  B4: 493.88,
  C5: 523.25,
  D5: 587.33,
  E5: 659.25,
  F5: 698.46,
  G5: 783.99,
  A5: 880.0,
};

// 64 eighth-note steps (16 bars of 2/4 or 8 bars of 4/4) — bright, cozy Nintendo shop groove!
// Section A (0..31): C -> G -> Am -> F -> Dm -> G -> C -> G
// Section B (32..63): F -> G -> Em -> Am -> Dm -> G -> C -> C (turnaround)
const MELODY: ReadonlyArray<string | null> = [
  // Bar 1-2 (C -> G)
  'E5',
  null,
  'G5',
  'E5',
  'C5',
  'D5',
  'E5',
  null,
  'D5',
  null,
  'G5',
  'D5',
  'B4',
  'C5',
  'D5',
  null,
  // Bar 3-4 (Am -> F)
  'C5',
  null,
  'E5',
  'C5',
  'A4',
  'B4',
  'C5',
  'D5',
  'C5',
  'A4',
  'F4',
  'A4',
  'C5',
  null,
  null,
  null,
  // Bar 5-6 (Dm -> G7)
  'D5',
  null,
  'F5',
  'D5',
  'A4',
  'D5',
  'F5',
  'E5',
  'D5',
  'B4',
  'G4',
  'B4',
  'D5',
  'E5',
  'F5',
  null,
  // Bar 7-8 (C -> G turnaround)
  'E5',
  'G5',
  'E5',
  'C5',
  'D5',
  'E5',
  'G5',
  null,
  'D5',
  null,
  'E5',
  'D5',
  'G4',
  null,
  'B4',
  'D5',
  // Bar 9-10 (F -> G)
  'F5',
  null,
  'A5',
  'G5',
  'F5',
  'E5',
  'D5',
  'C5',
  'D5',
  null,
  'G5',
  'F5',
  'E5',
  'D5',
  'B4',
  null,
  // Bar 11-12 (Em -> Am)
  'E5',
  null,
  'G5',
  'E5',
  'B4',
  'E5',
  'G5',
  null,
  'E5',
  'C5',
  'A4',
  'C5',
  'E5',
  'D5',
  'C5',
  null,
  // Bar 13-14 (Dm -> G7)
  'D5',
  'F5',
  'A5',
  'F5',
  'D5',
  'C5',
  'D5',
  'E5',
  'G5',
  null,
  'F5',
  'D5',
  'B4',
  'D5',
  'G4',
  'B4',
  // Bar 15-16 (C joyful resolve)
  'C5',
  null,
  'E5',
  'G5',
  'C5',
  'E5',
  'G5',
  'A5',
  'G5',
  'E5',
  'C5',
  null,
  'G4',
  null,
  null,
  null,
];

// Bouncy NES triangle bassline (64 steps)
const BASS: ReadonlyArray<string | null> = [
  // C / G
  'C3',
  null,
  'G3',
  null,
  'C3',
  null,
  'G3',
  null,
  'G2',
  null,
  'D3',
  null,
  'G2',
  null,
  'D3',
  null,
  // Am / F
  'A2',
  null,
  'E3',
  null,
  'A2',
  null,
  'E3',
  null,
  'F3',
  null,
  'C3',
  null,
  'F3',
  null,
  'C3',
  null,
  // Dm / G7
  'D3',
  null,
  'A3',
  null,
  'D3',
  null,
  'A3',
  null,
  'G2',
  null,
  'D3',
  null,
  'G2',
  null,
  'B2',
  null,
  // C / G
  'C3',
  null,
  'G3',
  null,
  'E3',
  null,
  'C3',
  null,
  'G2',
  null,
  'D3',
  null,
  'G2',
  'A2',
  'B2',
  null,
  // F / G
  'F3',
  null,
  'C3',
  null,
  'F3',
  null,
  'C3',
  null,
  'G2',
  null,
  'D3',
  null,
  'G2',
  null,
  'D3',
  null,
  // Em / Am
  'E3',
  null,
  'B2',
  null,
  'E3',
  null,
  'B2',
  null,
  'A2',
  null,
  'E3',
  null,
  'A2',
  null,
  'E3',
  null,
  // Dm / G7
  'D3',
  null,
  'A3',
  null,
  'D3',
  null,
  'A3',
  null,
  'G2',
  null,
  'D3',
  null,
  'G2',
  null,
  'B2',
  null,
  // C resolve
  'C3',
  null,
  'G3',
  null,
  'C3',
  null,
  'E3',
  null,
  'C3',
  null,
  'G2',
  null,
  'C3',
  null,
  null,
  null,
];

// Gentle off-beat chord shimmer (one note on every odd beat)
const HARMONY: ReadonlyArray<string | null> = [
  null,
  'G4',
  null,
  'C4',
  null,
  'G4',
  null,
  'E4',
  null,
  'B4',
  null,
  'G4',
  null,
  'B4',
  null,
  'G4',
  null,
  'E4',
  null,
  'C4',
  null,
  'E4',
  null,
  'A4',
  null,
  'C4',
  null,
  'A4',
  null,
  'F4',
  null,
  'A4',
  null,
  'A4',
  null,
  'F4',
  null,
  'A4',
  null,
  'F4',
  null,
  'F4',
  null,
  'D4',
  null,
  'G4',
  null,
  'B4',
  null,
  'G4',
  null,
  'E4',
  null,
  'G4',
  null,
  'C4',
  null,
  'B4',
  null,
  'G4',
  null,
  'D4',
  null,
  'G4',
  null,
  'C4',
  null,
  'A4',
  null,
  'C4',
  null,
  'A4',
  null,
  'B4',
  null,
  'G4',
  null,
  'B4',
  null,
  'G4',
  null,
  'B4',
  null,
  'G4',
  null,
  'B4',
  null,
  'E4',
  null,
  'E4',
  null,
  'C4',
  null,
  'E4',
  null,
  'A4',
  null,
  'A4',
  null,
  'F4',
  null,
  'A4',
  null,
  'F4',
  null,
  'D4',
  null,
  'G4',
  null,
  'F4',
  null,
  'D4',
  null,
  'G4',
  null,
  'E4',
  null,
  'G4',
  null,
  'E4',
  null,
  'E4',
  null,
  'G4',
  null,
  null,
  null,
  null,
];

export class NintendoMusicPlayer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private leadFilter: BiquadFilterNode | null = null;
  private timerId: number | null = null;
  private playing = false;
  private muted = false;
  private excited = false;
  private step = 0;
  private nextNoteTime = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.9;
      this.masterGain.connect(this.ctx.destination);

      // Warm low-pass filter keeps the retro square wave sweet and pleasant
      this.leadFilter = this.ctx.createBiquadFilter();
      this.leadFilter.type = 'lowpass';
      this.leadFilter.frequency.value = 2400;
      this.leadFilter.Q.value = 0.7;
      this.leadFilter.connect(this.masterGain);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => undefined);
    }
    return this.ctx;
  }

  private scheduleNote(
    freq: number,
    startTime: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    useFilter: boolean,
  ) {
    if (!this.ctx || !this.masterGain || !this.leadFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(volume, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(useFilter ? this.leadFilter : this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private tick = () => {
    if (!this.playing || !this.ctx) return;
    const stepSec = 60 / (this.excited ? 128 : 114) / 2; // eighth notes

    while (this.nextNoteTime < this.ctx.currentTime + 0.16) {
      const idx = this.step % MELODY.length;
      const t = this.nextNoteTime;

      const lead = MELODY[idx];
      if (lead && NOTE_FREQ[lead]) {
        this.scheduleNote(NOTE_FREQ[lead], t, stepSec * 0.88, 'square', 0.026, true);
      }

      const bass = BASS[idx];
      if (bass && NOTE_FREQ[bass]) {
        this.scheduleNote(NOTE_FREQ[bass], t, stepSec * 0.92, 'triangle', 0.055, false);
      }

      const harm = HARMONY[idx];
      if (harm && NOTE_FREQ[harm]) {
        this.scheduleNote(NOTE_FREQ[harm], t, stepSec * 0.7, 'triangle', 0.016, false);
      }

      this.nextNoteTime += stepSec;
      this.step = (this.step + 1) % MELODY.length;
    }
  };

  start() {
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (this.playing) return;
      this.playing = true;
      this.nextNoteTime = ctx.currentTime + 0.04;
      this.tick();
      this.timerId = window.setInterval(this.tick, 50);
    } catch {
      /* Ignore audio autoplay restrictions */
    }
  }

  pause() {
    this.playing = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  stop() {
    this.pause();
    this.step = 0;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.03);
    }
  }

  setExcited(excited: boolean) {
    this.excited = excited;
  }

  dispose() {
    this.stop();
    if (this.ctx) {
      this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.masterGain = null;
      this.leadFilter = null;
    }
  }
}
