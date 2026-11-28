# Builds release binaries with SQLite + MariaDB support (Windows PowerShell).
# Needs Go 1.24+ and Internet access.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
if (Get-Command bun -ErrorAction SilentlyContinue) {
  Push-Location client; npm install --no-audit --no-fund; node build.mjs; Pop-Location
} else { Write-Host "Bun absent : réutilisation de l'application déjà construite (server/web)" }
Push-Location server
go get modernc.org/sqlite@latest github.com/go-sql-driver/mysql@latest
go mod tidy
New-Item -ItemType Directory -Force ..\build | Out-Null
$env:CGO_ENABLED = "0"
foreach ($t in @("windows/amd64", "linux/amd64", "linux/arm64")) {
  $os, $arch = $t.Split("/")
  $ext = if ($os -eq "windows") { ".exe" } else { "" }
  $env:GOOS = $os; $env:GOARCH = $arch
  Write-Host "-> $t"
  go build -trimpath -ldflags "-s -w" -tags extdrivers -o "..\build\dissonance-$os-$arch$ext" .
}
Pop-Location
Write-Host "Binaires dans build\ (SQLite et MariaDB inclus)"
