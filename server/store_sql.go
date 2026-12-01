package main

// SQL storage (SQLite or MariaDB/MySQL) through database/sql.
//
// The server keeps working on its in-memory model; this persister writes only what changed:
// each part of a user (credentials, contacts, offline messages, private storage, PEP) and each
// room is fingerprinted, and only changed parts are rewritten. Message archives are append-only.
//
// Drivers: "sqlite" (modernc.org/sqlite with -tags extdrivers, or the system library with
// -tags cgosqlite) and "mysql" (github.com/go-sql-driver/mysql with -tags extdrivers).

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
)

const schemaVersion = 5

type dialect struct {
	name   string
	driver string
	schema []string
}

var sqliteDialect = dialect{name: "sqlite", driver: "sqlite", schema: []string{
	`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, upload_bytes INTEGER NOT NULL DEFAULT 0)`,
	`CREATE TABLE IF NOT EXISTS credentials (username TEXT NOT NULL, mechanism TEXT NOT NULL, salt TEXT NOT NULL, iterations INTEGER NOT NULL, stored_key TEXT NOT NULL, server_key TEXT NOT NULL, PRIMARY KEY (username, mechanism))`,
	`CREATE TABLE IF NOT EXISTS roster (username TEXT NOT NULL, contact TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', groups_json TEXT NOT NULL DEFAULT '[]', subscription TEXT NOT NULL, ask TEXT NOT NULL DEFAULT '', PRIMARY KEY (username, contact))`,
	`CREATE TABLE IF NOT EXISTS pending_subscriptions (username TEXT NOT NULL, contact TEXT NOT NULL, PRIMARY KEY (username, contact))`,
	`CREATE TABLE IF NOT EXISTS offline_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, stanza TEXT NOT NULL)`,
	`CREATE INDEX IF NOT EXISTS offline_by_user ON offline_messages (username, id)`,
	`CREATE TABLE IF NOT EXISTS private_storage (username TEXT NOT NULL, namespace TEXT NOT NULL, xml TEXT NOT NULL, PRIMARY KEY (username, namespace))`,
	`CREATE TABLE IF NOT EXISTS pep_nodes (username TEXT NOT NULL, node TEXT NOT NULL, access TEXT NOT NULL, max_items INTEGER NOT NULL, PRIMARY KEY (username, node))`,
	`CREATE TABLE IF NOT EXISTS pep_items (username TEXT NOT NULL, node TEXT NOT NULL, position INTEGER NOT NULL, item_id TEXT NOT NULL, xml TEXT NOT NULL, PRIMARY KEY (username, node, item_id))`,
	`CREATE TABLE IF NOT EXISTS archive (seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, archive_id TEXT NOT NULL, stamp TEXT NOT NULL, with_jid TEXT NOT NULL DEFAULT '', nick TEXT NOT NULL DEFAULT '', from_jid TEXT NOT NULL DEFAULT '', xml TEXT NOT NULL, search_text TEXT, msg_id TEXT NOT NULL DEFAULT '')`,
	`CREATE INDEX IF NOT EXISTS archive_by_owner ON archive (owner, seq)`,
	`CREATE TABLE IF NOT EXISTS rooms (name TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', persistent INTEGER NOT NULL, members_only INTEGER NOT NULL, public INTEGER NOT NULL, allow_invites INTEGER NOT NULL, change_subject INTEGER NOT NULL, subject TEXT NOT NULL DEFAULT '', subject_nick TEXT NOT NULL DEFAULT '')`,
	`CREATE TABLE IF NOT EXISTS room_affiliations (room TEXT NOT NULL, jid TEXT NOT NULL, affiliation TEXT NOT NULL, PRIMARY KEY (room, jid))`,
	// schema 2
	`CREATE TABLE IF NOT EXISTS push_subscriptions (username TEXT NOT NULL, position INTEGER NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, preview INTEGER NOT NULL, created TEXT NOT NULL, PRIMARY KEY (username, position))`,
	// schema 3: kind of room ("voice" for voice channels), one row per non-text room
	`CREATE TABLE IF NOT EXISTS room_kinds (room TEXT PRIMARY KEY, kind TEXT NOT NULL)`,
	// schema 4: settings changed from the administration
	`CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
	// schema 5: two-factor authentication, application passwords, e-mail (JSON)
	`CREATE TABLE IF NOT EXISTS user_security (username TEXT PRIMARY KEY, data TEXT NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS room_extra (room TEXT PRIMARY KEY, data TEXT NOT NULL)`,
}}

// MariaDB / MySQL: indexed text needs a length; payloads can exceed 64 KiB (avatars) -> LONGTEXT.
var mysqlDialect = dialect{name: "mysql", driver: "mysql", schema: []string{
	`CREATE TABLE IF NOT EXISTS schema_version (version INT NOT NULL) ENGINE=InnoDB`,
	`CREATE TABLE IF NOT EXISTS users (username VARCHAR(191) NOT NULL PRIMARY KEY, upload_bytes BIGINT NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS credentials (username VARCHAR(191) NOT NULL, mechanism VARCHAR(32) NOT NULL, salt VARCHAR(255) NOT NULL, iterations INT NOT NULL, stored_key VARCHAR(255) NOT NULL, server_key VARCHAR(255) NOT NULL, PRIMARY KEY (username, mechanism)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS roster (username VARCHAR(191) NOT NULL, contact VARCHAR(191) NOT NULL, name VARCHAR(255) NOT NULL DEFAULT '', groups_json TEXT NOT NULL, subscription VARCHAR(8) NOT NULL, ask VARCHAR(16) NOT NULL DEFAULT '', PRIMARY KEY (username, contact)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS pending_subscriptions (username VARCHAR(191) NOT NULL, contact VARCHAR(191) NOT NULL, PRIMARY KEY (username, contact)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS offline_messages (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, username VARCHAR(191) NOT NULL, stanza LONGTEXT NOT NULL, KEY offline_by_user (username, id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS private_storage (username VARCHAR(191) NOT NULL, namespace VARCHAR(191) NOT NULL, xml LONGTEXT NOT NULL, PRIMARY KEY (username, namespace)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS pep_nodes (username VARCHAR(191) NOT NULL, node VARCHAR(191) NOT NULL, access VARCHAR(16) NOT NULL, max_items INT NOT NULL, PRIMARY KEY (username, node)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS pep_items (username VARCHAR(191) NOT NULL, node VARCHAR(191) NOT NULL, position INT NOT NULL, item_id VARCHAR(191) NOT NULL, xml LONGTEXT NOT NULL, PRIMARY KEY (username, node, item_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS archive (seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, owner VARCHAR(191) NOT NULL, archive_id VARCHAR(64) NOT NULL, stamp VARCHAR(40) NOT NULL, with_jid VARCHAR(191) NOT NULL DEFAULT '', nick VARCHAR(191) NOT NULL DEFAULT '', from_jid VARCHAR(191) NOT NULL DEFAULT '', xml LONGTEXT NOT NULL, search_text LONGTEXT NULL, msg_id VARCHAR(191) NOT NULL DEFAULT '', KEY archive_by_owner (owner, seq)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS rooms (name VARCHAR(191) NOT NULL PRIMARY KEY, title VARCHAR(255) NOT NULL, description TEXT NOT NULL, persistent TINYINT NOT NULL, members_only TINYINT NOT NULL, public TINYINT NOT NULL, allow_invites TINYINT NOT NULL, change_subject TINYINT NOT NULL, subject TEXT NOT NULL, subject_nick VARCHAR(191) NOT NULL DEFAULT '') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS room_affiliations (room VARCHAR(191) NOT NULL, jid VARCHAR(191) NOT NULL, affiliation VARCHAR(16) NOT NULL, PRIMARY KEY (room, jid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	// schema 2
	`CREATE TABLE IF NOT EXISTS push_subscriptions (username VARCHAR(191) NOT NULL, position INT NOT NULL, endpoint TEXT NOT NULL, p256dh VARCHAR(255) NOT NULL, auth VARCHAR(255) NOT NULL, preview TINYINT NOT NULL, created VARCHAR(40) NOT NULL, PRIMARY KEY (username, position)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	// schema 3
	`CREATE TABLE IF NOT EXISTS room_kinds (room VARCHAR(191) NOT NULL PRIMARY KEY, kind VARCHAR(16) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	// schema 4
	`CREATE TABLE IF NOT EXISTS settings (name VARCHAR(191) NOT NULL PRIMARY KEY, value LONGTEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	// schema 5
	`CREATE TABLE IF NOT EXISTS user_security (username VARCHAR(191) NOT NULL PRIMARY KEY, data TEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
	`CREATE TABLE IF NOT EXISTS room_extra (room VARCHAR(191) NOT NULL PRIMARY KEY, data TEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
}}

type SQLStore struct {
	db      *sql.DB
	dialect dialect
	prints  map[string]string // part key -> fingerprint of what is stored
	lastArc map[string]string // archive owner -> last stored archive id
	// fullArchive: load every archived message in memory (migration, tests); otherwise the
	// archives stay in the database and are queried there (see archive.go)
	fullArchive bool
	// caps: messages kept per user / room archive (set by the server from its settings)
	caps     func() (user, room int)
	inserted map[string]int // archive owner -> rows inserted since the last trim
}

func driverAvailable(name string) bool {
	for _, d := range sql.Drivers() {
		if d == name {
			return true
		}
	}
	return false
}

func OpenSQL(kind, dsn string) (*SQLStore, error) {
	d := sqliteDialect
	if kind == "mysql" || kind == "mariadb" {
		d = mysqlDialect
		if !strings.Contains(dsn, "parseTime") {
			// sensible defaults for go-sql-driver/mysql
			sep := "?"
			if strings.Contains(dsn, "?") {
				sep = "&"
			}
			dsn += sep + "charset=utf8mb4&collation=utf8mb4_bin"
		}
	}
	if !driverAvailable(d.driver) {
		return nil, fmt.Errorf("ce binaire n'inclut pas le pilote %q : recompiler avec « -tags extdrivers » (voir README)", d.driver)
	}
	db, err := sql.Open(d.driver, dsn)
	if err != nil {
		return nil, err
	}
	if d.name == "sqlite" {
		db.SetMaxOpenConns(1) // one writer; the server serializes access anyway
	}
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	if d.name == "sqlite" {
		// deleted messages (retractions, retention, deleted accounts) are overwritten in the file
		if _, err := db.Exec(`PRAGMA secure_delete = ON`); err != nil {
			db.Close()
			return nil, err
		}
		// password hashes and 2FA secrets inside: readable by the server's account only
		path := strings.TrimPrefix(strings.SplitN(dsn, "?", 2)[0], "file:")
		for _, f := range []string{path, path + "-wal", path + "-shm"} {
			os.Chmod(f, 0o600)
		}
	}
	q := &SQLStore{db: db, dialect: d, prints: map[string]string{}, lastArc: map[string]string{}, inserted: map[string]int{}}
	if err := q.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return q, nil
}

func (q *SQLStore) migrate() error {
	for _, stmt := range q.dialect.schema {
		if _, err := q.db.Exec(stmt); err != nil {
			return fmt.Errorf("schéma : %w", err)
		}
	}
	var v int
	err := q.db.QueryRow(`SELECT version FROM schema_version`).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		_, err = q.db.Exec(`INSERT INTO schema_version (version) VALUES (?)`, schemaVersion)
		return err
	}
	if err != nil {
		return err
	}
	if v > schemaVersion {
		return fmt.Errorf("base créée par une version plus récente du serveur (schéma %d)", v)
	}
	// schema 5: searchable text and stanza id of archived messages (added if missing)
	for _, col := range [][3]string{{"search_text", "TEXT", "LONGTEXT NULL"}, {"msg_id", "TEXT NOT NULL DEFAULT ''", "VARCHAR(191) NOT NULL DEFAULT ''"}} {
		typ := col[1]
		if q.dialect.name == "mysql" {
			typ = col[2]
		}
		if _, err := q.db.Exec(`ALTER TABLE archive ADD COLUMN ` + col[0] + ` ` + typ); err != nil && !strings.Contains(strings.ToLower(err.Error()), "duplicate") {
			return fmt.Errorf("schéma 5 : %w", err)
		}
	}
	if q.dialect.name == "mysql" {
		// settings hold JSON lists (reports, audit log): more than 64 KiB
		if _, err := q.db.Exec(`ALTER TABLE settings MODIFY value LONGTEXT NOT NULL`); err != nil {
			return fmt.Errorf("schéma 5 : %w", err)
		}
	}
	if err := q.backfillSearchText(); err != nil {
		return fmt.Errorf("schéma 5 : %w", err)
	}
	// lookup of RSM ids
	if q.dialect.name == "mysql" {
		if _, err := q.db.Exec(`CREATE INDEX archive_by_id ON archive (owner, archive_id)`); err != nil && !strings.Contains(strings.ToLower(err.Error()), "duplicate") {
			return err
		}
	} else if _, err := q.db.Exec(`CREATE INDEX IF NOT EXISTS archive_by_id ON archive (owner, archive_id)`); err != nil {
		return err
	}
	// upgrades: the tables of newer schemas are created above (IF NOT EXISTS); record the version
	if v < schemaVersion {
		if _, err := q.db.Exec(`UPDATE schema_version SET version = ?`, schemaVersion); err != nil {
			return err
		}
	}
	return nil
}

func (q *SQLStore) Close() error { return q.db.Close() }

func fingerprint(v any) string {
	b, _ := json.Marshal(v)
	h := sha256.Sum256(b)
	return base64.RawStdEncoding.EncodeToString(h[:])
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ---------- load ----------

func (q *SQLStore) Load(s *Store) error {
	db := q.db
	user := func(name string) *User {
		u := s.Users[name]
		if u == nil {
			u = &User{Name: name, Creds: map[string]*Creds{}, Roster: map[string]*RosterItem{}}
			s.Users[name] = u
		}
		return u
	}
	type scanner func(rows *sql.Rows) error
	each := func(query string, fn scanner) error {
		rows, err := db.Query(query)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := fn(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	steps := []struct {
		q  string
		fn scanner
	}{
		{`SELECT username, upload_bytes FROM users`, func(r *sql.Rows) error {
			var n string
			var b int64
			if err := r.Scan(&n, &b); err != nil {
				return err
			}
			user(n).UploadBytes = b
			return nil
		}},
		{`SELECT username, mechanism, salt, iterations, stored_key, server_key FROM credentials`, func(r *sql.Rows) error {
			var n, m, salt, st, sv string
			var it int
			if err := r.Scan(&n, &m, &salt, &it, &st, &sv); err != nil {
				return err
			}
			c := &Creds{Iter: it}
			c.Salt, _ = base64.StdEncoding.DecodeString(salt)
			c.Stored, _ = base64.StdEncoding.DecodeString(st)
			c.Server, _ = base64.StdEncoding.DecodeString(sv)
			user(n).Creds[m] = c
			return nil
		}},
		{`SELECT username, contact, name, groups_json, subscription, ask FROM roster`, func(r *sql.Rows) error {
			var n, c, name, groups, sub, ask string
			if err := r.Scan(&n, &c, &name, &groups, &sub, &ask); err != nil {
				return err
			}
			it := &RosterItem{JID: c, Name: name, Sub: sub, Ask: ask}
			json.Unmarshal([]byte(groups), &it.Groups)
			user(n).Roster[c] = it
			return nil
		}},
		{`SELECT username, contact FROM pending_subscriptions ORDER BY username, contact`, func(r *sql.Rows) error {
			var n, c string
			if err := r.Scan(&n, &c); err != nil {
				return err
			}
			u := user(n)
			u.PendingIn = append(u.PendingIn, c)
			return nil
		}},
		{`SELECT username, stanza FROM offline_messages ORDER BY id`, func(r *sql.Rows) error {
			var n, st string
			if err := r.Scan(&n, &st); err != nil {
				return err
			}
			u := user(n)
			u.Offline = append(u.Offline, st)
			return nil
		}},
		{`SELECT username, namespace, xml FROM private_storage`, func(r *sql.Rows) error {
			var n, ns, x string
			if err := r.Scan(&n, &ns, &x); err != nil {
				return err
			}
			u := user(n)
			if u.Private == nil {
				u.Private = map[string]string{}
			}
			u.Private[ns] = x
			return nil
		}},
		{`SELECT username, node, access, max_items FROM pep_nodes`, func(r *sql.Rows) error {
			var n, node, acc string
			var max int
			if err := r.Scan(&n, &node, &acc, &max); err != nil {
				return err
			}
			u := user(n)
			if u.Pep == nil {
				u.Pep = map[string]*PepNode{}
			}
			u.Pep[node] = &PepNode{Access: acc, MaxItems: max}
			return nil
		}},
		{`SELECT username, node, item_id, xml FROM pep_items ORDER BY username, node, position`, func(r *sql.Rows) error {
			var n, node, id, x string
			if err := r.Scan(&n, &node, &id, &x); err != nil {
				return err
			}
			if pn := user(n).Pep[node]; pn != nil {
				pn.Items = append(pn.Items, PepItem{ID: id, XML: x})
			}
			return nil
		}},
		{`SELECT username, endpoint, p256dh, auth, preview, created FROM push_subscriptions ORDER BY username, position`, func(r *sql.Rows) error {
			var n string
			var p PushSub
			var prev int
			if err := r.Scan(&n, &p.Endpoint, &p.P256dh, &p.Auth, &prev, &p.Created); err != nil {
				return err
			}
			p.Preview = prev == 1
			u := user(n)
			u.Push = append(u.Push, p)
			return nil
		}},
		{`SELECT name, title, description, persistent, members_only, public, allow_invites, change_subject, subject, subject_nick FROM rooms`, func(r *sql.Rows) error {
			var name, title, desc, subj, snick string
			var p, mo, pub, ai, cs int
			if err := r.Scan(&name, &title, &desc, &p, &mo, &pub, &ai, &cs, &subj, &snick); err != nil {
				return err
			}
			room := &Room{Name: name, Subject: subj, SubjectNick: snick, Config: RoomConfig{Name: title, Desc: desc, Persistent: p == 1, MembersOnly: mo == 1, Public: pub == 1, AllowInvites: ai == 1, ChangeSubject: cs == 1}}
			room.init()
			s.Rooms[name] = room
			return nil
		}},
		{`SELECT room, jid, affiliation FROM room_affiliations`, func(r *sql.Rows) error {
			var room, jid, aff string
			if err := r.Scan(&room, &jid, &aff); err != nil {
				return err
			}
			if rm := s.Rooms[room]; rm != nil {
				rm.Affiliations[jid] = aff
			}
			return nil
		}},
		{`SELECT name, value FROM settings`, func(r *sql.Rows) error {
			var k, v string
			if err := r.Scan(&k, &v); err != nil {
				return err
			}
			if s.Settings == nil {
				s.Settings = map[string]string{}
			}
			s.Settings[k] = v
			return nil
		}},
		{`SELECT room, kind FROM room_kinds`, func(r *sql.Rows) error {
			var room, kind string
			if err := r.Scan(&room, &kind); err != nil {
				return err
			}
			if rm := s.Rooms[room]; rm != nil {
				rm.Config.Voice = kind == "voice"
			}
			return nil
		}},
		{`SELECT room, data FROM room_extra`, func(r *sql.Rows) error {
			var n, d string
			if err := r.Scan(&n, &d); err != nil {
				return err
			}
			var ex roomExtra
			if rm := s.Rooms[n]; rm != nil && json.Unmarshal([]byte(d), &ex) == nil {
				rm.Config.Moderated, rm.Config.VoiceSpeak, rm.Config.Category, rm.Config.SlowMode, rm.Mutes = ex.Moderated, ex.VoiceSpeak, ex.Category, ex.SlowMode, ex.Mutes
				rm.Pins, rm.Polls, rm.Seen, rm.ACL = ex.Pins, ex.Polls, ex.Seen, ex.ACL
			}
			return nil
		}},
		{`SELECT username, data FROM user_security`, func(r *sql.Rows) error {
			var n, d string
			if err := r.Scan(&n, &d); err != nil {
				return err
			}
			if s.Users[n] != nil {
				sec := &UserSecurity{}
				if json.Unmarshal([]byte(d), sec) == nil {
					s.Users[n].Security = sec
				}
			}
			return nil
		}},
		{q.archiveLoadQuery(), func(r *sql.Rows) error {
			var owner string
			var m ArchivedMsg
			var text sql.NullString
			if err := r.Scan(&owner, &m.ID, &m.Stamp, &m.With, &m.Nick, &m.From, &m.XML, &text, &m.MsgID); err != nil {
				return err
			}
			m.Text = text.String
			kind, name, _ := strings.Cut(owner, ":")
			if kind == "user" {
				user(name).Archive = append(user(name).Archive, m)
			} else if rm := s.Rooms[name]; rm != nil {
				rm.History = append(rm.History, m)
			}
			return nil
		}},
	}
	for _, st := range steps {
		if err := each(st.q, st.fn); err != nil {
			return fmt.Errorf("chargement : %w", err)
		}
	}
	if !q.fullArchive {
		// only the tail of each room is kept in memory (history sent on join)
		for name, r := range s.Rooms {
			h, err := q.loadRoomTail("room:" + name)
			if err != nil {
				return fmt.Errorf("chargement : %w", err)
			}
			r.History = h
		}
	}
	// remember what is stored so the first save writes nothing
	q.prints["settings"] = fingerprint(s.Settings)
	for name, u := range s.Users {
		for k, v := range q.userParts(u) {
			q.prints[k+":"+name] = fingerprint(v)
		}
		if n := len(u.Archive); n > 0 {
			q.lastArc["user:"+name] = u.Archive[n-1].ID
		}
	}
	for name, r := range s.Rooms {
		q.prints["room:"+name] = fingerprint(roomPart(r))
		if n := len(r.History); n > 0 {
			q.lastArc["room:"+name] = r.History[n-1].ID
		}
	}
	return nil
}

// ---------- save ----------

func (q *SQLStore) userParts(u *User) map[string]any {
	return map[string]any{
		"u":       u.UploadBytes,
		"creds":   u.Creds,
		"roster":  u.Roster,
		"pending": u.PendingIn,
		"offline": u.Offline,
		"private": u.Private,
		"pep":     u.Pep,
		"push":    u.Push,
		"sec":     u.Security,
	}
}

func roomPart(r *Room) any {
	return struct {
		C RoomConfig
		S string
		N string
		A map[string]string
		M map[string]string
		P []string
		V map[string]*Poll
	}{r.Config, r.Subject, r.SubjectNick, r.Affiliations, r.Mutes, r.Pins, r.Polls}
}

// roomExtra: room settings added in version 1.9, stored as JSON (table room_extra).
type roomExtra struct {
	Moderated  bool                  `json:"moderated,omitempty"`
	VoiceSpeak string                `json:"voiceSpeak,omitempty"`
	Category   string                `json:"category,omitempty"`
	SlowMode   int                   `json:"slowMode,omitempty"`
	Mutes      map[string]string     `json:"mutes,omitempty"`
	Pins       []string              `json:"pins,omitempty"`
	Polls      map[string]*Poll      `json:"polls,omitempty"`
	Seen       map[string]*SeenEntry `json:"seen,omitempty"`
	ACL        ACL                   `json:"acl,omitempty"`
}

func (q *SQLStore) Save(s *Store) error {
	tx, err := q.db.Begin()
	if err != nil {
		return err
	}
	newPrints := map[string]string{}
	newLast := map[string]string{}
	if err := q.write(tx, s, newPrints, newLast); err != nil {
		tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if !q.fullArchive {
		// written: the archives are queried in the database from now on
		for _, u := range s.Users {
			if len(u.Archive) > 0 {
				u.Archive = nil
			}
		}
		for _, r := range s.Rooms {
			if r.Config.Persistent && len(r.History) > roomTail {
				r.History = append(r.History[:0:0], r.History[len(r.History)-roomTail:]...)
			}
		}
	}
	for k, v := range newPrints {
		if v == "" {
			delete(q.prints, k)
		} else {
			q.prints[k] = v
		}
	}
	for k, v := range newLast {
		if v == "" {
			delete(q.lastArc, k)
		} else {
			q.lastArc[k] = v
		}
	}
	return nil
}

func (q *SQLStore) write(tx *sql.Tx, s *Store, newPrints, newLast map[string]string) error {
	exec := func(query string, args ...any) error {
		_, err := tx.Exec(query, args...)
		if err != nil {
			return fmt.Errorf("%s : %w", strings.Fields(query)[0]+" "+strings.Fields(query)[2], err)
		}
		return nil
	}
	if fp := fingerprint(s.Settings); q.prints["settings"] != fp {
		if err := exec(`DELETE FROM settings WHERE name <> ''`); err != nil {
			return err
		}
		for k, v := range s.Settings {
			if err := exec(`INSERT INTO settings (name, value) VALUES (?, ?)`, k, v); err != nil {
				return err
			}
		}
		newPrints["settings"] = fp
	}
	for name, u := range s.Users {
		for part, v := range q.userParts(u) {
			key := part + ":" + name
			fp := fingerprint(v)
			if q.prints[key] == fp {
				continue
			}
			newPrints[key] = fp
			var err error
			switch part {
			case "u":
				if err = exec(`DELETE FROM users WHERE username = ?`, name); err == nil {
					err = exec(`INSERT INTO users (username, upload_bytes) VALUES (?, ?)`, name, u.UploadBytes)
				}
			case "creds":
				err = exec(`DELETE FROM credentials WHERE username = ?`, name)
				for mech, c := range u.Creds {
					if err == nil {
						err = exec(`INSERT INTO credentials (username, mechanism, salt, iterations, stored_key, server_key) VALUES (?, ?, ?, ?, ?, ?)`,
							name, mech, base64.StdEncoding.EncodeToString(c.Salt), c.Iter, base64.StdEncoding.EncodeToString(c.Stored), base64.StdEncoding.EncodeToString(c.Server))
					}
				}
			case "roster":
				err = exec(`DELETE FROM roster WHERE username = ?`, name)
				for _, it := range u.Roster {
					groups, _ := json.Marshal(it.Groups)
					if it.Groups == nil {
						groups = []byte("[]")
					}
					if err == nil {
						err = exec(`INSERT INTO roster (username, contact, name, groups_json, subscription, ask) VALUES (?, ?, ?, ?, ?, ?)`, name, it.JID, it.Name, string(groups), it.Sub, it.Ask)
					}
				}
			case "pending":
				err = exec(`DELETE FROM pending_subscriptions WHERE username = ?`, name)
				for _, c := range u.PendingIn {
					if err == nil {
						err = exec(`INSERT INTO pending_subscriptions (username, contact) VALUES (?, ?)`, name, c)
					}
				}
			case "offline":
				err = exec(`DELETE FROM offline_messages WHERE username = ?`, name)
				for _, st := range u.Offline {
					if err == nil {
						err = exec(`INSERT INTO offline_messages (username, stanza) VALUES (?, ?)`, name, st)
					}
				}
			case "private":
				err = exec(`DELETE FROM private_storage WHERE username = ?`, name)
				for ns, x := range u.Private {
					if err == nil {
						err = exec(`INSERT INTO private_storage (username, namespace, xml) VALUES (?, ?, ?)`, name, ns, x)
					}
				}
			case "sec":
				err = exec(`DELETE FROM user_security WHERE username = ?`, name)
				if err == nil && u.Security != nil {
					b, _ := json.Marshal(u.Security)
					err = exec(`INSERT INTO user_security (username, data) VALUES (?, ?)`, name, string(b))
				}
			case "push":
				err = exec(`DELETE FROM push_subscriptions WHERE username = ?`, name)
				for i, p := range u.Push {
					if err == nil {
						err = exec(`INSERT INTO push_subscriptions (username, position, endpoint, p256dh, auth, preview, created) VALUES (?, ?, ?, ?, ?, ?, ?)`,
							name, i, p.Endpoint, p.P256dh, p.Auth, b2i(p.Preview), p.Created)
					}
				}
			case "pep":
				err = exec(`DELETE FROM pep_nodes WHERE username = ?`, name)
				if err == nil {
					err = exec(`DELETE FROM pep_items WHERE username = ?`, name)
				}
				for node, n := range u.Pep {
					if err == nil {
						err = exec(`INSERT INTO pep_nodes (username, node, access, max_items) VALUES (?, ?, ?, ?)`, name, node, n.Access, n.MaxItems)
					}
					for i, it := range n.Items {
						if err == nil {
							err = exec(`INSERT INTO pep_items (username, node, position, item_id, xml) VALUES (?, ?, ?, ?, ?)`, name, node, i, it.ID, it.XML)
						}
					}
				}
			}
			if err != nil {
				return err
			}
		}
		if err := q.appendArchive(tx, "user:"+name, u.Archive, false, newLast); err != nil {
			return err
		}
	}
	// deleted accounts (administration): remove all their rows
	for key := range q.prints {
		if !strings.HasPrefix(key, "u:") || s.Users[strings.TrimPrefix(key, "u:")] != nil {
			continue
		}
		name := strings.TrimPrefix(key, "u:")
		for _, t := range []string{"users", "credentials", "roster", "pending_subscriptions", "offline_messages", "private_storage", "pep_nodes", "pep_items", "push_subscriptions", "user_security"} {
			if err := exec(`DELETE FROM `+t+` WHERE username = ?`, name); err != nil {
				return err
			}
		}
		if err := exec(`DELETE FROM archive WHERE owner = ?`, "user:"+name); err != nil {
			return err
		}
		for part := range q.userParts(&User{}) {
			newPrints[part+":"+name] = ""
		}
		newLast["user:"+name] = ""
	}
	// rooms: only persistent ones are stored
	present := map[string]bool{}
	for name, r := range s.Rooms {
		if !r.Config.Persistent {
			continue
		}
		present[name] = true
		key := "room:" + name
		fp := fingerprint(roomPart(r))
		if q.prints[key] != fp {
			newPrints[key] = fp
			c := r.Config
			if err := exec(`DELETE FROM rooms WHERE name = ?`, name); err != nil {
				return err
			}
			if err := exec(`INSERT INTO rooms (name, title, description, persistent, members_only, public, allow_invites, change_subject, subject, subject_nick) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				name, c.Name, c.Desc, b2i(c.Persistent), b2i(c.MembersOnly), b2i(c.Public), b2i(c.AllowInvites), b2i(c.ChangeSubject), r.Subject, r.SubjectNick); err != nil {
				return err
			}
			if err := exec(`DELETE FROM room_kinds WHERE room = ?`, name); err != nil {
				return err
			}
			if err := exec(`DELETE FROM room_extra WHERE room = ?`, name); err != nil {
				return err
			}
			if ex := (roomExtra{c.Moderated, c.VoiceSpeak, c.Category, c.SlowMode, r.Mutes, r.Pins, r.Polls, r.Seen, r.ACL}); ex.Moderated || ex.VoiceSpeak != "" || ex.Category != "" || ex.SlowMode != 0 || len(ex.Mutes) > 0 || len(ex.Pins) > 0 || len(ex.Polls) > 0 || len(ex.Seen) > 0 || len(ex.ACL) > 0 {
				b, _ := json.Marshal(ex)
				if err := exec(`INSERT INTO room_extra (room, data) VALUES (?, ?)`, name, string(b)); err != nil {
					return err
				}
			}
			if c.Voice {
				if err := exec(`INSERT INTO room_kinds (room, kind) VALUES (?, 'voice')`, name); err != nil {
					return err
				}
			}
			if err := exec(`DELETE FROM room_affiliations WHERE room = ?`, name); err != nil {
				return err
			}
			for jid, aff := range r.Affiliations {
				if err := exec(`INSERT INTO room_affiliations (room, jid, affiliation) VALUES (?, ?, ?)`, name, jid, aff); err != nil {
					return err
				}
			}
		}
		if err := q.appendArchive(tx, key, r.History, true, newLast); err != nil {
			return err
		}
	}
	// destroyed (or no longer persistent) rooms
	for key := range q.prints {
		if !strings.HasPrefix(key, "room:") || present[strings.TrimPrefix(key, "room:")] {
			continue
		}
		name := strings.TrimPrefix(key, "room:")
		for _, st := range []string{`DELETE FROM rooms WHERE name = ?`, `DELETE FROM room_affiliations WHERE room = ?`, `DELETE FROM room_kinds WHERE room = ?`, `DELETE FROM room_extra WHERE room = ?`} {
			if err := exec(st, name); err != nil {
				return err
			}
		}
		if err := exec(`DELETE FROM archive WHERE owner = ?`, key); err != nil {
			return err
		}
		newPrints[key] = ""
		newLast[key] = ""
	}
	return nil
}

func (q *SQLStore) appendArchive(tx *sql.Tx, owner string, list []ArchivedMsg, room bool, newLast map[string]string) error {
	if len(list) == 0 {
		return nil
	}
	last := q.lastArc[owner]
	if last == list[len(list)-1].ID {
		return nil
	}
	start := 0
	if last != "" {
		for i := len(list) - 1; i >= 0; i-- {
			if list[i].ID == last {
				start = i + 1
				break
			}
		}
	}
	for _, m := range list[start:] {
		if _, err := tx.Exec(`INSERT INTO archive (owner, archive_id, stamp, with_jid, nick, from_jid, xml, search_text, msg_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			owner, m.ID, m.Stamp, m.With, m.Nick, m.From, m.XML, m.Text, m.MsgID); err != nil {
			return fmt.Errorf("archive : %w", err)
		}
	}
	newLast[owner] = list[len(list)-1].ID
	// retention by number of messages: checked every 200 inserted rows (and on the first save)
	n, seen := q.inserted[owner]
	q.inserted[owner] = n + len(list) - start
	if seen && n+len(list)-start < 200 {
		return nil
	}
	q.inserted[owner] = 0
	userCap, roomCap := maxUserArchive, maxRoomHistory
	if q.caps != nil {
		userCap, roomCap = q.caps()
	}
	capacity := userCap
	if room {
		capacity = roomCap
	}
	var cut int64
	err := tx.QueryRow(`SELECT seq FROM archive WHERE owner = ? ORDER BY seq DESC LIMIT 1 OFFSET ?`, owner, capacity).Scan(&cut)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(`DELETE FROM archive WHERE owner = ? AND seq <= ?`, owner, cut)
	return err
}

// ---------- archive queries ----------

const archiveCols = `owner, archive_id, stamp, with_jid, nick, from_jid, xml, search_text, msg_id`

func (q *SQLStore) archiveLoadQuery() string {
	if q.fullArchive {
		return `SELECT ` + archiveCols + ` FROM archive ORDER BY seq`
	}
	return `SELECT ` + archiveCols + ` FROM archive WHERE 1 = 0`
}

// loadRoomTail reads the last messages of a room (history sent on join).
func (q *SQLStore) loadRoomTail(owner string) ([]ArchivedMsg, error) {
	rows, err := q.db.Query(`SELECT `+archiveCols+` FROM archive WHERE owner = ? ORDER BY seq DESC LIMIT `+fmt.Sprint(roomTail), owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ArchivedMsg
	for rows.Next() {
		var o string
		var m ArchivedMsg
		var text sql.NullString
		if err := rows.Scan(&o, &m.ID, &m.Stamp, &m.With, &m.Nick, &m.From, &m.XML, &text, &m.MsgID); err != nil {
			return nil, err
		}
		m.Text = text.String
		out = append(out, m)
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, rows.Err()
}

// backfillSearchText fills the searchable text of rows written before schema 5.
func (q *SQLStore) backfillSearchText() error {
	for {
		rows, err := q.db.Query(`SELECT seq, owner, from_jid, xml FROM archive WHERE search_text IS NULL LIMIT 500`)
		if err != nil {
			return err
		}
		type row struct {
			seq             int64
			text, mid, from string
		}
		var batch []row
		for rows.Next() {
			var r row
			var x, owner string
			if err := rows.Scan(&r.seq, &owner, &r.from, &x); err != nil {
				rows.Close()
				return err
			}
			if el, err := ParseElem([]byte(x)); err == nil {
				r.text, r.mid = archiveText(el), el.Attr("id")
				if r.from == "" && strings.HasPrefix(owner, "user:") {
					r.from = ParseJID(el.Attr("from")).Bare()
				}
			}
			batch = append(batch, r)
		}
		rows.Close()
		if len(batch) == 0 {
			return nil
		}
		tx, err := q.db.Begin()
		if err != nil {
			return err
		}
		for _, r := range batch {
			if _, err := tx.Exec(`UPDATE archive SET search_text = ?, msg_id = ?, from_jid = ? WHERE seq = ?`, r.text, r.mid, r.from, r.seq); err != nil {
				tx.Rollback()
				return err
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
}

func likeEscape(s string) string {
	return "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(s) + "%"
}

// QueryArchive runs a MAM query in the database. ok=false: the RSM id is unknown.
func (q *SQLStore) QueryArchive(owner string, f mamFilter, p mamPaging) (page mamPage, ok bool, err error) {
	where := []string{"owner = ?"}
	args := []any{owner}
	if f.Room {
		if f.With != "" {
			where, args = append(where, "from_jid = ?"), append(args, f.With)
		}
		if f.Nick != "" {
			where, args = append(where, "nick = ?"), append(args, f.Nick)
		}
	} else if f.With != "" {
		where, args = append(where, "with_jid = ?"), append(args, f.With)
	}
	if f.Start != "" {
		where, args = append(where, "stamp >= ?"), append(args, f.Start)
	}
	if f.End != "" {
		where, args = append(where, "stamp <= ?"), append(args, f.End)
	}
	if len(f.IDs) > 0 {
		where = append(where, "archive_id IN (?"+strings.Repeat(", ?", len(f.IDs)-1)+")")
		for _, id := range f.IDs {
			args = append(args, id)
		}
	}
	for _, t := range f.Terms {
		where, args = append(where, "search_text LIKE ? ESCAPE '!'"), append(args, likeEscape(t))
	}
	w := strings.Join(where, " AND ")
	if err = q.db.QueryRow(`SELECT COUNT(*) FROM archive WHERE `+w, args...).Scan(&page.Count); err != nil {
		return
	}
	seqOf := func(id string) (int64, bool, error) {
		var seq int64
		err := q.db.QueryRow(`SELECT seq FROM archive WHERE owner = ? AND archive_id = ? ORDER BY seq LIMIT 1`, owner, id).Scan(&seq)
		if err == sql.ErrNoRows {
			return 0, false, nil
		}
		return seq, err == nil, err
	}
	fetch := func(cond, order string, limit int, extra ...any) ([]ArchivedMsg, []int64, error) {
		qa := append(append([]any{}, args...), extra...)
		rows, err := q.db.Query(`SELECT seq, archive_id, stamp, with_jid, nick, from_jid, xml FROM archive WHERE `+w+cond+` ORDER BY seq `+order+` LIMIT `+fmt.Sprint(limit), qa...)
		if err != nil {
			return nil, nil, err
		}
		defer rows.Close()
		var out []ArchivedMsg
		var seqs []int64
		for rows.Next() {
			var m ArchivedMsg
			var seq int64
			if err := rows.Scan(&seq, &m.ID, &m.Stamp, &m.With, &m.Nick, &m.From, &m.XML); err != nil {
				return nil, nil, err
			}
			out, seqs = append(out, m), append(seqs, seq)
		}
		return out, seqs, rows.Err()
	}
	reverse := func(m []ArchivedMsg, s []int64) {
		for i, j := 0, len(m)-1; i < j; i, j = i+1, j-1 {
			m[i], m[j] = m[j], m[i]
			s[i], s[j] = s[j], s[i]
		}
	}
	var items []ArchivedMsg
	var seqs []int64
	switch {
	case p.After != nil && *p.After != "":
		a, found, e := seqOf(*p.After)
		if e != nil || !found {
			return page, false, e
		}
		if items, seqs, err = fetch(" AND seq > ?", "ASC", p.Max+1, a); err != nil {
			return
		}
		page.Complete = len(items) <= p.Max
		if !page.Complete {
			items, seqs = items[:p.Max], seqs[:p.Max]
		}
	case p.Before != nil:
		if *p.Before != "" {
			b, found, e := seqOf(*p.Before)
			if e != nil || !found {
				return page, false, e
			}
			items, seqs, err = fetch(" AND seq < ?", "DESC", p.Max, b)
		} else {
			items, seqs, err = fetch("", "DESC", p.Max)
		}
		if err != nil {
			return
		}
		reverse(items, seqs)
	default:
		if items, seqs, err = fetch("", "ASC", p.Max+1); err != nil {
			return
		}
		page.Complete = len(items) <= p.Max
		if !page.Complete {
			items, seqs = items[:p.Max], seqs[:p.Max]
		}
	}
	page.Items = items
	if len(seqs) > 0 {
		if err = q.db.QueryRow(`SELECT COUNT(*) FROM archive WHERE `+w+` AND seq < ?`, append(append([]any{}, args...), seqs[0])...).Scan(&page.First); err != nil {
			return
		}
	} else if p.Before != nil {
		page.First = 0
	} else {
		page.First = page.Count
	}
	if p.Before != nil {
		page.Complete = page.First == 0
	}
	return page, true, nil
}

// ArchiveCounts: archived messages per owner.
func (q *SQLStore) ArchiveCounts() (map[string]int, error) {
	rows, err := q.db.Query(`SELECT owner, COUNT(*) FROM archive GROUP BY owner`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var o string
		var n int
		if err := rows.Scan(&o, &n); err != nil {
			return nil, err
		}
		out[o] = n
	}
	return out, rows.Err()
}

// PurgeArchive removes the messages older than cutoff (retention).
func (q *SQLStore) PurgeArchive(cutoff string) (int64, error) {
	r, err := q.db.Exec(`DELETE FROM archive WHERE stamp < ?`, cutoff)
	if err != nil {
		return 0, err
	}
	q.eraseJournal()
	return r.RowsAffected()
}

// AllArchives reads every archive (backup).
func (q *SQLStore) AllArchives() (map[string][]ArchivedMsg, error) {
	rows, err := q.db.Query(`SELECT ` + archiveCols + ` FROM archive ORDER BY seq`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]ArchivedMsg{}
	for rows.Next() {
		var owner string
		var m ArchivedMsg
		var text sql.NullString
		if err := rows.Scan(&owner, &m.ID, &m.Stamp, &m.With, &m.Nick, &m.From, &m.XML, &text, &m.MsgID); err != nil {
			return nil, err
		}
		m.Text = text.String
		out[owner] = append(out[owner], m)
	}
	return out, rows.Err()
}

// ModifyArchived changes the last stored message with this archive id (or stanza id), written
// by author ("" = anyone): corrections, retractions, moderation. Returns the rows changed.
func (q *SQLStore) ModifyArchived(owner string, byArchiveID bool, id, author string, fn func(xml string) (string, string)) (int, error) {
	col := "msg_id"
	if byArchiveID {
		col = "archive_id"
	}
	query := `SELECT seq, xml FROM archive WHERE owner = ? AND ` + col + ` = ?`
	args := []any{owner, id}
	if author != "" {
		query += ` AND from_jid = ?`
		args = append(args, author)
	}
	var seq int64
	var x string
	err := q.db.QueryRow(query+` ORDER BY seq DESC LIMIT 1`, args...).Scan(&seq, &x)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	nx, text := fn(x)
	if _, err := q.db.Exec(`UPDATE archive SET xml = ?, search_text = ? WHERE seq = ?`, nx, text, seq); err != nil {
		return 0, err
	}
	q.eraseJournal()
	return 1, nil
}

// eraseJournal: with SQLite, the old content stays in the write-ahead log until a checkpoint;
// after a deletion it is written to the database (secure_delete overwrites it) and the log emptied.
func (q *SQLStore) eraseJournal() {
	if q.dialect.name == "sqlite" {
		q.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	}
}
