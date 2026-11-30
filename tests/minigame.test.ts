import { test, before, after } from 'node:test';
import { strict as a } from 'node:assert';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  CHARACTER_ROSTER,
  SHIFT_DURATION_SEC,
  SUPPLIER_SPOT,
  REGISTER_XS,
  COUNTER_Y,
  SHELF_CAPACITY,
  SHELF_CENTERS,
  SHOP_Y,
  RESTOCK_Y,
  assignCashierTask,
  createInitialState,
  getShiftSpawnInterval,
  handleCanvasClick,
  skillMultiplier,
  stepGame,
} from '../apps/web/src/minigame-engine.js';

if (
  !process.env.MIGRATION_DATABASE_URL ||
  process.env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.MIGRATION_DATABASE_URL).hostname,
  )
)
  throw Error('Las pruebas requieren PostgreSQL local.');

process.env.NODE_ENV = 'test';
const { app } = await import('../apps/api/src/server.js');
const { pool } = await import('../apps/api/src/db.js');
const { issueSession } = await import('../apps/api/src/security.js');

const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const branchA = randomUUID();
const branchB = randomUUID();
const userIds: string[] = [];

let server: ReturnType<typeof app.listen>;
let base: string;
let ownerToken: string;
let adminToken: string;
let emp1Token: string;
let emp2Token: string;
let otherBranchToken: string;
let ownerId: string;
let adminId: string;
let emp1Id: string;
let emp2Id: string;

async function api(path: string, token: string, body?: unknown) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  await db.connect();
  await db.query('INSERT INTO branches(id,name,register_count) VALUES($1,$2,3),($3,$4,2)', [
    branchA,
    'Sucursal Minijuego A',
    branchB,
    'Sucursal Minijuego B',
  ]);

  const makeUser = async (
    name: string,
    role: 'superadmin' | 'admin' | 'employee',
    branch: string | null,
  ) => {
    const id = randomUUID();
    userIds.push(id);
    const username = `mg_${id.slice(0, 8)}`;
    await db.query('INSERT INTO users(id,username,name,role,branch_id) VALUES($1,$2,$3,$4,$5)', [
      id,
      username,
      name,
      role,
      branch,
    ]);
    const session = await issueSession({
      id,
      username,
      name,
      role,
      branch_id: branch,
      active: true,
      auth_version: 1,
    });
    return { id, token: session.access_token };
  };

  const owner = await makeUser('César Dueño', 'superadmin', null);
  const admin = await makeUser('Laura Admin', 'admin', branchA);
  const emp1 = await makeUser('Ana Cajera', 'employee', branchA);
  const emp2 = await makeUser('Luis Cajero', 'employee', branchA);
  const other = await makeUser('Carlos Otra', 'employee', branchB);

  ownerId = owner.id;
  ownerToken = owner.token;
  adminId = admin.id;
  adminToken = admin.token;
  emp1Id = emp1.id;
  emp1Token = emp1.token;
  emp2Id = emp2.id;
  emp2Token = emp2.token;
  otherBranchToken = other.token;

  server = app.listen(0);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('No se pudo abrir servidor de prueba.');
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  server?.close();
  await db.query('DELETE FROM minigame_scores WHERE branch_id IN ($1,$2)', [branchA, branchB]);
  await db.query('DELETE FROM auth_sessions WHERE user_id = ANY($1::uuid[])', [userIds]);
  await db.query('DELETE FROM clock_records WHERE branch_id IN ($1,$2)', [branchA, branchB]);
  await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
  await db.query('DELETE FROM branches WHERE id IN ($1,$2)', [branchA, branchB]);
  await db.end();
  await pool.end();
});

test('motor del minijuego: 3 cajeros atienden, rellenan, limpian y reciben proveedor', () => {
  const rng = () => 0.35;
  const state = createInitialState('shift', 'morning', 'playing');
  a.equal(state.cashiers.length, 3);
  a.deepEqual(
    state.cashiers.map((c) => c.specialty),
    ['checkout', 'restock', 'clean'],
  );

  // Drop stock & create a mess to test restocking and cleaning directly
  state.stock = 55;
  state.cleanliness = 60;
  state.messes.push({
    id: 999,
    x: 320,
    y: 230,
    kind: 'spill',
    color: '#f97316',
    progress: 0,
    size: 16,
  });

  // Assign Mateo (1) to restock and Valeria (2) to clean; Sofía (0) stays at Caja 1
  assignCashierTask(state, 1, 'restock');
  assignCashierTask(state, 2, 'clean');
  a.equal(state.cashiers[1].task, 'restock');
  a.equal(state.cashiers[2].task, 'clean');

  // Step 17 seconds so customers arrive, browse, queue, get served, shelves refill, mess gets cleaned
  for (let i = 0; i < 340; i++) stepGame(state, 0.05, rng);

  a.ok(state.stock > 70, `Esperaba surtido recuperado, obtuvo ${state.stock}`);
  a.ok(state.messesCleaned >= 1, 'Valeria debe limpiar al menos una mancha');
  a.ok(state.customersServed >= 1, 'Sofía debe atender al menos un cliente');
  a.ok(state.score > 0 && state.salesCents > 0, 'Debe acumular puntos y venta simulada');

  // Trigger supplier event and receive it via canvas click
  state.supplier = {
    active: true,
    timeLeft: 18,
    maxTime: 18,
    progress: 0,
    duration: 2.0,
    company: 'Refrescos del Norte',
  };
  state.stock = 40;
  state.selectedCashier = 1;
  const clicked = handleCanvasClick(state, SUPPLIER_SPOT.x + 20, SUPPLIER_SPOT.y);
  a.equal(clicked, true);
  a.equal(state.cashiers[1].task, 'supplier');

  for (let i = 0; i < 90; i++) stepGame(state, 0.05, rng);
  a.equal(state.suppliersReceived, 1);
  a.ok(state.stock >= 70, 'El proveedor debe recargar surtido');

  // Clicking register 2 moves selected cashier there (swapping cleanly)
  state.selectedCashier = 0;
  handleCanvasClick(state, REGISTER_XS[2], COUNTER_Y);
  a.equal(state.cashiers[0].task, 'register');
  a.equal(state.cashiers[0].registerIndex, 2);
});

test('motor del minijuego: modo Turno termina al cumplir tiempo y modo Infinito al perder 5 vidas', () => {
  const rng = () => 0.4;
  // Shift mode ends at SHIFT_DURATION_SEC
  const shift = createInitialState('shift', 'afternoon', 'playing');
  shift.elapsed = SHIFT_DURATION_SEC - 0.1;
  shift.score = 16500;
  shift.customersServed = 42;
  shift.customersLost = 2;
  shift.stockIntegral = 75 * shift.elapsed;
  shift.cleanIntegral = 80 * shift.elapsed;
  stepGame(shift, 0.08, rng);
  stepGame(shift, 0.08, rng);
  a.equal(shift.status, 'finished');
  a.equal(shift.grade, 'A');

  // Empty shelves cause browsing customers to walk out empty-handed
  const emptyStore = createInitialState('shift', 'morning', 'playing');
  emptyStore.shelfStocks = [0, 0, 0, 0];
  emptyStore.stock = 0;
  for (let i = 0; i < 160; i++) stepGame(emptyStore, 0.05, rng);
  a.ok(emptyStore.customersLost >= 1, 'Los clientes deben irse si los anaqueles están vacíos');

  // Endless mode ends when 5 customers run out of patience
  const endless = createInitialState('endless', 'morning', 'playing');
  // Move all cashiers off registers so customers wait and leave angry
  assignCashierTask(endless, 0, 'restock');
  assignCashierTask(endless, 1, 'restock');
  assignCashierTask(endless, 2, 'restock');
  endless.stock = 5;
  for (let i = 0; i < 6; i++) {
    endless.customers.push({
      id: 100 + i,
      kind: 'rushed',
      shirtColor: '#ef4444',
      x: REGISTER_XS[0],
      y: 350 - i * 20,
      targetX: REGISTER_XS[0],
      targetY: 350 - i * 20,
      state: 'queueing',
      registerIndex: 0,
      shoppingList: [0],
      shoppingIndex: 1,
      carriedItems: [{ shelfIndex: 0, color: '#ef4444' }],
      missedItems: 0,
      browseTimer: 2,
      browseDuration: 2,
      checkoutProgress: 0,
      checkoutDuration: 2,
      patience: 0.05,
      maxPatience: 12,
      stockDrain: 4,
      dirtAmount: 4,
      saleCents: 9000,
      baseScore: 120,
      hopCooldown: 5,
    });
  }
  stepGame(endless, 0.05, rng);
  a.equal(endless.lives, 0);
  a.equal(endless.status, 'finished');
});

test('motor del minijuego: clientes toman productos de cada estante y cajero rellena uno por uno', () => {
  const rng = () => 0.5;
  const state = createInitialState('shift', 'morning', 'playing');
  state.spawnTimer = 999; // control customers explicitly
  state.shelfStocks = [6, 6, 6, 6];
  state.stock = 100;
  state.cleanliness = 70; // keep cashiers busy polishing without triggering dirty-floor walkout

  // 1. Multi-shelf customer ("cart") visits 3 shelves: Abarrotes (0), Bebidas (1), Lácteos (3)
  state.customers.push({
    id: 501,
    kind: 'cart',
    shirtColor: '#2563eb',
    x: SHELF_CENTERS[0],
    y: SHOP_Y,
    targetX: SHELF_CENTERS[0],
    targetY: SHOP_Y,
    state: 'browsing',
    registerIndex: 0,
    shoppingList: [0, 1, 3],
    shoppingIndex: 0,
    carriedItems: [],
    missedItems: 0,
    browseTimer: 0,
    browseDuration: 0.55,
    checkoutProgress: 0,
    checkoutDuration: 2,
    patience: 30,
    maxPatience: 30,
    stockDrain: 3,
    dirtAmount: 4,
    saleCents: 10000,
    baseScore: 150,
    hopCooldown: 10,
  });

  // 2. Single-item rushed customer visits only Botanas (2)
  state.customers.push({
    id: 502,
    kind: 'rushed',
    shirtColor: '#ef4444',
    x: SHELF_CENTERS[2],
    y: SHOP_Y,
    targetX: SHELF_CENTERS[2],
    targetY: SHOP_Y,
    state: 'browsing',
    registerIndex: 1,
    shoppingList: [2],
    shoppingIndex: 0,
    carriedItems: [],
    missedItems: 0,
    browseTimer: 0,
    browseDuration: 0.5,
    checkoutProgress: 0,
    checkoutDuration: 1.5,
    patience: 30,
    maxPatience: 30,
    stockDrain: 1,
    dirtAmount: 2,
    saleCents: 5000,
    baseScore: 100,
    hopCooldown: 10,
  });

  // Move all cashiers off registers so neither customer finishes checkout yet
  assignCashierTask(state, 0, 'clean');
  assignCashierTask(state, 1, 'clean');
  assignCashierTask(state, 2, 'clean');

  // Step until both customers finish grabbing from their shelves and reach the queue
  for (let i = 0; i < 160; i++) {
    state.cleanliness = 70;
    stepGame(state, 0.05, rng);
  }

  const multi = state.customers.find((c) => c.id === 501)!;
  const single = state.customers.find((c) => c.id === 502)!;
  a.equal(multi.state, 'queueing');
  a.equal(single.state, 'queueing');
  a.equal(multi.carriedItems.length, 3, 'El cliente con carrito debe llevar 3 productos reales');
  a.equal(single.carriedItems.length, 1, 'El cliente con prisa debe llevar 1 producto real');
  a.deepEqual(
    state.shelfStocks,
    [5, 5, 5, 5],
    'Cada estante visitado debe descontar exactamente 1 pieza',
  );
  a.ok(
    multi.checkoutDuration > single.checkoutDuration + 1.0,
    `Cliente con 3 productos (${multi.checkoutDuration}s) debe tardar más en caja que cliente con 1 (${single.checkoutDuration}s)`,
  );

  // 3. Cashier assigned to restock shelf 0 refills shelf 0 piece-by-piece WITHOUT touching shelves 1..3 first,
  //    then walks to the next needy shelf once shelf 0 reaches full capacity!
  const restockState = createInitialState('shift', 'morning', 'playing');
  restockState.spawnTimer = 999;
  restockState.shelfStocks = [4, 2, 6, 3];
  restockState.stock = Math.round(((4 + 2 + 6 + 3) / (4 * SHELF_CAPACITY)) * 100);

  // Place Mateo right in front of shelf 0 and assign him to shelf 0
  const mateo = restockState.cashiers[1];
  mateo.x = SHELF_CENTERS[0];
  mateo.y = RESTOCK_Y;
  assignCashierTask(restockState, 1, 'restock', 0);
  a.equal(mateo.targetShelf, 0);

  // Step 0.55s: Mateo adds 1 item to shelf 0 (4 -> 5), other shelves unchanged
  for (let i = 0; i < 11; i++) stepGame(restockState, 0.05, rng);
  a.equal(restockState.shelfStocks[0], 5, 'Debe rellenar el estante 0 pieza por pieza');
  a.equal(restockState.shelfStocks[1], 2, 'No debe rellenar otros estantes al mismo tiempo');
  a.equal(restockState.shelfStocks[3], 3, 'Estante 3 debe seguir intacto mientras atiende el 0');

  // Step 0.55s more: shelf 0 reaches 6/6 and Mateo automatically heads to another needy shelf!
  for (let i = 0; i < 11; i++) stepGame(restockState, 0.05, rng);
  a.equal(restockState.shelfStocks[0], SHELF_CAPACITY);
  const nextShelf = restockState.cashiers[1].targetShelf as number | null;
  a.ok(
    nextShelf === 1 || nextShelf === 3,
    `Al llenar estante 0 debe caminar al siguiente estante bajo (actual: ${nextShelf})`,
  );
  a.notEqual(restockState.cashiers[1].targetX, SHELF_CENTERS[0]);

  // Step until Mateo finishes walking and refilling all remaining shelves
  for (let i = 0; i < 200; i++) stepGame(restockState, 0.05, rng);
  a.deepEqual(
    restockState.shelfStocks,
    [SHELF_CAPACITY, SHELF_CAPACITY, SHELF_CAPACITY, SHELF_CAPACITY],
    'Mateo debe recorrer y llenar todos los estantes faltantes uno por uno',
  );

  // Re-sending a cashier when all shelves are already full must NOT award free score
  const scoreBefore = restockState.score;
  assignCashierTask(restockState, 1, 'restock', 0);
  stepGame(restockState, 0.05, rng);
  a.equal(restockState.score, scoreBefore, 'No debe dar puntos gratis si ya están llenos');

  // Sending 2 cashiers to the same needy shelf separates them horizontally so names don't overlap
  restockState.shelfStocks = [2, 6, 6, 6];
  restockState.stock = Math.round(((2 + 6 + 6 + 6) / (4 * SHELF_CAPACITY)) * 100);
  assignCashierTask(restockState, 1, 'restock', 0);
  assignCashierTask(restockState, 2, 'restock', 0);
  a.notEqual(
    restockState.cashiers[1].targetX,
    restockState.cashiers[2].targetX,
    'Dos cajeros en el mismo estante deben separarse horizontalmente',
  );
});

test('motor del minijuego: reacciones de clientes (sin producto, resbalón, asco y espera)', () => {
  const rng = () => 0.1; // deterministic low roll so slip & disgust trigger reliably

  // 1. Empty shelf -> customer immediately storms out angry naming the missing shelf
  const sStock = createInitialState('shift', 'morning', 'playing');
  sStock.spawnTimer = 999;
  sStock.shelfStocks = [0, 6, 6, 6];
  sStock.stock = 75;
  sStock.customers.push({
    id: 701,
    kind: 'rushed',
    shirtColor: '#ef4444',
    x: SHELF_CENTERS[0],
    y: SHOP_Y,
    targetX: SHELF_CENTERS[0],
    targetY: SHOP_Y,
    state: 'browsing',
    registerIndex: 0,
    shoppingList: [0],
    shoppingIndex: 0,
    carriedItems: [],
    missedItems: 0,
    browseTimer: 0.45,
    browseDuration: 0.5,
    checkoutProgress: 0,
    checkoutDuration: 1.5,
    patience: 15,
    maxPatience: 15,
    stockDrain: 1,
    dirtAmount: 2,
    saleCents: 8000,
    baseScore: 135,
    hopCooldown: 5,
  });
  stepGame(sStock, 0.08, rng);
  const cStock = sStock.customers.find((c) => c.id === 701)!;
  a.equal(cStock.state, 'leaving_angry');
  a.equal(cStock.reason, 'stock');
  a.equal(cStock.reactionText, '¡No hay Abarrotes!');
  a.equal(sStock.customersLost, 1);

  // 2a. With cleanliness >= 30%, customer walks right over a spill with NO slip or complaint!
  const sSafeSlip = createInitialState('shift', 'morning', 'playing');
  sSafeSlip.spawnTimer = 999;
  sSafeSlip.cleanliness = 45;
  sSafeSlip.messes = [
    {
      id: 800,
      x: 240,
      y: 220,
      kind: 'spill',
      color: '#f97316',
      progress: 0,
      size: 16,
      age: 3,
    },
  ];
  sSafeSlip.customers.push({
    id: 7020,
    kind: 'normal',
    shirtColor: '#3b82f6',
    x: 228,
    y: 220,
    targetX: 300,
    targetY: 220,
    state: 'browsing',
    registerIndex: 0,
    shoppingList: [1],
    shoppingIndex: 0,
    carriedItems: [],
    missedItems: 0,
    browseTimer: 0,
    browseDuration: 0.5,
    checkoutProgress: 0,
    checkoutDuration: 2,
    patience: 20,
    maxPatience: 20,
    stockDrain: 1,
    dirtAmount: 2,
    saleCents: 8000,
    baseScore: 100,
    hopCooldown: 5,
  });
  stepGame(sSafeSlip, 0.1, rng);
  a.equal(
    sSafeSlip.customers.find((c) => c.id === 7020)!.state,
    'browsing',
    'Con limpieza >= 30% ningún cliente debe tropezar ni molestarse con la basura',
  );

  // 2b. With cleanliness < 30%, slipping on a spill -> falls ('slipping'), plays 'slip', leaves furious
  const sSlip = createInitialState('shift', 'morning', 'playing');
  sSlip.spawnTimer = 999;
  sSlip.cleanliness = 20;
  sSlip.messes = [
    {
      id: 801,
      x: 240,
      y: 220,
      kind: 'spill',
      color: '#f97316',
      progress: 0,
      size: 16,
      age: 3,
    },
  ];
  sSlip.customers.push({
    id: 702,
    kind: 'normal',
    shirtColor: '#3b82f6',
    x: 224,
    y: 220,
    targetX: 300,
    targetY: 220,
    state: 'browsing',
    registerIndex: 0,
    shoppingList: [1],
    shoppingIndex: 0,
    carriedItems: [],
    missedItems: 0,
    browseTimer: 0,
    browseDuration: 0.5,
    checkoutProgress: 0,
    checkoutDuration: 2,
    patience: 20,
    maxPatience: 20,
    stockDrain: 1,
    dirtAmount: 2,
    saleCents: 8000,
    baseScore: 100,
    hopCooldown: 5,
  });
  stepGame(sSlip, 0.08, rng);
  const cSlip = sSlip.customers.find((c) => c.id === 702)!;
  a.equal(cSlip.state, 'slipping', 'Debe caerse al pisar un charco cuando limpieza < 30%');
  a.ok(sSlip.soundQueue.includes('slip'), 'Debe disparar sonido de resbalón');
  for (let i = 0; i < 22; i++) stepGame(sSlip, 0.05, rng);
  a.equal(cSlip.state, 'leaving_angry', 'Tras caerse debe levantarse e irse enojado');
  a.equal(cSlip.reason, 'slip');
  a.equal(sSlip.customersLost, 1);

  // 2c. Verify randomized partial initial store (never 100%) and ebb-and-flow customer waves
  for (const seedVal of [0.05, 0.45, 0.92]) {
    const init = createInitialState('shift', 'morning', 'playing', undefined, () => seedVal);
    a.ok(
      init.stock >= 40 && init.stock <= 75,
      `Surtido inicial debe estar entre 40% y 75% (${init.stock}%)`,
    );
    a.ok(init.stock < 100, 'Surtido inicial nunca debe empezar en 100%');
    a.ok(
      init.cleanliness >= 40 && init.cleanliness <= 72,
      `Limpieza inicial debe estar entre 40% y 72% (${init.cleanliness}%)`,
    );
    a.ok(init.messes.length >= 2, 'La tienda debe iniciar con algo de suciedad visible en el piso');
  }
  const openRate = getShiftSpawnInterval(2, 0);
  const peakRate = getShiftSpawnInterval(52, 12);
  const lullRate = getShiftSpawnInterval(76, 0);
  a.ok(openRate > peakRate * 2, 'El inicio debe ser mucho más tranquilo que el pico');
  a.ok(
    lullRate > peakRate * 2,
    'Después del pico debe bajar la intensidad para rellenar y limpiar',
  );

  // 3. Filthy floor (< 30%) -> customer leaves disgusted ('dirt', '¡Qué asco!')
  const sDirt = createInitialState('shift', 'morning', 'playing');
  sDirt.spawnTimer = 999;
  sDirt.cleanliness = 10;
  sDirt.customers.push({
    id: 703,
    kind: 'normal',
    shirtColor: '#10b981',
    x: SHELF_CENTERS[1],
    y: SHOP_Y,
    targetX: SHELF_CENTERS[1],
    targetY: SHOP_Y,
    state: 'browsing',
    registerIndex: 0,
    shoppingList: [1],
    shoppingIndex: 0,
    carriedItems: [],
    missedItems: 0,
    browseTimer: 0.45,
    browseDuration: 0.5,
    checkoutProgress: 0,
    checkoutDuration: 2,
    patience: 20,
    maxPatience: 20,
    stockDrain: 1,
    dirtAmount: 2,
    saleCents: 8000,
    baseScore: 100,
    hopCooldown: 5,
  });
  stepGame(sDirt, 0.08, rng);
  const cDirt = sDirt.customers.find((c) => c.id === 703)!;
  a.equal(cDirt.state, 'leaving_angry');
  a.equal(cDirt.reason, 'dirt');
  a.equal(cDirt.reactionText, '¡Qué asco!');

  // 4. Long wait at unattended register -> leaves angry ('wait', '¡Mucho tiempo!')
  const sWait = createInitialState('shift', 'morning', 'playing');
  sWait.spawnTimer = 999;
  sWait.shelfStocks[0] = 3;
  sWait.stock = 88;
  assignCashierTask(sWait, 0, 'restock', 0);
  sWait.customers.push({
    id: 704,
    kind: 'normal',
    shirtColor: '#8b5cf6',
    x: REGISTER_XS[0],
    y: 344,
    targetX: REGISTER_XS[0],
    targetY: 344,
    state: 'queueing',
    registerIndex: 0,
    shoppingList: [0],
    shoppingIndex: 1,
    carriedItems: [{ shelfIndex: 0, color: '#ef4444' }],
    missedItems: 0,
    browseTimer: 1,
    browseDuration: 1,
    checkoutProgress: 0,
    checkoutDuration: 2,
    patience: 0.03,
    maxPatience: 15,
    stockDrain: 1,
    dirtAmount: 2,
    saleCents: 8000,
    baseScore: 100,
    hopCooldown: 5,
  });
  stepGame(sWait, 0.08, rng);
  const cWait = sWait.customers.find((c) => c.id === 704)!;
  a.equal(cWait.state, 'leaving_angry');
  a.equal(cWait.reason, 'wait');
  a.equal(cWait.reactionText, '¡Mucho tiempo!');

  // 5. Café Express boost triggers on 2nd supplier received and accelerates cashier movement
  const sBoost = createInitialState('shift', 'morning', 'playing');
  sBoost.spawnTimer = 999;
  sBoost.suppliersReceived = 1;
  sBoost.supplier = {
    active: true,
    timeLeft: 18,
    maxTime: 18,
    progress: 0.96,
    duration: 2.0,
    company: 'Botanas Express',
  };
  sBoost.cashiers[1].x = SUPPLIER_SPOT.x;
  sBoost.cashiers[1].y = SUPPLIER_SPOT.y;
  assignCashierTask(sBoost, 1, 'supplier');
  stepGame(sBoost, 0.1, rng);
  a.equal(sBoost.suppliersReceived, 2);
  a.ok(sBoost.boostTimeLeft > 9, 'Al recibir el 2.º proveedor debe activarse Café Express (10 s)');
  a.ok(sBoost.soundQueue.includes('boost'), 'Debe disparar sonido de Café Express');

  // Verify cashier moves +35% faster while Café Express is active
  const baseState = createInitialState('shift', 'morning', 'playing');
  baseState.spawnTimer = 999;
  baseState.shelfStocks[3] = 3;
  baseState.stock = 88;
  const boostedState = createInitialState('shift', 'morning', 'playing');
  boostedState.spawnTimer = 999;
  boostedState.shelfStocks[3] = 3;
  boostedState.stock = 88;
  boostedState.boostTimeLeft = 10;
  assignCashierTask(baseState, 0, 'restock', 3);
  assignCashierTask(boostedState, 0, 'restock', 3);
  stepGame(baseState, 0.1, rng);
  stepGame(boostedState, 0.1, rng);
  const baseDist = Math.hypot(
    baseState.cashiers[0].x - REGISTER_XS[0],
    baseState.cashiers[0].y - 448,
  );
  const boostDist = Math.hypot(
    boostedState.cashiers[0].x - REGISTER_XS[0],
    boostedState.cashiers[0].y - 448,
  );
  a.ok(
    boostDist > baseDist * 1.25,
    `Con Café Express el cajero debe avanzar más rápido (${boostDist.toFixed(1)} vs ${baseDist.toFixed(1)})`,
  );
});

test('motor del minijuego: 6 personajes elegibles con habilidades distintas y Sofía como la mejor', () => {
  a.deepEqual(
    CHARACTER_ROSTER.map((c) => c.name),
    ['Sofía', 'María', 'Mateo', 'Pedro', 'Juan', 'Tomás'],
  );

  // Sofía debe tener la suma más alta de habilidades
  const totals = CHARACTER_ROSTER.map((c) => ({
    id: c.id,
    total: c.skills.restock + c.skills.clean + c.skills.checkout,
  }));
  const sofiaTotal = totals.find((t) => t.id === 'sofia')!.total;
  for (const t of totals) {
    if (t.id !== 'sofia') {
      a.ok(sofiaTotal > t.total, `Sofía (${sofiaTotal}) debe superar a ${t.id} (${t.total})`);
    }
  }

  // Seleccionar un equipo personalizado de 3 personajes (María, Juan, Tomás)
  const custom = createInitialState('shift', 'morning', 'playing', ['maria', 'juan', 'tomas']);
  a.deepEqual(
    custom.cashiers.map((c) => c.name),
    ['María', 'Juan', 'Tomás'],
  );

  // Mateo (limpieza 5/5) limpia más rápido que Pedro (limpieza 1/5)
  const rng = () => 0.5;
  const cleanTest = createInitialState('shift', 'morning', 'playing', ['sofia', 'pedro', 'mateo']);
  cleanTest.spawnTimer = 999;
  cleanTest.messes.push(
    { id: 901, x: 240, y: 240, kind: 'wrapper', color: '#f59e0b', progress: 0, size: 12 },
    { id: 902, x: 460, y: 240, kind: 'wrapper', color: '#f59e0b', progress: 0, size: 12 },
  );
  // Place Pedro directly on mess 901 and Mateo directly on mess 902
  cleanTest.cashiers[1].x = 240;
  cleanTest.cashiers[1].y = 240;
  cleanTest.cashiers[1].task = 'clean';
  cleanTest.cashiers[1].targetMessId = 901;
  cleanTest.cashiers[1].targetX = 240;
  cleanTest.cashiers[1].targetY = 240;
  cleanTest.cashiers[2].x = 460;
  cleanTest.cashiers[2].y = 240;
  cleanTest.cashiers[2].task = 'clean';
  cleanTest.cashiers[2].targetMessId = 902;
  cleanTest.cashiers[2].targetX = 460;
  cleanTest.cashiers[2].targetY = 240;

  for (let i = 0; i < 12; i++) stepGame(cleanTest, 0.05, rng);
  const mPedro = cleanTest.messes.find((m) => m.id === 901);
  const mMateo = cleanTest.messes.find((m) => m.id === 902);
  const progPedro = mPedro ? mPedro.progress : 1;
  const progMateo = mMateo ? mMateo.progress : 1;
  a.ok(
    progMateo > progPedro + 0.2,
    `Mateo (${progMateo.toFixed(2)}) debe limpiar mucho más rápido que Pedro (${progPedro.toFixed(2)})`,
  );
  a.ok(skillMultiplier(5) > skillMultiplier(3) && skillMultiplier(3) > skillMultiplier(1));
});

test('API del minijuego: todos los roles guardan puntajes, ven el ranking e idempotencia', async () => {
  // 1. Employee 1 submits a Shift score -> becomes #1
  const match1 = randomUUID();
  const r1 = await api('/minigame/scores', emp1Token, {
    id: match1,
    mode: 'shift',
    score: 2600,
    customers_served: 18,
    sales_cents: 325000,
    grade: 'B',
    duration_seconds: 150,
    max_combo: 3,
    suppliers_received: 2,
  });
  a.equal(r1.status, 200);
  a.equal(r1.body.duplicate, false);
  a.equal(r1.body.is_personal_best, true);
  a.equal(r1.body.is_branch_record, true);
  a.equal(r1.body.leaderboard.length, 1);
  a.equal(r1.body.leaderboard[0].user_id, emp1Id);

  // Resubmitting same match id is idempotent (no duplicate row)
  const dup = await api('/minigame/scores', emp1Token, {
    id: match1,
    mode: 'shift',
    score: 2600,
    customers_served: 18,
    sales_cents: 325000,
    grade: 'B',
    duration_seconds: 150,
    max_combo: 3,
    suppliers_received: 2,
  });
  a.equal(dup.status, 200);
  a.equal(dup.body.duplicate, true);
  a.equal(dup.body.personal.games_played, 1);

  // 2. Admin submits a higher Shift score -> takes #1
  const r2 = await api('/minigame/scores', adminToken, {
    mode: 'shift',
    score: 4850,
    customers_served: 31,
    sales_cents: 580000,
    grade: 'A',
    duration_seconds: 150,
    max_combo: 4,
    suppliers_received: 3,
  });
  a.equal(r2.status, 200);
  a.equal(r2.body.is_branch_record, true);
  a.equal(r2.body.personal.rank, 1);

  // 3. Superadmin submits in branchA -> takes #1 with S grade
  const r3 = await api('/minigame/scores', ownerToken, {
    branch_id: branchA,
    mode: 'shift',
    score: 6100,
    customers_served: 39,
    sales_cents: 745000,
    grade: 'S',
    duration_seconds: 150,
    max_combo: 5,
    suppliers_received: 4,
  });
  a.equal(r3.status, 200);
  a.equal(r3.body.is_branch_record, true);
  a.equal(r3.body.leaderboard.length, 3);
  a.deepEqual(
    r3.body.leaderboard.map((x: any) => x.user_id),
    [ownerId, adminId, emp1Id],
  );

  // 4. Employee 1 plays again with a lower score -> best remains 2600, games_played becomes 2
  const r4 = await api('/minigame/scores', emp1Token, {
    mode: 'shift',
    score: 1400,
    customers_served: 11,
    sales_cents: 170000,
    grade: 'C',
    duration_seconds: 150,
    max_combo: 2,
    suppliers_received: 1,
  });
  a.equal(r4.status, 200);
  a.equal(r4.body.is_personal_best, false);
  a.equal(r4.body.personal.score, 2600);
  a.equal(r4.body.personal.games_played, 2);

  // 5. Endless mode has its own separate leaderboard
  const r5 = await api('/minigame/scores', emp2Token, {
    mode: 'endless',
    score: 3300,
    customers_served: 24,
    sales_cents: 410000,
    grade: 'B',
    duration_seconds: 215,
    max_combo: 4,
    suppliers_received: 2,
  });
  a.equal(r5.status, 200);
  a.equal(r5.body.leaderboard.length, 1);
  a.equal(r5.body.leaderboard[0].user_id, emp2Id);

  // Employee 2 reads Shift leaderboard and sees all 3 players from branchA
  const boardShift = await api('/minigame/leaderboard?mode=shift', emp2Token);
  a.equal(boardShift.status, 200);
  a.equal(boardShift.body.leaderboard.length, 3);
  a.equal(boardShift.body.personal, null);
  a.equal(boardShift.body.best_by_mode.endless.best_score, 3300);
});

test('API del minijuego: aislamiento estricto entre sucursales y validación', async () => {
  // Branch B employee submits score in Branch B
  const rb = await api('/minigame/scores', otherBranchToken, {
    mode: 'shift',
    score: 9999,
    customers_served: 60,
    sales_cents: 900000,
    grade: 'S',
    duration_seconds: 150,
    max_combo: 5,
    suppliers_received: 4,
  });
  a.equal(rb.status, 200);
  a.equal(rb.body.leaderboard.length, 1);

  // Branch A employee does NOT see Branch B's 9999 score
  const boardA = await api('/minigame/leaderboard?mode=shift', emp1Token);
  a.equal(boardA.status, 200);
  a.equal(boardA.body.leaderboard[0].score, 6100);

  // Branch A employee cannot query or write to Branch B
  const crossRead = await api(`/minigame/leaderboard?branch_id=${branchB}&mode=shift`, emp1Token);
  a.equal(crossRead.status, 403);
  const crossWrite = await api('/minigame/scores', emp1Token, {
    branch_id: branchB,
    mode: 'shift',
    score: 500,
    customers_served: 5,
    sales_cents: 50000,
    grade: 'D',
    duration_seconds: 60,
  });
  a.equal(crossWrite.status, 403);

  // Invalid score payload rejected with 400
  const invalid = await api('/minigame/scores', emp1Token, {
    mode: 'shift',
    score: -50,
    customers_served: 5,
    sales_cents: 1000,
    duration_seconds: 60,
  });
  a.equal(invalid.status, 400);
});
