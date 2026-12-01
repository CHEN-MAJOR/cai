#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ -s .deploy/previous ]] || { echo "No rollback target recorded."; exit 1; }
[[ -f "deploy/certs/fullchain.pem" && -f "deploy/certs/privkey.pem" ]] || {
  echo "Missing TLS certificates in deploy/certs."
  exit 1
}

current_tag="$(cat .deploy/current 2>/dev/null || true)"
previous_tag="$(cat .deploy/previous)"
export CAI_IMAGE_TAG="$previous_tag"

compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
echo "Rolling back to: $previous_tag"
docker "${compose[@]}" up -d --remove-orphans

healthy=0
for _ in $(seq 1 40); do
  if docker "${compose[@]}" exec -T api node -e "fetch('http://127.0.0.1:4000/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 3
done

if [[ "$healthy" -ne 1 ]]; then
  echo "Health check still failing after rollback. Manual intervention required." >&2
  exit 1
fi

printf '%s' "$previous_tag" > .deploy/current
if [[ -n "$current_tag" ]]; then
  printf '%s' "$current_tag" > .deploy/previous
fi
echo "Rollback complete: $previous_tag"
