package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type RosterItem struct {
	JID    string   `json:"jid"`
	Name   string   `json:"name,omitempty"`
	Groups []string `json:"groups,omitempty"`
	Sub    string   `json:"sub"` // none, to, from, both
	Ask    string   `json:"ask,omitempty"`
}

type User struct {
	Name        string                 `json:"name"`
	Creds       map[string]*Creds      `json:"creds"`
	Roster      map[string]*RosterItem `json:"roster"`
	Offline     []string               `json:"offline,omitempty"`   // serialized stanzas
	PendingIn   []string               `json:"pendingIn,omitempty"` // bare JIDs awaiting approval
	Private     map[string]string      `json:"private,omitempty"`   // XEP-0049 private XML storage, by namespace
	UploadBytes int64                  `json:"uploadBytes,omitempty"`
	Pep         map[string]*PepNode    `json:"pep,omitempty"`
	Archive     []ArchivedMsg          `json:"archive,omitempty"`
	Push        []PushSub              `json:"push,omitempty"`
	Security    *UserSecurity          `json:"security,omitempty"` // two-factor, app passwords, e-mail
}

type Store struct {
	path  string
	sql   *SQLStore        // nil = JSON file
	Users map[string]*User `json:"users"`
	Rooms map[string]*Room `json:"rooms"`
	// settings changed from the administration (registration, message of the day, limits…)
	Settings map[string]string `json:"settings,omitempty"`
}

func LoadStore(path string) (*Store, error) {
	s := &Store{path: path, Users: map[string]*User{}, Rooms: map[string]*Room{}}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, s); err != nil {
		return nil, err
	}
	if s.Users == nil {
		s.Users = map[string]*User{}
	}
	if s.Rooms == nil {
		s.Rooms = map[string]*Room{}
	}
	for _, r := range s.Rooms {
		r.init()
		for i := range r.History {
			backfillArchived(&r.History[i], false)
		}
	}
	for _, u := range s.Users {
		if u.Roster == nil {
			u.Roster = map[string]*RosterItem{}
		}
		for i := range u.Archive {
			backfillArchived(&u.Archive[i], true)
		}
	}
	return s, nil
}

// Save writes atomically. Caller must hold the server lock.
func (s *Store) Save() error {
	if s.sql != nil {
		return s.sql.Save(s)
	}
	// temporary rooms live only in memory
	persistent := map[string]*Room{}
	for k, r := range s.Rooms {
		if r.Config.Persistent {
			persistent[k] = r
		}
	}
	data, err := json.MarshalIndent(struct {
		Users    map[string]*User  `json:"users"`
		Rooms    map[string]*Room  `json:"rooms"`
		Settings map[string]string `json:"settings,omitempty"`
	}{s.Users, persistent, s.Settings}, "", " ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if dir := filepath.Dir(s.path); dir != "" {
		os.MkdirAll(dir, 0o755)
	}
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// OpenStore opens the data store described by spec:
//
//	json:data/store.json            (default)
//	sqlite:data/xmppchat.db
//	mysql:user:password@tcp(127.0.0.1:3306)/xmppchat   (MariaDB or MySQL)
func OpenStore(spec string) (*Store, error) { return openStore(spec, false) }

// OpenStoreFull also loads every archived message in memory (migration).
func OpenStoreFull(spec string) (*Store, error) { return openStore(spec, true) }

func openStore(spec string, full bool) (*Store, error) {
	kind, rest, ok := strings.Cut(spec, ":")
	if !ok || (kind != "json" && kind != "sqlite" && kind != "mysql" && kind != "mariadb") {
		return LoadStore(spec) // plain path = JSON
	}
	if kind == "json" {
		return LoadStore(rest)
	}
	if kind == "sqlite" {
		if dir := filepath.Dir(rest); dir != "" {
			os.MkdirAll(dir, 0o755)
		}
	}
	q, err := OpenSQL(kind, rest)
	if err != nil {
		return nil, err
	}
	q.fullArchive = full
	s := &Store{path: spec, sql: q, Users: map[string]*User{}, Rooms: map[string]*Room{}}
	if err := q.Load(s); err != nil {
		q.Close()
		return nil, err
	}
	return s, nil
}

// StoreDir is a folder next to the data, for uploaded files.
func StoreDir(spec string) string {
	kind, rest, ok := strings.Cut(spec, ":")
	switch {
	case !ok:
		return filepath.Dir(spec)
	case kind == "json" || kind == "sqlite":
		return filepath.Dir(rest)
	}
	return "data"
}

func (s *Store) Close() {
	if s.sql != nil {
		s.sql.Close()
	}
}
