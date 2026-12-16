/**
 * CLI de base de datos (PostgreSQL local).
 *   npm run db:status
 *   npm run db:migrate            aplica las migraciones pendientes
 *   npm run db:migrate -- 1       aplica hasta la version 1
 *   npm run db:rollback -- --yes  revierte la ultima migracion (DESTRUCTIVO: borra sus tablas)
 *   npm run db:backup             respaldo verificado (pg_dump + SHA-256) en data/backups/
 *   npm run db:verify-backup -- <archivo.dump>
 *   npm run db:restore -- <archivo.dump> --yes   REEMPLAZA los datos por los del respaldo
 * migrate (si ya hay migraciones aplicadas) y rollback hacen un respaldo verificado ANTES de tocar nada;
 * si no se puede respaldar, se detienen (salvo --no-backup, bajo tu responsabilidad).
 * Lee DATABASE_URL del entorno o del .env del Gateway. Nunca imprime la cadena de conexion.
 */
import 'dotenv/config';
import path from 'node:path';
import { Migrator, createBackup, createPool, redactDbUrl, restoreBackup, verifyBackup } from '../src/core/db/index.js';

const BACKUP_DIR = path.resolve(process.cwd(), 'data', 'backups');

async function backupFirst(url: string, why: string): Promise<boolean> {
  try {
    const b = await createBackup({ connectionString: url, dir: BACKUP_DIR });
    console.log(`Respaldo verificado antes de ${why}: ${b.file}\n  SHA-256 ${b.sha256}  (${b.bytes} bytes, ${b.tocEntries} objetos)`);
    return true;
  } catch (err) {
    console.error(`No se pudo crear un respaldo verificable antes de ${why}: ${redactDbUrl((err as Error).message)}`);
    console.error('Operacion cancelada. Instala pg_dump/pg_restore (o define PG_BIN_DIR) o repite con --no-backup bajo tu responsabilidad.');
    return false;
  }
}

async function main(): Promise<number> {
  const [cmd = 'status', ...rest] = process.argv.slice(2);
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) {
    console.error('DATABASE_URL no esta definida. Define DATABASE_URL en viral-factory-gateway/.env (postgres://usuario:clave@127.0.0.1:5432/viral_factory).');
    return 2;
  }
  const pool = createPool({ connectionString: url, max: 2 });
  try {
    const m = new Migrator(pool);
    if (cmd === 'status') {
      for (const s of await m.status()) {
        const mark = s.applied ? (s.checksumOk === false ? 'ALTERADA' : 'aplicada ') : 'pendiente';
        console.log(`${String(s.version).padStart(4, '0')}  ${mark}  ${s.name}${s.appliedAt ? `  (${s.appliedAt})` : ''}`);
      }
      return 0;
    }
    if (cmd === 'backup') {
      return (await backupFirst(url, 'la copia manual')) ? 0 : 1;
    }
    if (cmd === 'verify-backup') {
      const f = rest.find((a) => !a.startsWith('--'));
      if (!f) {
        console.error('Indica el archivo: npm run db:verify-backup -- <archivo.dump>');
        return 2;
      }
      const v = await verifyBackup(path.resolve(f));
      console.log(`Respaldo correcto. SHA-256 ${v.sha256}  (${v.bytes} bytes, ${v.tocEntries} objetos)`);
      return 0;
    }
    if (cmd === 'restore') {
      const f = rest.find((a) => !a.startsWith('--'));
      if (!f) {
        console.error('Indica el archivo: npm run db:restore -- <archivo.dump> --yes');
        return 2;
      }
      if (!rest.includes('--yes')) {
        console.error('restore REEMPLAZA los datos actuales por los del respaldo. Repite con --yes para confirmar.');
        return 3;
      }
      await restoreBackup({ connectionString: url, file: path.resolve(f) });
      console.log('Respaldo restaurado.');
      return 0;
    }
    if (cmd === 'migrate') {
      const target = rest.find((a) => /^\d+$/.test(a));
      const st = await m.status();
      const hasPending = st.some((x) => !x.applied);
      const hasApplied = st.some((x) => x.applied);
      if (hasPending && hasApplied && !rest.includes('--no-backup')) {
        if (!(await backupFirst(url, 'migrar'))) return 1;
      }
      const done = await m.up(target ? Number(target) : undefined);
      console.log(done.length ? `Migraciones aplicadas: ${done.join(', ')}` : 'No hay migraciones pendientes.');
      return 0;
    }
    if (cmd === 'rollback') {
      if (!rest.includes('--yes')) {
        console.error('rollback BORRA las tablas de la ultima migracion. Repite con --yes para confirmar.');
        return 3;
      }
      const steps = Number(rest.find((a) => /^\d+$/.test(a)) || 1);
      await m.planDown(steps); // solo lectura: si el checksum no coincide se rechaza ANTES de respaldar o tocar nada
      if (!rest.includes('--no-backup') && !(await backupFirst(url, 'revertir'))) return 1;
      const done = await m.down(steps);
      console.log(done.length ? `Migraciones revertidas: ${done.join(', ')}` : 'Nada que revertir.');
      return 0;
    }
    console.error(`Comando desconocido: ${cmd}. Usa status | migrate | rollback | backup | verify-backup | restore.`);
    return 2;
  } catch (err) {
    console.error('Error:', redactDbUrl((err as Error).message));
    return 1;
  } finally {
    await pool.end();
  }
}

main().then((code) => process.exit(code));
