import type { Migration } from '../migrator.js';

/**
 * Endurece la inmutabilidad del registro de eventos: tambien se bloquea TRUNCATE.
 * LIMITE CONOCIDO: el propietario de la tabla / superusuario puede eliminar el trigger. La defensa completa
 * es operativa: la aplicacion debe conectarse con un rol SIN propiedad de la tabla (ver docs/TECHNICAL_DEBT P-6).
 */
export const migration0003: Migration = {
  version: 3,
  name: 'event_log_hardening',
  up: `
CREATE FUNCTION event_log_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'event_log es de solo anadir: TRUNCATE no permitido' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER event_log_no_truncate
  BEFORE TRUNCATE ON event_log
  FOR EACH STATEMENT EXECUTE FUNCTION event_log_no_truncate();
`,
  down: `
DROP TRIGGER event_log_no_truncate ON event_log;
DROP FUNCTION event_log_no_truncate();
`,
};
