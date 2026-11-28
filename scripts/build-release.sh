#!/usr/bin/env sh
# Builds release binaries for every platform with SQLite + MariaDB support.
# Needs Go 1.24+ and Internet access (downloads the two database drivers).
set -e
cd "$(dirname "$0")/.."
if command -v bun >/dev/null 2>&1; then
  (cd client && npm install --no-audit --no-fund && node build.mjs)
else
  echo "Bun absent : réutilisation de l'application déjà construite (server/web)"
fi
cd server
go get modernc.org/sqlite@latest github.com/go-sql-driver/mysql@latest
go mod tidy
mkdir -p ../build
for target in linux/amd64 linux/arm64 windows/amd64 darwin/amd64 darwin/arm64; do
  os=${target%/*}; arch=${target#*/}; ext=""
  [ "$os" = windows ] && ext=".exe"
  echo "→ $os/$arch"
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w" -tags extdrivers -o "../build/dissonance-$os-$arch$ext" .
done
echo "Binaires dans build/ (SQLite et MariaDB inclus)"
