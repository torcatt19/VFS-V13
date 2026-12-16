import type { Migration } from '../migrator.js';

export const migration0001: Migration = {
  version: 1,
  name: 'foundation',
  up: `
CREATE TABLE workspaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_meta (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE event_log (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspaces(id),
  ts              timestamptz NOT NULL DEFAULT now(),
  type            text NOT NULL,
  subject_type    text,
  subject_id      text,
  actor           text NOT NULL DEFAULT 'system',
  correlation_id  text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX event_log_ws_id_idx      ON event_log (workspace_id, id);
CREATE INDEX event_log_subject_idx    ON event_log (workspace_id, subject_type, subject_id, id);

CREATE FUNCTION event_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'event_log es de solo anadir: % no permitido', TG_OP USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER event_log_no_update_delete
  BEFORE UPDATE OR DELETE ON event_log
  FOR EACH ROW EXECUTE FUNCTION event_log_immutable();

CREATE TABLE work_queue (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id),
  queue            text NOT NULL DEFAULT 'default',
  type             text NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued','running','succeeded','dead','cancelled')),
  priority         integer NOT NULL DEFAULT 0,
  attempts         integer NOT NULL DEFAULT 0,
  max_attempts     integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  run_at           timestamptz NOT NULL DEFAULT now(),
  locked_by        text,
  locked_until     timestamptz,
  idempotency_key  text,
  result           jsonb,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz
);
CREATE UNIQUE INDEX work_queue_idem_uidx ON work_queue (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX work_queue_claim_idx ON work_queue (queue, priority DESC, run_at, created_at)
  WHERE status = 'queued';
CREATE INDEX work_queue_lease_idx ON work_queue (locked_until) WHERE status = 'running';
`,
  down: `
DROP TABLE work_queue;
DROP TRIGGER event_log_no_update_delete ON event_log;
DROP TABLE event_log;
DROP FUNCTION event_log_immutable();
DROP TABLE app_meta;
DROP TABLE workspaces;
`,
};
