import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type pg from 'pg';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { pool, transaction } from './db.js';
import { requireToken } from './oauth.js';
import { build, auditPage } from './reports.js';
import { writeAudit } from './audit-detail.js';
import {
  AppError,
  assert,
  auditActions,
  localTime,
  money,
  treasuryKinds,
} from '../../../packages/domain/index.js';

// Read-only tools an AI assistant may call for the one branch its connection was granted.
// Every tool reuses the Reportes calculations, so the assistant sees the same numbers as the screen.

const MAX_DAYS = 93;
const MAX_ROWS = 100;
const incidentNames: Record<string, string> = {
  late: 'Retardo',
  early_exit: 'Salida anticipada',
  missing_cut: 'Sin corte',
};

type Branch = {
  id: string;
  name: string;
  timezone: string;
  register_count: number;
  supplier_register: number;
};

// Money in pesos, times in the branch's zone and no internal ids: what a person would read.
function readable(value: unknown, zone: string): unknown {
  if (value instanceof Date) {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(value);
    const get = (k: string) => p.find((x) => x.type === k)!.value;
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  }
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map((v) => readable(v, zone));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'id' || k.endsWith('_id')) continue;
      if (k.endsWith('_cents')) out[k.slice(0, -6)] = v == null ? null : money(String(v));
      else out[k] = readable(v, zone);
    }
    return out;
  }
  return value;
}
// Long lists travel capped, saying how many there were in total.
const capped = (rows: any[], limit = MAX_ROWS) => ({
  total: rows.length,
  mostrando: Math.min(rows.length, limit),
  registros: rows.slice(0, limit),
});
const has = (text: unknown, needle?: string) =>
  !needle ||
  String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .includes(needle.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase());

const period = {
  desde: z.iso.date().describe('Primer día, AAAA-MM-DD (día de la sucursal).'),
  hasta: z.iso.date().describe(`Último día, AAAA-MM-DD. Máximo ${MAX_DAYS} días por consulta.`),
};
function checkPeriod(from: string, to: string) {
  assert(from <= to, 'INVALID_RANGE', '"desde" debe ser anterior o igual a "hasta".', 400);
  assert(
    (Date.parse(to) - Date.parse(from)) / 86_400_000 < MAX_DAYS,
    'INVALID_RANGE',
    `El periodo máximo es de ${MAX_DAYS} días; divide la consulta.`,
    400,
  );
}

function attention(r: any) {
  const list: string[] = [];
  const s = r.sales.totals,
    e = r.expenses.totals,
    p = r.staff.totals,
    o = r.operations.totals;
  const uneven = r.expenses.shifts.filter(
    (x: any) => x.difference_cents != null && BigInt(x.difference_cents) !== 0n,
  ).length;
  if (s.with_difference)
    list.push(`${s.with_difference} corte(s) con diferencia; neto ${money(s.difference_cents)}`);
  if (uneven) list.push(`${uneven} turno(s) de caja de proveedores con diferencia`);
  const noCut = r.staff.incidents.filter((i: any) => i.kind === 'missing_cut').length;
  if (noCut) list.push(`${noCut} turno(s) sin corte`);
  if (p.absences) list.push(`${p.absences} falta(s)`);
  if (p.late) list.push(`${p.late} retardo(s)`);
  if (p.early_exit) list.push(`${p.early_exit} salida(s) anticipada(s)`);
  if (o.tasks_missed) list.push(`${o.tasks_missed} tarea(s) no realizada(s)`);
  if (o.shortages_open) list.push(`${o.shortages_open} faltante(s) sin resolver`);
  if (e.voided) list.push(`${e.voided} ticket(s) anulado(s)`);
  return list;
}

// "cuates", "Quates" and "QUATES" name the same branch: case, accents and c/qu/k sound alike.
const sound = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/qu/g, 'k')
    .replace(/c(?=[aou])/g, 'k')
    .replace(/z/g, 's')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function server(branches: Branch[], auth: AuthInfo) {
  const extra = auth.extra as { userId: string; client: string };
  const many = branches.length > 1;
  const names = branches.map((b) => b.name).join(', ');
  // The branch a question is about: the one named, or the only one this connection can read.
  const pick = (name?: string): Branch => {
    if (!name) {
      assert(!many, 'BRANCH_REQUIRED', `Indica la sucursal: ${names}.`, 400);
      return branches[0];
    }
    const wanted = sound(name);
    const exact = branches.filter((b) => sound(b.name) === wanted);
    const found = exact.length
      ? exact
      : branches.filter((b) => sound(b.name).includes(wanted) || wanted.includes(sound(b.name)));
    assert(
      found.length === 1,
      'BRANCH_NOT_FOUND',
      many
        ? `No encontré la sucursal "${name}". Disponibles: ${names}.`
        : `Esta conexión solo puede consultar la sucursal ${names}.`,
      400,
    );
    return found[0];
  };
  const branchArg = {
    sucursal: z
      .string()
      .max(100)
      .optional()
      .describe(
        many
          ? `Sucursal a consultar (obligatoria): ${names}.`
          : `Sucursal a consultar; esta conexión solo lee ${names}.`,
      ),
  };
  const mcp = new McpServer(
    { name: 'mostrador', title: 'Mostrador', version: '1.0.0' },
    {
      instructions:
        (many
          ? `Datos de solo lectura de las sucursales de Mostrador, una tienda en México: ${names}. ` +
            'Indica la sucursal en el parámetro "sucursal" de cada herramienta; si la persona no dice cuál, pregúntale o llama a informacion_sucursal sin sucursal para ver todas. Nunca sumes ni mezcles sucursales sin decirlo. '
          : `Datos de solo lectura de la sucursal "${names}" de Mostrador, una tienda en México. `) +
        'Montos en pesos mexicanos. Las fechas son días de cada sucursal en su zona horaria. ' +
        'Llama primero a informacion_sucursal para saber la fecha de hoy. ' +
        `Cada consulta cubre como máximo ${MAX_DAYS} días; divide periodos más largos. ` +
        'Las listas largas llegan recortadas e indican el total.',
    },
  );
  // Runs one tool inside the branch's RLS transaction and writes who asked what to the audit log.
  const tool = <Shape extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    input: Shape,
    run: (db: pg.PoolClient, args: z.infer<z.ZodObject<Shape>>, b: Branch) => Promise<unknown>,
    everyBranchIfMissing = false,
  ) =>
    mcp.registerTool(
      name,
      {
        title,
        description,
        inputSchema: { ...input, ...branchArg },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      (async (args: any) => {
        try {
          if (args.desde || args.hasta) checkPeriod(args.desde, args.hasta);
          // Each branch is read in its own RLS transaction, and the question is logged there.
          const ask = (b: Branch) =>
            transaction(b.id, async (db) => {
              const result = await run(db, args, b);
              await writeAudit(
                db,
                b.id,
                extra.userId,
                'mcp.query',
                { client: extra.client, tool: title, ...args },
                b.timezone,
              );
              return readable(result, b.timezone);
            });
          const data =
            everyBranchIfMissing && many && !args.sucursal
              ? { sucursales: await Promise.all(branches.map(ask)) }
              : await ask(pick(args.sucursal));
          return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
        } catch (error) {
          const message =
            error instanceof AppError || error instanceof z.ZodError
              ? error.message
              : 'No se pudo completar la consulta.';
          if (!(error instanceof AppError))
            console.error({ status: 'MCP_TOOL_FAILED', tool: name });
          return { isError: true, content: [{ type: 'text' as const, text: message }] };
        }
      }) as any,
    );

  tool(
    'informacion_sucursal',
    'Información de la sucursal',
    'Nombre de la sucursal, fecha de hoy, cajas y saldos actuales de caja general (efectivo y banco). Sin "sucursal", devuelve todas las que puede consultar esta conexión.',
    {},
    async (db, _a, b) => {
      const totals = (
        await db.query(
          'SELECT coalesce(sum(cash_cents),0)::text AS cash_cents,coalesce(sum(bank_cents),0)::text AS bank_cents FROM treasury_entries',
        )
      ).rows[0];
      return {
        sucursal: b.name,
        zona_horaria: b.timezone,
        hoy: localTime(new Date(), b.timezone).date,
        cajas: b.register_count,
        caja_de_proveedores: `Caja ${b.supplier_register}`,
        saldo_caja_general: { efectivo_cents: totals.cash_cents, banco_cents: totals.bank_cents },
      };
    },
    true,
  );
  tool(
    'resumen_periodo',
    'Resumen del periodo',
    'Lo mismo que la portada de Reportes: ventas, gastos, cajas, personal, tareas, faltantes y la lista de lo que requiere atención (diferencias, faltas, pendientes).',
    period,
    async (db, a, b) => {
      const r = await build(db, b.timezone, a.desde, a.hasta);
      return {
        periodo: { desde: a.desde, hasta: a.hasta },
        requiere_atencion: attention(r),
        ventas: r.sales.totals,
        gastos_proveedores: { ...r.expenses.totals, proveedores: r.expenses.by_supplier.length },
        caja_proveedores: {
          turnos: r.expenses.shifts.length,
          diferencia_acumulada_cents: r.expenses.totals.shift_difference_cents,
        },
        caja_general_cambio_en_el_periodo: r.treasury.totals,
        personal: { ...r.staff.totals, personas_con_actividad: r.staff.people.length },
        tareas: r.operations.totals,
      };
    },
  );
  tool(
    'ventas_y_cortes',
    'Ventas y cortes',
    'Ventas, pagos con tarjeta, efectivo y diferencias de cada corte de caja; también ventas por día. Diferencia negativa = faltó dinero; positiva = sobró.',
    {
      ...period,
      solo_con_diferencia: z.boolean().optional().describe('Solo cortes que no cuadraron.'),
      persona: z.string().max(100).optional().describe('Nombre (o parte) de quien hizo el corte.'),
    },
    async (db, a, b) => {
      const r = (await build(db, b.timezone, a.desde, a.hasta)).sales;
      const cuts = r.cuts.filter(
        (c: any) =>
          has(c.employee, a.persona) && (!a.solo_con_diferencia || BigInt(c.difference_cents)),
      );
      return { totales: r.totals, por_dia: r.by_day, cortes: capped(cuts) };
    },
  );
  tool(
    'gastos_proveedores',
    'Gastos a proveedores',
    'Compras y pagos a proveedores: total neto, por proveedor, por día, tickets (incluidos anulados) y correcciones.',
    {
      ...period,
      proveedor: z.string().max(100).optional().describe('Nombre (o parte) del proveedor.'),
    },
    async (db, a, b) => {
      const r = (await build(db, b.timezone, a.desde, a.hasta)).expenses;
      return {
        totales: r.totals,
        por_proveedor: r.by_supplier.filter((s: any) => has(s.company, a.proveedor)),
        por_dia: a.proveedor ? undefined : r.by_day,
        tickets: capped(r.tickets.filter((t: any) => has(t.company, a.proveedor))),
        correcciones: capped(r.corrections.filter((c: any) => has(c.company, a.proveedor))),
      };
    },
  );
  tool(
    'caja_proveedores',
    'Caja de proveedores',
    'Turnos de la caja de proveedores: apertura, lo esperado, lo contado y la diferencia de cada uno.',
    period,
    async (db, a, b) => {
      const r = (await build(db, b.timezone, a.desde, a.hasta)).expenses;
      return {
        diferencia_acumulada_cents: r.totals.shift_difference_cents,
        turnos: capped(r.shifts),
      };
    },
  );
  tool(
    'caja_general',
    'Caja general',
    'Movimientos de efectivo y banco de la caja general en el periodo (cortes, gastos, retiros, ajustes, pagos) y cuánto cambió cada uno.',
    period,
    async (db, a, b) => {
      const r = (await build(db, b.timezone, a.desde, a.hasta)).treasury;
      return {
        cambio_en_el_periodo: r.totals,
        movimientos: capped(
          r.entries.map((e: any) => ({ ...e, concepto: treasuryKinds[e.kind] || e.kind })),
        ),
      };
    },
  );
  tool(
    'personal',
    'Personal',
    'Por persona: horas trabajadas y programadas, días, faltas, retardos, salidas anticipadas y tareas; también la asistencia (entradas y salidas) y la lista de faltas e incidencias.',
    {
      ...period,
      persona: z.string().max(100).optional().describe('Nombre (o parte) de la persona.'),
    },
    async (db, a, b) => {
      const r = (await build(db, b.timezone, a.desde, a.hasta)).staff;
      return {
        totales: a.persona ? undefined : r.totals,
        por_persona: r.people.filter((p: any) => has(p.employee, a.persona)),
        asistencia: capped(r.attendance.filter((x: any) => has(x.employee, a.persona))),
        faltas: capped(r.absences.filter((x: any) => has(x.employee, a.persona))),
        incidencias: capped(
          r.incidents
            .filter((i: any) => has(i.message, a.persona))
            .map((i: any) => ({
              fecha: i.date,
              tipo: incidentNames[i.kind] || i.kind,
              detalle: i.message,
            })),
        ),
      };
    },
  );
  tool(
    'tareas',
    'Tareas',
    'Tareas asignadas por día y persona con su estado (cumplida, pendiente o no realizada) y nota.',
    {
      ...period,
      estado: z.enum(['todas', 'cumplidas', 'pendientes', 'no_realizadas']).optional(),
      persona: z.string().max(100).optional().describe('Nombre (o parte) de la persona.'),
    },
    async (db, a, b) => {
      const r = (await build(db, b.timezone, a.desde, a.hasta)).operations;
      const tasks = r.tasks
        .filter(
          (t: any) =>
            has(t.employee, a.persona) &&
            (!a.estado ||
              a.estado === 'todas' ||
              (a.estado === 'cumplidas' && t.completed_at) ||
              (a.estado === 'no_realizadas' && t.missed) ||
              (a.estado === 'pendientes' && !t.completed_at && !t.missed)),
        )
        .map(({ media_id, missed, ...t }: any) => ({
          ...t,
          estado: t.completed_at ? 'cumplida' : missed ? 'no realizada' : 'pendiente',
          con_foto: !!media_id,
        }));
      return {
        totales: {
          tareas: r.totals.tasks,
          cumplidas: r.totals.tasks_done,
          no_realizadas: r.totals.tasks_missed,
        },
        tareas: capped(tasks),
      };
    },
  );
  tool(
    'faltantes',
    'Faltantes',
    'Productos reportados como faltantes en el periodo y si ya se resolvieron.',
    { ...period, estado: z.enum(['todos', 'pendientes', 'resueltos']).optional() },
    async (db, a, b) => {
      const r = (await build(db, b.timezone, a.desde, a.hasta)).operations;
      return {
        total: r.totals.shortages,
        pendientes: r.totals.shortages_open,
        faltantes: capped(
          r.shortages.filter(
            (s: any) =>
              !a.estado ||
              a.estado === 'todos' ||
              (a.estado === 'pendientes' ? !s.resolved : s.resolved),
          ),
        ),
      };
    },
  );
  tool(
    'auditoria',
    'Auditoría',
    'Bitácora de operaciones: qué se hizo, quién y cuándo, con su detalle. Llega en páginas de 50; usa "desplazamiento" para las siguientes.',
    {
      ...period,
      accion: z
        .string()
        .max(100)
        .optional()
        .describe('Nombre de la acción, p. ej. "Corte de caja".'),
      persona: z.string().max(200).optional().describe('Nombre exacto del usuario.'),
      desplazamiento: z.number().int().min(0).max(100_000).optional(),
    },
    async (db, a, b) => {
      // The assistant may name the action in Spanish; the log stores its code.
      const code = a.accion
        ? Object.entries(auditActions).find(([k, v]) => k === a.accion || has(v, a.accion))?.[0]
        : undefined;
      assert(!a.accion || code, 'NOT_FOUND', `No hay una acción llamada "${a.accion}".`, 400);
      const page = await auditPage(db, b.timezone, a.desde, a.hasta, {
        action: code,
        person: a.persona,
        offset: a.desplazamiento ?? 0,
        limit: 50,
      });
      return {
        total: page.total,
        desde_el_registro: a.desplazamiento ?? 0,
        acciones_disponibles: page.actions.map((k: string) => auditActions[k] || k),
        personas: page.people,
        operaciones: page.events.map((e: any) => ({
          fecha: e.received_at,
          accion: auditActions[e.action] || e.action,
          usuario: e.employee,
          detalle: Object.fromEntries(e.detail.map((d: any) => [d.label, d.value])),
        })),
      };
    },
  );
  return mcp;
}

export const mcp = express.Router();
// Before the token is checked (protects the lookup) and after it, per connection.
mcp.use(
  '/mcp',
  rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false }),
  requireToken,
  rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => (req as any).auth.extra.grantId,
    message: {
      error: 'too_many_requests',
      error_description: 'Demasiadas consultas; espera un minuto.',
    },
  }),
);
// Stateless: each request gets its own server, so nothing is kept in memory between calls.
mcp.post('/mcp', async (req, res, next) => {
  try {
    const auth = (req as any).auth as AuthInfo;
    // A connection reads its own branch, or every active branch when the owner authorized it so.
    const branchId = (auth.extra as any).branchId as string | null;
    const branches = (
      await pool.query(
        `SELECT id,name,timezone,register_count,supplier_register FROM branches
         WHERE active AND ($1::uuid IS NULL OR id=$1) ORDER BY name`,
        [branchId],
      )
    ).rows;
    if (!branches.length) {
      res.status(403).json({ error: 'forbidden', error_description: 'Sucursal no disponible.' });
      return;
    }
    const server_ = server(branches, auth);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server_.close();
    });
    await server_.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    next(error);
  }
});
mcp.all('/mcp', (_req, res) => {
  res.setHeader('Allow', 'POST');
  res
    .status(405)
    .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
});
