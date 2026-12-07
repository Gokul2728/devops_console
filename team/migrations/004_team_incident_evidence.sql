ALTER TABLE opsdeck_monitor_leases ADD COLUMN alert_rule jsonb;
ALTER TABLE opsdeck_incidents
  ADD COLUMN assignee_id uuid REFERENCES opsdeck_users(id) ON DELETE SET NULL,
  ADD COLUMN resolved_at timestamptz;

CREATE TABLE opsdeck_monitor_evidence (
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id) ON DELETE CASCADE,
  target_id text NOT NULL,
  binding text NOT NULL,
  observed_at timestamptz NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (workspace_id,target_id,binding,observed_at)
);

CREATE TABLE opsdeck_incident_events (
  id uuid PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES opsdeck_incidents(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES opsdeck_users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('assigned','noted','resolved')),
  note text CHECK (length(note) <= 500),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX opsdeck_incident_event_history ON opsdeck_incident_events(incident_id,occurred_at DESC);

CREATE TABLE opsdeck_alert_deliveries (
  incident_id uuid NOT NULL REFERENCES opsdeck_incidents(id) ON DELETE CASCADE,
  transition text NOT NULL CHECK (transition IN ('opened','recovered')),
  destination text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','unknown')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  holder uuid,
  lease_until timestamptz,
  provider_id text,
  PRIMARY KEY(incident_id,transition,destination)
);
CREATE INDEX opsdeck_alert_delivery_queue ON opsdeck_alert_deliveries (status,due_at);
