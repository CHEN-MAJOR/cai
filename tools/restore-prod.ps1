param(
  [Parameter(Mandatory = $true)][string]$BackupDir,
  [string]$EnvFile = ".env.prod",
  [string]$ComposeFile = "docker-compose.prod.yml"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path $EnvFile)) { throw "Missing $EnvFile." }
if (-not (Test-Path (Join-Path $BackupDir "cai.sql"))) { throw "cai.sql not found in $BackupDir." }

$answer = Read-Host "This will overwrite the production database. Type YES to continue"
if ($answer -ne "YES") { throw "Aborted." }

$composeArgs = @("compose", "--env-file", $EnvFile, "-f", $ComposeFile)

Write-Host "Stopping API and worker..."
docker @composeArgs stop api worker | Out-Null

Write-Host "Restoring MySQL..."
docker @composeArgs cp (Join-Path $BackupDir "cai.sql") mysql:/tmp/cai-restore.sql
if ($LASTEXITCODE -ne 0) { throw "Copying database backup failed." }
docker @composeArgs exec -T mysql sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE" < /tmp/cai-restore.sql'
if ($LASTEXITCODE -ne 0) { throw "Database restore failed." }
docker @composeArgs exec -T mysql rm -f /tmp/cai-restore.sql | Out-Null

$uploads = Join-Path $BackupDir "uploads.tar.gz"
if (Test-Path $uploads) {
  Write-Host "Restoring uploads..."
  $volumeName = (docker volume ls --filter "label=com.docker.compose.volume=cai_uploads" --format "{{.Name}}" | Select-Object -First 1)
  if (-not $volumeName) { $volumeName = "cai_cai_uploads" }
  docker run --rm -v "${volumeName}:/data" -v "$((Resolve-Path $BackupDir).Path):/backup" alpine:3.20 sh -c "rm -rf /data/* && cd /data && tar xzf /backup/uploads.tar.gz"
  if ($LASTEXITCODE -ne 0) { throw "Uploads restore failed." }
}

Write-Host "Starting API and worker..."
docker @composeArgs up -d api worker
if ($LASTEXITCODE -ne 0) { throw "Starting services failed." }

Write-Host "Restore complete. Check /health/ready before serving traffic."
