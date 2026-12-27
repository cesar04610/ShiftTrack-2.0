import pg from 'pg';
import { restoreBackup, verifyBackup } from '../apps/api/src/backup-file.js';

// Recupera un respaldo de Google Drive en una base nueva con las migraciones ya aplicadas.
// Solo comprobar el archivo:  npm run backup:restore -- archivo --comprobar
// La clave y la base llegan por variables para que no queden en el historial de la terminal.
const [path, mode] = process.argv.slice(2);
const key = process.env.BACKUP_ENCRYPTION_KEY,
  target = process.env.RESTORE_DATABASE_URL;
try {
  if (!path || !key || (mode !== '--comprobar' && !target))
    throw Error(
      'Uso: BACKUP_ENCRYPTION_KEY=… RESTORE_DATABASE_URL=… npm run backup:restore -- archivo.respaldo [--comprobar]',
    );
  if (mode === '--comprobar') {
    console.table(await verifyBackup(path, key));
    console.log('El respaldo está completo y la clave es correcta.');
  } else {
    const db = new pg.Client({ connectionString: target });
    await db.connect();
    try {
      const { counts, skipped } = await restoreBackup(db, path, key);
      console.table(counts);
      if (Object.keys(skipped).length)
        console.warn('SIN RESTAURAR, la tabla no existe en esta versión (filas):', skipped);
      console.log(
        'Restauración terminada. Las fotos de productos vuelven solas de Drive al conectarlo; las de tareas y tickets no se respaldan.',
      );
    } finally {
      await db.end();
    }
  }
} catch (e: any) {
  console.error(e.message);
  process.exitCode = 1;
}
