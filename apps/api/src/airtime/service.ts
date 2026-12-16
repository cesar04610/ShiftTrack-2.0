import express from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { AppError, assert, cents, parseMoney } from '../../../../packages/domain/index.js';
import { identity, digest } from '../security.js';
import { writeAudit } from '../audit-detail.js';
import { admin, context, pool, transaction } from '../db.js';
import {
  airtimeProvider,
  airtimeTiming,
  requireProvider,
  type AirtimeProduct,
  type AirtimeProvider,
  type ProviderOutcome,
  type SendRequest,
} from './provider.js';

// Recargas de tiempo aire y pagos de servicios. Necesitan conexión: el proveedor confirma cada
// operación en línea. Reglas de dinero:
// - El equipo genera el identificador antes de enviar; repetir la solicitud devuelve la misma
//   operación y nunca cobra dos veces.
// - Una operación sin respuesta definitiva queda «en verificación» (pending). Antes de reenviarla
//   siempre se pregunta su estado al proveedor; solo se reenvía si el proveedor no la tiene y
//   todavía está dentro de RESEND_WINDOW_MS.
// - Lo cobrado y aprobado se suma en Mi corte como referencia; el corte sigue siendo la captura
//   del cajero.

const MAX_SENDS = 3;
// Pasado este tiempo, una operación que el proveedor no tiene ya no se reenvía: se da por no
// aplicada, porque el cliente pudo haberse ido.
const RESEND_WINDOW_MS = 5 * 60_000;
export const folioLabel = (folio: number | string) => `R-${String(folio).padStart(6, '0')}`;

let ready = false;
// Mientras no se aplique la migración 023, el resto de Mostrador sigue funcionando sin este módulo.
export async function airtimeReady(db: Pick<pg.PoolClient, 'query'>) {
  if (ready) return true;
  ready = !!(await db.query("SELECT to_regclass('public.airtime_attempts') AS t")).rows[0].t;
  return ready;
}

const catalogCache = new Map<string, { at: number; products: AirtimeProduct[] }>();
async function catalogOf(provider: AirtimeProvider) {
  const cached = catalogCache.get(provider.id);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.products;
  const products = await provider.catalog();
  catalogCache.set(provider.id, { at: Date.now(), products });
  return products;
}
// Comisión que la tienda cobra al cliente por pagar un servicio (AIRTIME_BILL_FEE, en pesos).
export function billFee(): bigint {
  const raw = process.env.AIRTIME_BILL_FEE?.trim();
  if (!raw) return 0n;
  try {
    return BigInt(parseMoney(raw));
  } catch {
    return 0n;
  }
}

const columns = `o.id,o.folio::int AS folio,o.user_id,o.register_number,o.kind,o.provider,o.test_mode,
  o.product_code,o.product_name,o.account,o.amount_cents::text,o.fee_cents::text,o.total_cents::text,
  o.payment,o.received_cents::text,o.change_cents::text,o.status,o.provider_reference,
  o.authorization_code,o.message,o.attempts,o.created_at,o.resolved_at`;
async function readOperation(db: Pick<pg.PoolClient, 'query'>, id: string) {
  return (
    await db.query(
      `SELECT ${columns},u.name AS user_name FROM airtime_operations o JOIN users u ON u.id=o.user_id WHERE o.id=$1`,
      [id],
    )
  ).rows[0];
}
const shape = (row: any) => row && { ...row, folio_label: folioLabel(row.folio) };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clip = (v: unknown) => (v == null ? null : String(v).slice(0, 300));
const masked = (account: string) =>
  `${'•'.repeat(Math.max(0, account.length - 4))}${account.slice(-4)}`;
const requestOf = (op: any): SendRequest => ({
  id: op.id,
  folio: folioLabel(op.folio),
  kind: op.kind,
  product_code: op.product_code,
  account: op.account,
  amount_cents: BigInt(op.amount_cents),
});

// Una llamada que lanza en lugar de responder: si fue al enviar, no se sabe si se aplicó, salvo
// que el adaptador avise que no la mandó (AppError propio, p. ej. adaptador incompleto).
async function guarded(call: () => Promise<ProviderOutcome>): Promise<ProviderOutcome> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof AppError) return { outcome: 'not_sent', code: e.code, message: e.message };
    return { outcome: 'unknown', code: 'ERROR', message: 'Falla al comunicarse con el proveedor.' };
  }
}

// Solo un proceso a la vez habla con el proveedor sobre una operación.
async function claim(branchId: string, id: string) {
  const lease = Math.ceil((airtimeTiming().timeoutMs * 4 + 60_000) / 1000);
  return transaction(
    branchId,
    async (db) =>
      (
        await db.query(
          `UPDATE airtime_operations SET processing_until=now()+make_interval(secs=>$2)
           WHERE id=$1 AND status='pending' AND (processing_until IS NULL OR processing_until<now())
           RETURNING id,folio,kind,product_code,account,amount_cents::text,created_at,user_id,
             (SELECT count(*)::int FROM airtime_attempts a WHERE a.operation_id=airtime_operations.id AND a.action='send') AS sends`,
          [id, lease],
        )
      ).rows[0],
  );
}

async function record(
  branchId: string,
  id: string,
  action: 'send' | 'status',
  outcome: ProviderOutcome,
  started: Date,
) {
  await transaction(branchId, async (db) => {
    const op = (await db.query('SELECT * FROM airtime_operations WHERE id=$1 FOR UPDATE', [id]))
      .rows[0];
    const attempt = op.attempts + 1;
    const code = 'code' in outcome ? clip(outcome.code) : null;
    await db.query(
      'INSERT INTO airtime_attempts(branch_id,operation_id,attempt,action,outcome,code,message,started_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [branchId, id, attempt, action, outcome.outcome, code, clip(outcome.message), started],
    );
    const final = outcome.outcome === 'approved' || outcome.outcome === 'rejected';
    if (op.status !== 'pending' || !final) {
      await db.query(
        'UPDATE airtime_operations SET attempts=$2,message=$3,updated_at=now() WHERE id=$1',
        [id, attempt, op.status === 'pending' ? clip(outcome.message) : op.message],
      );
      return;
    }
    await finish(db, branchId, op, attempt, outcome);
  });
}

async function finish(
  db: pg.PoolClient,
  branchId: string,
  op: any,
  attempts: number,
  outcome: ProviderOutcome,
) {
  const approved = outcome.outcome === 'approved';
  await db.query(
    `UPDATE airtime_operations SET status=$2,attempts=$3,provider_reference=$4,authorization_code=$5,
       message=$6,resolved_at=now(),updated_at=now(),processing_until=NULL WHERE id=$1`,
    [
      op.id,
      approved ? 'approved' : 'rejected',
      attempts,
      approved ? clip(outcome.provider_reference) : null,
      approved ? clip(outcome.authorization_code) : null,
      clip(outcome.message) ?? (approved ? 'Operación aprobada.' : 'Operación rechazada.'),
    ],
  );
  await writeAudit(db, branchId, op.user_id, 'airtime.operation', {
    id: op.id,
    folio: folioLabel(op.folio),
    kind: op.kind,
    product: op.product_name,
    account: masked(op.account),
    total_cents: String(op.total_cents),
    payment: op.payment,
    status: approved ? 'approved' : 'rejected',
    authorization: approved ? clip(outcome.authorization_code) : null,
    message: clip(outcome.message),
    test_mode: op.test_mode,
  });
}

// Lleva una operación pendiente tan lejos como se pueda ahora: enviarla, reintentar lo que no
// salió y verificar con el proveedor lo que quedó sin respuesta. Nunca reenvía sin verificar.
// Desde la pantalla del cajero se deja de esperar a los 60 segundos (antes de que la pantalla se
// rinda): lo que falte queda en verificación para el botón Verificar o el worker.
const SCREEN_DEADLINE_MS = 60_000;
export async function processOperation(
  branchId: string,
  id: string,
  provider = requireProvider(),
  deadline = Number.POSITIVE_INFINITY,
) {
  const op = await claim(branchId, id);
  if (!op) return;
  const t = airtimeTiming(),
    request = requestOf(op);
  let sends: number = op.sends,
    verify = sends > 0,
    statusChecks = 0;
  try {
    for (let step = 0; step < 8 && Date.now() < deadline; step++) {
      if (verify) {
        // Una operación recién enviada se deja un momento al proveedor antes de preguntar.
        if (step > 0) await sleep(t.statusDelayMs);
        const started = new Date();
        const outcome = await guarded(() => provider.status(request));
        statusChecks++;
        await record(branchId, id, 'status', outcome, started);
        if (outcome.outcome === 'approved' || outcome.outcome === 'rejected') return;
        if (outcome.outcome !== 'not_found') return; // sin respuesta: sigue en verificación
        const young = Date.now() - new Date(op.created_at).getTime() < RESEND_WINDOW_MS;
        if (sends >= MAX_SENDS || !young) {
          // El proveedor confirma que no la tiene: no se cobró, se da por no aplicada.
          await transaction(branchId, async (db) => {
            const current = (
              await db.query('SELECT * FROM airtime_operations WHERE id=$1 FOR UPDATE', [id])
            ).rows[0];
            if (current.status === 'pending')
              await finish(db, branchId, current, current.attempts, {
                outcome: 'rejected',
                code: 'NOT_APPLIED',
                message: 'El proveedor no registró la operación: no se aplicó.',
              });
          });
          return;
        }
        verify = false;
        continue;
      }
      if (sends >= MAX_SENDS) return;
      if (sends > 0) await sleep(t.retryMs * 2 ** (sends - 1));
      const started = new Date();
      const outcome = await guarded(() => provider.send(request));
      sends++;
      await record(branchId, id, 'send', outcome, started);
      if (outcome.outcome === 'approved' || outcome.outcome === 'rejected') return;
      if (outcome.outcome === 'unknown') {
        if (statusChecks >= 2) return;
        verify = true;
      }
      // not_sent: el siguiente paso reintenta el envío.
    }
  } finally {
    await transaction(branchId, (db) =>
      db.query('UPDATE airtime_operations SET processing_until=NULL WHERE id=$1', [id]),
    );
  }
}

// Llamado por el worker: verifica lo que quedó pendiente en todas las sucursales.
export async function resolvePendingAirtime() {
  const state = airtimeProvider();
  if (!state.enabled) return 0;
  const branches = (await pool.query('SELECT id FROM branches WHERE active')).rows;
  let checked = 0;
  for (const branch of branches) {
    const pending = await transaction(branch.id, async (db) =>
      (await airtimeReady(db))
        ? (
            await db.query(
              `SELECT id FROM airtime_operations WHERE status='pending'
                 AND created_at<now()-interval '1 minute' AND created_at>now()-interval '7 days'
                 AND (processing_until IS NULL OR processing_until<now())
               ORDER BY created_at LIMIT 50`,
            )
          ).rows
        : [],
    );
    for (const { id } of pending) {
      await processOperation(branch.id, id, state.provider);
      checked++;
    }
  }
  return checked;
}

async function registerOf(db: pg.PoolClient, authorization: string) {
  return (
    await db.query('SELECT register_number FROM register_leases WHERE session_hash=$1', [
      digest(authorization.slice(7)),
    ])
  ).rows[0]?.register_number as number | undefined;
}
function findProduct(products: AirtimeProduct[], code: string) {
  const product = products.find((p) => p.code === code);
  assert(product, 'NOT_FOUND', 'El producto ya no está disponible. Actualiza la pantalla.', 404);
  return product;
}
function cleanAccount(product: AirtimeProduct, raw: string) {
  const account = raw.replace(/[\s-]/g, '');
  assert(
    new RegExp(`^(?:${product.account_pattern})$`).test(account),
    'INVALID_ACCOUNT',
    `Revisa el dato: ${product.account_label.toLowerCase()}.`,
    400,
  );
  return account;
}

export const airtime = express.Router();

airtime.get('/airtime/catalog', async (req, res) => {
  const user = await identity(req.headers.authorization);
  await context(user, req.query.branch_id as string, true);
  const state = airtimeProvider();
  if (!state.enabled) return res.json({ enabled: false, reason: state.reason, products: [] });
  try {
    const products = await catalogOf(state.provider);
    res.json({
      enabled: true,
      provider: state.provider.id,
      label: state.provider.label,
      test_mode: state.provider.testMode,
      bill_fee_cents: billFee().toString(),
      products,
    });
  } catch (e) {
    res.json({
      enabled: false,
      reason:
        e instanceof AppError
          ? e.message
          : 'No se pudo leer el catálogo del proveedor. Intenta más tarde.',
      products: [],
    });
  }
});

airtime.post('/airtime/bill-lookup', async (req, res) => {
  const user = await identity(req.headers.authorization);
  await context(user, req.body.branch_id);
  const provider = requireProvider();
  const input = z
    .object({ product_code: z.string().max(60), account: z.string().max(60) })
    .parse(req.body);
  const product = findProduct(await catalogOf(provider), input.product_code);
  assert(
    product.kind === 'bill' && product.lookup && provider.lookupBill,
    'NOT_SUPPORTED',
    'Este servicio no permite consultar el adeudo.',
    400,
  );
  const account = cleanAccount(product, input.account);
  try {
    const bill = await provider.lookupBill(product.code, account);
    res.json({ amount_cents: bill.amount_cents.toString(), detail: bill.detail ?? null });
  } catch (e) {
    throw e instanceof AppError
      ? e
      : new AppError(
          'PROVIDER_UNAVAILABLE',
          'El proveedor no respondió la consulta. Captura el monto del recibo.',
          502,
        );
  }
});

const createSchema = z.object({
  branch_id: z.string().optional(),
  id: z.uuid(),
  product_code: z.string().max(60),
  account: z.string().max(60),
  amount_cents: z.string(),
  payment: z.enum(['cash', 'card']),
  received_cents: z.string(),
});
// Cobra una recarga o un pago de servicio y lo envía al proveedor. Repetir la misma solicitud
// (por ejemplo, porque se perdió la respuesta) devuelve la operación ya registrada y, si sigue
// en verificación, la vuelve a verificar.
airtime.post('/airtime/operations', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const branch = await context(user, req.body.branch_id);
  const provider = requireProvider();
  const input = createSchema.parse(req.body);
  const product = findProduct(await catalogOf(provider), input.product_code);
  const account = cleanAccount(product, input.account);
  const amount = cents(input.amount_cents),
    fee = product.kind === 'bill' ? billFee() : 0n,
    total = amount + fee,
    received = cents(input.received_cents);
  if (product.kind === 'topup')
    assert(
      product.amounts?.includes(Number(amount)),
      'INVALID_AMOUNT',
      'Elige uno de los montos de la compañía.',
      400,
    );
  else
    assert(
      amount >= BigInt(product.min_cents ?? 1) && amount <= BigInt(product.max_cents ?? 2_000_000),
      'INVALID_AMOUNT',
      'El monto está fuera de lo que admite el servicio.',
      400,
    );
  assert(
    input.payment === 'cash' ? received >= total : received === total,
    'INVALID_AMOUNT',
    'El pago recibido no cubre el total.',
    400,
  );
  const created = await transaction(branch.id, async (db) => {
    assert(
      await airtimeReady(db),
      'SCHEMA_NOT_READY',
      'Las recargas aún no están disponibles: falta aplicar la migración 023.',
      503,
    );
    const existing = (
      await db.query(
        'SELECT user_id,product_code,account,amount_cents::text,payment,received_cents::text FROM airtime_operations WHERE id=$1',
        [input.id],
      )
    ).rows[0];
    if (existing) {
      assert(
        existing.user_id === user.id &&
          existing.product_code === product.code &&
          existing.account === account &&
          existing.amount_cents === amount.toString() &&
          existing.payment === input.payment &&
          existing.received_cents === received.toString(),
        'VERSION_CONFLICT',
        'Esta operación ya se registró con otros datos.',
        409,
      );
      return false;
    }
    const register = await registerOf(db, req.headers.authorization!);
    assert(
      register,
      'REGISTER_REQUIRED',
      'Selecciona tu caja para cobrar recargas y servicios.',
      409,
    );
    const { active } = (
      await db.query('SELECT active FROM branches WHERE id=$1 FOR SHARE', [branch.id])
    ).rows[0];
    assert(active, 'BRANCH_INACTIVE', 'Esta sucursal está desactivada.', 403);
    const folio = (
      await db.query(
        `INSERT INTO airtime_folios(branch_id,last_folio) VALUES($1,1)
         ON CONFLICT(branch_id) DO UPDATE SET last_folio=airtime_folios.last_folio+1 RETURNING last_folio`,
        [branch.id],
      )
    ).rows[0].last_folio;
    const clock = (
      await db.query(
        'SELECT id FROM clock_records WHERE user_id=$1 AND clock_in<=now() ORDER BY clock_in DESC LIMIT 1',
        [user.id],
      )
    ).rows[0];
    await db.query(
      `INSERT INTO airtime_operations(branch_id,id,folio,user_id,register_number,clock_record_id,kind,provider,test_mode,
         product_code,product_name,account,amount_cents,fee_cents,total_cents,payment,received_cents,change_cents,status)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'pending')`,
      [
        branch.id,
        input.id,
        folio,
        user.id,
        register,
        clock?.id ?? null,
        product.kind,
        provider.id,
        provider.testMode,
        product.code,
        product.name,
        account,
        amount.toString(),
        fee.toString(),
        total.toString(),
        input.payment,
        received.toString(),
        (received - total).toString(),
      ],
    );
    return true;
  });
  // La operación ya quedó guardada (con su folio) antes de hablar con el proveedor.
  await processOperation(branch.id, input.id, provider, Date.now() + SCREEN_DEADLINE_MS);
  const row = await transaction(branch.id, (db) => readOperation(db, input.id));
  res.status(created ? 201 : 200).json(shape(row));
});

async function ownOrAdmin(req: express.Request) {
  const user = await identity(req.headers.authorization);
  const branch = await context(user, (req.query.branch_id ?? req.body?.branch_id) as string, true);
  const id = z.uuid().parse(req.params.id);
  const row = await transaction(branch.id, async (db) =>
    (await airtimeReady(db)) ? readOperation(db, id) : undefined,
  );
  assert(
    row && (user.role !== 'employee' || row.user_id === user.id),
    'NOT_FOUND',
    'Operación no encontrada.',
    404,
  );
  return { branch, row };
}

// Vuelve a preguntar al proveedor por una operación en verificación.
airtime.post('/airtime/operations/:id/check', async (req, res) => {
  const { branch, row } = await ownOrAdmin(req);
  if (row.status === 'pending') {
    await processOperation(branch.id, row.id, undefined, Date.now() + SCREEN_DEADLINE_MS);
    return res.json(shape(await transaction(branch.id, (db) => readOperation(db, row.id))));
  }
  res.json(shape(row));
});

airtime.get('/airtime/operations/:id', async (req, res) => {
  const { branch, row } = await ownOrAdmin(req);
  const attempts =
    (await identity(req.headers.authorization)).role === 'employee'
      ? undefined
      : (
          await transaction(branch.id, (db) =>
            db.query(
              'SELECT attempt,action,outcome,code,message,started_at,finished_at FROM airtime_attempts WHERE operation_id=$1 ORDER BY attempt',
              [row.id],
            ),
          )
        ).rows;
  res.json({ ...shape(row), attempts });
});

// Un empleado ve sus operaciones de las últimas 24 horas; un administrador, las de un día de
// trabajo (05:00 a 05:00) de toda la sucursal.
airtime.get('/airtime/operations', async (req, res) => {
  const user = await identity(req.headers.authorization);
  const q = z
    .object({ branch_id: z.string().optional(), date: z.iso.date().optional() })
    .parse(req.query);
  const branch = await context(user, q.branch_id, true);
  if (q.date) admin(user);
  res.json(
    await transaction(branch.id, async (db) => {
      if (!(await airtimeReady(db))) return { operations: [] };
      const rows = q.date
        ? (
            await db.query(
              `SELECT ${columns},u.name AS user_name FROM airtime_operations o JOIN users u ON u.id=o.user_id
               WHERE ((o.created_at AT TIME ZONE $1) - interval '5 hours')::date=$2::date ORDER BY o.created_at,o.folio`,
              [branch.timezone, q.date],
            )
          ).rows
        : (
            await db.query(
              `SELECT ${columns},u.name AS user_name FROM airtime_operations o JOIN users u ON u.id=o.user_id
               WHERE o.user_id=$1 AND o.created_at>=now()-interval '24 hours' ORDER BY o.created_at DESC,o.folio DESC`,
              [user.id],
            )
          ).rows;
      return { operations: rows.map(shape) };
    }),
  );
});

airtime.get('/airtime/balance', async (req, res) => {
  const user = await identity(req.headers.authorization);
  admin(user);
  await context(user, req.query.branch_id as string, true);
  const provider = requireProvider();
  assert(provider.balance, 'NOT_SUPPORTED', 'El proveedor no informa su saldo.', 400);
  try {
    res.json({
      balance_cents: (await provider.balance()).balance_cents.toString(),
      test_mode: provider.testMode,
    });
  } catch (e) {
    throw e instanceof AppError
      ? e
      : new AppError('PROVIDER_UNAVAILABLE', 'El proveedor no respondió.', 502);
  }
});

// Lo que viaja con cada actualización de pantalla: las operaciones propias de las últimas 24 horas,
// para la ficha de Mi corte.
export async function airtimeSnapshot(db: pg.PoolClient, userId: string) {
  if (!(await airtimeReady(db))) return {};
  return {
    airtime: (
      await db.query(
        `SELECT id,folio::int AS folio,kind,product_name,status,payment,total_cents::text,created_at
         FROM airtime_operations WHERE user_id=$1 AND created_at>=now()-interval '24 hours' ORDER BY created_at,folio`,
        [userId],
      )
    ).rows,
  };
}
