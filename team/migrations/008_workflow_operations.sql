CREATE TABLE opsdeck_workflow_operations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id),
  connection_id uuid NOT NULL,
  target_id text NOT NULL,
  target_digest text NOT NULL CHECK (target_digest ~ '^[0-9a-f]{64}$'),
  policy_digest text NOT NULL CHECK (policy_digest ~ '^[0-9a-f]{64}$'),
  label text NOT NULL,
  repository text NOT NULL,
  workflow_id bigint NOT NULL CHECK (workflow_id > 0),
  action text NOT NULL CHECK (action IN ('dispatch','cancel','rerun')),
  ref text CHECK (length(ref) BETWEEN 1 AND 255),
  inputs jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(inputs) = 'object'),
  run_id bigint CHECK (run_id > 0),
  requester uuid NOT NULL REFERENCES opsdeck_users(id),
  reviewer uuid REFERENCES opsdeck_users(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','approved','rejected','dispatching','submitted','uncertain','failed','cancelled')),
  provider_reference text CHECK (length(provider_reference) <= 100),
  outcome text CHECK (length(outcome) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  completed_at timestamptz,
  CHECK (reviewer IS DISTINCT FROM requester),
  CHECK (status = 'cancelled' OR ((status = 'pending') = (reviewer IS NULL))),
  CHECK ((action = 'dispatch') = (ref IS NOT NULL)),
  CHECK (action = 'dispatch' OR run_id IS NOT NULL)
);
CREATE INDEX opsdeck_workflow_operations_recent ON opsdeck_workflow_operations (workspace_id, created_at DESC);
