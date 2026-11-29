import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Award,
  Clock,
  Crown,
  Flame,
  Gamepad2,
  Heart,
  Package,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Store,
  Trophy,
  Truck,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import { money, type User } from '../../../packages/domain/index.js';
import { hasOnlineSession, request } from './api';
import {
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
  type GameMode,
  type GameState,
  type ShiftPeriod,
  type SoundCue,
} from './minigame-engine';
import { drawStore, type CanvasInteraction } from './minigame-renderer';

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
  mode: GameMode;
  shiftPeriod: ShiftPeriod;
  score: number;
  salesCents: number;
  customersServed: number;
  customersLost: number;
  suppliersReceived: number;
  messesCleaned: number;
  combo: number;
  maxCombo: number;
  streak: number;
  lives: number;
  maxLives: number;
  stock: number;
  cleanliness: number;
  messCount: number;
  timeLeft: number;
  elapsed: number;
  shiftClock: string;
  wave: number;
  rushActive: boolean;
  rushSecondsLeft: number;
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
    mode: s.mode,
    shiftPeriod: s.shiftPeriod,
    score: s.score,
    salesCents: s.salesCents,
    customersServed: s.customersServed,
    customersLost: s.customersLost,
    suppliersReceived: s.suppliersReceived,
    messesCleaned: s.messesCleaned,
    combo: s.combo,
    maxCombo: s.maxCombo,
    streak: s.streak,
    lives: s.lives,
    maxLives: s.maxLives,
    stock: Math.round(s.stock),
    cleanliness: Math.round(s.cleanliness),
    messCount: s.messes.length,
    timeLeft: s.timeLeft,
    elapsed: s.elapsed,
    shiftClock: formatShiftClock(s),
    wave: s.wave,
    rushActive: s.rushTimeLeft > 0,
    rushSecondsLeft: Math.ceil(s.rushTimeLeft),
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
  const [selectedMode, setSelectedMode] = useState<GameMode>('shift');
  const [shiftPeriod, setShiftPeriod] = useState<ShiftPeriod>('morning');
  const [boardMode, setBoardMode] = useState<GameMode>('shift');
  const [muted, setMuted] = useState(false);

  const gameRef = useRef<GameState>(createInitialState('shift', 'morning', 'idle'));
  const [hud, setHud] = useState<HudSnapshot>(() => snapshotHud(gameRef.current));

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const interactionRef = useRef<CanvasInteraction>({ drag: null, ripple: null });
  const dragOriginRef = useRef<{
    pointerId: number;
    cashierId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const soundRef = useRef<SoundPlayer | null>(null);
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

  const loadBoard = useCallback(
    async (mode: GameMode) => {
      if (!branchId) return;
      const cached = readCachedBoard(branchId, mode);
      if (cached) setBoard(cached);
      if (!online || !hasOnlineSession()) return;
      setBoardLoading(true);
      setBoardError('');
      try {
        const res = (await request(
          `/minigame/leaderboard?branch_id=${encodeURIComponent(branchId)}&mode=${mode}`,
        )) as BoardResponse;
        setBoard(res);
        writeCachedBoard(branchId, mode, res);
      } catch (err) {
        setBoardError((err as Error).message || 'No se pudo cargar la tabla de puntuaciones.');
      } finally {
        setBoardLoading(false);
      }
    },
    [branchId, online],
  );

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
      if (!cancelled) loadBoard(boardMode);
    })();
    return () => {
      cancelled = true;
    };
  }, [branchId, online, boardMode, loadBoard]);

  useEffect(() => {
    loadBoard(boardMode);
  }, [boardMode, loadBoard]);

  const submitScore = useCallback(
    async (finished: GameState) => {
      if (!branchId) return;
      if (submittedMatchRef.current === finished.matchId) return;
      submittedMatchRef.current = finished.matchId;

      const payload: QueuedScore = {
        branch_id: branchId,
        id: finished.matchId,
        mode: finished.mode,
        score: finished.score,
        customers_served: finished.customersServed,
        sales_cents: finished.salesCents,
        grade: finished.grade,
        duration_seconds: Math.max(1, Math.round(finished.elapsed)),
        max_combo: finished.maxCombo,
        suppliers_received: finished.suppliersReceived,
      };

      setBoardMode(finished.mode);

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
        writeCachedBoard(branchId, finished.mode, res);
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

      if (prevStatus === 'playing' && state.status === 'finished') {
        interactionRef.current.drag = null;
        dragOriginRef.current = null;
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

  const startGame = useCallback(
    (mode: GameMode = selectedMode, period: ShiftPeriod = shiftPeriod) => {
      setSelectedMode(mode);
      setShiftPeriod(period);
      setBoardMode(mode);
      setSaveState({ kind: 'idle' });
      interactionRef.current = { drag: null, ripple: null };
      dragOriginRef.current = null;
      const fresh = createInitialState(mode, period, 'playing');
      gameRef.current = fresh;
      setHud(snapshotHud(fresh));
    },
    [selectedMode, shiftPeriod],
  );

  const togglePause = useCallback(() => {
    const s = gameRef.current;
    if (s.status === 'playing') {
      s.status = 'paused';
      interactionRef.current.drag = null;
      dragOriginRef.current = null;
      setHud(snapshotHud(s));
    } else if (s.status === 'paused') {
      s.status = 'playing';
      setHud(snapshotHud(s));
    }
  }, []);

  const selectCashier = useCallback((id: number) => {
    gameRef.current.selectedCashier = id;
    setHud(snapshotHud(gameRef.current));
  }, []);

  const sendCashier = useCallback((cashierId: number, task: CashierTaskKind) => {
    gameRef.current.selectedCashier = cashierId;
    assignCashierTask(gameRef.current, cashierId, task);
    setHud(snapshotHud(gameRef.current));
  }, []);

  // Optional keyboard shortcuts on desktop
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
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
  }, [selectCashier, sendCashier, togglePause]);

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
      <div className="minigame-stage">
        {/* Compact Arcade HUD bar (fixed single row on desktop, 2 compact rows on mobile) */}
        <div
          className={`mg-hud ${hud.rushActive ? 'rush-active' : ''} ${hud.supplierActive ? 'supplier-active' : ''}`}
        >
          <div className="mg-hud-group">
            {hud.mode === 'shift' ? (
              <div className={`mg-pill ${hud.rushActive ? 'rush' : ''}`}>
                <Clock size={14} />
                <span>
                  <span className="mg-hide-sm">{hud.shiftClock} · </span>
                  <strong>{formatTimer(hud.timeLeft)}</strong>
                </span>
              </div>
            ) : (
              <div className={`mg-pill ${hud.rushActive ? 'rush' : ''}`}>
                <Flame size={14} />
                <span>
                  <strong>O{hud.wave}</strong>
                </span>
                <span className="mg-hearts" aria-label={`${hud.lives} vidas restantes`}>
                  {Array.from({ length: hud.maxLives }, (_, i) => (
                    <Heart
                      key={i}
                      size={13}
                      fill={i < hud.lives ? '#ef4444' : 'none'}
                      color={i < hud.lives ? '#ef4444' : '#cbd5e1'}
                    />
                  ))}
                </span>
              </div>
            )}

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

            <div
              className={`mg-meter ${hud.cleanliness < 45 || hud.messCount >= 6 ? 'danger' : ''}`}
            >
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
                  onClick={() => startGame(hud.mode, hud.shiftPeriod)}
                >
                  <RotateCcw size={15} />
                </button>
              </>
            )}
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
          {hud.status === 'playing' && (hud.rushActive || hud.supplierActive) && (
            <div className="mg-live-chips">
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

          {/* Start Screen Overlay — simple, juicy, 3-second understanding */}
          {hud.status === 'idle' && (
            <div className="mg-overlay">
              <div className="mg-overlay-card">
                <div className="mg-title-row">
                  <div className="mg-title-icon">
                    <Gamepad2 size={24} />
                  </div>
                  <div>
                    <h2>Hora Pico en Mostrador</h2>
                    <p>¡Atiende a todos antes de que se vacíe o ensucie la tienda!</p>
                  </div>
                </div>

                <div className="mg-howto">
                  <div>
                    <strong>1. Toca o arrastra</strong>
                    <span>A Sofía 🏪, Mateo 📦 o Valeria 🧹</span>
                  </div>
                  <div>
                    <strong>2. Suéltalos en la tienda</strong>
                    <span>Cajas, anaqueles, manchas o proveedores</span>
                  </div>
                  <div>
                    <strong>3. Mantén la racha</strong>
                    <span>Surtido y limpieza ≥ 60% dan hasta x5</span>
                  </div>
                </div>

                <div className="mg-mode-grid">
                  <button
                    type="button"
                    className={`mg-mode-card ${selectedMode === 'shift' ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedMode('shift');
                      setBoardMode('shift');
                    }}
                  >
                    <div className="mg-mode-head">
                      <Clock size={17} />
                      <strong>Turno Completo</strong>
                    </div>
                    <small>2 min 30 s · Saca nota S en tu corte.</small>
                  </button>
                  <button
                    type="button"
                    className={`mg-mode-card ${selectedMode === 'endless' ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedMode('endless');
                      setBoardMode('endless');
                    }}
                  >
                    <div className="mg-mode-head">
                      <Flame size={17} />
                      <strong>Hora Pico Infinita</strong>
                    </div>
                    <small>5 vidas · Oleadas sin fin por el #1.</small>
                  </button>
                </div>

                {selectedMode === 'shift' && (
                  <div className="mg-shift-toggle">
                    <span>Turno:</span>
                    <button
                      type="button"
                      className={shiftPeriod === 'morning' ? 'selected' : 'secondary'}
                      onClick={() => setShiftPeriod('morning')}
                    >
                      ☀️ Mañana
                    </button>
                    <button
                      type="button"
                      className={shiftPeriod === 'afternoon' ? 'selected' : 'secondary'}
                      onClick={() => setShiftPeriod('afternoon')}
                    >
                      🌙 Tarde
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className="primary mg-start-btn"
                  onClick={() => startGame(selectedMode, shiftPeriod)}
                >
                  <Play size={18} />
                  ¡Abrir la tienda!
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
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => startGame(hud.mode, hud.shiftPeriod)}
                  >
                    <RotateCcw size={16} />
                    Reiniciar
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
                    <p className="mg-finish-kicker">
                      {hud.mode === 'shift'
                        ? 'Corte del turno'
                        : `Fin de Hora Pico · Oleada ${hud.wave}`}
                    </p>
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
                  <button
                    type="button"
                    className="primary mg-replay-btn"
                    onClick={() => startGame(hud.mode, hud.shiftPeriod)}
                  >
                    <RotateCcw size={16} />
                    ¡Jugar otra vez!
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const nextMode: GameMode = hud.mode === 'shift' ? 'endless' : 'shift';
                      setSelectedMode(nextMode);
                      setBoardMode(nextMode);
                      gameRef.current = createInitialState(nextMode, shiftPeriod, 'idle');
                      setHud(snapshotHud(gameRef.current));
                    }}
                  >
                    Probar {hud.mode === 'shift' ? 'Infinito' : 'Turno'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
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
            onClick={() => loadBoard(boardMode)}
          >
            <RefreshCw size={15} className={boardLoading ? 'spin' : ''} />
          </button>
        </div>

        <div className="mg-lb-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={boardMode === 'shift'}
            className={boardMode === 'shift' ? 'active' : ''}
            onClick={() => setBoardMode('shift')}
          >
            <Clock size={14} /> Turno Completo
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={boardMode === 'endless'}
            className={boardMode === 'endless' ? 'active' : ''}
            onClick={() => setBoardMode('endless')}
          >
            <Flame size={14} /> Infinito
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
            <small>Tu mejor puntaje ({boardMode === 'shift' ? 'Turno' : 'Infinito'})</small>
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
              <p>Todavía no hay puntajes en este modo. ¡Juega la primera partida y toma el #1!</p>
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
