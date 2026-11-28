#!/usr/bin/env sh
# Release binaries with SQLite (the C library, through cgo) and MariaDB/MySQL, cross-compiled from Linux:
#   build/dissonance-windows-amd64.exe   Windows 10/11 x64, MinGW, no DLL to install
#   build/dissonance-linux-amd64         static (any distribution)
#   build/dissonance-linux-arm64         static (Raspberry Pi 4/5 64-bit, ARM servers)
# Alternative to build-release.sh when modernc.org/sqlite is not wanted or cannot be downloaded.
#
# Needs: Go 1.24+, gcc, gcc-aarch64-linux-gnu, mingw-w64 (Debian/Ubuntu: apt install gcc gcc-aarch64-linux-gnu mingw-w64)
#   SQLITE_SRC = folder with the SQLite amalgamation (sqlite3.c, sqlite3.h), e.g. from https://sqlite.org/download.html
#   MariaDB driver: `go get github.com/go-sql-driver/mysql` once (Internet), or a local copy given with
#   GOFLAGS=-modfile=… (go.mod with a `replace` to the copy, e.g. Debian's golang-github-go-sql-driver-mysql-dev).
set -e
cd "$(dirname "$0")/.."
: "${SQLITE_SRC:?SQLITE_SRC : dossier contenant sqlite3.c et sqlite3.h}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if command -v bun >/dev/null 2>&1; then
  (cd client && npm install --no-audit --no-fund && node build.mjs)
fi

lib() { # $1 = name, $2 = C compiler: builds libsqlite3.a for that target
  mkdir -p "$work/$1"
  "$2" -O2 -DSQLITE_THREADSAFE=1 -DSQLITE_ENABLE_FTS5 -DSQLITE_OMIT_LOAD_EXTENSION -I"$SQLITE_SRC" -c "$SQLITE_SRC/sqlite3.c" -o "$work/$1/sqlite3.o"
  "${2%gcc}ar" rcs "$work/$1/libsqlite3.a" "$work/$1/sqlite3.o"
  cp "$SQLITE_SRC/sqlite3.h" "$work/$1/"
}
build() { # $1 = GOOS, $2 = GOARCH, $3 = C compiler, $4 = output
  echo "→ $1/$2"
  lib "$1-$2" "$3"
  (cd server && CGO_ENABLED=1 GOOS=$1 GOARCH=$2 CC=$3 CGO_CFLAGS="-O2 -I$work/$1-$2" CGO_LDFLAGS="-L$work/$1-$2" \
    go build -trimpath -tags cgosqlite,mysqldriver,netgo,osusergo -ldflags "-s -w -extldflags=-static" -o "../build/$4" .)
}
mkdir -p build
build windows amd64 x86_64-w64-mingw32-gcc dissonance-windows-amd64.exe
build linux amd64 gcc dissonance-linux-amd64
build linux arm64 aarch64-linux-gnu-gcc dissonance-linux-arm64
echo "Binaires dans build/ (JSON, SQLite et MariaDB inclus)"
