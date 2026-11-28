#!/bin/sh
# The PostgreSQL image runs this once when initializing the staging volume.
(
  set -eu
  OPSDECK_MIGRATOR_PASSWORD="$(cat /run/secrets/postgres_migrator_password)"
  OPSDECK_RUNTIME_PASSWORD="$(cat /run/secrets/postgres_runtime_password)"
  test -n "$OPSDECK_MIGRATOR_PASSWORD"
  test -n "$OPSDECK_RUNTIME_PASSWORD"
  export OPSDECK_MIGRATOR_PASSWORD OPSDECK_RUNTIME_PASSWORD
  psql --no-psqlrc --no-password --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 <<'SQL'
\getenv migrator_password OPSDECK_MIGRATOR_PASSWORD
\getenv runtime_password OPSDECK_RUNTIME_PASSWORD
BEGIN;
CREATE ROLE opsdeck_migrator LOGIN PASSWORD :'migrator_password';
CREATE ROLE opsdeck_runtime LOGIN PASSWORD :'runtime_password';
REVOKE CONNECT, TEMPORARY ON DATABASE opsdeck FROM PUBLIC;
GRANT CONNECT ON DATABASE opsdeck TO opsdeck_migrator, opsdeck_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO opsdeck_migrator;
GRANT USAGE ON SCHEMA public TO opsdeck_runtime;
COMMIT;
SQL
)
