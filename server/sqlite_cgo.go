//go:build cgosqlite

package main

// Minimal database/sql driver over the system SQLite library (cgo), registered as "sqlite".
// Used for Linux builds made without network access. Release builds can instead use the pure-Go
// modernc.org/sqlite driver (build tag "extdrivers"), which also cross-compiles to Windows.

/*
#cgo LDFLAGS: -l:libsqlite3.a -lm
#include <sqlite3.h>
#include <stdlib.h>
static int bind_text(sqlite3_stmt *s, int i, const char *p, int n) { return sqlite3_bind_text(s, i, p, n, SQLITE_TRANSIENT); }
static int bind_blob(sqlite3_stmt *s, int i, const void *p, int n) { return sqlite3_bind_blob(s, i, p, n, SQLITE_TRANSIENT); }
*/
import "C"

import (
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"time"
	"unsafe"
)

func init() { sql.Register("sqlite", &cSqliteDriver{}) }

type cSqliteDriver struct{}

type cConn struct{ db *C.sqlite3 }

func cErr(db *C.sqlite3, rc C.int) error {
	return fmt.Errorf("sqlite (%d) : %s", int(rc), C.GoString(C.sqlite3_errmsg(db)))
}

func (cSqliteDriver) Open(name string) (driver.Conn, error) {
	cname := C.CString(name)
	defer C.free(unsafe.Pointer(cname))
	var db *C.sqlite3
	rc := C.sqlite3_open_v2(cname, &db, C.SQLITE_OPEN_READWRITE|C.SQLITE_OPEN_CREATE|C.SQLITE_OPEN_FULLMUTEX, nil)
	if rc != C.SQLITE_OK {
		err := cErr(db, rc)
		C.sqlite3_close_v2(db)
		return nil, err
	}
	C.sqlite3_busy_timeout(db, 5000)
	c := &cConn{db: db}
	if _, err := c.Exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;", nil); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func (c *cConn) Close() error {
	C.sqlite3_close_v2(c.db)
	return nil
}

func (c *cConn) Begin() (driver.Tx, error) {
	if _, err := c.Exec("BEGIN IMMEDIATE", nil); err != nil {
		return nil, err
	}
	return &cTx{c}, nil
}

type cTx struct{ c *cConn }

func (t *cTx) Commit() error   { _, err := t.c.Exec("COMMIT", nil); return err }
func (t *cTx) Rollback() error { _, err := t.c.Exec("ROLLBACK", nil); return err }

// Exec without arguments runs several statements at once (schema scripts).
func (c *cConn) Exec(query string, args []driver.Value) (driver.Result, error) {
	if len(args) > 0 {
		st, err := c.Prepare(query)
		if err != nil {
			return nil, err
		}
		defer st.Close()
		return st.Exec(args)
	}
	cq := C.CString(query)
	defer C.free(unsafe.Pointer(cq))
	var msg *C.char
	if rc := C.sqlite3_exec(c.db, cq, nil, nil, &msg); rc != C.SQLITE_OK {
		err := fmt.Errorf("sqlite : %s", C.GoString(msg))
		C.sqlite3_free(unsafe.Pointer(msg))
		return nil, err
	}
	return cResult{int64(C.sqlite3_last_insert_rowid(c.db)), int64(C.sqlite3_changes(c.db))}, nil
}

func (c *cConn) Prepare(query string) (driver.Stmt, error) {
	cq := C.CString(query)
	defer C.free(unsafe.Pointer(cq))
	var st *C.sqlite3_stmt
	if rc := C.sqlite3_prepare_v2(c.db, cq, -1, &st, nil); rc != C.SQLITE_OK {
		return nil, cErr(c.db, rc)
	}
	return &cStmt{c: c, st: st}, nil
}

type cResult struct{ id, n int64 }

func (r cResult) LastInsertId() (int64, error) { return r.id, nil }
func (r cResult) RowsAffected() (int64, error) { return r.n, nil }

type cStmt struct {
	c  *cConn
	st *C.sqlite3_stmt
}

func (s *cStmt) Close() error  { C.sqlite3_finalize(s.st); return nil }
func (s *cStmt) NumInput() int { return int(C.sqlite3_bind_parameter_count(s.st)) }

func (s *cStmt) bind(args []driver.Value) error {
	C.sqlite3_reset(s.st)
	C.sqlite3_clear_bindings(s.st)
	for i, a := range args {
		n := C.int(i + 1)
		var rc C.int
		switch v := a.(type) {
		case nil:
			rc = C.sqlite3_bind_null(s.st, n)
		case int64:
			rc = C.sqlite3_bind_int64(s.st, n, C.sqlite3_int64(v))
		case float64:
			rc = C.sqlite3_bind_double(s.st, n, C.double(v))
		case bool:
			b := 0
			if v {
				b = 1
			}
			rc = C.sqlite3_bind_int64(s.st, n, C.sqlite3_int64(b))
		case string:
			cs := C.CString(v)
			rc = C.bind_text(s.st, n, cs, C.int(len(v)))
			C.free(unsafe.Pointer(cs))
		case []byte:
			if len(v) == 0 {
				rc = C.bind_blob(s.st, n, nil, 0)
			} else {
				rc = C.bind_blob(s.st, n, unsafe.Pointer(&v[0]), C.int(len(v)))
			}
		case time.Time:
			cs := C.CString(v.UTC().Format(time.RFC3339Nano))
			rc = C.bind_text(s.st, n, cs, -1)
			C.free(unsafe.Pointer(cs))
		default:
			return fmt.Errorf("type non géré : %T", a)
		}
		if rc != C.SQLITE_OK {
			return cErr(s.c.db, rc)
		}
	}
	return nil
}

func (s *cStmt) Exec(args []driver.Value) (driver.Result, error) {
	if err := s.bind(args); err != nil {
		return nil, err
	}
	for {
		rc := C.sqlite3_step(s.st)
		if rc == C.SQLITE_DONE {
			break
		}
		if rc != C.SQLITE_ROW {
			return nil, cErr(s.c.db, rc)
		}
	}
	return cResult{int64(C.sqlite3_last_insert_rowid(s.c.db)), int64(C.sqlite3_changes(s.c.db))}, nil
}

func (s *cStmt) Query(args []driver.Value) (driver.Rows, error) {
	if err := s.bind(args); err != nil {
		return nil, err
	}
	return &cRows{s: s}, nil
}

type cRows struct {
	s    *cStmt
	done bool
}

func (r *cRows) Columns() []string {
	n := int(C.sqlite3_column_count(r.s.st))
	out := make([]string, n)
	for i := range out {
		out[i] = C.GoString(C.sqlite3_column_name(r.s.st, C.int(i)))
	}
	return out
}

func (r *cRows) Close() error {
	C.sqlite3_reset(r.s.st)
	return nil
}

func (r *cRows) Next(dest []driver.Value) error {
	if r.done {
		return io.EOF
	}
	rc := C.sqlite3_step(r.s.st)
	if rc == C.SQLITE_DONE {
		r.done = true
		return io.EOF
	}
	if rc != C.SQLITE_ROW {
		return cErr(r.s.c.db, rc)
	}
	for i := range dest {
		ci := C.int(i)
		switch C.sqlite3_column_type(r.s.st, ci) {
		case C.SQLITE_NULL:
			dest[i] = nil
		case C.SQLITE_INTEGER:
			dest[i] = int64(C.sqlite3_column_int64(r.s.st, ci))
		case C.SQLITE_FLOAT:
			dest[i] = float64(C.sqlite3_column_double(r.s.st, ci))
		case C.SQLITE_TEXT:
			p := C.sqlite3_column_text(r.s.st, ci)
			n := C.sqlite3_column_bytes(r.s.st, ci)
			dest[i] = C.GoStringN((*C.char)(unsafe.Pointer(p)), n)
		default:
			p := C.sqlite3_column_blob(r.s.st, ci)
			n := C.sqlite3_column_bytes(r.s.st, ci)
			dest[i] = C.GoBytes(p, n)
		}
	}
	return nil
}

var _ = errors.New
