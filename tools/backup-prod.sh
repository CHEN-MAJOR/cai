#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE"; exit 1; }

stamp="$(date +%Y%m%d-%H%M%S)"
target="$ROOT/backups/prod-$stamp"
mkdir -p "$target"

compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")

echo "Backing up MySQL..."
docker "${compose[@]}" exec -T mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers "$MYSQL_DATABASE" > /tmp/cai-backup.sql'
docker "${compose[@]}" cp mysql:/tmp/cai-backup.sql "$target/cai.sql"
docker "${compose[@]}" exec -T mysql rm -f /tmp/cai-backup.sql

echo "Backing up uploads volume..."
volume_name="$(docker volume ls --filter 'label=com.docker.compose.volume=cai_uploads' --format '{{.Name}}' | head -n 1)"
volume_name="${volume_name:-cai_cai_uploads}"
docker run --rm -v "${volume_name}:/data" -v "${target}:/backup" alpine:3.20 tar czf /backup/uploads.tar.gz -C /data .

echo "Backup complete: $target"
