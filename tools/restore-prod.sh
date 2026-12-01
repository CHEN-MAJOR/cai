#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-}"
ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ -n "$BACKUP_DIR" ]] || { echo "Usage: $0 backups/prod-YYYYMMDD-HHmmss"; exit 1; }
[[ -f "$BACKUP_DIR/cai.sql" ]] || { echo "cai.sql not found in $BACKUP_DIR"; exit 1; }

read -r -p "This will overwrite the production database. Type YES to continue: " answer
[[ "$answer" == "YES" ]] || { echo "Aborted."; exit 1; }

compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")

echo "Stopping API and worker..."
docker "${compose[@]}" stop api worker

echo "Restoring MySQL..."
docker "${compose[@]}" cp "$BACKUP_DIR/cai.sql" mysql:/tmp/cai-restore.sql
docker "${compose[@]}" exec -T mysql sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE" < /tmp/cai-restore.sql'
docker "${compose[@]}" exec -T mysql rm -f /tmp/cai-restore.sql

if [[ -f "$BACKUP_DIR/uploads.tar.gz" ]]; then
  echo "Restoring uploads..."
  volume_name="$(docker volume ls --filter 'label=com.docker.compose.volume=cai_uploads' --format '{{.Name}}' | head -n 1)"
  volume_name="${volume_name:-cai_cai_uploads}"
  docker run --rm -v "${volume_name}:/data" -v "$(cd "$BACKUP_DIR" && pwd):/backup" alpine:3.20 sh -c "rm -rf /data/* && cd /data && tar xzf /backup/uploads.tar.gz"
fi

echo "Starting API and worker..."
docker "${compose[@]}" up -d api worker
echo "Restore complete. Check /health/ready before serving traffic."
