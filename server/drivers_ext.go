//go:build extdrivers && !cgosqlite

package main

// Pure-Go database drivers for release builds (all platforms, no cgo):
//   go get modernc.org/sqlite github.com/go-sql-driver/mysql
//   go build -tags extdrivers
import (
	_ "github.com/go-sql-driver/mysql" // registers "mysql" (MariaDB, MySQL)
	_ "modernc.org/sqlite"             // registers "sqlite"
)
