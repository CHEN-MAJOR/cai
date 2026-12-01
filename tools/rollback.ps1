param(
  [string]$EnvFile = ".env.prod",
  [string]$ComposeFile = "docker-compose.prod.yml"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$currentFile = Join-Path $root ".deploy\current"
$previousFile = Join-Path $root ".deploy\previous"

if (-not (Test-Path $previousFile)) {
  throw "No rollback target recorded."
}

if (-not (Test-Path "deploy\certs\fullchain.pem") -or -not (Test-Path "deploy\certs\privkey.pem")) {
  throw "Missing TLS certificates in deploy/certs."
}

$currentTag = if (Test-Path $currentFile) { (Get-Content $currentFile -Raw).Trim() } else { "" }
$previousTag = (Get-Content $previousFile -Raw).Trim()
if (-not $previousTag) {
  throw "Rollback target is empty."
}

$env:CAI_IMAGE_TAG = $previousTag
$composeArgs = @("compose", "--env-file", $EnvFile, "-f", $ComposeFile)

Write-Host "Rolling back to: $previousTag"
docker @composeArgs up -d --remove-orphans
if ($LASTEXITCODE -ne 0) { throw "Rollback startup failed." }

$healthy = $false
for ($attempt = 1; $attempt -le 40; $attempt += 1) {
  docker @composeArgs exec -T api node -e "fetch('http://127.0.0.1:4000/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
  if ($LASTEXITCODE -eq 0) {
    $healthy = $true
    break
  }
  Start-Sleep -Seconds 3
}

if (-not $healthy) {
  throw "Health check still failing after rollback. Manual intervention required."
}

Set-Content -Path $currentFile -Value $previousTag
if ($currentTag) { Set-Content -Path $previousFile -Value $currentTag }
Write-Host "Rollback complete: $previousTag"
