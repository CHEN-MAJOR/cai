param(
  [string]$EnvFile = ".env.prod",
  [string]$ComposeFile = "docker-compose.prod.yml"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path $EnvFile)) {
  throw "Missing $EnvFile."
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$target = Join-Path $root "backups\prod-$stamp"
New-Item -ItemType Directory -Force -Path $target | Out-Null

$composeArgs = @("compose", "--env-file", $EnvFile, "-f", $ComposeFile)

Write-Host "Backing up MySQL..."
$sqlPath = Join-Path $target "cai.sql"
docker @composeArgs exec -T mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers "$MYSQL_DATABASE" > /tmp/cai-backup.sql'
if ($LASTEXITCODE -ne 0) { throw "MySQL backup failed." }
docker @composeArgs cp mysql:/tmp/cai-backup.sql $sqlPath
if ($LASTEXITCODE -ne 0) { throw "Copying MySQL backup failed." }
docker @composeArgs exec -T mysql rm -f /tmp/cai-backup.sql | Out-Null

Write-Host "Backing up uploads volume..."
$volumeName = (docker volume ls --filter "label=com.docker.compose.volume=cai_uploads" --format "{{.Name}}" | Select-Object -First 1)
if (-not $volumeName) { $volumeName = "cai_cai_uploads" }
docker run --rm -v "${volumeName}:/data" -v "${target}:/backup" alpine:3.20 tar czf /backup/uploads.tar.gz -C /data .
if ($LASTEXITCODE -ne 0) { throw "Uploads backup failed." }

Write-Host "Backup complete: $target"
