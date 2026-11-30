export type GameMode = 'shift' | 'endless';
export type ShiftPeriod = 'morning' | 'afternoon';
export type GameStatus = 'idle' | 'playing' | 'paused' | 'finished';
export type Specialty = 'checkout' | 'restock' | 'clean';
export type CashierTaskKind = 'register' | 'restock' | 'clean' | 'supplier';
export type CustomerKind = 'normal' | 'cart' | 'rushed' | 'messy';
export type SoundCue =
  | 'assign'
  | 'checkout'
  | 'combo_up'
  | 'clean'
  | 'restock'
  | 'supplier_arrive'
  | 'supplier_done'
  | 'rush'
  | 'boost'
  | 'slip'
  | 'angry'
  | 'finish';

export const WORLD_W = 800;
export const WORLD_H = 500;
export const SHIFT_DURATION_SEC = 150;
export const ENDLESS_MAX_LIVES = 5;
export const REGISTER_XS = [185, 385, 585] as const;
export const COUNTER_Y = 390;
export const CASHIER_Y = 448;
export const QUEUE_START_Y = 344;
export const QUEUE_STEP_Y = 42;
export const SHELF_CAPACITY = 6;
export const SHELF_COUNT = 4;
export const TOTAL_SHELF_SLOTS = SHELF_CAPACITY * SHELF_COUNT;
export const SHELF_XS = [56, 202, 348, 494] as const;
export const SHELF_CENTERS = [121, 267, 413, 559] as const;
export const SHELF_NAMES = ['Abarrotes', 'Bebidas', 'Botanas', 'Lácteos'] as const;
export const SHELF_ITEM_COLORS: readonly (readonly string[])[] = [
  ['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#ec4899'],
  ['#0ea5e9', '#10b981', '#dc2626', '#06b6d4', '#f59e0b', '#6366f1'],
  ['#f59e0b', '#ef4444', '#84cc16', '#a855f7', '#fb923c', '#14b8a6'],
  ['#ffffff', '#38bdf8', '#fde047', '#f8fafc', '#60a5fa', '#34d399'],
];
export const RESTOCK_Y = 152;
export const SHOP_Y = 166;
export const SUPPLIER_SPOT = { x: 678, y: 158 } as const;
export const ENTRANCE_POS = { x: 34, y: 248 } as const;
export const EXIT_POS = { x: 385, y: 492 } as const;

export type CarriedItem = {
  shelfIndex: number;
  color: string;
};

export type FlyingItem = {
  id: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  color: string;
  shelfIndex: number;
  progress: number; // 0..1
  duration: number;
};

export type CharacterId = 'sofia' | 'maria' | 'mateo' | 'pedro' | 'juan' | 'tomas';

export type CharacterSkills = {
  restock: number; // 1..5 Rellenado de abarrotes
  clean: number; // 1..5 Limpieza
  checkout: number; // 1..5 Atención al cliente
};

export type CharacterProfile = {
  id: CharacterId;
  name: string;
  shortName: string;
  color: string;
  skin: string;
  specialty: Specialty;
  star?: boolean;
  tagline: string;
  skills: CharacterSkills;
};

export const CHARACTER_ROSTER: readonly CharacterProfile[] = [
  {
    id: 'sofia',
    name: 'Sofía',
    shortName: 'SOF',
    color: '#0f766e',
    skin: '#f6cfa6',
    specialty: 'checkout',
    star: true,
    tagline: 'Estrella todoterreno',
    skills: { restock: 4, clean: 4, checkout: 5 },
  },
  {
    id: 'maria',
    name: 'María',
    shortName: 'MAR',
    color: '#db2777',
    skin: '#fde6c4',
    specialty: 'checkout',
    tagline: 'Ágil en caja y limpieza',
    skills: { restock: 2, clean: 4, checkout: 4 },
  },
  {
    id: 'mateo',
    name: 'Mateo',
    shortName: 'MAT',
    color: '#d97706',
    skin: '#e8b48a',
    specialty: 'clean',
    tagline: 'Relámpago limpiando',
    skills: { restock: 3, clean: 5, checkout: 1 },
  },
  {
    id: 'pedro',
    name: 'Pedro',
    shortName: 'PED',
    color: '#2563eb',
    skin: '#f6cfa6',
    specialty: 'restock',
    tagline: 'Experto en anaqueles',
    skills: { restock: 5, clean: 1, checkout: 3 },
  },
  {
    id: 'juan',
    name: 'Juan',
    shortName: 'JUA',
    color: '#7c3aed',
    skin: '#d99b6c',
    specialty: 'checkout',
    tagline: 'Veloz en caja',
    skills: { restock: 2, clean: 2, checkout: 5 },
  },
  {
    id: 'tomas',
    name: 'Tomás',
    shortName: 'TOM',
    color: '#059669',
    skin: '#fde6c4',
    specialty: 'restock',
    tagline: 'Constante en pasillos',
    skills: { restock: 4, clean: 3, checkout: 2 },
  },
];

export const DEFAULT_TEAM: readonly CharacterId[] = ['sofia', 'pedro', 'mateo'];

const SKILL_MULTIPLIERS = [0.68, 0.86, 1.05, 1.24, 1.44] as const;

export function skillMultiplier(level: number): number {
  const idx = Math.max(0, Math.min(SKILL_MULTIPLIERS.length - 1, Math.round(level) - 1));
  return SKILL_MULTIPLIERS[idx];
}

export type Cashier = {
  id: number;
  characterId: CharacterId;
  name: string;
  shortName: string;
  color: string;
  skin: string;
  specialty: Specialty;
  skills: CharacterSkills;
  homeRegister: number;
  task: CashierTaskKind;
  registerIndex: number;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  moving: boolean;
  workAnim: number;
  targetMessId: number | null;
  targetShelf: number | null;
  restockTimer: number;
};

export type Customer = {
  id: number;
  kind: CustomerKind;
  shirtColor: string;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  state: 'browsing' | 'slipping' | 'queueing' | 'leaving_happy' | 'leaving_angry';
  registerIndex: number;
  shoppingList: number[];
  shoppingIndex: number;
  carriedItems: CarriedItem[];
  missedItems: number;
  browseTimer: number;
  browseDuration: number;
  checkoutProgress: number;
  checkoutDuration: number;
  patience: number;
  maxPatience: number;
  stockDrain: number;
  dirtAmount: number;
  saleCents: number;
  baseScore: number;
  hopCooldown: number;
  reason?: 'stock' | 'dirt' | 'slip' | 'wait';
  slipTimer?: number;
  slippedMessId?: number;
  missingShelf?: string;
  reactionText?: string;
  reactionTimer?: number;
};

export type Mess = {
  id: number;
  x: number;
  y: number;
  kind: 'spill' | 'tracks' | 'wrapper';
  color: string;
  progress: number; // 0..1 when being cleaned
  size: number;
  age?: number;
};

export type SupplierEvent = {
  active: boolean;
  timeLeft: number;
  maxTime: number;
  progress: number; // 0..1
  duration: number;
  company: string;
};

export type FloatingText = {
  id: number;
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
};

export type Sparkle = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  life: number;
  maxLife: number;
  size: number;
};

export type GameState = {
  matchId: string;
  mode: GameMode;
  shiftPeriod: ShiftPeriod;
  status: GameStatus;
  elapsed: number;
  timeLeft: number;
  wave: number;
  rushTimeLeft: number;
  nextRushAt: number;
  boostTimeLeft: number;
  boostsTriggered: number;
  comboBoostCooldown: number;
  score: number;
  salesCents: number;
  customersServed: number;
  customersLost: number;
  suppliersReceived: number;
  messesCleaned: number;
  streak: number;
  combo: number;
  maxCombo: number;
  perfectBonusCounter: number;
  lives: number;
  maxLives: number;
  shelfStocks: [number, number, number, number];
  stock: number; // 0..100 (derived from shelfStocks)
  cleanliness: number; // 0..100
  stockIntegral: number;
  cleanIntegral: number;
  selectedCashier: number;
  cashiers: Cashier[];
  customers: Customer[];
  messes: Mess[];
  supplier: SupplierEvent;
  floatingTexts: FloatingText[];
  sparkles: Sparkle[];
  flyingItems: FlyingItem[];
  spawnTimer: number;
  supplierCooldown: number;
  nextEntityId: number;
  grade: '' | 'S' | 'A' | 'B' | 'C' | 'D';
  banner: { text: string; tone: 'rush' | 'supplier' | 'good' | 'warn'; timeLeft: number } | null;
  soundQueue: SoundCue[];
};

const CUSTOMER_SHIRTS: Record<CustomerKind, string[]> = {
  normal: ['#0ea5e9', '#10b981', '#14b8a6', '#6366f1'],
  cart: ['#7c3aed', '#9333ea'],
  rushed: ['#ef4444', '#f43f5e'],
  messy: ['#eab308', '#f59e0b'],
};

const SUPPLIER_COMPANIES = [
  'Refrescos del Norte',
  'Lácteos La Sierra',
  'Abarrotes Central',
  'Panadería del Valle',
  'Botanas Express',
];

const MESS_COLORS = ['#92400e', '#f97316', '#0284c7', '#84cc16', '#b45309'];

export function resolveCharacter(id: CharacterId): CharacterProfile {
  return CHARACTER_ROSTER.find((c) => c.id === id) ?? CHARACTER_ROSTER[0];
}

export const SPECIALTY_LABELS: Record<Specialty, string> = {
  checkout: 'Atención al cliente',
  restock: 'Rellenado de abarrotes',
  clean: 'Limpieza',
};

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return '00000000-0000-4000-8000-000000000000'.replace(/[0]/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );
}

export function createInitialState(
  mode: GameMode,
  shiftPeriod: ShiftPeriod = 'morning',
  status: GameStatus = 'playing',
  teamIds: readonly CharacterId[] = DEFAULT_TEAM,
  rng: () => number = Math.random,
): GameState {
  // Ensure 3 valid unique characters
  const chosen: CharacterId[] = [];
  for (const id of teamIds) {
    if (CHARACTER_ROSTER.some((c) => c.id === id) && !chosen.includes(id)) chosen.push(id);
    if (chosen.length === 3) break;
  }
  for (const fallback of DEFAULT_TEAM) {
    if (chosen.length === 3) break;
    if (!chosen.includes(fallback)) chosen.push(fallback);
  }

  const cashiers: Cashier[] = chosen.map((charId, i) => {
    const profile = resolveCharacter(charId);
    return {
      id: i,
      characterId: profile.id,
      name: profile.name,
      shortName: profile.shortName,
      color: profile.color,
      skin: profile.skin,
      specialty: profile.specialty,
      skills: { ...profile.skills },
      homeRegister: i,
      task: 'register',
      registerIndex: i,
      x: REGISTER_XS[i],
      y: CASHIER_Y,
      targetX: REGISTER_XS[i],
      targetY: CASHIER_Y,
      moving: false,
      workAnim: 0,
      targetMessId: null,
      targetShelf: null,
      restockTimer: 0,
    };
  });

  // Start each shift with partially stocked shelves (random ~42%–75%, never 100%)
  const targetItems = 10 + Math.floor(rng() * 9); // 10..18 out of 24 slots
  const shelfStocks: [number, number, number, number] = [2, 2, 2, 2];
  let remaining = targetItems - 8;
  for (let step = 0; step < remaining; step++) {
    const startIdx = Math.floor(rng() * SHELF_COUNT);
    for (let offset = 0; offset < SHELF_COUNT; offset++) {
      const idx = (startIdx + offset) % SHELF_COUNT;
      if (shelfStocks[idx] < SHELF_CAPACITY - 1) {
        shelfStocks[idx] += 1;
        break;
      }
    }
  }
  // Slightly vary shelves while preserving the exact total (each stays within 1..5)
  for (let pass = 0; pass < 3; pass++) {
    const a = Math.floor(rng() * SHELF_COUNT);
    const b = Math.floor(rng() * SHELF_COUNT);
    if (a !== b && shelfStocks[a] > 1 && shelfStocks[b] < SHELF_CAPACITY - 1) {
      shelfStocks[a] -= 1;
      shelfStocks[b] += 1;
    }
  }

  // Start partially dirty (random 40%–72%, never 100%) with matching floor messes
  const initialClean = 40 + Math.floor(rng() * 33); // 40..72%
  const initialMessCount = clamp(Math.round((86 - initialClean) / 12), 2, 4);
  const messSpots = [
    { x: 165, y: 215 },
    { x: 315, y: 245 },
    { x: 465, y: 210 },
    { x: 565, y: 262 },
  ];
  const initialMesses: Mess[] = [];
  let nextEntityId = 1;
  const messKinds: Mess['kind'][] = ['wrapper', 'tracks', 'spill'];
  for (let i = 0; i < initialMessCount; i++) {
    const spot = messSpots[i % messSpots.length];
    initialMesses.push({
      id: nextEntityId++,
      x: clamp(spot.x + (rng() - 0.5) * 38, 120, 610),
      y: clamp(spot.y + (rng() - 0.5) * 30, 182, 286),
      kind: messKinds[(i + Math.floor(rng() * messKinds.length)) % messKinds.length],
      color: MESS_COLORS[Math.floor(rng() * MESS_COLORS.length)],
      progress: 0,
      size: 13 + rng() * 3.5,
      age: 2,
    });
  }

  return {
    matchId: makeUuid(),
    mode,
    shiftPeriod,
    status,
    elapsed: 0,
    timeLeft: mode === 'shift' ? SHIFT_DURATION_SEC : 0,
    wave: 1,
    rushTimeLeft: 0,
    nextRushAt: mode === 'shift' ? 44 : 52,
    boostTimeLeft: 0,
    boostsTriggered: 0,
    comboBoostCooldown: 0,
    score: 0,
    salesCents: 0,
    customersServed: 0,
    customersLost: 0,
    suppliersReceived: 0,
    messesCleaned: 0,
    streak: 0,
    combo: 1,
    maxCombo: 1,
    perfectBonusCounter: 0,
    lives: ENDLESS_MAX_LIVES,
    maxLives: ENDLESS_MAX_LIVES,
    shelfStocks,
    stock: calcStockPercent(shelfStocks),
    cleanliness: initialClean,
    stockIntegral: 0,
    cleanIntegral: 0,
    selectedCashier: 0,
    cashiers,
    customers: [],
    messes: initialMesses,
    supplier: {
      active: false,
      timeLeft: 0,
      maxTime: 24,
      progress: 0,
      duration: 3.2,
      company: SUPPLIER_COMPANIES[0],
    },
    floatingTexts: [],
    sparkles: [],
    flyingItems: [],
    spawnTimer: 1.5,
    supplierCooldown: 28,
    nextEntityId,
    grade: '',
    banner: null,
    soundQueue: [],
  };
}

export function calcStockPercent(shelfStocks: readonly number[]): number {
  const sum = shelfStocks.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / TOTAL_SHELF_SLOTS) * 100);
}

function syncStockPercent(state: GameState) {
  state.stock = calcStockPercent(state.shelfStocks);
}

function syncShelvesFromPercentIfNeeded(state: GameState) {
  // Keeps tests or callers that set state.stock directly in sync with shelfStocks
  const current = calcStockPercent(state.shelfStocks);
  if (Math.abs(state.stock - current) <= 5) return;
  const targetTotal = clamp(
    Math.round((state.stock / 100) * TOTAL_SHELF_SLOTS),
    0,
    TOTAL_SHELF_SLOTS,
  );
  const base = Math.floor(targetTotal / SHELF_COUNT);
  let rem = targetTotal - base * SHELF_COUNT;
  for (let i = 0; i < SHELF_COUNT; i++) {
    state.shelfStocks[i] = clamp(base + (rem > 0 ? 1 : 0), 0, SHELF_CAPACITY);
    if (rem > 0) rem--;
  }
  syncStockPercent(state);
}

export function shelfSlotPos(shelfIndex: number, slotIndex: number) {
  const col = slotIndex % 3;
  const row = Math.floor(slotIndex / 3);
  return {
    x: SHELF_XS[shelfIndex] + 26 + col * 37,
    y: 78 + row * 29,
  };
}

function addFlyingItem(
  state: GameState,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  shelfIndex: number,
  color: string,
  duration = 0.34,
) {
  state.flyingItems.push({
    id: state.nextEntityId++,
    fromX,
    fromY,
    toX,
    toY,
    color,
    shelfIndex,
    progress: 0,
    duration,
  });
}

function addFloatingText(state: GameState, x: number, y: number, text: string, color: string) {
  state.floatingTexts.push({
    id: state.nextEntityId++,
    x,
    y,
    text,
    color,
    life: 1.35,
    maxLife: 1.35,
  });
}

function spawnSparkles(
  state: GameState,
  x: number,
  y: number,
  color: string,
  count = 6,
  rng = Math.random,
) {
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + rng() * 0.5;
    const speed = 28 + rng() * 44;
    state.sparkles.push({
      id: state.nextEntityId++,
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 12,
      color,
      life: 0.45 + rng() * 0.25,
      maxLife: 0.7,
      size: 2.5 + rng() * 2.5,
    });
  }
}

export function getRegisterQueue(state: GameState, registerIndex: number): Customer[] {
  return state.customers
    .filter((c) => c.state === 'queueing' && c.registerIndex === registerIndex)
    .sort((a, b) => b.y - a.y || a.id - b.id);
}

export function getCashierAtRegister(state: GameState, registerIndex: number): Cashier | undefined {
  return state.cashiers.find((c) => c.task === 'register' && c.registerIndex === registerIndex);
}

function pickBestRegisterForCashier(state: GameState, cashier: Cashier): number {
  const occupied = new Set(
    state.cashiers
      .filter((c) => c.id !== cashier.id && c.task === 'register')
      .map((c) => c.registerIndex),
  );
  const free = [0, 1, 2].filter((idx) => !occupied.has(idx));
  if (free.length === 0) return cashier.homeRegister;
  // Prefer an unattended register that currently has waiting customers.
  let best = free.includes(cashier.homeRegister) ? cashier.homeRegister : free[0];
  let bestLen = getRegisterQueue(state, best).length;
  for (const idx of free) {
    const len = getRegisterQueue(state, idx).length;
    if (len > bestLen) {
      best = idx;
      bestLen = len;
    }
  }
  return best;
}

function pickShelfForCashier(
  state: GameState,
  cashier: Cashier,
  preferredShelf?: number,
): number | null {
  if (
    preferredShelf !== undefined &&
    preferredShelf >= 0 &&
    preferredShelf < SHELF_COUNT &&
    state.shelfStocks[preferredShelf] < SHELF_CAPACITY
  ) {
    return preferredShelf;
  }

  const needy = [0, 1, 2, 3].filter((i) => state.shelfStocks[i] < SHELF_CAPACITY);
  if (needy.length === 0) return null;

  const claimed = new Set(
    state.cashiers
      .filter((c) => c.id !== cashier.id && c.task === 'restock' && c.targetShelf !== null)
      .map((c) => c.targetShelf),
  );
  const unclaimed = needy.filter((i) => !claimed.has(i));
  const pool = unclaimed.length ? unclaimed : needy;

  // Pick shelf balancing urgency (emptiest) and proximity so the cashier walks smoothly across shelves!
  let best = pool[0];
  let bestScore = Infinity;
  for (const idx of pool) {
    const dist = Math.abs(SHELF_CENTERS[idx] - cashier.x) / 160;
    const score = state.shelfStocks[idx] * 1.4 + dist;
    if (score < bestScore) {
      bestScore = score;
      best = idx;
    }
  }
  return best;
}

function updateRestockPositionsForShelf(state: GameState, shelfIdx: number) {
  const sharing = state.cashiers
    .filter((c) => c.task === 'restock' && c.targetShelf === shelfIdx)
    .sort((a, b) => a.id - b.id);
  const cx = SHELF_CENTERS[shelfIdx];
  if (sharing.length === 1) {
    sharing[0].targetX = cx;
  } else if (sharing.length === 2) {
    sharing[0].targetX = cx - 26;
    sharing[1].targetX = cx + 26;
  } else if (sharing.length >= 3) {
    sharing[0].targetX = cx - 34;
    sharing[1].targetX = cx;
    sharing[2].targetX = cx + 34;
  }
}

export function assignCashierTask(
  state: GameState,
  cashierId: number,
  task: CashierTaskKind,
  targetIndex?: number,
) {
  if (state.status !== 'playing') return;
  const cashier = state.cashiers.find((c) => c.id === cashierId);
  if (!cashier) return;

  if (task === 'supplier' && !state.supplier.active) return;

  if (task === 'register') {
    const targetReg = targetIndex ?? pickBestRegisterForCashier(state, cashier);
    const prevReg = cashier.task === 'register' ? cashier.registerIndex : null;
    const other = state.cashiers.find(
      (c) => c.id !== cashier.id && c.task === 'register' && c.registerIndex === targetReg,
    );
    if (other) {
      // Swap registers cleanly if another cashier was at targetReg.
      const fallback =
        prevReg ??
        [0, 1, 2].find(
          (idx) =>
            idx !== targetReg &&
            !state.cashiers.some(
              (c) => c.id !== other.id && c.task === 'register' && c.registerIndex === idx,
            ),
        ) ??
        other.homeRegister;
      other.registerIndex = fallback;
      other.targetX = REGISTER_XS[fallback];
      other.targetY = CASHIER_Y;
    }
    cashier.task = 'register';
    cashier.registerIndex = targetReg;
    cashier.targetMessId = null;
    cashier.targetShelf = null;
    cashier.restockTimer = 0;
    cashier.targetX = REGISTER_XS[targetReg];
    cashier.targetY = CASHIER_Y;
  } else if (task === 'restock') {
    syncShelvesFromPercentIfNeeded(state);
    cashier.task = 'restock';
    cashier.targetMessId = null;
    cashier.restockTimer = 0;
    const shelf = pickShelfForCashier(state, cashier, targetIndex);
    const fallbackShelf = targetIndex ?? cashier.id % SHELF_COUNT;
    const chosen = shelf ?? fallbackShelf;
    cashier.targetShelf = chosen;
    updateRestockPositionsForShelf(state, chosen);
    cashier.targetY = RESTOCK_Y;
  } else if (task === 'clean') {
    cashier.task = 'clean';
    cashier.targetMessId = null;
    cashier.targetShelf = null;
    cashier.restockTimer = 0;
    const mess = pickMessForCashier(state, cashier);
    if (mess) {
      cashier.targetMessId = mess.id;
      cashier.targetX = mess.x;
      cashier.targetY = mess.y;
    } else {
      cashier.targetX = 240 + cashier.id * 140;
      cashier.targetY = 235;
    }
  } else if (task === 'supplier') {
    cashier.task = 'supplier';
    cashier.targetMessId = null;
    cashier.targetShelf = null;
    cashier.restockTimer = 0;
    cashier.targetX = SUPPLIER_SPOT.x;
    cashier.targetY = SUPPLIER_SPOT.y;
  }

  state.soundQueue.push('assign');
}

function pickMessForCashier(state: GameState, cashier: Cashier): Mess | undefined {
  if (state.messes.length === 0) return undefined;
  const claimed = new Set(
    state.cashiers
      .filter((c) => c.id !== cashier.id && c.task === 'clean' && c.targetMessId !== null)
      .map((c) => c.targetMessId),
  );
  const pool = state.messes.filter((m) => !claimed.has(m.id));
  const candidates = pool.length ? pool : state.messes;
  let nearest = candidates[0];
  let bestDist = Infinity;
  for (const m of candidates) {
    const d = Math.hypot(m.x - cashier.x, m.y - cashier.y);
    if (d < bestDist) {
      bestDist = d;
      nearest = m;
    }
  }
  return nearest;
}

function spawnMess(
  state: GameState,
  x: number,
  y: number,
  big: boolean,
  rng: () => number,
): Mess | undefined {
  if (state.messes.length >= 10) return undefined;
  const clampedX = clamp(x + (rng() - 0.5) * 44, 110, 620);
  const clampedY = clamp(y + (rng() - 0.5) * 36, 178, 295);
  const kinds: Mess['kind'][] = big ? ['spill'] : ['spill', 'tracks', 'wrapper'];
  const kind = kinds[Math.floor(rng() * kinds.length)];
  const mess: Mess = {
    id: state.nextEntityId++,
    x: clampedX,
    y: clampedY,
    kind,
    color: MESS_COLORS[Math.floor(rng() * MESS_COLORS.length)],
    progress: 0,
    size: big ? 17 : 12 + rng() * 4,
    age: 0,
  };
  state.messes.push(mess);
  return mess;
}

function pickCustomerRegister(state: GameState): number {
  let bestReg = 0;
  let bestScore = Infinity;
  for (let i = 0; i < 3; i++) {
    const queueLen = state.customers.filter(
      (c) => c.state === 'queueing' && c.registerIndex === i,
    ).length;
    const hasCashier = state.cashiers.some((c) => c.task === 'register' && c.registerIndex === i);
    const score = queueLen * 2 + (hasCashier ? 0 : 3.5);
    if (score < bestScore) {
      bestScore = score;
      bestReg = i;
    }
  }
  return bestReg;
}

function buildShoppingList(kind: CustomerKind, rng: () => number): number[] {
  // Choose how many distinct shelves this customer visits:
  // rushed: 1, normal: 1-2, messy: 2, cart: 3-4 (tours almost all or all shelves!)
  const count =
    kind === 'rushed'
      ? 1
      : kind === 'cart'
        ? rng() < 0.55
          ? 4
          : 3
        : kind === 'messy'
          ? 2
          : rng() < 0.45
            ? 1
            : 2;

  const shelves = [0, 1, 2, 3];
  // Fisher-Yates shuffle
  for (let i = shelves.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shelves[i], shelves[j]] = [shelves[j], shelves[i]];
  }
  // Sort left-to-right so walking from the left entrance across shelves looks super natural!
  return shelves.slice(0, count).sort((a, b) => a - b);
}

function spawnCustomer(state: GameState, rng: () => number) {
  // Allow lively crowds during Rush Peaks while keeping lanes readable.
  const activeCount = state.customers.filter(
    (c) => c.state === 'browsing' || c.state === 'queueing',
  ).length;
  if (activeCount >= 18) return;

  const intensity =
    state.mode === 'shift'
      ? clamp(state.elapsed / SHIFT_DURATION_SEC, 0, 1)
      : clamp((state.wave - 1) / 7, 0, 1);

  const roll = rng();
  let kind: CustomerKind = 'normal';
  const rushedChance = 0.16 + intensity * 0.12;
  const cartChance = 0.2 + intensity * 0.12;
  const messyChance = 0.15 + intensity * 0.1;
  if (roll < rushedChance) kind = 'rushed';
  else if (roll < rushedChance + cartChance) kind = 'cart';
  else if (roll < rushedChance + cartChance + messyChance) kind = 'messy';

  const specs: Record<
    CustomerKind,
    {
      patience: number;
      dirt: number;
      centsPerItem: number;
      scorePerItem: number;
    }
  > = {
    normal: { patience: 27, dirt: 3.8, centsPerItem: 7500, scorePerItem: 110 },
    cart: { patience: 31, dirt: 5.4, centsPerItem: 9500, scorePerItem: 130 },
    rushed: { patience: 19, dirt: 3.2, centsPerItem: 8000, scorePerItem: 195 },
    messy: { patience: 25, dirt: 11.0, centsPerItem: 7500, scorePerItem: 115 },
  };

  const s = specs[kind];
  const palette = CUSTOMER_SHIRTS[kind];
  const shirtColor = palette[Math.floor(rng() * palette.length)];
  const shoppingList = buildShoppingList(kind, rng);
  const firstShelf = shoppingList[0];
  const firstX = SHELF_CENTERS[firstShelf] + (rng() - 0.5) * 32;
  const firstY = SHOP_Y + rng() * 14;

  state.customers.push({
    id: state.nextEntityId++,
    kind,
    shirtColor,
    x: ENTRANCE_POS.x,
    y: ENTRANCE_POS.y,
    targetX: firstX,
    targetY: firstY,
    state: 'browsing',
    registerIndex: 0,
    shoppingList,
    shoppingIndex: 0,
    carriedItems: [],
    missedItems: 0,
    browseTimer: 0,
    browseDuration: 0.9,
    checkoutProgress: 0,
    checkoutDuration: 1.45 + shoppingList.length * 1.05,
    patience: s.patience,
    maxPatience: s.patience,
    stockDrain: shoppingList.length * 4.2,
    dirtAmount: s.dirt,
    saleCents: s.centsPerItem * shoppingList.length,
    baseScore: s.scorePerItem * shoppingList.length,
    hopCooldown: 1.8,
  });
}

export function computeGrade(state: GameState): 'S' | 'A' | 'B' | 'C' | 'D' {
  const total = state.customersServed + state.customersLost;
  const satisfaction = total > 0 ? state.customersServed / total : 0;
  const avgStock = state.elapsed > 0 ? state.stockIntegral / state.elapsed : state.stock;
  const avgClean = state.elapsed > 0 ? state.cleanIntegral / state.elapsed : state.cleanliness;
  const upkeep = (avgStock + avgClean) / 2;

  if (state.score >= 38000 && satisfaction >= 0.85 && upkeep >= 60) return 'S';
  if (state.score >= 24000 && satisfaction >= 0.74 && upkeep >= 48) return 'A';
  if (state.score >= 13000 && satisfaction >= 0.6 && upkeep >= 36) return 'B';
  if (state.score >= 5500 && satisfaction >= 0.42) return 'C';
  return 'D';
}

/**
 * Dynamic shift customer arrival rhythm (ebb-and-flow with real rush tension):
 * - Calm opening (0–22s) so players can start fixing partial shelves & messes
 * - Active build-up (22–44s)
 * - Peak #1 (44–64s, intense crowd -> all 3 registers needed!)
 * - Breather #1 (64–88s -> rotate team to restock & clean!)
 * - Peak #2 (88–112s, big climax rush!)
 * - Breather #2 (112–132s -> recover before closing!)
 * - Lively final push (132–150s)
 */
export function getShiftSpawnInterval(elapsed: number, rushTimeLeft: number): number {
  if (rushTimeLeft > 0) {
    return elapsed >= 82 ? 1.8 : 2.05;
  }
  if (elapsed < 22) {
    // Calm opening: starts around 6.8 s and warms gently to 4.8 s
    return 6.8 - (elapsed / 22) * 2.0;
  }
  if (elapsed < 44) {
    // Active build-up toward first peak
    return 4.1 - ((elapsed - 22) / 22) * 1.0;
  }
  if (elapsed < 88) {
    // Breather after Peak #1: clear drop in traffic so team can restock and clean
    return 6.6;
  }
  if (elapsed < 132) {
    // Breather after Peak #2: second calm recovery window
    return 6.4;
  }
  // Lively final closing push
  return 2.7;
}

function loseCustomer(
  state: GameState,
  cust: Customer,
  reason: 'stock' | 'dirt' | 'slip' | 'wait',
  msg: string,
) {
  cust.state = 'leaving_angry';
  cust.targetX = ENTRANCE_POS.x - 30;
  cust.targetY = ENTRANCE_POS.y;
  cust.reason = reason;
  cust.reactionText = msg;
  cust.reactionTimer = 2.6;
  state.customersLost += 1;
  state.streak = 0;
  state.combo = 1;
  state.perfectBonusCounter = 0;
  state.soundQueue.push('angry');

  if (state.mode === 'endless' && state.status === 'playing') {
    state.lives = Math.max(0, state.lives - 1);
    if (state.lives <= 0) {
      state.status = 'finished';
      state.grade = computeGrade(state);
      state.soundQueue.push('finish');
    }
  }
}

function trySlipOnSpill(state: GameState, cust: Customer, rng: () => number): boolean {
  // Customers are NOT bothered by floor messes while cleanliness is 30% or higher!
  if (state.cleanliness >= 30) return false;
  for (const m of state.messes) {
    if (
      m.kind !== 'spill' ||
      m.progress >= 0.35 ||
      (m.age ?? 2) < 1.6 ||
      m.id === cust.slippedMessId
    )
      continue;
    const d = Math.hypot(cust.x - m.x, cust.y - m.y);
    if (d <= m.size + 9) {
      cust.slippedMessId = m.id;
      const slipChance = state.cleanliness < 18 ? 0.44 : 0.26;
      if (rng() < slipChance) {
        cust.state = 'slipping';
        cust.slipTimer = 0.95;
        cust.reason = 'slip';
        cust.reactionText = '¡Ay! ¡Me resbalé!';
        cust.reactionTimer = 2.4;
        spawnSparkles(state, cust.x, cust.y - 8, '#facc15', 8, rng);
        state.soundQueue.push('slip');
        return true;
      }
    }
  }
  return false;
}

function triggerCoffeeBoost(state: GameState, reasonLabel: string, rng: () => number) {
  state.boostTimeLeft = Math.max(state.boostTimeLeft, 10);
  state.boostsTriggered += 1;
  state.banner = {
    text: `☕ ¡CAFÉ EXPRESS! ${reasonLabel} · Equipo +35% velocidad (10 s)`,
    tone: 'good',
    timeLeft: 3.4,
  };
  state.soundQueue.push('boost');
  for (const c of state.cashiers) {
    spawnSparkles(state, c.x, c.y - 14, '#f59e0b', 7, rng);
  }
}

export function formatShiftClock(state: GameState): string {
  const progress = clamp(state.elapsed / SHIFT_DURATION_SEC, 0, 1);
  // Mañana: 07:30 -> 15:00 (450 min). Tarde: 15:00 -> 21:30 (390 min).
  const startMin = state.shiftPeriod === 'morning' ? 7 * 60 + 30 : 15 * 60;
  const spanMin = state.shiftPeriod === 'morning' ? 450 : 390;
  const totalMin = Math.floor(startMin + progress * spanMin);
  const hh = String(Math.floor(totalMin / 60) % 24).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function stepGame(state: GameState, rawDt: number, rng: () => number = Math.random): void {
  if (state.status !== 'playing') return;
  const dt = clamp(rawDt, 0, 0.1);

  state.elapsed += dt;
  state.stockIntegral += state.stock * dt;
  state.cleanIntegral += state.cleanliness * dt;
  for (const m of state.messes) {
    m.age = (m.age ?? 2) + dt;
  }

  // Update banner timer
  if (state.banner) {
    state.banner.timeLeft -= dt;
    if (state.banner.timeLeft <= 0) state.banner = null;
  }

  // Mode clock / waves
  if (state.mode === 'shift') {
    state.timeLeft = Math.max(0, SHIFT_DURATION_SEC - state.elapsed);
    state.wave = 1 + Math.floor(state.elapsed / 35);
    if (state.timeLeft <= 0) {
      state.status = 'finished';
      state.grade = computeGrade(state);
      state.soundQueue.push('finish');
      return;
    }
  } else {
    state.wave = 1 + Math.floor(state.elapsed / 25);
  }

  // Rush hour & Café Express boost timers
  if (state.boostTimeLeft > 0) {
    state.boostTimeLeft = Math.max(0, state.boostTimeLeft - dt);
  }
  if (state.comboBoostCooldown > 0) {
    state.comboBoostCooldown = Math.max(0, state.comboBoostCooldown - dt);
  }

  if (state.rushTimeLeft > 0) {
    state.rushTimeLeft = Math.max(0, state.rushTimeLeft - dt);
    if (state.rushTimeLeft === 0 && state.mode === 'shift') {
      state.banner = {
        text: '🌿 Bajó la gente · ¡Aprovecha para rellenar y limpiar!',
        tone: 'good',
        timeLeft: 4.5,
      };
    }
  } else if (state.elapsed >= state.nextRushAt) {
    const isSecondPeak = state.elapsed >= 78;
    state.rushTimeLeft = state.mode === 'shift' ? (isSecondPeak ? 24 : 20) : 16;
    state.nextRushAt = state.mode === 'shift' ? (isSecondPeak ? 999 : 88) : state.elapsed + 56;
    state.banner = { text: '¡HORA PICO! Llegan oleadas de clientes', tone: 'rush', timeLeft: 4.2 };
    state.soundQueue.push('rush');
  }

  // Supplier event trigger & timer
  if (state.supplier.active) {
    state.supplier.timeLeft -= dt;
    if (state.supplier.timeLeft <= 0) {
      state.supplier.active = false;
      state.supplier.progress = 0;
      state.supplierCooldown = 34 + rng() * 10;
      addFloatingText(
        state,
        SUPPLIER_SPOT.x - 10,
        SUPPLIER_SPOT.y - 24,
        'Proveedor se fue',
        '#dc2626',
      );
      // Return any cashier waiting on supplier back to register
      for (const c of state.cashiers) {
        if (c.task === 'supplier') assignCashierTask(state, c.id, 'register');
      }
    }
  } else {
    state.supplierCooldown -= dt;
    if (state.supplierCooldown <= 0 && (state.stock < 84 || state.elapsed > 34)) {
      state.supplier = {
        active: true,
        timeLeft: 24,
        maxTime: 24,
        progress: 0,
        duration: 3.2,
        company: SUPPLIER_COMPANIES[Math.floor(rng() * SUPPLIER_COMPANIES.length)],
      };
      state.banner = {
        text: `¡Llegó ${state.supplier.company}! Manda un cajero a recibir`,
        tone: 'supplier',
        timeLeft: 4.5,
      };
      state.soundQueue.push('supplier_arrive');
    }
  }

  // Customer spawning — calm opening -> tense peaks -> breathers to restock & clean
  const spawnInterval =
    state.mode === 'shift'
      ? getShiftSpawnInterval(state.elapsed, state.rushTimeLeft)
      : (() => {
          const base = Math.max(1.75, 4.9 - (state.wave - 1) * 0.35);
          return state.rushTimeLeft > 0 ? base * 0.72 : base;
        })();

  state.spawnTimer -= dt;
  if (state.spawnTimer <= 0) {
    spawnCustomer(state, rng);
    state.spawnTimer = spawnInterval * (0.85 + rng() * 0.3);
  }

  // Keep shelfStocks synchronized if state.stock was externally adjusted (e.g. in tests)
  syncShelvesFromPercentIfNeeded(state);

  // Move & work cashiers (keeps comfortable walking speed; accelerated +35% during Café Express!)
  const boostMult = state.boostTimeLeft > 0 ? 1.35 : 1;
  const cashierSpeed = 194 * boostMult;
  for (const c of state.cashiers) {
    if (c.task === 'clean') {
      const currentMess =
        c.targetMessId !== null ? state.messes.find((m) => m.id === c.targetMessId) : undefined;
      if (!currentMess) {
        const nextMess = pickMessForCashier(state, c);
        if (nextMess) {
          c.targetMessId = nextMess.id;
          c.targetX = nextMess.x;
          c.targetY = nextMess.y;
        } else {
          c.targetMessId = null;
        }
      }
    } else if (c.task === 'restock') {
      const needsThis = c.targetShelf !== null && state.shelfStocks[c.targetShelf] < SHELF_CAPACITY;
      if (!needsThis) {
        const nextShelf = pickShelfForCashier(state, c);
        if (nextShelf !== null) {
          c.targetShelf = nextShelf;
          c.restockTimer = 0;
          updateRestockPositionsForShelf(state, nextShelf);
          c.targetY = RESTOCK_Y;
        } else {
          // Already full (no free score exploit if clicked repeatedly)
          addFloatingText(state, c.x, c.y - 30, '¡Anaqueles llenos!', '#059669');
          assignCashierTask(state, c.id, 'register');
          continue;
        }
      }
    }

    const dx = c.targetX - c.x;
    const dy = c.targetY - c.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 4) {
      c.moving = true;
      const step = Math.min(dist, cashierSpeed * dt);
      c.x += (dx / dist) * step;
      c.y += (dy / dist) * step;
      c.workAnim += dt * 8.1 * boostMult;
    } else {
      c.x = c.targetX;
      c.y = c.targetY;
      c.moving = false;
      c.workAnim += dt * 5.0 * boostMult;

      // Perform assigned work using THIS character's real skill levels!
      if (c.task === 'restock' && c.targetShelf !== null) {
        const shelfIdx = c.targetShelf;
        if (state.shelfStocks[shelfIdx] < SHELF_CAPACITY) {
          const mult = skillMultiplier(c.skills.restock) * boostMult;
          c.restockTimer += dt * mult;
          if (c.restockTimer >= 0.92) {
            c.restockTimer -= 0.92;
            const slotIdx = state.shelfStocks[shelfIdx];
            state.shelfStocks[shelfIdx] += 1;
            syncStockPercent(state);
            const slotPos = shelfSlotPos(shelfIdx, slotIdx);
            const itemColor = SHELF_ITEM_COLORS[shelfIdx][slotIdx % SHELF_CAPACITY];
            addFlyingItem(state, c.x, c.y - 8, slotPos.x, slotPos.y, shelfIdx, itemColor, 0.36);
            spawnSparkles(state, slotPos.x, slotPos.y, '#10b981', 4, rng);
            state.soundQueue.push('restock');

            // If this shelf is now full, celebrate briefly and immediately walk to the next shelf!
            if (state.shelfStocks[shelfIdx] >= SHELF_CAPACITY) {
              addFloatingText(
                state,
                SHELF_CENTERS[shelfIdx],
                132,
                `✓ ${SHELF_NAMES[shelfIdx]}`,
                '#059669',
              );
              const nextShelf = pickShelfForCashier(state, c);
              if (nextShelf !== null) {
                c.targetShelf = nextShelf;
                c.restockTimer = 0;
                updateRestockPositionsForShelf(state, nextShelf);
                c.targetY = RESTOCK_Y;
              } else {
                addFloatingText(state, c.x, c.y - 30, '¡Anaqueles llenos!', '#059669');
                spawnSparkles(state, c.x, c.y - 26, '#34d399', 8, rng);
                state.score += 20;
                assignCashierTask(state, c.id, 'register');
              }
            }
          }
        }
      } else if (c.task === 'clean') {
        const mult = skillMultiplier(c.skills.clean) * boostMult;
        const mess =
          c.targetMessId !== null ? state.messes.find((m) => m.id === c.targetMessId) : undefined;
        if (mess) {
          mess.progress += (dt * mult) / 2.5;
          state.cleanliness = clamp(state.cleanliness + 3.0 * mult * dt, 0, 100);
          if (mess.progress >= 1) {
            state.messes = state.messes.filter((m) => m.id !== mess.id);
            c.targetMessId = null;
            state.messesCleaned += 1;
            state.cleanliness = clamp(state.cleanliness + 8, 0, 100);
            state.score += 25;
            addFloatingText(state, mess.x, mess.y - 12, '¡Limpio! +25', '#0284c7');
            spawnSparkles(state, mess.x, mess.y, '#38bdf8', 8, rng);
            state.soundQueue.push('clean');
          }
        } else {
          // Polish general cleanliness when no big spills remain
          state.cleanliness = clamp(state.cleanliness + 7.5 * mult * dt, 0, 100);
          if (state.cleanliness >= 100 && state.messes.length === 0) {
            addFloatingText(state, c.x, c.y - 24, '¡Piso reluciente!', '#0284c7');
            spawnSparkles(state, c.x, c.y, '#38bdf8', 7, rng);
            assignCashierTask(state, c.id, 'register');
          }
        }
      } else if (c.task === 'supplier' && state.supplier.active) {
        const mult = skillMultiplier(c.skills.restock) * boostMult;
        state.supplier.progress += (dt * mult) / state.supplier.duration;
        if (state.supplier.progress >= 1) {
          state.supplier.active = false;
          state.supplier.progress = 0;
          state.supplierCooldown = 36 + rng() * 10;
          state.suppliersReceived += 1;

          // Distribute +8 real products into the emptiest shelves with flying animations!
          let added = 0;
          for (let n = 0; n < 8; n++) {
            let lowestIdx = -1;
            let lowestVal = SHELF_CAPACITY;
            for (let s = 0; s < SHELF_COUNT; s++) {
              if (state.shelfStocks[s] < lowestVal) {
                lowestVal = state.shelfStocks[s];
                lowestIdx = s;
              }
            }
            if (lowestIdx < 0) break;
            const slotIdx = state.shelfStocks[lowestIdx];
            state.shelfStocks[lowestIdx] += 1;
            added += 1;
            const slotPos = shelfSlotPos(lowestIdx, slotIdx);
            const itemColor = SHELF_ITEM_COLORS[lowestIdx][slotIdx % SHELF_CAPACITY];
            addFlyingItem(
              state,
              SUPPLIER_SPOT.x + 12,
              SUPPLIER_SPOT.y - 10,
              slotPos.x,
              slotPos.y,
              lowestIdx,
              itemColor,
              0.46 + n * 0.03,
            );
          }
          syncStockPercent(state);

          const bonus = 140 * state.combo;
          state.score += bonus;
          addFloatingText(
            state,
            SUPPLIER_SPOT.x - 20,
            SUPPLIER_SPOT.y - 26,
            `¡Proveedor! +${added} productos (+${bonus})`,
            '#059669',
          );
          spawnSparkles(state, SUPPLIER_SPOT.x, SUPPLIER_SPOT.y, '#f59e0b', 12, rng);
          state.soundQueue.push('supplier_done');

          // Every 2 suppliers received activates Café Express boost!
          if (state.suppliersReceived % 2 === 0) {
            triggerCoffeeBoost(state, `${state.suppliersReceived} proveedores`, rng);
          } else {
            state.banner = {
              text: `¡Pedido recibido! +${added} productos y +${bonus} pts`,
              tone: 'good',
              timeLeft: 3.2,
            };
          }
          for (const other of state.cashiers) {
            if (other.task === 'supplier') assignCashierTask(state, other.id, 'register');
          }
        }
      }
    }
  }

  // Update browsing, slipping & leaving customers (-10% calmer walking pace!)
  const custSpeed = 97;
  for (const cust of state.customers) {
    if (cust.reactionTimer && cust.reactionTimer > 0) {
      cust.reactionTimer = Math.max(0, cust.reactionTimer - dt);
    }

    if (cust.state === 'slipping') {
      cust.slipTimer = (cust.slipTimer ?? 0) - dt;
      if (cust.slipTimer <= 0) {
        loseCustomer(state, cust, 'slip', '¡Me resbalé!');
      }
      continue;
    }

    if (cust.state === 'browsing') {
      const dx = cust.targetX - cust.x;
      const dy = cust.targetY - cust.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 4) {
        const step = Math.min(dist, custSpeed * dt);
        cust.x += (dx / dist) * step;
        cust.y += (dy / dist) * step;
        // Walking over a spill can only trip customers when cleanliness drops below 30%
        if (trySlipOnSpill(state, cust, rng)) continue;
      } else {
        cust.browseTimer += dt;
        if (cust.browseTimer >= cust.browseDuration) {
          const shelfIdx = cust.shoppingList[cust.shoppingIndex] ?? 0;

          // Try to grab 1 real product off THIS exact shelf!
          if (state.shelfStocks[shelfIdx] > 0) {
            state.shelfStocks[shelfIdx] -= 1;
            const slotIdx = state.shelfStocks[shelfIdx];
            syncStockPercent(state);
            const slotPos = shelfSlotPos(shelfIdx, slotIdx);
            const itemColor = SHELF_ITEM_COLORS[shelfIdx][slotIdx % SHELF_CAPACITY];
            addFlyingItem(
              state,
              slotPos.x,
              slotPos.y,
              cust.x,
              cust.y - 6,
              shelfIdx,
              itemColor,
              0.38,
            );
            cust.carriedItems.push({ shelfIndex: shelfIdx, color: itemColor });
          } else {
            const missingName = SHELF_NAMES[shelfIdx];
            cust.missedItems += 1;
            cust.missingShelf = missingName;
            cust.patience = Math.max(2, cust.patience - 3.2);
            cust.reactionText = `¿Sin ${missingName}?`;
            cust.reactionTimer = 1.4;
            addFloatingText(state, SHELF_CENTERS[shelfIdx], 136, `¡Sin ${missingName}!`, '#dc2626');
            // If they only came for 1 item and it's out of stock, storm out angry immediately!
            if (cust.shoppingList.length === 1) {
              loseCustomer(state, cust, 'stock', `¡No hay ${missingName}!`);
              continue;
            }
          }

          cust.shoppingIndex += 1;

          // More shelves left on this customer's shopping list? Walk to the next one!
          if (cust.shoppingIndex < cust.shoppingList.length) {
            // Messy customers can drop a spill while strolling between shelves!
            if (cust.kind === 'messy' && cust.shoppingIndex === 1) {
              const dropped = spawnMess(state, cust.x, cust.y + 34, true, rng);
              if (dropped) cust.slippedMessId = dropped.id;
            }
            const nextShelf = cust.shoppingList[cust.shoppingIndex];
            cust.targetX = SHELF_CENTERS[nextShelf] + (rng() - 0.5) * 32;
            cust.targetY = SHOP_Y + rng() * 14;
            cust.browseTimer = 0;
            continue;
          }

          // Finished visiting all shelves on their list!
          // Leave angry if they couldn't find what they came for
          if (
            cust.carriedItems.length === 0 ||
            cust.missedItems >= 2 ||
            (cust.shoppingList.length === 2 && cust.missedItems >= 1 && rng() < 0.55)
          ) {
            const missingMsg = cust.missingShelf
              ? `¡No hay ${cust.missingShelf}!`
              : '¡Estante vacío!';
            loseCustomer(state, cust, 'stock', missingMsg);
            continue;
          }

          // Only leave disgusted when cleanliness drops BELOW 30%!
          if (state.cleanliness < 30 && (state.cleanliness <= 15 || rng() < 0.45)) {
            loseCustomer(state, cust, 'dirt', '¡Qué asco!');
            continue;
          }

          // Dirty the floor moderately (mainly messy customers; normal customers 26%)
          state.cleanliness = clamp(state.cleanliness - cust.dirtAmount, 0, 100);
          if (cust.kind === 'messy' || rng() < 0.26) {
            const dropped = spawnMess(state, cust.x, cust.y + 42, cust.kind === 'messy', rng);
            if (dropped) cust.slippedMessId = dropped.id;
          }

          // Scale checkout time, sales, and points to the ACTUAL items in their basket/cart!
          const count = cust.carriedItems.length;
          const perItemSale = cust.kind === 'cart' ? 9500 : cust.kind === 'rushed' ? 8000 : 7500;
          const perItemScore =
            cust.kind === 'rushed'
              ? 195
              : cust.kind === 'cart'
                ? 130
                : cust.kind === 'messy'
                  ? 115
                  : 110;
          cust.checkoutDuration = 1.45 + count * 1.05;
          cust.saleCents = perItemSale * count;
          cust.baseScore = perItemScore * count;

          cust.state = 'queueing';
          cust.registerIndex = pickCustomerRegister(state);
        }
      }
    } else if (cust.state === 'leaving_happy' || cust.state === 'leaving_angry') {
      const dx = cust.targetX - cust.x;
      const dy = cust.targetY - cust.y;
      const dist = Math.hypot(dx, dy);
      const leaveSpeed = cust.state === 'leaving_angry' ? 133 : 113;
      if (dist > 4) {
        const step = Math.min(dist, leaveSpeed * dt);
        cust.x += (dx / dist) * step;
        cust.y += (dy / dist) * step;
      } else {
        cust.y = WORLD_H + 40;
      }
    }
  }

  // Process register queues & checkouts (dirt ONLY bothers customers below 30% cleanliness!)
  const stockPenalty = state.stock <= 10 ? 2.1 : state.stock < 35 ? 1.35 : 1;
  const dirtPenalty = state.cleanliness < 15 ? 2.0 : state.cleanliness < 30 ? 1.35 : 1;
  const envPatienceMult = Math.max(stockPenalty, dirtPenalty);

  for (let reg = 0; reg < 3; reg++) {
    const queue = getRegisterQueue(state, reg);
    const cashier = getCashierAtRegister(state, reg);
    const cashierReady = !!cashier && !cashier.moving;

    queue.forEach((cust, idx) => {
      // Position smoothly in lane
      const slotX = REGISTER_XS[reg];
      const slotY = QUEUE_START_Y - idx * QUEUE_STEP_Y;
      const dx = slotX - cust.x;
      const dy = slotY - cust.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 3) {
        const step = Math.min(dist, custSpeed * 1.15 * dt);
        cust.x += (dx / dist) * step;
        cust.y += (dy / dist) * step;
        // Can also slip on a spill while walking across the aisle toward the register!
        if (dist > 28 && trySlipOnSpill(state, cust, rng)) return;
      } else {
        cust.x = slotX;
        cust.y = slotY;
      }

      // Allow back-of-line customer at unattended lane to hop to a shorter open lane
      if (!cashier && idx === queue.length - 1) {
        cust.hopCooldown -= dt;
        if (cust.hopCooldown <= 0) {
          cust.hopCooldown = 1.6;
          for (let alt = 0; alt < 3; alt++) {
            if (alt === reg) continue;
            const altCashier = getCashierAtRegister(state, alt);
            if (!altCashier) continue;
            const altLen = getRegisterQueue(state, alt).length;
            if (altLen < queue.length) {
              cust.registerIndex = alt;
              break;
            }
          }
        }
      }

      // Front customer gets checked out if cashier is ready at counter
      const atFront = idx === 0 && dist < 16;
      if (atFront && cashierReady && cashier) {
        const speedMult = skillMultiplier(cashier.skills.checkout) * boostMult;
        // Very low stock slows checkout slightly ("checking if we have it")
        const stockSlow = state.stock <= 15 ? 0.72 : 1;
        cust.checkoutProgress += (dt * speedMult * stockSlow) / cust.checkoutDuration;
        // Patience drains much slower while actively being served
        cust.patience -= dt * 0.25 * envPatienceMult;

        if (cust.checkoutProgress >= 1) {
          cust.state = 'leaving_happy';
          cust.targetX = REGISTER_XS[reg] + (reg === 0 ? -36 : reg === 2 ? 36 : 0);
          cust.targetY = WORLD_H + 26;
          state.customersServed += 1;
          state.salesCents += cust.saleCents;

          // Combo & tip upkeep: clean & well-stocked store builds combo AND pays +25% bonus!
          const storeHealthy = state.stock >= 55 && state.cleanliness >= 55;
          state.streak = storeHealthy ? state.streak + 1 : Math.max(1, state.streak);
          const prevCombo = state.combo;
          const newCombo = clamp(1 + Math.floor(state.streak / 3), 1, 5);
          state.combo = newCombo;
          if (newCombo > state.maxCombo) state.maxCombo = newCombo;
          if (newCombo > prevCombo) {
            state.soundQueue.push('combo_up');
            addFloatingText(
              state,
              REGISTER_XS[reg],
              COUNTER_Y - 54,
              newCombo === 5 ? '🔥 ¡RACHA x5 MÁXIMA!' : `✨ ¡RACHA x${newCombo}!`,
              '#d97706',
            );
            spawnSparkles(state, REGISTER_XS[reg], COUNTER_Y - 26, '#f59e0b', 10, rng);
            if (newCombo >= 4 && state.comboBoostCooldown <= 0) {
              state.comboBoostCooldown = 18;
              triggerCoffeeBoost(state, `Racha x${newCombo}`, rng);
            }
          }

          // Endless comeback reward: every 18 happy customers with a healthy store restores 1 heart!
          if (state.mode === 'endless' && storeHealthy) {
            state.perfectBonusCounter += 1;
            if (state.perfectBonusCounter >= 18) {
              state.perfectBonusCounter = 0;
              if (state.lives < state.maxLives) {
                state.lives += 1;
                addFloatingText(
                  state,
                  REGISTER_XS[reg],
                  COUNTER_Y - 52,
                  '+1 ♥ Buen servicio',
                  '#e11d48',
                );
                spawnSparkles(state, REGISTER_XS[reg], COUNTER_Y - 24, '#fb7185', 10, rng);
              }
            }
          }

          const patienceRatio = cust.patience / cust.maxPatience;
          const speedBonus = patienceRatio > 0.65 ? 55 : patienceRatio > 0.35 ? 25 : 0;
          const healthyMult = storeHealthy ? 1.25 : 1;
          const points = Math.round((cust.baseScore + speedBonus) * healthyMult * state.combo);
          state.score += points;

          const pesos = Math.round(cust.saleCents / 100);
          addFloatingText(
            state,
            REGISTER_XS[reg],
            COUNTER_Y - 30,
            `+$${pesos} · +${points} pts${state.combo > 1 ? ` x${state.combo}` : ''}`,
            '#059669',
          );
          spawnSparkles(state, REGISTER_XS[reg], COUNTER_Y - 12, '#10b981', 6, rng);
          state.soundQueue.push('checkout');
        }
      } else {
        // Waiting in queue
        cust.patience -= dt * envPatienceMult;
      }

      if (cust.patience <= 0 && cust.state === 'queueing') {
        const reason =
          stockPenalty > 1 && stockPenalty >= dirtPenalty
            ? 'stock'
            : dirtPenalty > 1
              ? 'dirt'
              : 'wait';
        const msg =
          reason === 'stock'
            ? '¡Sin surtido!'
            : reason === 'dirt'
              ? '¡Qué asco!'
              : '¡Mucho tiempo!';
        loseCustomer(state, cust, reason, msg);
      }
    });
  }

  // Clean up departed customers
  state.customers = state.customers.filter(
    (c) =>
      c.state === 'browsing' ||
      c.state === 'slipping' ||
      c.state === 'queueing' ||
      (c.x > -24 && c.x < WORLD_W + 24 && c.y < WORLD_H + 24),
  );

  // Update floating texts
  for (const ft of state.floatingTexts) {
    ft.y -= 28 * dt;
    ft.life -= dt;
  }
  state.floatingTexts = state.floatingTexts.filter((ft) => ft.life > 0);

  // Update sparkles
  for (const sp of state.sparkles) {
    sp.x += sp.vx * dt;
    sp.y += sp.vy * dt;
    sp.life -= dt;
  }
  state.sparkles = state.sparkles.filter((sp) => sp.life > 0);

  // Update flying product animations (shelf -> customer or box -> shelf)
  for (const fi of state.flyingItems) {
    fi.progress += dt / fi.duration;
  }
  state.flyingItems = state.flyingItems.filter((fi) => fi.progress < 1);
}

export type ZoneTarget =
  | { kind: 'supplier'; label: string }
  | { kind: 'restock'; shelfIndex?: number; label: string }
  | { kind: 'register'; registerIndex: number; label: string }
  | { kind: 'clean'; messId?: number; x: number; y: number; label: string };

/** Touch-friendly cashier lookup (generous radius covering the full 3/4 character). */
export function findCashierAt(
  state: GameState,
  x: number,
  y: number,
  radius = 38,
): Cashier | undefined {
  let best: Cashier | undefined;
  let bestDist = radius;
  for (const c of state.cashiers) {
    const d = Math.hypot(x - c.x, y - (c.y - 4));
    if (d <= bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/** Detects which interactive store zone lies under pointer coordinates (x, y). */
export function detectZoneAt(state: GameState, x: number, y: number): ZoneTarget | null {
  // 1. Active supplier dock on right wall
  if (state.supplier.active && x >= 648 && x <= 798 && y >= 64 && y <= 242) {
    return { kind: 'supplier', label: '🚚 Recibir proveedor' };
  }

  // 2. Top shelves zone (Abarrotes, Bebidas, Botanas, Lácteos) — detect exact shelf!
  if (x >= 35 && x <= 645 && y >= 20 && y <= 156) {
    let closestShelf = 0;
    let closestDx = Infinity;
    for (let i = 0; i < SHELF_COUNT; i++) {
      const dx = Math.abs(x - SHELF_CENTERS[i]);
      if (dx < closestDx) {
        closestDx = dx;
        closestShelf = i;
      }
    }
    return {
      kind: 'restock',
      shelfIndex: closestShelf,
      label: `📦 Rellenar ${SHELF_NAMES[closestShelf]}`,
    };
  }

  // 3. Specific mess / spill on floor (generous 42px touch target)
  let nearestMess: Mess | undefined;
  let nearestDist = 42;
  for (const m of state.messes) {
    const d = Math.hypot(x - m.x, y - m.y);
    if (d <= nearestDist) {
      nearestDist = d;
      nearestMess = m;
    }
  }
  if (nearestMess) {
    return {
      kind: 'clean',
      messId: nearestMess.id,
      x: nearestMess.x,
      y: nearestMess.y,
      label: '🧹 Limpiar mancha',
    };
  }

  // 4. Register counters & checkout zones (Caja 1, 2, 3)
  if (y >= 330 && y <= 496) {
    let closestReg = -1;
    let closestDx = 96;
    for (let i = 0; i < 3; i++) {
      const dx = Math.abs(x - REGISTER_XS[i]);
      if (dx <= closestDx) {
        closestDx = dx;
        closestReg = i;
      }
    }
    if (closestReg >= 0) {
      return {
        kind: 'register',
        registerIndex: closestReg,
        label: `🏪 Ir a Caja ${closestReg + 1}`,
      };
    }
  }

  // 5. Center shopping aisle -> clean floor
  if (x >= 56 && x <= 660 && y >= 156 && y <= 332) {
    return { kind: 'clean', x, y, label: '🧹 Limpiar piso' };
  }

  return null;
}

export function applyZoneToCashier(state: GameState, cashierId: number, zone: ZoneTarget): boolean {
  if (state.status !== 'playing') return false;
  if (zone.kind === 'supplier') {
    if (!state.supplier.active) return false;
    assignCashierTask(state, cashierId, 'supplier');
    return true;
  }
  if (zone.kind === 'restock') {
    assignCashierTask(state, cashierId, 'restock', zone.shelfIndex);
    return true;
  }
  if (zone.kind === 'register') {
    assignCashierTask(state, cashierId, 'register', zone.registerIndex);
    return true;
  }
  assignCashierTask(state, cashierId, 'clean');
  const cashier = state.cashiers.find((c) => c.id === cashierId);
  if (cashier && zone.messId !== undefined) {
    const mess = state.messes.find((m) => m.id === zone.messId);
    if (mess) {
      cashier.targetMessId = mess.id;
      cashier.targetX = mess.x;
      cashier.targetY = mess.y;
    }
  }
  return true;
}

/** Hit-testing for direct clicks/taps on the store map. */
export function handleCanvasClick(state: GameState, x: number, y: number): boolean {
  if (state.status !== 'playing') return false;

  // 1. Tapping a cashier selects them
  const hitCashier = findCashierAt(state, x, y, 36);
  if (hitCashier) {
    state.selectedCashier = hitCashier.id;
    return true;
  }

  // 2. Otherwise dispatch currently selected cashier to the tapped zone
  const zone = detectZoneAt(state, x, y);
  if (!zone) return false;
  return applyZoneToCashier(state, state.selectedCashier, zone);
}
