$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$certDir = Join-Path $root "deploy\certs"
New-Item -ItemType Directory -Force -Path $certDir | Out-Null

Write-Host "Generating a self-signed certificate for local/testing use..."
docker run --rm -v "${certDir}:/certs" alpine:3.20 sh -c "apk add --no-cache openssl >/dev/null && openssl req -x509 -nodes -days 365 -newkey rsa:2048 -keyout /certs/privkey.pem -out /certs/fullchain.pem -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1'"
if ($LASTEXITCODE -ne 0) { throw "Certificate generation failed." }

Write-Host "Certificates written to: $certDir"
Write-Host "For production, place your Let's Encrypt fullchain.pem and privkey.pem in the same directory."
