#!/usr/bin/env bash
# Install this reviewed file as root: /usr/local/sbin/opsdeck-deploy-dashboard.
set -Eeuo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }

[[ $EUID == 0 ]] || die 'Run as root (SSM Agent).'
[[ $# == 1 && $1 =~ ^sha256:[0-9a-f]{64}$ ]] || die 'Expected exactly one sha256 image digest.'
digest=$1
config=/etc/opsdeck-deploy.conf
[[ -f "$config" && ! -L "$config" && $(stat -c '%u:%a' "$config") == 0:600 ]] ||
  die 'Expected root-owned /etc/opsdeck-deploy.conf (mode 600).'
# shellcheck source=/dev/null
source "$config"
: "${AWS_REGION:?}" "${ECR_REGISTRY:?}" "${PROJECT_DIR:?}" "${DASHBOARD_HOST:?}"
[[ "$AWS_REGION" =~ ^[a-z]{2}-[a-z]+-[0-9]+$ ]] || die 'Invalid AWS region.'
[[ "$ECR_REGISTRY" =~ ^[0-9]{12}\.dkr\.ecr\.$AWS_REGION\.amazonaws\.com$ ]] ||
  die 'Invalid ECR registry.'
[[ "$DASHBOARD_HOST" =~ ^[a-zA-Z0-9.-]+$ ]] || die 'Invalid dashboard hostname.'
[[ "$PROJECT_DIR" == /* ]] || die 'PROJECT_DIR must be absolute.'
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=''
exec 9>/run/lock/opsdeck-dashboard-deploy.lock
flock -n 9 || die 'Another dashboard deployment is active.'
cd "$PROJECT_DIR"
for f in compose.proxy.yaml compose.apps.yaml compose.dashboard.yaml; do
  [[ -f "$f" && ! -L "$f" ]] || die "Missing regular compose file: $f"
done
compose=(docker compose -f compose.proxy.yaml -f compose.apps.yaml -f compose.dashboard.yaml)
service=ops-dashboard
image="$ECR_REGISTRY/$service@$digest"
backup_dir="$PROJECT_DIR/backups"
install -d -m 700 "$backup_dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$"
backup="$backup_dir/compose.dashboard.pre-$stamp.yaml"
override="$backup_dir/dashboard-candidate-$stamp.yaml"
auth_dir="$(mktemp -d)"
candidate="opsdeck-dashboard-preflight-$$"
changed=0
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  # Remove only this run's disposable candidate (never a production container).
  docker rm -f "$candidate" >/dev/null 2>&1
  rm -rf -- "$auth_dir"
  rm -f -- "$override"
  if (( changed )); then
    echo 'Deployment failed; restoring previous dashboard configuration.' >&2
    if cp -p -- "$backup" "compose.dashboard.yaml.rollback-$$" &&
       mv -f -- "compose.dashboard.yaml.rollback-$$" compose.dashboard.yaml &&
       "${compose[@]}" up -d --no-deps --no-build --pull never --force-recreate "$service" &&
       wait_health; then
      echo 'Previous dashboard restored and healthy.' >&2
    else
      echo 'ROLLBACK FAILED: inspect EC2 and saved compose backup immediately.' >&2
    fi
    (( rc != 0 )) || rc=1
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

healthy() {
  local id state body
  id="$("${compose[@]}" ps -q "$service")" || return 1
  [[ -n "$id" ]] || return 1
  state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id")" || return 1
  [[ "$state" == healthy ]] || return 1
  body="$(curl -fsS --max-time 5 --resolve "$DASHBOARD_HOST:443:127.0.0.1" "https://$DASHBOARD_HOST/healthz")" || return 1
  python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("status") == "ready" else 1)' <<< "$body"
}
wait_health() {
  local i
  for ((i=0; i<30; i++)); do
    if healthy; then return 0; fi
    sleep 4
  done
  return 1
}

healthy || die 'Current dashboard must be healthy before replacing it.'
old_id="$("${compose[@]}" ps -q "$service")"
old_image="$(docker inspect --format '{{.Config.Image}}' "$old_id")"
[[ "$old_image" == "$ECR_REGISTRY/$service:"* || "$old_image" == "$ECR_REGISTRY/$service@"* ]] ||
  die 'Running dashboard is not from the expected ECR repository.'
docker image inspect "$old_image" >/dev/null || die 'Previous image unavailable locally.'
# Require exactly one unquoted image line matching the current running image.
# This protects unrelated Compose settings and refuses drift instead of guessing.
python3 - "$old_image" <<'PY'
import pathlib, re, sys
text = pathlib.Path("compose.dashboard.yaml").read_text()
matches = re.findall(r"(?m)^[ \t]+image:[ \t]*(\S+)[ \t]*$", text)
if matches != [sys.argv[1]]:
    raise SystemExit("Dashboard compose image does not match the running service; stop and review.")
PY
[[ "$old_image" != "$image" ]] || { echo 'Requested digest is already configured and healthy.'; exit 0; }
docker_root="$(docker info --format '{{.DockerRootDir}}')"
avail="$(df -Pk "$docker_root" | awk 'NR==2 {print $4}')"
[[ "$avail" =~ ^[0-9]+$ ]] && (( avail >= 5242880 )) || die 'Need at least 5 GiB free on Docker storage before deployment.'
cp -p -- compose.dashboard.yaml "$backup"
echo 'Pulling requested digest without building on EC2.'
aws ecr get-login-password --region "$AWS_REGION" |
  docker --config "$auth_dir" login --username AWS --password-stdin "$ECR_REGISTRY" >/dev/null
timeout 180 docker --config "$auth_dir" pull "$image"
docker --config "$auth_dir" logout "$ECR_REGISTRY" >/dev/null
# Test the candidate using current secrets, DB and OIDC without publishing ports,
# replacing the current service, or running migrations.
printf 'services:\n  ops-dashboard:\n    image: %s\n' "$image" > "$override"
echo 'Preflight: checking candidate runtime, schema, keyring and OIDC.'
timeout --kill-after=5 100 "${compose[@]}" -f "$override" run --rm --no-deps -T \
  --pull never --name "$candidate" "$service" node --input-type=module -e '
import pg from "pg";
import { appOrigin, ConfigurationError, openDatabase, openVault, setting } from "./team/runtime.mjs";
import * as store from "./team/store.mjs";
import { connectIdentity } from "./team/oidc.mjs";
import { loadTargetRegistry } from "./team/target-registry.mjs";
let pool;
let stage = "origin";
const timer = setTimeout(() => { console.error(`Candidate preflight timed out at the ${stage} check.`); process.exit(1); }, 60000);
try {
  const { origin } = appOrigin();
  stage = "database configuration";
  pool = await openDatabase();
  stage = "encryption keyring";
  await openVault();
  stage = "target registry";
  await loadTargetRegistry(await setting("OPSDECK_TARGET_REGISTRY", false), new pg.Client(pool.options).connectionParameters);
  stage = "database connection";
  await pool.query("SELECT 1");
  stage = "database schema and runtime grants";
  // Images before v0.5 lack databaseReadiness; they report readiness without details.
  if (store.databaseReadiness) {
    const status = await store.databaseReadiness(pool);
    if (!status.ready) {
      console.error("Database readiness: " + JSON.stringify(status));
      throw new Error();
    }
  } else if (!await store.createStore(pool).ready()) throw new Error();
  stage = "OIDC discovery";
  const authMethod = process.env.OPSDECK_OIDC_CLIENT_AUTH || "client_secret_basic";
  if (!["client_secret_basic", "client_secret_post"].includes(authMethod)) throw new ConfigurationError("Unsupported OPSDECK_OIDC_CLIENT_AUTH.");
  await connectIdentity({
    issuer: await setting("OPSDECK_OIDC_ISSUER"),
    clientId: await setting("OPSDECK_OIDC_CLIENT_ID"),
    clientSecret: await setting("OPSDECK_OIDC_CLIENT_SECRET"),
    callback: origin + "/auth/callback", authMethod
  });
  console.log("Candidate preflight passed.");
} catch (error) {
  // Configuration errors carry fixed, value-free messages. Never print other error details.
  const detail = error instanceof ConfigurationError ? " " + error.message : "";
  console.error(`Candidate preflight failed at the ${stage} check.${detail} No database migration was attempted.`);
  process.exitCode = 1;
} finally {
  if (pool) await pool.end();
  clearTimeout(timer);
}
'
# Change only the dashboard image line, atomically, and keep a rollback copy.
changed=1
python3 - "$old_image" "$image" <<'PY'
import os, pathlib, re, sys, tempfile
path = pathlib.Path("compose.dashboard.yaml")
text = path.read_text()
old, new = sys.argv[1:]
pattern = re.compile(r"(?m)^([ \t]+image:[ \t]*)" + re.escape(old) + r"[ \t]*$")
text, count = pattern.subn(lambda m: m.group(1) + new, text)
if count != 1:
    raise SystemExit("Compose image changed during preflight.")
fd, name = tempfile.mkstemp(prefix=".dashboard-compose-", dir=".")
try:
    with os.fdopen(fd, "w") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(name, path.stat().st_mode & 0o777)
    os.replace(name, path)
finally:
    if os.path.exists(name):
        os.unlink(name)
PY
"${compose[@]}" up -d --no-deps --no-build --pull never --force-recreate "$service"
wait_health || die 'Replacement did not pass container and HTTPS readiness checks.'
new_id="$("${compose[@]}" ps -q "$service")"
[[ "$(docker inspect --format '{{.Config.Image}}' "$new_id")" == "$image" ]] || die 'Running image does not match requested digest.'
changed=0
echo "Dashboard deployed: $digest"
echo "Previous compose configuration retained in backups/."
