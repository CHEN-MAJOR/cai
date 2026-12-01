#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE"; exit 1; }
command -v docker >/dev/null || { echo "docker not found"; exit 1; }
[[ -f "deploy/certs/fullchain.pem" && -f "deploy/certs/privkey.pem" ]] || {
  echo "Missing TLS certificates in deploy/certs. Run tools/generate-dev-cert.sh for local testing or install production certificates."
  exit 1
}

mkdir -p .deploy
current_tag="$(cat .deploy/current 2>/dev/null || true)"
git_sha="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
tag="${git_sha}-$(date +%Y%m%d%H%M%S)"

if [[ -n "$current_tag" ]]; then
  printf '%s' "$current_tag" > .deploy/previous
fi

export CAI_IMAGE_TAG="$tag"
echo "Deploying version: $tag"

compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")

docker "${compose[@]}" --profile tools build
docker "${compose[@]}" --profile tools run --rm migrate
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
  echo "API health check failed." >&2
  if [[ -s .deploy/previous ]]; then
    echo "Rolling back..."
    ENV_FILE="$ENV_FILE" COMPOSE_FILE="$COMPOSE_FILE" bash "$ROOT/tools/rollback.sh" || true
  fi
  exit 1
fi

docker "${compose[@]}" exec -T web wget -q -O /dev/null http://127.0.0.1/healthz
printf '%s' "$tag" > .deploy/current
echo "Deployment complete: $tag"
echo "Monitoring: http://127.0.0.1:9090"
