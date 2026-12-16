import { pool, transaction, verifyRuntimeRole } from '../api/src/db.js';
import { assignWorkingStaff } from '../api/src/task-setup.js';
import { evaluateAlerts } from '../api/src/alerts.js';
import { resolvePendingAirtime } from '../api/src/airtime/service.js';

// Trabajo programado: completa las tareas de quien está trabajando, revisa las alertas de la tienda
// y verifica con el proveedor las recargas y pagos de servicios que quedaron sin respuesta.
export async function tick() {
  await verifyRuntimeRole();
  const branches = (await pool.query('SELECT id,timezone FROM branches WHERE active')).rows;
  let generated = 0,
    alerts = 0;
  for (const branch of branches) {
    await transaction(branch.id, async (db) => {
      const current = (
        await db.query('SELECT active FROM branches WHERE id=$1 FOR SHARE', [branch.id])
      ).rows[0];
      if (!current?.active) return;
      generated += await assignWorkingStaff(db, branch);
      alerts += await evaluateAlerts(db, branch);
    });
  }
  // Fuera de las transacciones de sucursal: cada verificación abre las suyas.
  const airtime = await resolvePendingAirtime();
  return { generated, alerts, airtime };
}
if (process.argv[1]?.endsWith('tick.ts')) {
  try {
    console.log(await tick());
  } finally {
    await pool.end();
  }
}
