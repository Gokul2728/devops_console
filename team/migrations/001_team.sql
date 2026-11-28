CREATE TABLE opsdeck_users (
  id uuid PRIMARY KEY,
  issuer text NOT NULL,
  subject text NOT NULL,
  email text,
  UNIQUE (issuer, subject)
);

CREATE TABLE opsdeck_workspaces (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL
);

CREATE TABLE opsdeck_memberships (
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES opsdeck_users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'operator', 'viewer', 'auditor', 'approver')),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE opsdeck_invitations (
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer', 'auditor', 'approver')),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, email)
);
CREATE INDEX opsdeck_invite_email ON opsdeck_invitations(email, expires_at);

CREATE TABLE opsdeck_login_requests (
  browser_hash text PRIMARY KEY,
  state text NOT NULL,
  verifier text NOT NULL,
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE opsdeck_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES opsdeck_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE opsdeck_connections (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider = 'digitalocean'),
  label text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('development', 'staging', 'production')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  key_version text NOT NULL,
  ciphertext text NOT NULL,
  credential_expires_at timestamptz,
  last_checked_at timestamptz NOT NULL,
  resource_count integer NOT NULL CHECK (resource_count >= 0),
  resources jsonb NOT NULL CHECK (jsonb_typeof(resources) = 'array'),
  access_error text,
  UNIQUE (workspace_id, provider, label),
  UNIQUE (workspace_id, id)
);

CREATE TABLE opsdeck_connection_grants (
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, connection_id, user_id),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES opsdeck_connections(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES opsdeck_memberships(workspace_id, user_id) ON DELETE CASCADE
);

CREATE TABLE opsdeck_audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES opsdeck_workspaces(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES opsdeck_users(id),
  action text NOT NULL,
  object_id text,
  outcome text NOT NULL CHECK (outcome IN ('success', 'failure')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX opsdeck_audit_by_workspace ON opsdeck_audit_events(workspace_id, id DESC);
