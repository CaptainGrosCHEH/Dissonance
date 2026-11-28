//go:build mysqldriver && !extdrivers

package main

// MariaDB/MySQL driver alone, to pair with the cgo SQLite driver (build tags "cgosqlite mysqldriver"):
// used for builds made with a C compiler (e.g. Windows with MinGW) when modernc.org/sqlite is not
// wanted or not available.
import _ "github.com/go-sql-driver/mysql" // registers "mysql" (MariaDB, MySQL)
