import type { Migration } from '../migrator.js';

export const migration0002: Migration = {
  version: 2,
  name: 'studio_state',
  up: `
CREATE TABLE studio_projects (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id),
  id            text NOT NULL,
  title         text NOT NULL,
  data          jsonb NOT NULL,
  created_at    timestamptz NOT NULL,
  updated_at    timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX studio_projects_updated_idx ON studio_projects (workspace_id, updated_at DESC);

CREATE TABLE gateway_jobs (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id),
  id            text NOT NULL,
  engine        text NOT NULL,
  kind          text NOT NULL,
  provider      text NOT NULL,
  status        text NOT NULL,
  progress      double precision NOT NULL DEFAULT 0,
  data          jsonb NOT NULL,
  created_at    timestamptz NOT NULL,
  updated_at    timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX gateway_jobs_updated_idx ON gateway_jobs (workspace_id, updated_at DESC);
CREATE INDEX gateway_jobs_status_idx  ON gateway_jobs (status) WHERE status IN ('queued','processing');

CREATE TABLE idempotency_keys (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id),
  key           text NOT NULL,
  job_id        text NOT NULL,
  created_at    timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, key)
);

CREATE TABLE credit_ledger (
  workspace_id        uuid NOT NULL REFERENCES workspaces(id),
  id                  text NOT NULL,
  engine              text NOT NULL,
  delta               double precision NOT NULL,
  reason              text NOT NULL,
  job_id              text,
  project_id          text,
  estimated_cost_usd  double precision,
  ts                  timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX credit_ledger_ts_idx ON credit_ledger (workspace_id, ts DESC);

CREATE TABLE media_assets (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id),
  id            text NOT NULL,
  kind          text NOT NULL,
  data          jsonb NOT NULL,
  created_at    timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX media_assets_created_idx ON media_assets (workspace_id, created_at DESC);

CREATE TABLE license_state (
  workspace_id  uuid PRIMARY KEY REFERENCES workspaces(id),
  data          jsonb NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
`,
  down: `
DROP TABLE license_state;
DROP TABLE media_assets;
DROP TABLE credit_ledger;
DROP TABLE idempotency_keys;
DROP TABLE gateway_jobs;
DROP TABLE studio_projects;
`,
};
