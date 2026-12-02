ALTER TABLE opsdeck_connections
  ADD COLUMN target_id text,
  ADD COLUMN target_digest text,
  DROP CONSTRAINT opsdeck_connections_provider_check,
  ADD CONSTRAINT opsdeck_connections_provider_scope CHECK (
    (provider = 'digitalocean' AND target_id IS NULL AND target_digest IS NULL) OR
    (provider IN ('postgresql','mongodb','github') AND target_id IS NOT NULL
      AND target_digest IS NOT NULL AND target_digest ~ '^[0-9a-f]{64}$')
  );
CREATE UNIQUE INDEX opsdeck_enrolled_source ON opsdeck_connections (workspace_id, target_id)
  WHERE target_id IS NOT NULL;
ALTER TABLE opsdeck_connection_grants ADD COLUMN query_access boolean NOT NULL DEFAULT false;
ALTER TABLE opsdeck_audit_events ADD COLUMN details jsonb NOT NULL DEFAULT '{}';

-- A crashed Team replica must not leave the target permanently busy.
CREATE TABLE opsdeck_read_slots (
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id) ON DELETE CASCADE,
  target_id text NOT NULL,
  slot smallint NOT NULL CHECK (slot IN (1,2)),
  holder uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, target_id, slot)
);
