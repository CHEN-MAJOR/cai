param(
  [Parameter(Mandatory = $true)]
  [string]$BackupDir,
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$container = if ($env:CAI_MYSQL_CONTAINER) { $env:CAI_MYSQL_CONTAINER } else { "cai-mysql" }
$database = if ($env:CAI_DB) { $env:CAI_DB } else { "cai" }
$rootPassword = if ($env:CAI_DB_ROOT_PASSWORD) { $env:CAI_DB_ROOT_PASSWORD } else { "cai_root" }
$backupPath = (Resolve-Path $BackupDir).Path
$dumpFile = Join-Path $backupPath "cai.sql"

if (-not (Test-Path $dumpFile)) {
  throw "Backup file not found: $dumpFile"
}

if (-not $Force) {
  Write-Host "WARNING: this will overwrite the current $database database."
  $answer = Read-Host "Type YES to continue"
  if ($answer -ne "YES") {
    Write-Host "Cancelled."
    exit 1
  }
}

Write-Host "Restoring database $database ..."
docker cp $dumpFile "${container}:/tmp/cai-restore.sql"
docker exec $container sh -c "mysql -uroot -p$rootPassword --default-character-set=utf8mb4 $database < /tmp/cai-restore.sql"

if ($LASTEXITCODE -ne 0) {
  throw "Database restore failed."
}

$uploadsBackup = Join-Path $backupPath "uploads"
$uploadsTarget = Join-Path $root "apps\api\uploads"
if (Test-Path $uploadsBackup) {
  New-Item -ItemType Directory -Path $uploadsTarget -Force | Out-Null
  Copy-Item -Path (Join-Path $uploadsBackup "*") -Destination $uploadsTarget -Recurse -Force
  Write-Host "Uploads restored to: $uploadsTarget"
}

Write-Host "Restore complete."
