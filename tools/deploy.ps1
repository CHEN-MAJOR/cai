param(
  [string]$EnvFile = ".env.prod",
  [string]$ComposeFile = "docker-compose.prod.yml",
  [switch]$SkipBuild,
  [switch]$SkipMigration
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path $EnvFile)) {
  throw "Missing $EnvFile. Copy .env.prod.example to .env.prod and fill it in."
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "docker command not found."
}

if (-not (Test-Path "deploy\certs\fullchain.pem") -or -not (Test-Path "deploy\certs\privkey.pem")) {
  throw "Missing TLS certificates in deploy/certs. Run npm run cert:dev for local testing or install your production certificates."
}

$deployDir = Join-Path $root ".deploy"
New-Item -ItemType Directory -Force -Path $deployDir | Out-Null

$currentFile = Join-Path $deployDir "current"
$previousFile = Join-Path $deployDir "previous"
$currentTag = if (Test-Path $currentFile) { (Get-Content $currentFile -Raw).Trim() } else { "" }

$gitSha = "nogit"
try {
  $gitSha = (git rev-parse --short HEAD 2>$null).Trim()
} catch {
  $gitSha = "nogit"
}
$tag = "$gitSha-$(Get-Date -Format 'yyyyMMddHHmmss')"

if ($currentTag) {
  Set-Content -Path $previousFile -Value $currentTag
}

$env:CAI_IMAGE_TAG = $tag
Write-Host "Deploying version: $tag"

$composeArgs = @("compose", "--env-file", $EnvFile, "-f", $ComposeFile)

if (-not $SkipBuild) {
  Write-Host "Building images..."
  docker @composeArgs --profile tools build
  if ($LASTEXITCODE -ne 0) { throw "Image build failed." }
}

if (-not $SkipMigration) {
  Write-Host "Applying database migrations..."
  docker @composeArgs --profile tools run --rm migrate
  if ($LASTEXITCODE -ne 0) {
    throw "Database migration failed. Migrations are not rolled back automatically; inspect the database and restore from backup if needed."
  }
}

Write-Host "Starting services..."
docker @composeArgs up -d --remove-orphans
if ($LASTEXITCODE -ne 0) { throw "Service startup failed." }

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
  Write-Host "API health check failed." -ForegroundColor Red
  if (Test-Path $previousFile) {
    $previousTag = (Get-Content $previousFile -Raw).Trim()
    if ($previousTag) {
      Write-Host "Rolling back to $previousTag ..."
      & (Join-Path $PSScriptRoot "rollback.ps1") -EnvFile $EnvFile -ComposeFile $ComposeFile
    }
  }
  exit 1
}

docker @composeArgs exec -T web wget -q -O /dev/null http://127.0.0.1/healthz
if ($LASTEXITCODE -ne 0) {
  Write-Host "Nginx health check failed." -ForegroundColor Red
  exit 1
}

Set-Content -Path $currentFile -Value $tag
Write-Host "Deployment complete: $tag"
Write-Host "Monitoring: http://127.0.0.1:9090"
