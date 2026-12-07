#!/usr/bin/env bash
# Run on the enrolled host and deliver stdout to the dedicated evidence streams.
set -euo pipefail
[[ $EUID == 0 ]] || { echo 'Run with the host monitoring identity.' >&2; exit 1; }
config=/etc/opsdeck-deploy.conf
[[ -f "$config" && ! -L "$config" && $(stat -c '%u:%a' "$config") == 0:600 ]]
# shellcheck source=/dev/null
source "$config"
: "${PROJECT_DIR:?}" "${DASHBOARD_HOST:?}" "${ECR_REGISTRY:?}"
[[ "$DASHBOARD_HOST" =~ ^[a-zA-Z0-9.-]+$ ]]
cd "$PROJECT_DIR"
compose=(docker compose -f compose.proxy.yaml -f compose.apps.yaml -f compose.dashboard.yaml)
id="$("${compose[@]}" ps -aq ops-dashboard)"
[[ "$id" =~ ^[0-9a-f]{12,64}$ ]]
health="$(docker inspect --format '{{if .State.Running}}{{if .State.Health}}{{.State.Health.Status}}{{else}}unknown{{end}}{{else}}stopped{{end}}' "$id")"
restarts="$(docker inspect --format '{{.RestartCount}}' "$id")"
case "$health" in
  healthy|unhealthy|starting|stopped) ;;
  *) health=unknown ;;
esac
[[ "$restarts" =~ ^(0|[1-9][0-9]*)$ ]]
printf '{"event":"opsdeck.workload","health":"%s","restarts":%s}\n' "$health" "$restarts"
[[ "$health" == healthy ]] || exit 0
image="$(docker inspect --format '{{.Config.Image}}' "$id")"
[[ "$image" == "$ECR_REGISTRY/ops-dashboard@"* ]]
digest="${image##*@}"
sha="$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$id")"
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
body="$(curl -fsS --max-time 5 --resolve "$DASHBOARD_HOST:443:127.0.0.1" "https://$DASHBOARD_HOST/healthz")"
python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("status") == "ready" else 1)' <<< "$body"
printf '{"event":"opsdeck.release.verified","sha":"%s","digest":"%s","health":"healthy"}\n' "$sha" "$digest"
