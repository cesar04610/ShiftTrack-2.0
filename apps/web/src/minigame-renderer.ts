import {
  COUNTER_Y,
  ENTRANCE_POS,
  REGISTER_XS,
  SHELF_XS,
  SHIFT_DURATION_SEC,
  WORLD_H,
  WORLD_W,
  getCashierAtRegister,
  getRegisterQueue,
  type Cashier,
  type Customer,
  type GameState,
  type ZoneTarget,
} from './minigame-engine';

export type CanvasInteraction = {
  drag: {
    cashierId: number;
    x: number;
    y: number;
    zone: ZoneTarget | null;
  } | null;
  ripple: {
    x: number;
    y: number;
    color: string;
    age: number;
  } | null;
};

const SKIN_TONES = ['#fde6c4', '#f6cfa6', '#e8b48a', '#d49a6a', '#f9dcc4'];
const HAIR_COLORS = ['#1e293b', '#451a03', '#78350f', '#92400e', '#334155', '#a16207'];

function clamp01(n: number) {
  return Math.max(0, Math.min(1, n));
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawPlant(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Soft shadow
  ctx.beginPath();
  ctx.ellipse(x + 2, y + 12, 16, 7, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.13)';
  ctx.fill();

  // Modern terracotta planter pot (3/4 view)
  ctx.fillStyle = '#c2410c';
  ctx.beginPath();
  ctx.moveTo(x - 11, y);
  ctx.lineTo(x + 11, y);
  ctx.lineTo(x + 8, y + 13);
  ctx.lineTo(x - 8, y + 13);
  ctx.closePath();
  ctx.fill();
  roundRect(ctx, x - 12.5, y - 3, 25, 5, 2.5);
  ctx.fillStyle = '#ea580c';
  ctx.fill();

  // Layered leaves
  const leaves = [
    [-8, -7, 8, -0.4, '#15803d'],
    [8, -7, 8, 0.4, '#16a34a'],
    [-5, -14, 7.5, -0.2, '#16a34a'],
    [6, -13, 7.5, 0.25, '#22c55e'],
    [0, -10, 7, 0, '#4ade80'],
  ] as const;
  for (const [lx, ly, r, rot, col] of leaves) {
    ctx.save();
    ctx.translate(x + lx, y + ly);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, r, r * 0.62, 0, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.restore();
  }
}

function drawWallClock(ctx: CanvasRenderingContext2D, x: number, y: number, state: GameState) {
  // Outer rim + shadow
  ctx.beginPath();
  ctx.arc(x, y + 2, 14, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, 13.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Hour ticks
  ctx.fillStyle = '#94a3b8';
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * 9.5, y + Math.sin(a) * 9.5, 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Live clock hands tied to shift progress / elapsed time
  const progress =
    state.mode === 'shift'
      ? clamp01(state.elapsed / SHIFT_DURATION_SEC)
      : (state.elapsed % 60) / 60;
  const hourAngle =
    -Math.PI / 2 +
    (state.shiftPeriod === 'morning' ? 7.5 : 15) * (Math.PI / 6) +
    progress * Math.PI * 1.2;
  const minAngle = -Math.PI / 2 + progress * Math.PI * 14;

  ctx.strokeStyle = '#0f172a';
  ctx.lineCap = 'round';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(hourAngle) * 6, y + Math.sin(hourAngle) * 6);
  ctx.stroke();

  ctx.strokeStyle = '#dc2626';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(minAngle) * 8.5, y + Math.sin(minAngle) * 8.5);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 1.8, 0, Math.PI * 2);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
}

function drawBackWall(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  accentColor: string,
  branchName: string,
) {
  // Warm plaster wall
  const wallGrad = ctx.createLinearGradient(0, 0, 0, 56);
  wallGrad.addColorStop(0, '#f3efe6');
  wallGrad.addColorStop(1, '#e8e1d3');
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, WORLD_W, 56);

  // Subtle architectural wainscoting & baseboard
  ctx.fillStyle = '#ddd4c4';
  ctx.fillRect(0, 42, WORLD_W, 14);
  ctx.fillStyle = '#c8bda9';
  ctx.fillRect(0, 53, WORLD_W, 3);

  // Decorative awning canopy accent strip along top edge
  const stripeW = 32;
  for (let sx = 0; sx < WORLD_W; sx += stripeW) {
    ctx.fillStyle = (sx / stripeW) % 2 === 0 ? accentColor : '#ffffff';
    ctx.globalAlpha = (sx / stripeW) % 2 === 0 ? 0.85 : 0.7;
    ctx.fillRect(sx, 0, stripeW, 7);
  }
  ctx.globalAlpha = 1;

  // Storefront Signboard with real branch name
  const signText = (branchName || 'Mostrador 2.0').toUpperCase().slice(0, 24);
  const signW = Math.max(190, Math.min(280, signText.length * 9 + 54));
  const signX = 345 - signW / 2;
  roundRect(ctx, signX, 13, signW, 29, 9);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
  ctx.fill();
  roundRect(ctx, signX, 11, signW, 29, 9);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Accent dot + branch name
  ctx.beginPath();
  ctx.arc(signX + 16, 25.5, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = accentColor;
  ctx.fill();
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 12px "DM Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(signText, signX + signW / 2 + 5, 29.5);

  // Live ticking wall clock on left
  drawWallClock(ctx, 92, 27, state);

  // Mini promotional wall posters on right
  roundRect(ctx, 566, 13, 52, 28, 5);
  ctx.fillStyle = '#fef3c7';
  ctx.fill();
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#b45309';
  ctx.font = '800 8.5px "DM Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('OFERTA', 592, 25);
  ctx.fillStyle = '#dc2626';
  ctx.font = '800 9.5px "DM Sans", system-ui, sans-serif';
  ctx.fillText('2 x 1', 592, 36);

  // Warm ambient wall-to-floor shadow
  const shadowGrad = ctx.createLinearGradient(0, 56, 0, 74);
  shadowGrad.addColorStop(0, 'rgba(15, 23, 42, 0.11)');
  shadowGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = shadowGrad;
  ctx.fillRect(0, 56, WORLD_W, 18);
}

const SHELF_UNITS = [
  {
    x: 56,
    label: 'Abarrotes',
    kind: 'boxes' as const,
    topColor: '#9a3412',
    bodyColor: '#7c2d12',
    innerColor: '#fffbeb',
    railColor: '#f59e0b',
    items: ['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#ec4899'],
  },
  {
    x: 202,
    label: 'Bebidas',
    kind: 'bottles' as const,
    topColor: '#0e7490',
    bodyColor: '#155e75',
    innerColor: '#ecfeff',
    railColor: '#06b6d4',
    items: ['#0ea5e9', '#10b981', '#dc2626', '#06b6d4', '#f59e0b', '#6366f1'],
  },
  {
    x: 348,
    label: 'Botanas',
    kind: 'bags' as const,
    topColor: '#b45309',
    bodyColor: '#78350f',
    innerColor: '#fefce8',
    railColor: '#eab308',
    items: ['#f59e0b', '#ef4444', '#84cc16', '#a855f7', '#fb923c', '#14b8a6'],
  },
  {
    x: 494,
    label: 'Lácteos',
    kind: 'fridge' as const,
    topColor: '#0284c7',
    bodyColor: '#0369a1',
    innerColor: '#e0f2fe',
    railColor: '#38bdf8',
    items: ['#ffffff', '#38bdf8', '#fde047', '#f8fafc', '#60a5fa', '#34d399'],
  },
];

function drawShelves(ctx: CanvasRenderingContext2D, state: GameState, pulse: number) {
  const lowStock = state.stock < 35;

  // Subtle highlight halo around shelf zone if low stock
  if (lowStock) {
    roundRect(ctx, 44, 48, 594, 102, 16);
    ctx.fillStyle = `rgba(254, 226, 226, ${0.42 + pulse * 0.3})`;
    ctx.fill();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  // Cool cyan floor glow in front of the refrigerated Dairy cooler
  const fridgeGlow = ctx.createLinearGradient(0, 126, 0, 164);
  fridgeGlow.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
  fridgeGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = fridgeGlow;
  ctx.fillRect(496, 126, 126, 38);

  SHELF_UNITS.forEach((unit, sIdx) => {
    const sy = 50;
    const shelfCount = state.shelfStocks[sIdx] ?? 0;
    const isEmpty = shelfCount === 0;
    const beingRestocked = state.cashiers.some(
      (c) => c.task === 'restock' && !c.moving && c.targetShelf === sIdx,
    );

    // Highlight halo when this specific shelf is empty or being actively restocked
    if (isEmpty) {
      roundRect(ctx, unit.x - 4, sy - 4, 138, 92, 13);
      ctx.fillStyle = `rgba(254, 226, 226, ${0.55 + pulse * 0.35})`;
      ctx.fill();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else if (beingRestocked) {
      roundRect(ctx, unit.x - 4, sy - 4, 138, 92, 13);
      ctx.fillStyle = 'rgba(209, 250, 229, 0.55)';
      ctx.fill();
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Floor contact drop shadow
    roundRect(ctx, unit.x + 3, sy + 76, 126, 13, 6);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
    ctx.fill();

    // Main 3/4 fixture body
    roundRect(ctx, unit.x, sy, 130, 82, 10);
    ctx.fillStyle = unit.bodyColor;
    ctx.fill();

    // Top canopy beveled roof (gives 3/4 perspective!)
    roundRect(ctx, unit.x + 2, sy + 2, 126, 11, 6);
    ctx.fillStyle = unit.topColor;
    ctx.fill();

    // Inner backlit shelf cabinet
    roundRect(ctx, unit.x + 6, sy + 13, 118, 58, 6);
    ctx.fillStyle = unit.innerColor;
    ctx.fill();

    // Two shelf ledges with price strips
    ctx.fillStyle = unit.bodyColor;
    ctx.fillRect(unit.x + 6, sy + 41, 118, 4);
    ctx.fillStyle = unit.railColor;
    ctx.fillRect(unit.x + 6, sy + 43, 118, 2);
    ctx.fillStyle = unit.railColor;
    ctx.fillRect(unit.x + 6, sy + 69, 118, 2.5);

    // Individual 3/4 products across 2 tiers x 3 columns driven by THIS shelf's real count!
    unit.items.forEach((itemColor, iIdx) => {
      const col = iIdx % 3;
      const row = Math.floor(iIdx / 3);
      const ix = unit.x + 13 + col * 37;
      const iy = sy + 17 + row * 29;

      if (iIdx < shelfCount) {
        if (unit.kind === 'bottles') {
          // 3 upright colorful bottles side-by-side in 3/4 view!
          for (let b = 0; b < 3; b++) {
            const bx = ix + 2 + b * 9;
            // Bottle body
            roundRect(ctx, bx, iy + 6, 7.5, 16, 2.5);
            ctx.fillStyle = itemColor;
            ctx.fill();
            // Neck & white cap
            ctx.fillStyle = itemColor;
            ctx.fillRect(bx + 2, iy + 2, 3.5, 5);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(bx + 1.5, iy + 1, 4.5, 2.5);
            // Gloss highlight
            ctx.fillStyle = 'rgba(255,255,255,0.45)';
            ctx.fillRect(bx + 1.5, iy + 8, 2, 10);
          }
        } else if (unit.kind === 'bags') {
          // 2 standing bright chip/snack bags with crimped top
          for (let b = 0; b < 2; b++) {
            const bx = ix + 1 + b * 14;
            roundRect(ctx, bx, iy + 3, 12, 19, 4);
            ctx.fillStyle = itemColor;
            ctx.fill();
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
            ctx.lineWidth = 1;
            ctx.stroke();
            // Label oval
            ctx.fillStyle = 'rgba(255,255,255,0.72)';
            ctx.beginPath();
            ctx.ellipse(bx + 6, iy + 12, 4.2, 4.8, 0, 0, Math.PI * 2);
            ctx.fill();
            // Foil top
            ctx.fillStyle = 'rgba(255,255,255,0.45)';
            ctx.fillRect(bx + 1.5, iy + 4, 9, 2.5);
          }
        } else if (unit.kind === 'fridge') {
          // Milk cartons / yogurt jugs in refrigerator
          for (let b = 0; b < 2; b++) {
            const bx = ix + 2 + b * 14;
            roundRect(ctx, bx, iy + 4, 11, 18, 2.5);
            ctx.fillStyle = itemColor;
            ctx.fill();
            ctx.strokeStyle = 'rgba(3, 105, 161, 0.25)';
            ctx.lineWidth = 1;
            ctx.stroke();
            // Carton gable top & stripe
            ctx.fillStyle = '#0284c7';
            ctx.fillRect(bx + 1, iy + 4, 9, 3.5);
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(bx + 2, iy + 11, 7, 4);
          }
        } else {
          // Standing cereal box + canned good in 3/4 view!
          roundRect(ctx, ix + 1, iy + 2, 16, 20, 2.5);
          ctx.fillStyle = itemColor;
          ctx.fill();
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = 'rgba(255,255,255,0.75)';
          roundRect(ctx, ix + 3.5, iy + 5, 11, 6, 1.5);
          ctx.fill();
          // Companion jar/can
          roundRect(ctx, ix + 19, iy + 9, 9, 13, 2);
          ctx.fillStyle = '#fef3c7';
          ctx.fill();
          ctx.fillStyle = itemColor;
          ctx.fillRect(ix + 19, iy + 13, 9, 5);
          ctx.fillStyle = '#94a3b8';
          ctx.fillRect(ix + 19, iy + 8, 9, 2);
        }
      } else {
        // Subtle empty shelf shadow mark
        ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
        roundRect(ctx, ix + 3, iy + 16, 22, 5, 2.5);
        ctx.fill();
      }
    });

    // Refrigerator vertical glass doors & chrome handles
    if (unit.kind === 'fridge') {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(unit.x + 65, sy + 13);
      ctx.lineTo(unit.x + 65, sy + 71);
      ctx.stroke();
      // Chrome handles
      ctx.fillStyle = '#0369a1';
      roundRect(ctx, unit.x + 59, sy + 33, 3, 16, 1.5);
      ctx.fill();
      roundRect(ctx, unit.x + 68, sy + 33, 3, 16, 1.5);
      ctx.fill();
      // Diagonal glass gleam
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.beginPath();
      ctx.moveTo(unit.x + 14, sy + 13);
      ctx.lineTo(unit.x + 34, sy + 13);
      ctx.lineTo(unit.x + 16, sy + 71);
      ctx.lineTo(unit.x + 6, sy + 71);
      ctx.closePath();
      ctx.fill();
    }

    // Crisp category plate on bottom front of gondola (turns red when THIS shelf is empty!)
    roundRect(ctx, unit.x + 22, sy + 74, 86, 16, 8);
    ctx.fillStyle = isEmpty ? '#dc2626' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = isEmpty ? '#b91c1c' : unit.railColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = isEmpty ? '#ffffff' : '#1e293b';
    ctx.font = '800 9.8px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(isEmpty ? `${unit.label} · 0` : unit.label, unit.x + 65, sy + 85.5);
  });

  if (lowStock) {
    roundRect(ctx, 255, 42, 172, 23, 11.5);
    ctx.fillStyle = '#dc2626';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 11px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('📦 ¡RELLENAR ANAQUELES!', 341, 57);
  }
}

function drawEntranceDoor(ctx: CanvasRenderingContext2D, state: GameState) {
  // Check if any customer is near the entrance so the glass doors slide open!
  const nearDoor = state.customers.some(
    (c) => Math.hypot(c.x - ENTRANCE_POS.x, c.y - ENTRANCE_POS.y) < 72,
  );
  const openShift = nearDoor ? 22 : 0;

  // Floor mat inside entrance
  roundRect(ctx, 12, ENTRANCE_POS.y - 38, 48, 76, 8);
  ctx.fillStyle = '#d1fae5';
  ctx.fill();
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Warm sunlight beam spilling onto floor when door opens
  if (nearDoor) {
    const sunGrad = ctx.createLinearGradient(8, ENTRANCE_POS.y, 92, ENTRANCE_POS.y);
    sunGrad.addColorStop(0, 'rgba(254, 240, 138, 0.45)');
    sunGrad.addColorStop(1, 'rgba(254, 240, 138, 0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.moveTo(8, ENTRANCE_POS.y - 34);
    ctx.lineTo(92, ENTRANCE_POS.y - 54);
    ctx.lineTo(92, ENTRANCE_POS.y + 54);
    ctx.lineTo(8, ENTRANCE_POS.y + 34);
    ctx.closePath();
    ctx.fill();
  }

  // Sliding glass door panels along left wall
  ctx.fillStyle = '#0f766e';
  ctx.fillRect(2, ENTRANCE_POS.y - 44, 8, 88);
  ctx.fillStyle = '#bae6fd';
  ctx.fillRect(3, ENTRANCE_POS.y - 40 - openShift * 0.5, 6, 38 - openShift * 0.6);
  ctx.fillRect(3, ENTRANCE_POS.y + 2 + openShift * 1.1, 6, 38 - openShift * 0.6);

  ctx.save();
  ctx.translate(34, ENTRANCE_POS.y);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = '#065f46';
  ctx.font = '800 9.5px "DM Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ENTRADA ▸', 0, 3.5);
  ctx.restore();
}

function drawSupplierBay(ctx: CanvasRenderingContext2D, state: GameState, pulse: number) {
  const supActive = state.supplier.active;

  // Loading zone floor area
  roundRect(ctx, 662, 74, 124, 158, 14);
  ctx.fillStyle = supActive ? `rgba(254, 243, 199, ${0.78 + pulse * 0.22})` : '#f1f5f9';
  ctx.fill();
  ctx.strokeStyle = supActive ? '#f59e0b' : '#cbd5e1';
  ctx.lineWidth = supActive ? 2.8 : 1.5;
  ctx.stroke();

  // Diagonal dock caution stripes at bottom of bay
  ctx.save();
  roundRect(ctx, 670, 214, 108, 10, 4);
  ctx.clip();
  ctx.fillStyle = supActive ? '#fde68a' : '#e2e8f0';
  ctx.fillRect(670, 214, 108, 10);
  ctx.fillStyle = supActive ? '#f59e0b' : '#cbd5e1';
  for (let sx = 664; sx < 785; sx += 14) {
    ctx.beginPath();
    ctx.moveTo(sx, 224);
    ctx.lineTo(sx + 6, 214);
    ctx.lineTo(sx + 12, 214);
    ctx.lineTo(sx + 6, 224);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Title header
  ctx.fillStyle = supActive ? '#b45309' : '#64748b';
  ctx.font = '800 10px "DM Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('PROVEEDORES', 722, 92);

  if (supActive) {
    // Smooth arrival slide-in animation for delivery truck
    const arrived = clamp01((state.supplier.maxTime - state.supplier.timeLeft) / 0.8);
    const slideOffset = (1 - arrived) * 44;

    ctx.save();
    ctx.beginPath();
    roundRect(ctx, 662, 74, 124, 158, 14);
    ctx.clip();

    // Illustrated delivery truck backed into the bay
    const tx = 736 + slideOffset;
    roundRect(ctx, tx, 104, 52, 76, 8);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Truck stripe & logo band
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(tx + 2, 118, 48, 10);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(tx + 2, 168, 48, 5);
    // Flashing amber hazard lights
    const blink = Math.sin(state.elapsed * 14) > 0;
    ctx.fillStyle = blink ? '#f59e0b' : '#fde68a';
    ctx.beginPath();
    ctx.arc(tx + 4, 110, 3.5, 0, Math.PI * 2);
    ctx.arc(tx + 4, 174, 3.5, 0, Math.PI * 2);
    ctx.fill();

    // Stacked cardboard crates with tape
    roundRect(ctx, 706, 114, 24, 21, 4);
    ctx.fillStyle = '#b45309';
    ctx.fill();
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(715, 114, 5, 21);

    roundRect(ctx, 710, 138, 22, 20, 4);
    ctx.fillStyle = '#d97706';
    ctx.fill();
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(719, 138, 4, 20);

    // Friendly delivery driver character (mini 3/4!)
    const dx = 693;
    const dy = 166;
    ctx.beginPath();
    ctx.arc(dx, dy, 16 + pulse * 2.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
    ctx.fill();
    // Body
    roundRect(ctx, dx - 9, dy - 1, 18, 14, 6);
    ctx.fillStyle = '#ea580c';
    ctx.fill();
    // Head + cap
    ctx.beginPath();
    ctx.arc(dx, dy - 8, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#f6cfa6';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(dx, dy - 10, 8, Math.PI, Math.PI * 2);
    ctx.fillStyle = '#b45309';
    ctx.fill();
    // Eyes
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(dx - 2.5, dy - 7.5, 1.2, 0, Math.PI * 2);
    ctx.arc(dx + 2.5, dy - 7.5, 1.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    // Countdown & progress bar
    const ratio = clamp01(state.supplier.timeLeft / state.supplier.maxTime);
    ctx.fillStyle = '#92400e';
    ctx.font = '800 10.5px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      state.supplier.progress > 0
        ? 'Recibiendo…'
        : `${Math.ceil(state.supplier.timeLeft)}s · ¡Toca!`,
      722,
      196,
    );

    roundRect(ctx, 676, 201, 92, 8.5, 4.25);
    ctx.fillStyle = '#fde68a';
    ctx.fill();
    roundRect(
      ctx,
      676,
      201,
      92 * (state.supplier.progress > 0 ? state.supplier.progress : ratio),
      8.5,
      4.25,
    );
    ctx.fillStyle = state.supplier.progress > 0 ? '#10b981' : '#f59e0b';
    ctx.fill();
  } else {
    // Closed metal roll-up shutter on right wall
    roundRect(ctx, 766, 102, 16, 98, 4);
    ctx.fillStyle = '#cbd5e1';
    ctx.fill();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1;
    for (let sy = 110; sy < 196; sy += 8) {
      ctx.beginPath();
      ctx.moveTo(767, sy);
      ctx.lineTo(781, sy);
      ctx.stroke();
    }
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 10px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Puerta cerrada', 718, 154);
  }
}

function drawMesses(ctx: CanvasRenderingContext2D, state: GameState) {
  for (const m of state.messes) {
    ctx.save();
    ctx.translate(m.x, m.y);
    const shrink = 1 - m.progress * 0.55;
    ctx.scale(shrink, shrink);

    if (m.kind === 'spill') {
      // Glossy organic puddle
      ctx.fillStyle = `${m.color}d8`;
      ctx.beginPath();
      ctx.ellipse(0, 2, m.size * 1.05, m.size * 0.65, 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(m.size * 0.78, -m.size * 0.2, m.size * 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-m.size * 0.7, m.size * 0.38, m.size * 0.26, 0, Math.PI * 2);
      ctx.fill();
      // Specular gleam
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.beginPath();
      ctx.ellipse(
        -m.size * 0.25,
        -m.size * 0.1,
        m.size * 0.32,
        m.size * 0.14,
        -0.25,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      // Dropped paper cup next to big spills
      if (m.size >= 15) {
        ctx.save();
        ctx.translate(m.size * 0.55, -m.size * 0.35);
        ctx.rotate(0.5);
        roundRect(ctx, -5, -7, 10, 12, 2.5);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(-5, -2, 10, 3);
        ctx.restore();
      }
    } else if (m.kind === 'tracks') {
      ctx.fillStyle = '#78716cd0';
      ctx.beginPath();
      ctx.ellipse(-7, -3, 6.5, 3.6, 0.35, 0, Math.PI * 2);
      ctx.ellipse(7, 4, 6.5, 3.6, 0.35, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Crinkled illustrated snack wrapper
      ctx.fillStyle = m.color;
      ctx.beginPath();
      ctx.moveTo(-10, -5);
      ctx.lineTo(8, -7);
      ctx.lineTo(11, 5);
      ctx.lineTo(-8, 7);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.fillRect(-4, -2, 8, 4);
    }
    ctx.restore();

    // Progress ring; animated soap bubbles only while a cashier is actively scrubbing this mess
    if (m.progress > 0) {
      const beingCleaned = state.cashiers.some(
        (c) => c.task === 'clean' && !c.moving && c.targetMessId === m.id,
      );
      ctx.beginPath();
      ctx.arc(m.x, m.y, 20, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * m.progress);
      ctx.strokeStyle = beingCleaned ? '#0284c7' : 'rgba(100, 116, 139, 0.55)';
      ctx.lineWidth = beingCleaned ? 3.5 : 2.5;
      ctx.stroke();

      if (beingCleaned) {
        for (let b = 0; b < 4; b++) {
          const ang = state.elapsed * 5.2 + b * 1.57;
          const dist = 12 + Math.sin(state.elapsed * 8 + b) * 3;
          const bx = m.x + Math.cos(ang) * dist;
          const by = m.y + Math.sin(ang) * dist * 0.75;
          ctx.beginPath();
          ctx.arc(bx, by, 3.8 + (b % 2), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(186, 230, 253, 0.88)';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }
    }
  }
}

function drawRegisterLanes(ctx: CanvasRenderingContext2D, state: GameState) {
  REGISTER_XS.forEach((rx, idx) => {
    const cashier = getCashierAtRegister(state, idx);
    const active = !!cashier && !cashier.moving;

    // Subtle queue runner rug with directional arrows
    roundRect(ctx, rx - 30, 210, 60, 152, 14);
    ctx.fillStyle = active ? 'rgba(16, 185, 129, 0.085)' : 'rgba(148, 163, 184, 0.08)';
    ctx.fill();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = active ? 'rgba(16, 185, 129, 0.34)' : 'rgba(148, 163, 184, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);
  });
}

function drawCheckoutCounter(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  rx: number,
  idx: number,
  accentColor: string,
  pulse: number,
) {
  const cashier = getCashierAtRegister(state, idx);
  const active = !!cashier && !cashier.moving;
  const queue = getRegisterQueue(state, idx);
  const queueCount = queue.length;
  const scanning = active && queueCount > 0 && queue[0].checkoutProgress > 0;

  // Ground shadow
  roundRect(ctx, rx - 68, COUNTER_Y - 11, 138, 43, 12);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.13)';
  ctx.fill();

  // 3/4 Counter front wood cabinet base
  roundRect(ctx, rx - 70, COUNTER_Y - 8, 140, 36, 11);
  ctx.fillStyle = '#e2dbd0';
  ctx.fill();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Countertop surface (raised for 3/4 depth)
  roundRect(ctx, rx - 70, COUNTER_Y - 22, 140, 36, 10);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = active ? accentColor : queueCount > 0 ? '#f59e0b' : '#cbd5e1';
  ctx.lineWidth = active || queueCount > 0 ? 2.5 : 1.5;
  ctx.stroke();

  // Conveyor belt (left side) with animated ribs + items gliding!
  roundRect(ctx, rx - 60, COUNTER_Y - 15, 56, 22, 5);
  ctx.fillStyle = '#1e293b';
  ctx.fill();
  const beltShift = scanning ? (state.elapsed * 32) % 12 : 0;
  ctx.save();
  roundRect(ctx, rx - 60, COUNTER_Y - 15, 56, 22, 5);
  ctx.clip();
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.5;
  for (let bx = rx - 60 + beltShift; bx < rx - 2; bx += 12) {
    ctx.beginPath();
    ctx.moveTo(bx, COUNTER_Y - 15);
    ctx.lineTo(bx, COUNTER_Y + 7);
    ctx.stroke();
  }
  if (scanning) {
    // Gliding real grocery item(s) from the front customer + pulsing red barcode scanner laser
    const front = queue[0];
    const carried = front.carriedItems;
    const itemIdx =
      carried.length > 0
        ? Math.min(carried.length - 1, Math.floor(front.checkoutProgress * carried.length))
        : 0;
    const itemColor = carried[itemIdx]?.color ?? '#f97316';
    const itemX = rx - 52 + ((state.elapsed * 28) % 36);
    roundRect(ctx, itemX, COUNTER_Y - 9, 13, 10, 2.5);
    ctx.fillStyle = itemColor;
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(itemX + 2, COUNTER_Y - 7, 9, 3);
    if (Math.sin(state.elapsed * 24) > -0.15) {
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.9)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(rx - 26, COUNTER_Y - 15);
      ctx.lineTo(rx - 26, COUNTER_Y + 7);
      ctx.stroke();
    }
  }
  ctx.restore();

  // POS Touchscreen Monitor (3/4 angled) + cash drawer
  roundRect(ctx, rx + 6, COUNTER_Y - 16, 30, 22, 4);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  roundRect(ctx, rx + 9, COUNTER_Y - 13, 24, 13, 2.5);
  ctx.fillStyle = scanning ? '#6ee7b7' : active ? '#34d399' : '#475569';
  ctx.fill();
  // Mini lines on POS screen
  if (active) {
    ctx.fillStyle = '#065f46';
    ctx.fillRect(rx + 12, COUNTER_Y - 10, 12, 2);
    ctx.fillRect(rx + 12, COUNTER_Y - 6, 17, 2);
  }

  // Grocery bag holder on right corner of counter
  roundRect(ctx, rx + 43, COUNTER_Y - 14, 18, 19, 3);
  ctx.fillStyle = '#fef3c7';
  ctx.fill();
  ctx.strokeStyle = '#d97706';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#d97706';
  ctx.fillRect(rx + 47, COUNTER_Y - 11, 10, 2.5);

  // Illuminated status LED dot on monitor top
  ctx.beginPath();
  ctx.arc(rx + 36, COUNTER_Y - 16, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = active ? '#10b981' : queueCount > 0 ? '#f59e0b' : '#94a3b8';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Crisp Caja 1/2/3 front sign plate on counter front
  roundRect(ctx, rx - 29, COUNTER_Y + 9, 58, 18, 9);
  ctx.fillStyle = active ? accentColor : '#475569';
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 10.5px "DM Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`Caja ${idx + 1}`, rx, COUNTER_Y + 21.5);

  // Unattended register alert
  if (!cashier && queueCount > 0) {
    roundRect(ctx, rx - 46, COUNTER_Y + 34, 92, 19, 9.5);
    ctx.fillStyle = `rgba(245, 158, 11, ${0.84 + pulse * 0.16})`;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 10px "DM Sans", system-ui, sans-serif';
    ctx.fillText('¡Sin cajero!', rx, COUNTER_Y + 47);
  }
}

type FaceMood = 'happy' | 'calm' | 'worried' | 'angry' | 'disgusted' | 'dizzy';

function drawFace(ctx: CanvasRenderingContext2D, mood: FaceMood, blinking: boolean, headY: number) {
  // Subtle blush when happy/angry, or sickly green nausea tint when disgusted
  if (mood === 'disgusted') {
    ctx.fillStyle = 'rgba(134, 239, 172, 0.52)';
    ctx.beginPath();
    ctx.arc(0, headY - 1, 9.8, 0, Math.PI * 2);
    ctx.fill();
  } else if (mood === 'happy' || mood === 'angry') {
    ctx.fillStyle = mood === 'angry' ? 'rgba(239, 68, 68, 0.36)' : 'rgba(251, 113, 133, 0.28)';
    ctx.beginPath();
    ctx.arc(-5.2, headY + 2.5, 2.2, 0, Math.PI * 2);
    ctx.arc(5.2, headY + 2.5, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Eyes (dizzy X, disgusted squint, blinking, or expressive)
  ctx.strokeStyle = '#0f172a';
  ctx.fillStyle = '#0f172a';
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  if (mood === 'dizzy') {
    ctx.beginPath();
    ctx.moveTo(-5, headY - 1.5);
    ctx.lineTo(-2, headY + 1.5);
    ctx.moveTo(-2, headY - 1.5);
    ctx.lineTo(-5, headY + 1.5);
    ctx.moveTo(2, headY - 1.5);
    ctx.lineTo(5, headY + 1.5);
    ctx.moveTo(5, headY - 1.5);
    ctx.lineTo(2, headY + 1.5);
    ctx.stroke();
  } else if (mood === 'disgusted') {
    // Tight "> <" disgusted squint eyes
    ctx.beginPath();
    ctx.moveTo(-5.2, headY - 1.5);
    ctx.lineTo(-2.2, headY);
    ctx.lineTo(-5.2, headY + 1.5);
    ctx.moveTo(5.2, headY - 1.5);
    ctx.lineTo(2.2, headY);
    ctx.lineTo(5.2, headY + 1.5);
    ctx.stroke();
  } else if (blinking) {
    ctx.beginPath();
    ctx.moveTo(-4.8, headY);
    ctx.lineTo(-2.2, headY);
    ctx.moveTo(2.2, headY);
    ctx.lineTo(4.8, headY);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(-3.5, headY, 1.5, 0, Math.PI * 2);
    ctx.arc(3.5, headY, 1.5, 0, Math.PI * 2);
    ctx.fill();
    // Tiny eye specular sparkle
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(-3.9, headY - 0.5, 0.55, 0, Math.PI * 2);
    ctx.arc(3.1, headY - 0.5, 0.55, 0, Math.PI * 2);
    ctx.fill();
  }

  // Eyebrows for worried/angry states
  if (mood === 'worried') {
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(-5.5, headY - 3);
    ctx.lineTo(-2, headY - 4.2);
    ctx.moveTo(5.5, headY - 3);
    ctx.lineTo(2, headY - 4.2);
    ctx.stroke();
  } else if (mood === 'angry') {
    ctx.strokeStyle = '#7f1d1d';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-5.8, headY - 4.5);
    ctx.lineTo(-1.8, headY - 2.6);
    ctx.moveTo(5.8, headY - 4.5);
    ctx.lineTo(1.8, headY - 2.6);
    ctx.stroke();
  }

  // Mouth
  ctx.strokeStyle = mood === 'disgusted' ? '#365314' : '#0f172a';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (mood === 'happy') {
    ctx.arc(0, headY + 2.2, 3.2, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (mood === 'calm') {
    ctx.arc(0, headY + 2.5, 2.4, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (mood === 'worried') {
    ctx.moveTo(-2.6, headY + 4.4);
    ctx.lineTo(2.6, headY + 4.4);
  } else if (mood === 'dizzy') {
    ctx.arc(0, headY + 4.6, 2.2, 0, Math.PI * 2);
  } else if (mood === 'disgusted') {
    // Wavy nauseated mouth
    ctx.moveTo(-3.5, headY + 4.8);
    ctx.quadraticCurveTo(-1.8, headY + 2.8, 0, headY + 4.6);
    ctx.quadraticCurveTo(1.8, headY + 6.4, 3.5, headY + 4.4);
  } else {
    ctx.arc(0, headY + 6.5, 3, 1.2 * Math.PI, 1.8 * Math.PI);
  }
  ctx.stroke();
}

function drawSpeechBubble(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  tone: 'angry' | 'disgusted' | 'slip',
  alpha: number,
) {
  ctx.save();
  ctx.globalAlpha = clamp01(alpha);
  ctx.font = '800 9.5px "DM Sans", system-ui, sans-serif';
  const textW = ctx.measureText(text).width;
  const w = Math.max(54, textW + 14);
  const h = 19;
  const bx = Math.max(12, Math.min(WORLD_W - w - 12, x - w / 2));
  const by = Math.max(18, y - h);
  const border = tone === 'disgusted' ? '#65a30d' : tone === 'slip' ? '#ea580c' : '#dc2626';
  const textCol = tone === 'disgusted' ? '#365314' : tone === 'slip' ? '#9a3412' : '#b91c1c';

  roundRect(ctx, bx, by, w, h, 9.5);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Tiny speech tail pointing toward customer head
  const tailX = Math.max(bx + 10, Math.min(bx + w - 10, x));
  ctx.beginPath();
  ctx.moveTo(tailX - 3.5, by + h - 0.5);
  ctx.lineTo(tailX, by + h + 4.5);
  ctx.lineTo(tailX + 3.5, by + h - 0.5);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 1.3;
  ctx.stroke();

  ctx.fillStyle = textCol;
  ctx.textAlign = 'center';
  ctx.fillText(text, bx + w / 2, by + 13);
  ctx.restore();
}

function drawCustomer(
  ctx: CanvasRenderingContext2D,
  cust: Customer,
  state: GameState,
  accentColor: string,
) {
  const pRatio = clamp01(cust.patience / cust.maxPatience);
  const slipping = cust.state === 'slipping';
  const walking =
    cust.state === 'browsing' || cust.state === 'leaving_happy' || cust.state === 'leaving_angry';
  const walkCycle = slipping
    ? Math.sin(state.elapsed * 26 + cust.id) * 1.3
    : walking
      ? Math.sin(state.elapsed * 13 + cust.id * 1.7)
      : 0;
  const bob = slipping
    ? 0
    : walking
      ? Math.abs(walkCycle) * -2.6
      : Math.sin(state.elapsed * 3.5 + cust.id) * 0.7;
  const shake =
    (cust.state === 'queueing' && pRatio < 0.28) ||
    (cust.state === 'leaving_angry' && cust.reason !== 'dirt')
      ? Math.sin(state.elapsed * 38 + cust.id) * 1.7
      : 0;
  const blinking = !slipping && (state.elapsed + cust.id * 0.9) % 4.3 < 0.13;

  let mood: FaceMood = 'calm';
  if (slipping) mood = 'dizzy';
  else if (cust.state === 'leaving_happy') mood = 'happy';
  else if (cust.state === 'leaving_angry' && cust.reason === 'dirt') mood = 'disgusted';
  else if (cust.state === 'leaving_angry' || (cust.state === 'queueing' && pRatio < 0.3))
    mood = 'angry';
  else if (cust.state === 'queueing' && pRatio < 0.58) mood = 'worried';

  const skin = SKIN_TONES[cust.id % SKIN_TONES.length];
  const hair = cust.kind === 'rushed' ? '#7f1d1d' : HAIR_COLORS[cust.id % HAIR_COLORS.length];

  ctx.save();
  ctx.translate(cust.x + shake, cust.y);

  // Ground contact shadow (wider when fallen on the floor!)
  ctx.beginPath();
  ctx.ellipse(0, 14, slipping ? 20 : 14, slipping ? 7 : 5.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.fill();

  // Comic fall rotation while slipping on a spill!
  if (slipping) {
    const dir = cust.id % 2 === 0 ? 1 : -1;
    ctx.translate(0, 8);
    ctx.rotate(dir * 1.28);
  }

  // Animated 3/4 legs & shoes
  const legL = walkCycle * 4;
  const legR = -walkCycle * 4;
  ctx.fillStyle = '#334155';
  roundRect(ctx, -6.5, 4 + legL * 0.4, 5, 9, 2.5);
  ctx.fill();
  roundRect(ctx, 1.5, 4 + legR * 0.4, 5, 9, 2.5);
  ctx.fill();
  // Shoes
  ctx.fillStyle = '#0f172a';
  roundRect(ctx, -7, 11 + legL * 0.4, 6, 3.5, 1.8);
  ctx.fill();
  roundRect(ctx, 1, 11 + legR * 0.4, 6, 3.5, 1.8);
  ctx.fill();

  ctx.translate(0, bob);

  // Torso (modern rounded jacket / shirt with collar accent)
  roundRect(ctx, -11.5, -10, 23, 18, 7.5);
  ctx.fillStyle = cust.shirtColor;
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Subtle shirt detail (jacket zipper or stripe)
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  if (cust.id % 2 === 0) {
    ctx.fillRect(-10, -2, 20, 3.5);
  } else {
    ctx.fillRect(-1.5, -9, 3, 16);
  }

  // Arms
  ctx.fillStyle = cust.shirtColor;
  roundRect(ctx, -15, -7 + legR * 0.3, 4.5, 11, 2.2);
  ctx.fill();
  roundRect(ctx, 10.5, -7 + legL * 0.3, 4.5, 11, 2.2);
  ctx.fill();

  // Hands
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(-12.7, 4 + legR * 0.3, 2.5, 0, Math.PI * 2);
  ctx.arc(12.7, 4 + legL * 0.3, 2.5, 0, Math.PI * 2);
  ctx.fill();

  // Customer Props — visibly accumulate the REAL items grabbed from shelves!
  if (cust.kind === 'cart') {
    // Detailed 3/4 metallic shopping cart in front
    roundRect(ctx, -16, 7, 32, 16, 4);
    ctx.fillStyle = 'rgba(226, 232, 240, 0.92)';
    ctx.fill();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Draw each REAL item the customer has grabbed so far!
    cust.carriedItems.slice(0, 4).forEach((item, idx) => {
      const ix = -12 + idx * 6.5;
      const iy = 2 + (idx % 2) * 2;
      roundRect(ctx, ix, iy, 6.5, 10, 2);
      ctx.fillStyle = item.color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.2)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    });
    // Cart grid lines
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-15, 15);
    ctx.lineTo(15, 15);
    ctx.stroke();
  } else if (cust.state === 'leaving_happy') {
    // Kraft shopping bag with greens sticking out!
    roundRect(ctx, 11, -1, 11, 13, 2);
    ctx.fillStyle = '#d97706';
    ctx.fill();
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.arc(16.5, -2.5, 3.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (cust.kind === 'messy' && cust.state !== 'leaving_angry') {
    // Sloshing drink cup with straw
    ctx.save();
    ctx.translate(15, 0);
    ctx.rotate(Math.sin(state.elapsed * 9) * 0.25);
    roundRect(ctx, -3.5, -5, 7, 10, 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = '#f97316';
    ctx.fillRect(-3.5, -1, 7, 4);
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(2, -10);
    ctx.stroke();
    ctx.restore();
    // Plus grabbed item in left hand
    if (cust.carriedItems.length > 0) {
      roundRect(ctx, -18, 0, 8, 9, 2);
      ctx.fillStyle = cust.carriedItems[0].color;
      ctx.fill();
    }
  } else if (cust.carriedItems.length > 0) {
    // Green hand basket showing real grabbed products!
    roundRect(ctx, 10, 1, 13, 10, 2.5);
    ctx.fillStyle = '#10b981';
    ctx.fill();
    cust.carriedItems.slice(0, 3).forEach((item, idx) => {
      roundRect(ctx, 11 + idx * 3.5, -3, 4.2, 6, 1.2);
      ctx.fillStyle = item.color;
      ctx.fill();
    });
  }

  // Tiny item count pill when carrying 2+ products in line (shows why checkout takes longer!)
  if (cust.state === 'queueing' && cust.carriedItems.length >= 2) {
    roundRect(ctx, 14, -14, 18, 12, 6);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 8.5px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`×${cust.carriedItems.length}`, 23, -5.5);
  }

  // Head (modern clean proportions!)
  const headY = -18;
  ctx.beginPath();
  ctx.arc(0, headY, 10.5, 0, Math.PI * 2);
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Varied hairstyle
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.arc(0, headY - 2.5, 10.4, Math.PI * 0.95, Math.PI * 2.05);
  ctx.fill();
  if (cust.id % 3 === 1) {
    // Cute side bun / ponytail
    ctx.beginPath();
    ctx.arc(9, headY - 6, 4, 0, Math.PI * 2);
    ctx.fill();
  } else if (cust.kind === 'rushed') {
    // Sporty cap visor
    roundRect(ctx, -9, headY - 10, 18, 4, 2);
    ctx.fillStyle = '#dc2626';
    ctx.fill();
  }

  // Glasses on some customers for extra charm!
  if (cust.id % 4 === 2) {
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.1;
    ctx.strokeRect(-6.2, headY - 2.2, 4.8, 4.2);
    ctx.strokeRect(1.4, headY - 2.2, 4.8, 4.2);
    ctx.beginPath();
    ctx.moveTo(-1.4, headY);
    ctx.lineTo(1.4, headY);
    ctx.stroke();
  }

  // Expressive Face!
  drawFace(ctx, mood, blinking, headY + 1);

  // Archetype floating cue (when upright and calm/browsing/queueing)
  if (!slipping && cust.state !== 'leaving_angry') {
    if (cust.kind === 'rushed') {
      ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⚡', 15, headY - 7);
    } else if (cust.kind === 'messy') {
      ctx.font = '700 10.5px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('💧', 15, headY - 7);
    }
  }

  // Angry steam puffs & comic 💢 or green nausea puffs when storming out!
  if (cust.state === 'leaving_angry') {
    if (cust.reason === 'dirt') {
      // Green disgust/nausea wavy puffs rising from head
      for (let p = 0; p < 2; p++) {
        const rise = (state.elapsed * 22 + p * 8) % 14;
        ctx.fillStyle = `rgba(132, 204, 22, ${0.82 - rise / 18})`;
        ctx.beginPath();
        ctx.arc(
          -8 + p * 16 + Math.sin(state.elapsed * 8 + p) * 2,
          headY - 8 - rise,
          3,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    } else {
      // Red anger puffs + 💢
      ctx.font = '800 11px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('💢', 13, headY - 8);
      for (let p = 0; p < 2; p++) {
        const rise = (state.elapsed * 26 + p * 7) % 14;
        ctx.fillStyle = `rgba(239, 68, 68, ${0.75 - rise / 18})`;
        ctx.beginPath();
        ctx.arc(-9 + p * 6, headY - 10 - rise, 2.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Sweat drop + impatient clock when waiting too long in line
  if (cust.state === 'queueing' && pRatio < 0.5) {
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(-11, headY - 4 + ((state.elapsed * 12) % 4), 2.2, 0, Math.PI * 2);
    ctx.fill();
    if (pRatio < 0.32) {
      ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⏰', 16, headY - 10);
    }
  }

  // Patience bar + reason badge when queueing
  if (cust.state === 'queueing') {
    roundRect(ctx, -19, headY - 18, 38, 6, 3);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
    ctx.fill();
    roundRect(ctx, -19, headY - 18, 38 * pRatio, 6, 3);
    ctx.fillStyle = pRatio > 0.5 ? '#10b981' : pRatio > 0.25 ? '#f59e0b' : '#ef4444';
    ctx.fill();

    if (pRatio < 0.65 && (state.stock < 35 || state.cleanliness < 40)) {
      ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(state.stock < 35 ? '📦' : '🧹', -25, headY - 10);
    }

    if (cust.checkoutProgress > 0) {
      roundRect(ctx, -19, 17, 38, 5.5, 2.75);
      ctx.fillStyle = '#e2e8f0';
      ctx.fill();
      roundRect(ctx, -19, 17, 38 * clamp01(cust.checkoutProgress), 5.5, 2.75);
      ctx.fillStyle = accentColor;
      ctx.fill();
    }
  }

  ctx.restore();

  // Upright overlays above the customer (orbiting stars while slipping + comic speech bubble!)
  if (slipping) {
    ctx.save();
    for (let s = 0; s < 3; s++) {
      const ang = state.elapsed * 8.5 + s * ((Math.PI * 2) / 3);
      const sx = cust.x + Math.cos(ang) * 16;
      const sy = cust.y - 16 + Math.sin(ang) * 5.5;
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#ca8a04';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  if (cust.reactionText && (cust.reactionTimer ?? 0) > 0) {
    const tone = cust.reason === 'dirt' ? 'disgusted' : cust.reason === 'slip' ? 'slip' : 'angry';
    const alpha = Math.min(1, (cust.reactionTimer ?? 0) / 0.45);
    const bubbleY = slipping ? cust.y - 24 : cust.y - 36;
    drawSpeechBubble(ctx, cust.x, bubbleY, cust.reactionText, tone, alpha);
  }
}

function drawCashier(ctx: CanvasRenderingContext2D, c: Cashier, state: GameState, pulse: number) {
  // Subtle dashed destination line when walking
  if (c.moving && state.status === 'playing') {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = `${c.color}88`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y + 6);
    ctx.lineTo(c.targetX, c.targetY + 6);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(c.targetX, c.targetY + 6, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = `${c.color}66`;
    ctx.fill();
    ctx.restore();
  }

  const selected = state.selectedCashier === c.id && state.status === 'playing';
  const walkCycle = c.moving ? Math.sin(c.workAnim * 1.3) : 0;
  const bob = c.moving ? Math.abs(walkCycle) * -3 : Math.sin(c.workAnim * 0.5) * 0.8;
  const blinking = (state.elapsed + c.id * 1.4) % 4.6 < 0.13;
  const skin = c.skin || '#f6cfa6';

  ctx.save();
  ctx.translate(c.x, c.y);

  // Café Express turbo aura under cashier's feet!
  if (state.boostTimeLeft > 0) {
    ctx.beginPath();
    ctx.ellipse(0, 12, 26 + pulse * 3, 12 + pulse * 1.4, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(245, 158, 11, ${0.18 + pulse * 0.14})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(245, 158, 11, ${0.65 + pulse * 0.3})`;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = '700 10.5px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('☕', 17, -20 - pulse * 2.5);
  }

  // Selection ring on floor
  if (selected) {
    ctx.beginPath();
    ctx.ellipse(0, 12, 23 + pulse * 2.5, 11 + pulse * 1.2, 0, 0, Math.PI * 2);
    ctx.strokeStyle = c.color;
    ctx.lineWidth = 2.8;
    ctx.stroke();
    ctx.fillStyle = `${c.color}1c`;
    ctx.fill();
  }

  // Floor contact shadow
  ctx.beginPath();
  ctx.ellipse(0, 14, 15, 6, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.fill();

  // Legs & shoes
  const legL = walkCycle * 4.5;
  const legR = -walkCycle * 4.5;
  ctx.fillStyle = '#1e293b';
  roundRect(ctx, -6.5, 4 + legL * 0.4, 5, 9, 2.5);
  ctx.fill();
  roundRect(ctx, 1.5, 4 + legR * 0.4, 5, 9, 2.5);
  ctx.fill();
  ctx.fillStyle = '#0f172a';
  roundRect(ctx, -7.2, 11 + legL * 0.4, 6.2, 3.6, 1.8);
  ctx.fill();
  roundRect(ctx, 1, 11 + legR * 0.4, 6.2, 3.6, 1.8);
  ctx.fill();

  ctx.translate(0, bob);

  // Crisp white polo shirt + colored store apron!
  roundRect(ctx, -12, -10, 24, 18, 7.5);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.3;
  ctx.stroke();

  // Colored store apron over shirt
  roundRect(ctx, -9.5, -8, 19, 16, 5);
  ctx.fillStyle = c.color;
  ctx.fill();
  // Apron pocket + tiny emblem
  roundRect(ctx, -5.5, 0, 11, 5.5, 2);
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fill();

  // Animated arms
  const workSwing = !c.moving ? Math.sin(c.workAnim * 1.6) * 2.5 : 0;
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, -15.5, -7 + legR * 0.3 + workSwing * 0.4, 4.8, 11, 2.4);
  ctx.fill();
  roundRect(ctx, 10.7, -7 + legL * 0.3 - workSwing * 0.4, 4.8, 11, 2.4);
  ctx.fill();
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(-13, 4 + legR * 0.3 + workSwing * 0.4, 2.6, 0, Math.PI * 2);
  ctx.arc(13, 4 + legL * 0.3 - workSwing * 0.4, 2.6, 0, Math.PI * 2);
  ctx.fill();

  // Task Props!
  if (c.task === 'clean') {
    const swing = Math.sin(c.workAnim * 1.8) * 0.45;
    ctx.save();
    ctx.translate(12, 2);
    ctx.rotate(swing);
    ctx.strokeStyle = '#92400e';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(14, 12);
    ctx.stroke();
    roundRect(ctx, 7, 8, 16, 8, 4);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  } else if (c.task === 'restock') {
    // Taped cardboard restock box held in both hands!
    roundRect(ctx, -12, -5, 24, 15, 3);
    ctx.fillStyle = '#d97706';
    ctx.fill();
    ctx.strokeStyle = '#92400e';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(-2.5, -5, 5, 15);
    // Colorful items peeking out top
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-9, -8, 6, 4);
    ctx.fillStyle = '#10b981';
    ctx.fillRect(3, -8, 6, 4);
  } else if (c.task === 'supplier') {
    // Clipboard in right hand
    roundRect(ctx, 11, -6, 11, 14, 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(13.5, -8, 6, 3);
  }

  // Head
  const headY = -18.5;
  ctx.beginPath();
  ctx.arc(0, headY, 11, 0, Math.PI * 2);
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Distinct charming hairstyles & uniform accessories matching the 6 character portraits!
  if (c.characterId === 'sofia') {
    // Sofía: wavy dark brown hair + signature red bow on the side
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.ellipse(-11.5, headY - 3, 4.4, 2.8, -0.4, 0, Math.PI * 2);
    ctx.ellipse(-11, headY + 1.5, 3.6, 2.2, 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3b1d0a';
    ctx.beginPath();
    ctx.arc(-9.5, headY + 2, 4.2, 0, Math.PI * 2);
    ctx.arc(9.5, headY + 2, 4.2, 0, Math.PI * 2);
    ctx.arc(0, headY - 3, 11.4, Math.PI * 0.9, Math.PI * 2.1);
    ctx.fill();
    // Gold hoop glint
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(-9.8, headY + 4.5, 1.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (c.characterId === 'maria') {
    // María: straight jet-black shoulder hair + cute pink hair clip
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(-9.2, headY + 2, 3.8, 0, Math.PI * 2);
    ctx.arc(9.2, headY + 2, 3.8, 0, Math.PI * 2);
    ctx.arc(0, headY - 2.8, 11.2, Math.PI * 0.9, Math.PI * 2.1);
    ctx.fill();
    roundRect(ctx, -9.5, headY - 6.5, 5.2, 2.6, 1.3);
    ctx.fillStyle = '#f472b6';
    ctx.fill();
  } else if (c.characterId === 'mateo') {
    // Mateo: spiky dark brown hair + bright orange headband
    ctx.fillStyle = '#451a03';
    ctx.beginPath();
    ctx.arc(0, headY - 3, 11.2, Math.PI * 0.92, Math.PI * 2.08);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-5, headY - 11, 4, 0, Math.PI * 2);
    ctx.arc(3, headY - 11.5, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ea580c';
    ctx.fillRect(-10, headY - 7.5, 20, 3);
  } else if (c.characterId === 'pedro') {
    // Pedro: royal-blue baseball cap + short neat hair
    ctx.fillStyle = '#3b1d0a';
    ctx.beginPath();
    ctx.arc(0, headY - 2.5, 10.8, Math.PI * 0.95, Math.PI * 2.05);
    ctx.fill();
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.arc(0, headY - 4.5, 10.6, Math.PI, Math.PI * 2);
    ctx.fill();
    roundRect(ctx, 5, headY - 7.5, 9, 3.5, 1.7);
    ctx.fillStyle = '#1d4ed8';
    ctx.fill();
  } else if (c.characterId === 'juan') {
    // Juan: wavy dark brown hair + sleek dark-rimmed glasses
    ctx.fillStyle = '#3b1d0a';
    ctx.beginPath();
    ctx.arc(-5.5, headY - 9, 4.5, 0, Math.PI * 2);
    ctx.arc(0, headY - 11, 5, 0, Math.PI * 2);
    ctx.arc(5.5, headY - 9, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, headY - 3, 10.5, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.3;
    ctx.strokeRect(-6.5, headY - 1.5, 5, 4.2);
    ctx.strokeRect(1.5, headY - 1.5, 5, 4.2);
    ctx.beginPath();
    ctx.moveTo(-1.5, headY + 0.5);
    ctx.lineTo(1.5, headY + 0.5);
    ctx.stroke();
  } else {
    // Tomás: neatly combed dark brown hair + friendly mustache
    ctx.fillStyle = '#3b1d0a';
    ctx.beginPath();
    ctx.arc(0, headY - 3, 11.1, Math.PI * 0.92, Math.PI * 2.08);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(1.5, headY - 11, 7, 3.3, -0.15, 0, Math.PI * 2);
    ctx.fill();
  }

  // Friendly expressive face
  drawFace(ctx, 'happy', blinking, headY + 1);
  if (c.characterId === 'tomas') {
    roundRect(ctx, -4.5, headY + 3.2, 9, 2.3, 1.1);
    ctx.fillStyle = '#3b1d0a';
    ctx.fill();
  }

  // Bouncing downward pointer above the currently selected cashier
  if (selected) {
    const arrowY = headY - 21 - pulse * 4;
    ctx.beginPath();
    ctx.moveTo(-6, arrowY - 5);
    ctx.lineTo(6, arrowY - 5);
    ctx.lineTo(0, arrowY + 3);
    ctx.closePath();
    ctx.fillStyle = c.color;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Crisp name pill below feet
  ctx.translate(0, -bob);
  roundRect(ctx, -26, 17, 52, 17, 8.5);
  ctx.fillStyle = selected ? c.color : '#0f172a';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 10px "DM Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(c.name, 0, 28.5);

  ctx.restore();
}

function drawDragHighlight(
  ctx: CanvasRenderingContext2D,
  interaction: NonNullable<CanvasInteraction['drag']>,
  cashier: Cashier,
) {
  const { x, y, zone } = interaction;

  // Highlight the hovered destination zone so drop target is crystal clear
  if (zone) {
    ctx.save();
    ctx.strokeStyle = cashier.color;
    ctx.fillStyle = `${cashier.color}1e`;
    ctx.lineWidth = 3;
    ctx.setLineDash([6, 4]);
    if (zone.kind === 'restock') {
      if (zone.shelfIndex !== undefined && SHELF_XS[zone.shelfIndex] !== undefined) {
        roundRect(ctx, SHELF_XS[zone.shelfIndex] - 6, 44, 142, 98, 15);
      } else {
        roundRect(ctx, 44, 46, 594, 102, 16);
      }
      ctx.fill();
      ctx.stroke();
    } else if (zone.kind === 'supplier') {
      roundRect(ctx, 660, 72, 128, 162, 16);
      ctx.fill();
      ctx.stroke();
    } else if (zone.kind === 'register') {
      const rx = REGISTER_XS[zone.registerIndex];
      roundRect(ctx, rx - 74, COUNTER_Y - 28, 148, 86, 14);
      ctx.fill();
      ctx.stroke();
    } else if (zone.kind === 'clean') {
      ctx.beginPath();
      ctx.arc(zone.x, zone.y, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Tether line from cashier to finger/mouse
  ctx.save();
  ctx.strokeStyle = cashier.color;
  ctx.lineWidth = 3;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(cashier.x, cashier.y - 6);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.setLineDash([]);

  // Target dot under pointer
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  ctx.fillStyle = cashier.color;
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Floating action label pill right above pointer
  if (zone) {
    ctx.font = '800 12px "DM Sans", system-ui, sans-serif';
    const w = Math.max(118, ctx.measureText(zone.label).width + 24);
    const px = Math.max(w / 2 + 12, Math.min(WORLD_W - w / 2 - 12, x));
    const py = Math.max(36, y - 28);
    roundRect(ctx, px - w / 2, py - 14, w, 26, 13);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.strokeStyle = cashier.color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(zone.label, px, py + 3);
  }
  ctx.restore();
}

function drawFlyingItems(ctx: CanvasRenderingContext2D, state: GameState) {
  for (const fi of state.flyingItems) {
    const t = clamp01(fi.progress);
    const x = fi.fromX + (fi.toX - fi.fromX) * t;
    const arcLift = Math.sin(t * Math.PI) * 26;
    const y = fi.fromY + (fi.toY - fi.fromY) * t - arcLift;
    const scale = 0.85 + Math.sin(t * Math.PI) * 0.3;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);

    // Soft shadow under the flying product
    ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
    ctx.beginPath();
    ctx.ellipse(0, 9, 6.5, 2.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Product shape matched to shelf category
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    if (fi.shelfIndex === 1) {
      // Bebidas: bottle silhouette
      roundRect(ctx, -4.5, -5, 9, 12, 3);
      ctx.fillStyle = fi.color;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-2.5, -7.5, 5, 3);
    } else if (fi.shelfIndex === 2) {
      // Botanas: puffed chip bag
      roundRect(ctx, -6, -6, 12, 13, 3.5);
      ctx.fillStyle = fi.color;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.fillRect(-3.5, -1.5, 7, 3.5);
    } else if (fi.shelfIndex === 3) {
      // Lácteos: milk/yogurt carton
      roundRect(ctx, -5, -5.5, 10, 12.5, 2);
      ctx.fillStyle = fi.color;
      ctx.fill();
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(-4, -1, 8, 3);
    } else {
      // Abarrotes: cereal/pantry box
      roundRect(ctx, -5.5, -6, 11, 13, 2);
      ctx.fillStyle = fi.color;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillRect(-3.5, -2.5, 7, 3.5);
    }

    ctx.restore();
  }
}

export function drawStore(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  accentColor: string,
  branchName = '',
  interaction?: CanvasInteraction,
) {
  const pulse = 0.5 + 0.5 * Math.sin(state.elapsed * 7);

  // 1. Cozy modern retail checkerboard floor
  const tile = 40;
  for (let ty = 56; ty < WORLD_H; ty += tile) {
    for (let tx = 0; tx < WORLD_W; tx += tile) {
      const even = ((tx / tile + Math.floor(ty / tile)) & 1) === 0;
      ctx.fillStyle = even ? '#faf7f2' : '#f3eee4';
      ctx.fillRect(tx, ty, tile, tile);
    }
  }

  // 2. Architectural back wall with real branch signboard & live clock
  drawBackWall(ctx, state, accentColor, branchName);

  // Outer store frame borders (left, right, bottom)
  ctx.fillStyle = '#d6cfc2';
  ctx.fillRect(0, 56, 8, WORLD_H - 56);
  ctx.fillRect(WORLD_W - 8, 56, 8, WORLD_H - 56);
  ctx.fillRect(0, WORLD_H - 8, WORLD_W, 8);

  // Exit mat at bottom center
  roundRect(ctx, 130, WORLD_H - 16, 510, 12, 4);
  ctx.fillStyle = '#e2e8f0';
  ctx.fill();
  ctx.fillStyle = '#94a3b8';
  ctx.font = '700 8.5px "DM Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('SALIDA · ¡GRACIAS POR SU COMPRA!', 385, WORLD_H - 7);

  // 3. Entrance sliding glass doors + Supplier bay + Multi-tier shelves
  drawEntranceDoor(ctx, state);
  drawSupplierBay(ctx, state, pulse);
  drawShelves(ctx, state, pulse);

  // Corner potted plants
  drawPlant(ctx, 27, 66);
  drawPlant(ctx, 768, 60);
  drawPlant(ctx, 768, 464);

  // 4. Floor lane rugs & messes
  drawRegisterLanes(ctx, state);
  drawMesses(ctx, state);

  // Dirty-floor urgent badge or opening touch hint (placed below browsing customers at SHOP_Y)
  const dirtyFloor = state.cleanliness < 45 || state.messes.length >= 6;
  if (dirtyFloor) {
    roundRect(ctx, 282, 192, 146, 22, 11);
    ctx.fillStyle = `rgba(220, 38, 38, ${0.84 + pulse * 0.16})`;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 11px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🧹 ¡PISO MUY SUCIO!', 355, 206.5);
  } else if (state.elapsed < 7) {
    ctx.save();
    ctx.globalAlpha = clamp01(1 - Math.max(0, state.elapsed - 4.5) / 2.5);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 10.5px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('TOCA O ARRASTRA UN CAJERO A CAJAS, ANAQUELES O MANCHAS', 355, 202);
    ctx.restore();
  }

  // Tap/drop expanding ripple feedback on the store floor
  if (interaction?.ripple && interaction.ripple.age < 0.42) {
    const t = interaction.ripple.age / 0.42;
    ctx.save();
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = interaction.ripple.color;
    ctx.lineWidth = 3 * (1 - t * 0.5);
    ctx.beginPath();
    ctx.arc(interaction.ripple.x, interaction.ripple.y, 8 + t * 28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 5. Depth-sorted foreground: Customers, Counters, and Cashiers sorted cleanly by Y!
  type RenderItem = { y: number; draw: () => void };
  const items: RenderItem[] = [];

  for (const cust of state.customers) {
    items.push({
      y: cust.y,
      draw: () => drawCustomer(ctx, cust, state, accentColor),
    });
  }
  REGISTER_XS.forEach((rx, idx) => {
    items.push({
      y: COUNTER_Y,
      draw: () => drawCheckoutCounter(ctx, state, rx, idx, accentColor, pulse),
    });
  });
  for (const c of state.cashiers) {
    items.push({
      y: c.y,
      draw: () => drawCashier(ctx, c, state, pulse),
    });
  }

  items.sort((a, b) => a.y - b.y);
  for (const item of items) item.draw();

  // Animated flying products jumping off shelves into carts or from restock boxes onto shelves
  if (state.flyingItems.length > 0) {
    drawFlyingItems(ctx, state);
  }

  // Active drag-and-drop highlight & tether above characters
  if (interaction?.drag && state.status === 'playing') {
    const dragged = state.cashiers.find((c) => c.id === interaction.drag!.cashierId);
    if (dragged) drawDragHighlight(ctx, interaction.drag, dragged);
  }

  // 6. Sparkles & golden coins
  for (const sp of state.sparkles) {
    const alpha = clamp01(sp.life / sp.maxLife);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = sp.color;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 7. Floating score & action popups
  for (const ft of state.floatingTexts) {
    const alpha = clamp01(ft.life / ft.maxLife);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = '800 13.5px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255,255,255,0.96)';
    ctx.strokeText(ft.text, ft.x, ft.y);
    ctx.fillStyle = ft.color;
    ctx.fillText(ft.text, ft.x, ft.y);
    ctx.restore();
  }

  // 8. Subtle warm time-of-day afternoon sunset tint in Shift mode
  if (state.mode === 'shift' && state.shiftPeriod === 'afternoon') {
    const sunset = clamp01((state.elapsed / SHIFT_DURATION_SEC - 0.55) / 0.45);
    if (sunset > 0) {
      ctx.fillStyle = `rgba(251, 146, 60, ${sunset * 0.085})`;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }
  }

  // 9. Rush hour or Café Express glow border
  if (state.rushTimeLeft > 0) {
    ctx.strokeStyle = `rgba(249, 115, 22, ${0.4 + pulse * 0.45})`;
    ctx.lineWidth = 9;
    ctx.strokeRect(4.5, 4.5, WORLD_W - 9, WORLD_H - 9);
  } else if (state.boostTimeLeft > 0) {
    ctx.strokeStyle = `rgba(245, 158, 11, ${0.32 + pulse * 0.35})`;
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, WORLD_W - 8, WORLD_H - 8);
  }
}
