param(
  [string]$OutputRoot = (Join-Path (Split-Path -Parent $PSScriptRoot) "backups")
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$container = if ($env:CAI_MYSQL_CONTAINER) { $env:CAI_MYSQL_CONTAINER } else { "cai-mysql" }
$database = if ($env:CAI_DB) { $env:CAI_DB } else { "cai" }
$rootPassword = if ($env:CAI_DB_ROOT_PASSWORD) { $env:CAI_DB_ROOT_PASSWORD } else { "cai_root" }
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$target = Join-Path $OutputRoot "cai-$timestamp"
$dumpFile = Join-Path $target "cai.sql"

New-Item -ItemType Directory -Path $target -Force | Out-Null

Write-Host "Backing up database $database ..."
$command = "docker exec $container mysqldump -uroot -p$rootPassword --single-transaction --routines --triggers --default-character-set=utf8mb4 $database > `"$dumpFile`""
cmd.exe /c $command

if ($LASTEXITCODE -ne 0 -or -not (Test-Path $dumpFile) -or (Get-Item $dumpFile).Length -eq 0) {
  throw "Database backup failed."
}

$uploads = Join-Path $root "apps\api\uploads"
if (Test-Path $uploads) {
  Copy-Item -LiteralPath $uploads -Destination $target -Recurse -Force
}

Write-Host "Backup complete: $target"
Write-Host "Database file: $dumpFile"
if (Test-Path (Join-Path $target "uploads")) {
  Write-Host "Uploads directory: $(Join-Path $target 'uploads')"
}
