CREATE TABLE opsdeck_monitor_leases (
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id) ON DELETE CASCADE,
  target_id text NOT NULL,
  target_digest text NOT NULL,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  holder uuid,
  lease_until timestamptz,
  PRIMARY KEY (workspace_id, target_id, target_digest)
);

CREATE TABLE opsdeck_monitor_samples (
  workspace_id uuid NOT NULL,
  target_id text NOT NULL,
  target_digest text NOT NULL,
  observed_at timestamptz NOT NULL,
  result text NOT NULL CHECK (result IN ('ok','http','dns','destination','timeout','tls','connection')),
  http_status integer CHECK (http_status BETWEEN 100 AND 599),
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  FOREIGN KEY (workspace_id, target_id, target_digest)
    REFERENCES opsdeck_monitor_leases (workspace_id, target_id, target_digest) ON DELETE CASCADE,
  PRIMARY KEY (workspace_id, target_id, target_digest, observed_at)
);

CREATE TABLE opsdeck_incidents (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  target_id text NOT NULL,
  target_digest text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('warning','critical')),
  first_failed_at timestamptz NOT NULL,
  opened_at timestamptz NOT NULL,
  last_failed_at timestamptz NOT NULL,
  last_result text NOT NULL,
  last_http_status integer,
  last_latency_ms integer NOT NULL,
  acknowledged_at timestamptz,
  recovered_at timestamptz,
  FOREIGN KEY (workspace_id, target_id, target_digest)
    REFERENCES opsdeck_monitor_leases (workspace_id, target_id, target_digest) ON DELETE CASCADE
);

CREATE UNIQUE INDEX opsdeck_active_monitor_incident ON opsdeck_incidents (workspace_id, target_id, target_digest)
  WHERE recovered_at IS NULL;
CREATE INDEX opsdeck_incidents_by_workspace ON opsdeck_incidents (workspace_id, opened_at DESC);
