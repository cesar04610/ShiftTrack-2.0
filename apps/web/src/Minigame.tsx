import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Award,
  Check,
  Clock,
  Coffee,
  Crown,
  Flame,
  Gamepad2,
  Maximize2,
  Minimize2,
  Package,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Sparkles,
  Star,
  Store,
  Trophy,
  Truck,
  Users,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import { money, type User } from '../../../packages/domain/index.js';
import { hasOnlineSession, request } from './api';
import {
  CHARACTER_ROSTER,
  DEFAULT_TEAM,
  WORLD_H,
  WORLD_W,
  applyZoneToCashier,
  assignCashierTask,
  createInitialState,
  detectZoneAt,
  findCashierAt,
  formatShiftClock,
  stepGame,
  type CashierTaskKind,
  type CharacterId,
  type GameMode,
  type GameState,
  type SoundCue,
} from './minigame-engine';
import { NintendoMusicPlayer } from './minigame-music';
import { drawStore, type CanvasInteraction } from './minigame-renderer';
import juanPortrait from './assets/characters/juan.webp';
import mariaPortrait from './assets/characters/maria.webp';
import mateoPortrait from './assets/characters/mateo.webp';
import pedroPortrait from './assets/characters/pedro.webp';
import sofiaPortrait from './assets/characters/sofia.webp';
import tomasPortrait from './assets/characters/tomas.webp';

const CHARACTER_PORTRAITS: Record<CharacterId, string> = {
  sofia: sofiaPortrait,
  maria: mariaPortrait,
  mateo: mateoPortrait,
  pedro: pedroPortrait,
  juan: juanPortrait,
  tomas: tomasPortrait,
};

type LeaderboardRow = {
  rank: number;
  id: string;
  user_id: string;
  user_name: string;
  user_role: string;
  user_active: boolean;
  mode: GameMode;
  score: number;
  customers_served: number;
  sales_cents: string;
  grade: string;
  duration_seconds: number;
  max_combo: number;
  suppliers_received: number;
  played_at: string;
  games_played: number;
};

type RecentRow = {
  id: string;
  user_id: string;
  user_name: string;
  user_role: string;
  mode: GameMode;
  score: number;
  customers_served: number;
  grade: string;
  played_at: string;
};

type BoardResponse = {
  branch_id: string;
  branch_name: string;
  mode: GameMode;
  leaderboard: LeaderboardRow[];
  personal: LeaderboardRow | null;
  recent: RecentRow[];
  best_by_mode: Record<GameMode, { best_score: number; games_played: number }>;
};

type QueuedScore = {
  branch_id: string;
  id: string;
  mode: GameMode;
  score: number;
  customers_served: number;
  sales_cents: number;
  grade: '' | 'S' | 'A' | 'B' | 'C' | 'D';
  duration_seconds: number;
  max_combo: number;
  suppliers_received: number;
};

type HudSnapshot = {
  status: GameState['status'];
  score: number;
  salesCents: number;
  customersServed: number;
  customersLost: number;
  suppliersReceived: number;
  messesCleaned: number;
  combo: number;
  maxCombo: number;
  streak: number;
  stock: number;
  cleanliness: number;
  messCount: number;
  timeLeft: number;
  elapsed: number;
  shiftClock: string;
  rushActive: boolean;
  rushSecondsLeft: number;
  boostActive: boolean;
  boostSecondsLeft: number;
  supplierActive: boolean;
  supplierCompany: string;
  supplierTimeLeft: number;
  selectedCashier: number;
  grade: GameState['grade'];
  banner: GameState['banner'];
  cashiers: Array<{
    id: number;
    name: string;
    color: string;
    specialty: GameState['cashiers'][number]['specialty'];
    task: CashierTaskKind;
    registerIndex: number;
    moving: boolean;
  }>;
};

const ROLE_LABELS: Record<string, string> = {
  superadmin: 'Súper admin',
  admin: 'Admin',
  employee: 'Empleado',
};

const QUEUE_KEY = 'shifttrack-minigame-pending-v1';
const TEAM_KEY = 'shifttrack-minigame-team-v1';

function readSavedTeam(): CharacterId[] {
  try {
    const raw = localStorage.getItem(TEAM_KEY);
    if (!raw) return [...DEFAULT_TEAM];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_TEAM];
    const valid = parsed.filter((id): id is CharacterId =>
      CHARACTER_ROSTER.some((c) => c.id === id),
    );
    const unique = [...new Set(valid)].slice(0, 3);
    return unique.length === 3 ? unique : [...DEFAULT_TEAM];
  } catch {
    return [...DEFAULT_TEAM];
  }
}

function writeSavedTeam(team: CharacterId[]) {
  try {
    localStorage.setItem(TEAM_KEY, JSON.stringify(team));
  } catch {
    /* Storage optional */
  }
}

function cacheKey(branchId: string, mode: GameMode) {
  return `shifttrack-minigame-board-v1:${branchId}:${mode}`;
}

function readQueuedScores(): QueuedScore[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueuedScores(items: QueuedScore[]) {
  try {
    if (items.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
    else localStorage.removeItem(QUEUE_KEY);
  } catch {
    /* Storage optional */
  }
}

function readCachedBoard(branchId: string, mode: GameMode): BoardResponse | null {
  try {
    const raw = localStorage.getItem(cacheKey(branchId, mode));
    return raw ? (JSON.parse(raw) as BoardResponse) : null;
  } catch {
    return null;
  }
}

function writeCachedBoard(branchId: string, mode: GameMode, data: BoardResponse) {
  try {
    localStorage.setItem(cacheKey(branchId, mode), JSON.stringify(data));
  } catch {
    /* Storage optional */
  }
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const mm = Math.floor(s / 60);
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function formatRelativeDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (diffMin < 1) return 'ahora';
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `hace ${diffHr} h`;
  return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
}

function snapshotHud(s: GameState): HudSnapshot {
  return {
    status: s.status,
    score: s.score,
    salesCents: s.salesCents,
    customersServed: s.customersServed,
    customersLost: s.customersLost,
    suppliersReceived: s.suppliersReceived,
    messesCleaned: s.messesCleaned,
    combo: s.combo,
    maxCombo: s.maxCombo,
    streak: s.streak,
    stock: Math.round(s.stock),
    cleanliness: Math.round(s.cleanliness),
    messCount: s.messes.length,
    timeLeft: s.timeLeft,
    elapsed: s.elapsed,
    shiftClock: formatShiftClock(s),
    rushActive: s.rushTimeLeft > 0,
    rushSecondsLeft: Math.ceil(s.rushTimeLeft),
    boostActive: s.boostTimeLeft > 0,
    boostSecondsLeft: Math.ceil(s.boostTimeLeft),
    supplierActive: s.supplier.active,
    supplierCompany: s.supplier.company,
    supplierTimeLeft: Math.ceil(s.supplier.timeLeft),
    selectedCashier: s.selectedCashier,
    grade: s.grade,
    banner: s.banner ? { ...s.banner } : null,
    cashiers: s.cashiers.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      specialty: c.specialty,
      task: c.task,
      registerIndex: c.registerIndex,
      moving: c.moving,
    })),
  };
}

// Lightweight synthesized Web Audio SFX (zero external assets, respects mute toggle)
class SoundPlayer {
  private ctx: AudioContext | null = null;

  private ensure(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => undefined);
    }
    return this.ctx;
  }

  private tone(freq: number, dur: number, type: OscillatorType, gainVal: number, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  play(cue: SoundCue) {
    try {
      if (cue === 'assign') {
        this.tone(440, 0.055, 'triangle', 0.05);
      } else if (cue === 'checkout') {
        this.tone(660, 0.08, 'sine', 0.07, 0);
        this.tone(990, 0.13, 'sine', 0.07, 0.06);
      } else if (cue === 'combo_up') {
        this.tone(587, 0.08, 'triangle', 0.075, 0);
        this.tone(784, 0.09, 'triangle', 0.075, 0.07);
        this.tone(1174, 0.18, 'sine', 0.08, 0.14);
      } else if (cue === 'clean') {
        this.tone(540, 0.07, 'sine', 0.06, 0);
        this.tone(720, 0.07, 'sine', 0.06, 0.055);
        this.tone(960, 0.1, 'sine', 0.055, 0.11);
      } else if (cue === 'restock') {
        this.tone(480, 0.07, 'triangle', 0.06, 0);
        this.tone(640, 0.09, 'triangle', 0.06, 0.06);
      } else if (cue === 'supplier_arrive') {
        this.tone(587, 0.12, 'triangle', 0.08, 0);
        this.tone(880, 0.18, 'triangle', 0.08, 0.12);
      } else if (cue === 'supplier_done') {
        this.tone(523, 0.09, 'sine', 0.07, 0);
        this.tone(659, 0.09, 'sine', 0.07, 0.08);
        this.tone(784, 0.09, 'sine', 0.07, 0.16);
        this.tone(1046, 0.2, 'sine', 0.08, 0.24);
      } else if (cue === 'rush') {
        this.tone(440, 0.1, 'sawtooth', 0.045, 0);
        this.tone(554, 0.1, 'sawtooth', 0.045, 0.1);
        this.tone(659, 0.16, 'sawtooth', 0.045, 0.2);
      } else if (cue === 'boost') {
        this.tone(523, 0.07, 'triangle', 0.075, 0);
        this.tone(659, 0.07, 'triangle', 0.075, 0.055);
        this.tone(784, 0.08, 'triangle', 0.075, 0.11);
        this.tone(1046, 0.1, 'sine', 0.085, 0.165);
        this.tone(1318, 0.18, 'sine', 0.085, 0.22);
      } else if (cue === 'slip') {
        this.tone(720, 0.08, 'sine', 0.065, 0);
        this.tone(420, 0.09, 'sine', 0.065, 0.06);
        this.tone(150, 0.14, 'triangle', 0.08, 0.13);
      } else if (cue === 'angry') {
        this.tone(240, 0.14, 'sawtooth', 0.06, 0);
        this.tone(175, 0.2, 'sawtooth', 0.06, 0.11);
      } else if (cue === 'finish') {
        this.tone(523, 0.12, 'triangle', 0.08, 0);
        this.tone(659, 0.12, 'triangle', 0.08, 0.11);
        this.tone(784, 0.14, 'triangle', 0.08, 0.22);
        this.tone(1046, 0.28, 'triangle', 0.09, 0.34);
      }
    } catch {
      /* Ignore audio errors if blocked by browser policy */
    }
  }
}

export default function Minigame({
  user,
  branchId,
  branchName,
  online,
}: {
  user: User;
  branchId: string;
  branchName: string;
  online: boolean;
}) {
  const branchNameRef = useRef(branchName);
  branchNameRef.current = branchName;
  const [selectedTeam, setSelectedTeam] = useState<CharacterId[]>(() => readSavedTeam());
  const selectedTeamRef = useRef<CharacterId[]>(selectedTeam);
  selectedTeamRef.current = selectedTeam;
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const gameRef = useRef<GameState>(createInitialState('shift', 'morning', 'idle', selectedTeam));
  const [hud, setHud] = useState<HudSnapshot>(() => snapshotHud(gameRef.current));

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const interactionRef = useRef<CanvasInteraction>({ drag: null, ripple: null });
  const dragOriginRef = useRef<{
    pointerId: number;
    cashierId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const soundRef = useRef<SoundPlayer | null>(null);
  const musicRef = useRef<NintendoMusicPlayer | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const [board, setBoard] = useState<BoardResponse | null>(() =>
    branchId ? readCachedBoard(branchId, 'shift') : null,
  );
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState('');
  const [saveState, setSaveState] = useState<
    | { kind: 'idle' }
    | { kind: 'saving' }
    | { kind: 'saved'; personalBest: boolean; branchRecord: boolean; rank: number | null }
    | { kind: 'offline' }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });
  const submittedMatchRef = useRef<string>('');

  const loadBoard = useCallback(async () => {
    if (!branchId) return;
    const cached = readCachedBoard(branchId, 'shift');
    if (cached) setBoard(cached);
    if (!online || !hasOnlineSession()) return;
    setBoardLoading(true);
    setBoardError('');
    try {
      const res = (await request(
        `/minigame/leaderboard?branch_id=${encodeURIComponent(branchId)}&mode=shift`,
      )) as BoardResponse;
      setBoard(res);
      writeCachedBoard(branchId, 'shift', res);
    } catch (err) {
      setBoardError((err as Error).message || 'No se pudo cargar la tabla de puntuaciones.');
    } finally {
      setBoardLoading(false);
    }
  }, [branchId, online]);

  // Flush any offline-queued scores when back online
  useEffect(() => {
    if (!branchId || !online || !hasOnlineSession()) return;
    const queued = readQueuedScores();
    const mine = queued.filter((q) => q.branch_id === branchId);
    if (!mine.length) return;
    let cancelled = false;
    (async () => {
      const remaining = [...queued];
      for (const item of mine) {
        try {
          await request('/minigame/scores', item);
          const idx = remaining.findIndex((r) => r.id === item.id);
          if (idx >= 0) remaining.splice(idx, 1);
        } catch {
          break;
        }
      }
      writeQueuedScores(remaining);
      if (!cancelled) loadBoard();
    })();
    return () => {
      cancelled = true;
    };
  }, [branchId, online, loadBoard]);

  useEffect(() => {
    loadBoard();
  }, [loadBoard]);

  const submitScore = useCallback(
    async (finished: GameState) => {
      if (!branchId) return;
      if (submittedMatchRef.current === finished.matchId) return;
      submittedMatchRef.current = finished.matchId;

      const payload: QueuedScore = {
        branch_id: branchId,
        id: finished.matchId,
        mode: 'shift',
        score: finished.score,
        customers_served: finished.customersServed,
        sales_cents: finished.salesCents,
        grade: finished.grade,
        duration_seconds: Math.max(1, Math.round(finished.elapsed)),
        max_combo: finished.maxCombo,
        suppliers_received: finished.suppliersReceived,
      };

      if (!online || !hasOnlineSession()) {
        const current = readQueuedScores();
        if (!current.some((item) => item.id === payload.id)) {
          writeQueuedScores([...current, payload]);
        }
        setSaveState({ kind: 'offline' });
        return;
      }

      setSaveState({ kind: 'saving' });
      try {
        const res = await request('/minigame/scores', payload);
        setBoard(res);
        writeCachedBoard(branchId, 'shift', res);
        setSaveState({
          kind: 'saved',
          personalBest: !!res.is_personal_best,
          branchRecord: !!res.is_branch_record,
          rank: res.personal?.rank ?? null,
        });
      } catch (err) {
        const current = readQueuedScores();
        if (!current.some((item) => item.id === payload.id)) {
          writeQueuedScores([...current, payload]);
        }
        setSaveState({
          kind: 'error',
          message: (err as Error).message || 'Se guardó localmente para enviarlo al reconectar.',
        });
      }
    },
    [branchId, online],
  );

  // Main 60fps loop
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let hudTimer = 0;

    const renderFrame = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;

      const state = gameRef.current;
      const prevStatus = state.status;
      if (state.status === 'playing') {
        stepGame(state, dt);
      }

      if (state.soundQueue.length > 0) {
        const cues = state.soundQueue.splice(0, state.soundQueue.length);
        if (!mutedRef.current) {
          if (!soundRef.current) soundRef.current = new SoundPlayer();
          for (const cue of cues) soundRef.current.play(cue);
        }
      }

      if (state.status === 'playing') {
        musicRef.current?.setExcited(state.rushTimeLeft > 0 || state.boostTimeLeft > 0);
      }

      if (prevStatus === 'playing' && state.status === 'finished') {
        interactionRef.current.drag = null;
        dragOriginRef.current = null;
        musicRef.current?.stop();
        setHud(snapshotHud(state));
        submitScore(state);
      } else {
        hudTimer += dt;
        if (hudTimer >= 0.08) {
          hudTimer = 0;
          setHud(snapshotHud(state));
        }
      }

      const interaction = interactionRef.current;
      if (interaction.ripple) {
        interaction.ripple.age += dt;
        if (interaction.ripple.age >= 0.42) interaction.ripple = null;
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = WORLD_W * dpr;
        const targetH = WORLD_H * dpr;
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);
          const accent =
            getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() ||
            '#059669';
          drawStore(ctx, state, accent, branchNameRef.current, interaction);
          ctx.restore();
        }
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [submitScore]);

  // Keep Nintendo music synced with mute button, tab visibility, and unmount cleanup
  useEffect(() => {
    musicRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        musicRef.current?.pause();
      } else if (gameRef.current.status === 'playing') {
        musicRef.current?.start();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      musicRef.current?.dispose();
      musicRef.current = null;
    };
  }, []);

  const ensureMusicPlaying = useCallback(() => {
    if (!musicRef.current) musicRef.current = new NintendoMusicPlayer();
    musicRef.current.setMuted(mutedRef.current);
    musicRef.current.start();
  }, []);

  const toggleTeamMember = useCallback((charId: CharacterId) => {
    setSelectedTeam((prev) => {
      let next: CharacterId[];
      if (prev.includes(charId)) {
        next = prev.filter((id) => id !== charId);
      } else if (prev.length < 3) {
        next = [...prev, charId];
      } else {
        // Effortless 1-tap swap when 3 are already chosen: keep first 2, swap the 3rd
        next = [...prev.slice(0, 2), charId];
      }
      if (next.length === 3) {
        writeSavedTeam(next);
        if (gameRef.current.status === 'idle') {
          const preview = createInitialState('shift', 'morning', 'idle', next);
          gameRef.current = preview;
          setHud(snapshotHud(preview));
        }
      }
      return next;
    });
  }, []);

  const startGame = useCallback(() => {
    if (selectedTeamRef.current.length !== 3) return;
    setSaveState({ kind: 'idle' });
    interactionRef.current = { drag: null, ripple: null };
    dragOriginRef.current = null;
    const fresh = createInitialState('shift', 'morning', 'playing', selectedTeamRef.current);
    gameRef.current = fresh;
    setHud(snapshotHud(fresh));
    ensureMusicPlaying();
  }, [ensureMusicPlaying]);

  const openTeamPicker = useCallback(() => {
    musicRef.current?.stop();
    interactionRef.current = { drag: null, ripple: null };
    dragOriginRef.current = null;
    const idleState = createInitialState('shift', 'morning', 'idle', selectedTeamRef.current);
    gameRef.current = idleState;
    setHud(snapshotHud(idleState));
  }, []);

  const togglePause = useCallback(() => {
    const s = gameRef.current;
    if (s.status === 'playing') {
      s.status = 'paused';
      interactionRef.current.drag = null;
      dragOriginRef.current = null;
      musicRef.current?.pause();
      setHud(snapshotHud(s));
    } else if (s.status === 'paused') {
      s.status = 'playing';
      ensureMusicPlaying();
      setHud(snapshotHud(s));
    }
  }, [ensureMusicPlaying]);

  const selectCashier = useCallback((id: number) => {
    gameRef.current.selectedCashier = id;
    setHud(snapshotHud(gameRef.current));
  }, []);

  const sendCashier = useCallback((cashierId: number, task: CashierTaskKind) => {
    gameRef.current.selectedCashier = cashierId;
    assignCashierTask(gameRef.current, cashierId, task);
    setHud(snapshotHud(gameRef.current));
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const el = stageRef.current;
    if (!el) return;
    const entering = !isFullscreen;
    if (entering) {
      setIsFullscreen(true);
      try {
        if (typeof el.requestFullscreen === 'function' && !document.fullscreenElement) {
          await el.requestFullscreen();
        }
        const orient = screen.orientation as
          (ScreenOrientation & { lock?: (mode: string) => Promise<void> }) | undefined;
        if (orient?.lock && window.matchMedia?.('(pointer: coarse)').matches) {
          await orient.lock('landscape').catch(() => undefined);
        }
      } catch {
        /* Fallback to CSS fixed fullscreen on browsers like iOS Safari */
      }
    } else {
      setIsFullscreen(false);
      try {
        if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
          await document.exitFullscreen();
        }
        const orient = screen.orientation as
          (ScreenOrientation & { unlock?: () => void }) | undefined;
        orient?.unlock?.();
      } catch {
        /* Ignore exit errors */
      }
    }
  }, [isFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen((prev) => (prev ? false : prev));
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isFullscreen]);

  // Optional keyboard shortcuts on desktop
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape' && isFullscreen && !document.fullscreenElement) {
        setIsFullscreen(false);
        return;
      }
      const state = gameRef.current;
      if (e.code === 'Space' && (state.status === 'playing' || state.status === 'paused')) {
        e.preventDefault();
        togglePause();
        return;
      }
      if (state.status !== 'playing') return;
      if (e.key === '1') selectCashier(0);
      else if (e.key === '2') selectCashier(1);
      else if (e.key === '3') selectCashier(2);
      else if (e.key.toLowerCase() === 'q') sendCashier(state.selectedCashier, 'register');
      else if (e.key.toLowerCase() === 'w') sendCashier(state.selectedCashier, 'restock');
      else if (e.key.toLowerCase() === 'e') sendCashier(state.selectedCashier, 'clean');
      else if (e.key.toLowerCase() === 'r' && state.supplier.active)
        sendCashier(state.selectedCashier, 'supplier');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, selectCashier, sendCashier, togglePause]);

  function pointerToWorld(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * WORLD_W,
      y: ((e.clientY - rect.top) / rect.height) * WORLD_H,
    };
  }

  function onCanvasPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const state = gameRef.current;
    if (state.status !== 'playing') return;
    const pt = pointerToWorld(e);
    if (!pt) return;

    // 1. Touching/clicking a cashier selects them AND starts a drag-and-drop gesture
    const hitCashier = findCashierAt(state, pt.x, pt.y, 40);
    if (hitCashier) {
      state.selectedCashier = hitCashier.id;
      interactionRef.current.ripple = {
        x: hitCashier.x,
        y: hitCashier.y + 8,
        color: hitCashier.color,
        age: 0,
      };
      dragOriginRef.current = {
        pointerId: e.pointerId,
        cashierId: hitCashier.id,
        startX: pt.x,
        startY: pt.y,
      };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setHud(snapshotHud(state));
      return;
    }

    // 2. Touching/clicking any store zone dispatches the currently selected cashier there
    const zone = detectZoneAt(state, pt.x, pt.y);
    if (zone && applyZoneToCashier(state, state.selectedCashier, zone)) {
      const selected = state.cashiers[state.selectedCashier];
      interactionRef.current.ripple = {
        x: pt.x,
        y: pt.y,
        color: selected?.color || '#059669',
        age: 0,
      };
      setHud(snapshotHud(state));
    }
  }

  function onCanvasPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const origin = dragOriginRef.current;
    const state = gameRef.current;
    if (!origin || origin.pointerId !== e.pointerId || state.status !== 'playing') return;
    const pt = pointerToWorld(e);
    if (!pt) return;
    if (
      !interactionRef.current.drag &&
      Math.hypot(pt.x - origin.startX, pt.y - origin.startY) < 12
    ) {
      return;
    }
    interactionRef.current.drag = {
      cashierId: origin.cashierId,
      x: pt.x,
      y: pt.y,
      zone: detectZoneAt(state, pt.x, pt.y),
    };
  }

  function finishDrag(e: React.PointerEvent<HTMLCanvasElement>, apply: boolean) {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) return;
    const drag = interactionRef.current.drag;
    dragOriginRef.current = null;
    interactionRef.current.drag = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (apply && drag?.zone && gameRef.current.status === 'playing') {
      const state = gameRef.current;
      if (applyZoneToCashier(state, drag.cashierId, drag.zone)) {
        const cashier = state.cashiers[drag.cashierId];
        interactionRef.current.ripple = {
          x: drag.x,
          y: drag.y,
          color: cashier?.color || '#059669',
          age: 0,
        };
        setHud(snapshotHud(state));
      }
    }
  }

  // Next rival motivator on finish screen ("¡Te faltaron solo X pts para superar a Y!")
  const nextRival =
    hud.status === 'finished' && board?.leaderboard?.length
      ? [...board.leaderboard]
          .reverse()
          .find((row) => row.user_id !== user.id && row.score > hud.score)
      : null;

  const pendingOfflineCount = readQueuedScores().filter((q) => q.branch_id === branchId).length;
  const overlayOpen = hud.status === 'idle' || hud.status === 'finished';

  return (
    <div className="minigame-layout">
      <div ref={stageRef} className={`minigame-stage ${isFullscreen ? 'is-fullscreen' : ''}`}>
        {/* Compact Arcade HUD bar (fixed single row on desktop, 2 compact rows on mobile) */}
        <div
          className={`mg-hud ${hud.rushActive ? 'rush-active' : ''} ${hud.supplierActive ? 'supplier-active' : ''} ${hud.boostActive ? 'boost-active' : ''}`}
        >
          <div className="mg-hud-group">
            <div className={`mg-pill ${hud.rushActive ? 'rush' : ''}`}>
              <Clock size={14} />
              <span>
                <span className="mg-hide-sm">{hud.shiftClock} · </span>
                <strong>{formatTimer(hud.timeLeft)}</strong>
              </span>
            </div>

            <div
              className={`mg-pill score ${hud.combo >= 3 ? 'hot' : ''}`}
              title="Mantén surtido y limpieza ≥ 60% para subir la racha hasta x5"
            >
              <Trophy size={14} />
              <strong>{hud.score.toLocaleString('es-MX')}</strong>
              <small className="mg-hide-sm">pts</small>
              {hud.combo > 1 && <span className="mg-combo">x{hud.combo}</span>}
            </div>

            <div className="mg-pill subtle mg-hide-md">
              <span>{money(BigInt(hud.salesCents))}</span>
            </div>
          </div>

          <div className="mg-meters">
            <div className={`mg-meter ${hud.stock < 35 ? 'danger' : ''}`}>
              <div className="mg-meter-label">
                <Package size={13} />
                <span>Surtido</span>
                <strong>{hud.stock}%</strong>
              </div>
              <div className="mg-meter-track">
                <div className="mg-meter-fill stock" style={{ width: `${hud.stock}%` }} />
              </div>
            </div>

            <div className={`mg-meter ${hud.cleanliness < 30 ? 'danger' : ''}`}>
              <div className="mg-meter-label">
                <Sparkles size={13} />
                <span>Limpieza</span>
                <strong>
                  {hud.cleanliness}%{hud.messCount > 0 ? ` (${hud.messCount})` : ''}
                </strong>
              </div>
              <div className="mg-meter-track">
                <div className="mg-meter-fill clean" style={{ width: `${hud.cleanliness}%` }} />
              </div>
            </div>
          </div>

          <div className="mg-hud-actions">
            <button
              type="button"
              className="secondary mg-icon-btn"
              title={muted ? 'Activar sonido' : 'Silenciar sonido'}
              aria-label={muted ? 'Activar sonido' : 'Silenciar sonido'}
              onClick={() => setMuted((m) => !m)}
            >
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            {(hud.status === 'playing' || hud.status === 'paused') && (
              <>
                <button
                  type="button"
                  className="secondary mg-icon-btn"
                  title={hud.status === 'paused' ? 'Reanudar (Espacio)' : 'Pausar (Espacio)'}
                  aria-label={hud.status === 'paused' ? 'Reanudar' : 'Pausar'}
                  onClick={togglePause}
                >
                  {hud.status === 'paused' ? <Play size={15} /> : <Pause size={15} />}
                </button>
                <button
                  type="button"
                  className="secondary mg-icon-btn"
                  title="Reiniciar partida"
                  aria-label="Reiniciar partida"
                  onClick={startGame}
                >
                  <RotateCcw size={15} />
                </button>
              </>
            )}
            <button
              type="button"
              className="secondary mg-icon-btn"
              title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              onClick={toggleFullscreen}
            >
              {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          </div>
        </div>

        {/* Pure Interactive Game Canvas (Touch / Drag / Click) */}
        <div className={`mg-canvas-wrap ${overlayOpen ? 'has-overlay' : ''}`}>
          <canvas
            ref={canvasRef}
            className={`mg-canvas ${hud.status === 'playing' ? 'playing' : ''}`}
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={(e) => finishDrag(e, true)}
            onPointerCancel={(e) => finishDrag(e, false)}
            aria-label="Pantalla de juego interactiva Hora Pico"
          />

          {/* Floating live event chips (never shift HUD or canvas layout!) */}
          {hud.status === 'playing' &&
            (hud.boostActive || hud.rushActive || hud.supplierActive) && (
              <div className="mg-live-chips">
                {hud.boostActive && (
                  <span className="mg-live-chip boost">
                    <Coffee size={12} /> Café Express {hud.boostSecondsLeft}s
                  </span>
                )}
                {hud.rushActive && (
                  <span className="mg-live-chip rush">
                    <Flame size={12} /> Hora Pico {hud.rushSecondsLeft}s
                  </span>
                )}
                {hud.supplierActive && (
                  <button
                    type="button"
                    className="mg-live-chip supplier"
                    onClick={() => sendCashier(hud.selectedCashier, 'supplier')}
                    title={`Enviar a ${hud.cashiers[hud.selectedCashier]?.name ?? 'cajero'} a recibir proveedor`}
                  >
                    <Truck size={12} /> Proveedor {hud.supplierTimeLeft}s · ¡Recibir!
                  </button>
                )}
              </div>
            )}

          {hud.banner && hud.status === 'playing' && (
            <div className={`mg-banner ${hud.banner.tone}`}>{hud.banner.text}</div>
          )}

          {/* Start Screen Overlay — pick 3 characters from the 6-person roster */}
          {hud.status === 'idle' && (
            <div className="mg-overlay">
              <div className="mg-overlay-card mg-roster-card">
                <div className="mg-title-row">
                  <div className="mg-title-icon">
                    <Gamepad2 size={22} />
                  </div>
                  <div className="mg-title-meta">
                    <h2>Hora Pico en Mostrador</h2>
                    <p>
                      Elige 3 personajes · Atender da más puntos; surte y limpia para no perder
                      clientes
                    </p>
                  </div>
                  <span
                    className={`mg-team-count ${selectedTeam.length === 3 ? 'ready' : 'pending'}`}
                    title="Personajes elegidos para tu turno"
                  >
                    {selectedTeam.length > 0 ? (
                      <span className="mg-team-minis" aria-hidden="true">
                        {selectedTeam.map((id) => (
                          <img
                            key={id}
                            src={CHARACTER_PORTRAITS[id]}
                            alt=""
                            className="mg-team-mini"
                          />
                        ))}
                      </span>
                    ) : (
                      <Users size={13} />
                    )}
                    <span>{selectedTeam.length}/3</span>
                  </span>
                </div>

                <div className="mg-roster-grid" role="group" aria-label="Selección de 3 personajes">
                  {CHARACTER_ROSTER.map((char) => {
                    const isPicked = selectedTeam.includes(char.id);
                    const renderDots = (val: number, color: string) => (
                      <span className="mg-skill-bars" aria-label={`${val} de 5`}>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <i
                            key={n}
                            className={n <= val ? 'on' : ''}
                            style={n <= val ? { background: color } : undefined}
                          />
                        ))}
                      </span>
                    );
                    return (
                      <button
                        key={char.id}
                        type="button"
                        className={`mg-char-card ${isPicked ? 'picked' : ''} ${char.star ? 'star' : ''}`}
                        style={isPicked ? { borderColor: char.color } : undefined}
                        aria-pressed={isPicked}
                        onClick={() => toggleTeamMember(char.id)}
                      >
                        <div className="mg-char-head">
                          <span
                            className="mg-char-portrait-wrap"
                            style={isPicked ? { borderColor: char.color } : undefined}
                          >
                            <img
                              src={CHARACTER_PORTRAITS[char.id]}
                              alt={char.name}
                              className="mg-char-portrait"
                              loading="eager"
                              decoding="async"
                            />
                            {isPicked && (
                              <span className="mg-char-check" style={{ background: char.color }}>
                                <Check size={10} strokeWidth={3} />
                              </span>
                            )}
                          </span>
                          <div className="mg-char-info">
                            <div className="mg-char-name">
                              <strong>{char.name}</strong>
                              {char.star && (
                                <span className="mg-star-tag" title="Mejor en habilidades">
                                  <Star size={9} fill="currentColor" /> Top
                                </span>
                              )}
                            </div>
                            <div className="mg-char-skills">
                              <div>
                                <span>📦 Rell.</span>
                                {renderDots(char.skills.restock, '#d97706')}
                              </div>
                              <div>
                                <span>🧹 Limp.</span>
                                {renderDots(char.skills.clean, '#0284c7')}
                              </div>
                              <div>
                                <span>🏪 Aten.</span>
                                {renderDots(char.skills.checkout, '#059669')}
                              </div>
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  className="primary mg-start-btn"
                  disabled={selectedTeam.length !== 3}
                  onClick={startGame}
                >
                  <Play size={18} />
                  {selectedTeam.length === 3
                    ? '¡Abrir la tienda!'
                    : `Elige ${3 - selectedTeam.length} personaje${3 - selectedTeam.length === 1 ? '' : 's'} más`}
                </button>
              </div>
            </div>
          )}

          {/* Pause Overlay */}
          {hud.status === 'paused' && (
            <div className="mg-overlay">
              <div className="mg-overlay-card compact">
                <h3>Turno en pausa</h3>
                <p>Atiende el mostrador real con calma; tu partida sigue donde quedó.</p>
                <div className="mg-overlay-actions">
                  <button type="button" className="primary" onClick={togglePause}>
                    <Play size={16} />
                    Continuar
                  </button>
                  <button type="button" className="secondary" onClick={startGame}>
                    <RotateCcw size={16} />
                    Reiniciar
                  </button>
                  <button type="button" className="secondary" onClick={openTeamPicker}>
                    <Users size={16} />
                    Equipo
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Finished / Corte del Turno Overlay */}
          {hud.status === 'finished' && (
            <div className="mg-overlay">
              <div className="mg-overlay-card">
                <div className="mg-finish-head">
                  <div className={`mg-grade grade-${hud.grade.toLowerCase()}`}>{hud.grade}</div>
                  <div>
                    <p className="mg-finish-kicker">Corte del turno</p>
                    <h3>{hud.score.toLocaleString('es-MX')} puntos</h3>
                    <div className="mg-badges-row">
                      {saveState.kind === 'saved' && saveState.branchRecord && (
                        <span className="mg-record-badge crown">
                          <Crown size={13} /> ¡#1 de {branchName || 'la sucursal'}!
                        </span>
                      )}
                      {saveState.kind === 'saved' &&
                        saveState.personalBest &&
                        !saveState.branchRecord && (
                          <span className="mg-record-badge best">
                            <Award size={13} /> ¡Nuevo récord personal!
                          </span>
                        )}
                      {saveState.kind === 'saved' && saveState.rank && (
                        <span className="mg-record-badge neutral">
                          Puesto #{saveState.rank} en la sucursal
                        </span>
                      )}
                      {saveState.kind === 'saving' && (
                        <span className="mg-record-badge neutral">Guardando puntaje…</span>
                      )}
                      {saveState.kind === 'offline' && (
                        <span className="mg-record-badge warn">
                          <WifiOff size={13} /> Guardado local; se subirá al conectar.
                        </span>
                      )}
                      {saveState.kind === 'error' && (
                        <span className="mg-record-badge warn">{saveState.message}</span>
                      )}
                    </div>
                  </div>
                </div>

                {nextRival && (
                  <div className="mg-rival-banner">
                    <Flame size={15} />
                    <span>
                      ¡Te faltaron solo{' '}
                      <strong>{(nextRival.score - hud.score).toLocaleString('es-MX')} pts</strong>{' '}
                      para superar a <strong>{nextRival.user_name}</strong> (#{nextRival.rank})!
                    </span>
                  </div>
                )}

                <div className="mg-summary-grid">
                  <div>
                    <span>Atendidos</span>
                    <strong>{hud.customersServed}</strong>
                  </div>
                  <div>
                    <span>Perdidos</span>
                    <strong>{hud.customersLost}</strong>
                  </div>
                  <div>
                    <span>Venta</span>
                    <strong>{money(BigInt(hud.salesCents))}</strong>
                  </div>
                  <div>
                    <span>Racha máx.</span>
                    <strong>x{hud.maxCombo}</strong>
                  </div>
                  <div>
                    <span>Limpiezas</span>
                    <strong>{hud.messesCleaned}</strong>
                  </div>
                  <div>
                    <span>Proveedores</span>
                    <strong>{hud.suppliersReceived}</strong>
                  </div>
                </div>

                <div className="mg-overlay-actions">
                  <button type="button" className="primary mg-replay-btn" onClick={startGame}>
                    <RotateCcw size={16} />
                    ¡Jugar otra vez!
                  </button>
                  <button type="button" className="secondary" onClick={openTeamPicker}>
                    <Users size={16} />
                    Cambiar equipo
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {isFullscreen && (
          <div className="mg-rotate-hint" aria-live="polite">
            <Smartphone size={14} className="mg-rotate-icon" />
            <span>Gira tu celular en horizontal para aprovechar toda la pantalla</span>
          </div>
        )}
      </div>

      {/* Branch Leaderboard Sidebar */}
      <aside className="mg-leaderboard-card">
        <div className="mg-lb-head">
          <div>
            <h3>
              <Trophy size={18} /> Récords de {branchName || 'la sucursal'}
            </h3>
            <p>Compite con todo el equipo: empleados y administradores.</p>
          </div>
          <button
            type="button"
            className="secondary mg-icon-btn"
            title="Actualizar tabla"
            aria-label="Actualizar tabla"
            disabled={boardLoading || !online}
            onClick={loadBoard}
          >
            <RefreshCw size={15} className={boardLoading ? 'spin' : ''} />
          </button>
        </div>

        {!branchId && (
          <div className="mg-lb-notice">
            <Store size={14} />
            <span>
              Crea o selecciona una sucursal en <strong>Configuración</strong> para guardar y ver
              los récords del equipo.
            </span>
          </div>
        )}
        {!online && (
          <div className="mg-lb-notice">
            <WifiOff size={14} />
            <span>
              Sin conexión. Mostrando última tabla guardada
              {pendingOfflineCount > 0 ? ` (${pendingOfflineCount} por enviar)` : ''}.
            </span>
          </div>
        )}
        {boardError && <div className="mg-lb-notice error">{boardError}</div>}

        {/* Personal best highlight */}
        <div className="mg-personal-box">
          <div>
            <small>Tu mejor puntaje</small>
            <strong>
              {board?.personal
                ? `${board.personal.score.toLocaleString('es-MX')} pts`
                : 'Sin partidas aún'}
            </strong>
          </div>
          {board?.personal && (
            <div className="mg-personal-rank">
              <span>#{board.personal.rank}</span>
              <small>{board.personal.games_played} partidas</small>
            </div>
          )}
        </div>

        {/* Top leaderboard rows */}
        <div className="mg-lb-list">
          {board?.leaderboard?.length ? (
            board.leaderboard.map((row) => {
              const isMe = row.user_id === user.id;
              const medal =
                row.rank === 1
                  ? '🥇'
                  : row.rank === 2
                    ? '🥈'
                    : row.rank === 3
                      ? '🥉'
                      : `#${row.rank}`;
              return (
                <div key={row.user_id} className={`mg-lb-row ${isMe ? 'me' : ''}`}>
                  <span className={`mg-lb-rank rank-${row.rank}`}>{medal}</span>
                  <div className="mg-lb-player">
                    <strong>
                      {row.user_name}
                      {isMe ? ' (Tú)' : ''}
                    </strong>
                    <small>
                      {ROLE_LABELS[row.user_role] || row.user_role} · {row.customers_served}{' '}
                      clientes
                      {row.grade ? ` · Nota ${row.grade}` : ''}
                    </small>
                  </div>
                  <div className="mg-lb-score">
                    <strong>{row.score.toLocaleString('es-MX')}</strong>
                    <small>pts</small>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="mg-lb-empty">
              <Crown size={24} />
              <p>Todavía no hay puntajes. ¡Juega la primera partida y toma el #1!</p>
            </div>
          )}
        </div>

        {/* Recent activity feed */}
        {board?.recent && board.recent.length > 0 && (
          <div className="mg-recent">
            <h4>Últimas partidas</h4>
            <ul>
              {board.recent.slice(0, 5).map((r) => (
                <li key={r.id}>
                  <span>
                    <strong>{r.user_name}</strong> · {r.score.toLocaleString('es-MX')} pts
                    {r.grade ? ` (${r.grade})` : ''}
                  </span>
                  <small>{formatRelativeDate(r.played_at)}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}
