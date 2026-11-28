//go:build cgosqlite || extdrivers

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// Backends under test: SQLite always; MariaDB/MySQL when TEST_MYSQL_DSN is set, e.g.
//
//	TEST_MYSQL_DSN='xmpp:xmpp@tcp(127.0.0.1:3306)/xmppchat_test' go test -tags extdrivers ./...
func backends(t *testing.T) map[string]string {
	out := map[string]string{"sqlite": "sqlite:" + filepath.Join(t.TempDir(), "x.db")}
	if dsn := os.Getenv("TEST_MYSQL_DSN"); dsn != "" {
		q, err := OpenSQL("mysql", dsn)
		if err != nil {
			t.Fatalf("MariaDB : %v", err)
		}
		for _, tb := range []string{"users", "credentials", "roster", "pending_subscriptions", "offline_messages", "private_storage", "pep_nodes", "pep_items", "archive", "rooms", "room_affiliations", "push_subscriptions", "room_kinds", "settings"} {
			if _, err := q.db.Exec("DELETE FROM " + tb); err != nil {
				t.Fatal(err)
			}
		}
		q.Close()
		out["mariadb"] = "mysql:" + dsn
	}
	return out
}

func sampleStore() *Store {
	s := &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}
	u := &User{Name: "alice", Creds: credsForPassword("secret"), Roster: map[string]*RosterItem{
		"bob@x": {JID: "bob@x", Name: "Bob « l'éponge »", Groups: []string{"Amis", "Travail"}, Sub: "both"},
		"eve@x": {JID: "eve@x", Sub: "none", Ask: "subscribe"},
	}, PendingIn: []string{"carol@x"}, Offline: []string{`<message xmlns="jabber:client"><body>hors ligne 😀</body></message>`},
		Private:     map[string]string{"storage:bookmarks": `<storage xmlns="storage:bookmarks"/>`},
		Pep:         map[string]*PepNode{"urn:xmpp:bookmarks:1": {Access: "whitelist", Items: []PepItem{{ID: "a@c", XML: "<conference/>"}, {ID: "b@c", XML: "<conference name='B'/>"}}}},
		UploadBytes: 12345, Push: []PushSub{{Endpoint: "https://push.example/abc", P256dh: "BBB", Auth: "aaa", Preview: true, Created: "2026-11-23T10:00:00Z"}}}
	for i := 0; i < 5; i++ {
		u.Archive = append(u.Archive, ArchivedMsg{ID: fmt.Sprintf("u%d", i), Stamp: "2026-11-23T10:00:00.000Z", With: "bob@x", XML: fmt.Sprintf("<message><body>%d</body></message>", i)})
	}
	s.Users["alice"] = u
	s.Users["bob"] = &User{Name: "bob", Creds: credsForPassword("pw"), Roster: map[string]*RosterItem{}}
	r := &Room{Name: "general", Config: RoomConfig{Name: "Général", Desc: "tout", Persistent: true, Public: true, AllowInvites: true, ChangeSubject: true},
		Affiliations: map[string]string{"alice@x": "owner", "bob@x": "member"}, Subject: "Bienvenue", SubjectNick: "Alice"}
	r.init()
	for i := 0; i < 3; i++ {
		r.History = append(r.History, ArchivedMsg{ID: fmt.Sprintf("r%d", i), Stamp: "2026-11-23T10:00:00.000Z", Nick: "Alice", From: "alice@x", XML: "<message/>"})
	}
	s.Rooms["general"] = r
	vc := &Room{Name: "vocal", Config: RoomConfig{Name: "Vocal", Persistent: true, Public: true, Voice: true, VoiceSpeak: "members", Category: "Jeux", SlowMode: 5, Moderated: true}, Affiliations: map[string]string{"alice@x": "owner"}, Mutes: map[string]string{"bob@x": ""}}
	vc.init()
	s.Rooms["vocal"] = vc
	tmp := &Room{Name: "tmp", Config: RoomConfig{Name: "tmp"}, Affiliations: map[string]string{}}
	tmp.init()
	s.Rooms["tmp"] = tmp
	return s
}

// comparable view: temporary rooms are never stored
func view(s *Store) string {
	rooms := map[string]*Room{}
	for k, r := range s.Rooms {
		if r.Config.Persistent {
			rooms[k] = r
		}
	}
	b, _ := json.Marshal(struct {
		U map[string]*User
		R map[string]*Room
	}{s.Users, rooms})
	return string(b)
}

func reopen(t *testing.T, spec string) *Store {
	t.Helper()
	s, err := OpenStoreFull(spec)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func TestSQLRoundTripAndIncrementalSaves(t *testing.T) {
	for name, spec := range backends(t) {
		t.Run(name, func(t *testing.T) { roundTrip(t, spec) })
	}
}

func roundTrip(t *testing.T, spec string) {
	s := reopen(t, spec)
	src := sampleStore()
	s.Users, s.Rooms = src.Users, src.Rooms
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	got := reopen(t, spec)
	if view(got) != view(src) {
		t.Fatalf("aller-retour différent\n got %s\nwant %s", view(got), view(src))
	}

	// incremental: change a contact, add archive entries, change room affiliation, remove offline
	u := got.Users["alice"]
	u.Roster["bob@x"].Name = "Bobby"
	delete(u.Roster, "eve@x")
	u.Offline = nil
	u.Archive = append(u.Archive, ArchivedMsg{ID: "u5", Stamp: "2026-11-23T11:00:00.000Z", With: "bob@x", XML: "<message><body>5</body></message>"})
	got.Rooms["general"].Affiliations["carol@x"] = "admin"
	got.Rooms["general"].History = append(got.Rooms["general"].History, ArchivedMsg{ID: "r3", Stamp: "x", Nick: "Bob", From: "bob@x", XML: "<m/>"})
	if err := got.Save(); err != nil {
		t.Fatal(err)
	}
	// nothing changed: a save must write nothing (no duplicate archive rows)
	if err := got.Save(); err != nil {
		t.Fatal(err)
	}
	again := reopen(t, spec)
	if view(again) != view(got) {
		t.Fatalf("après modification\n got %s\nwant %s", view(again), view(got))
	}
	var n int
	again.sql.db.QueryRow(`SELECT COUNT(*) FROM archive WHERE owner = 'user:alice'`).Scan(&n)
	if n != 6 {
		t.Fatalf("archive : %d lignes, attendu 6", n)
	}

	// passwords still verify after the round trip
	if !checkPassword(again.Users["alice"], "secret") || checkPassword(again.Users["alice"], "faux") {
		t.Fatal("identifiants abîmés")
	}

	if !again.Rooms["vocal"].Config.Voice || again.Rooms["general"].Config.Voice {
		t.Fatal("type de salon (vocal) mal relu")
	}
	// rooms destroyed -> rows removed
	delete(again.Rooms, "general")
	delete(again.Rooms, "vocal")
	if err := again.Save(); err != nil {
		t.Fatal(err)
	}
	last := reopen(t, spec)
	if len(last.Rooms) != 0 {
		t.Fatal("le salon supprimé est revenu")
	}
	last.sql.db.QueryRow(`SELECT COUNT(*) FROM archive WHERE owner = 'room:general'`).Scan(&n)
	if n != 0 {
		t.Fatal("historique du salon supprimé encore présent")
	}
	last.sql.db.QueryRow(`SELECT COUNT(*) FROM room_kinds`).Scan(&n)
	if n != 0 {
		t.Fatal("type du salon supprimé encore présent")
	}
}

func TestArchiveTrimmingFollowsMemory(t *testing.T) {
	for name, spec := range backends(t) {
		t.Run(name, func(t *testing.T) { trimming(t, spec) })
	}
}

func trimming(t *testing.T, spec string) {
	s := reopen(t, spec)
	u := &User{Name: "a", Creds: map[string]*Creds{}, Roster: map[string]*RosterItem{}}
	s.Users["a"] = u
	for i := 0; i < maxUserArchive; i++ {
		u.Archive = append(u.Archive, ArchivedMsg{ID: fmt.Sprint(i), Stamp: "s", XML: "<m/>"})
	}
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	// 300 more messages: the database keeps the last maxUserArchive (checked every 200 rows)
	for i := maxUserArchive; i < maxUserArchive+300; i++ {
		u.Archive = append(u.Archive, ArchivedMsg{ID: fmt.Sprint(i), Stamp: "s", XML: "<m/>"})
	}
	u.Archive = u.Archive[300:]
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	got := reopen(t, spec)
	a := got.Users["a"].Archive
	if len(a) != maxUserArchive || a[0].ID != "300" || a[len(a)-1].ID != fmt.Sprint(maxUserArchive+299) {
		t.Fatalf("archive : %d messages, de %s à %s", len(a), a[0].ID, a[len(a)-1].ID)
	}
}

func TestMigrateJSONToSQLiteAndBack(t *testing.T) {
	dir := t.TempDir()
	src := sampleStore()
	src.path = filepath.Join(dir, "store.json")
	if err := src.Save(); err != nil {
		t.Fatal(err)
	}
	db := "sqlite:" + filepath.Join(dir, "x.db")
	if code := migrateCmd([]string{"json:" + src.path, db}); code != 0 {
		t.Fatalf("migration json -> sqlite : code %d", code)
	}
	if code := migrateCmd([]string{"json:" + src.path, db}); code == 0 {
		t.Fatal("une destination non vide doit être refusée sans -force")
	}
	if code := migrateCmd([]string{"-force", "json:" + src.path, db}); code != 0 {
		t.Fatal("-force doit remplacer la destination")
	}
	back := filepath.Join(dir, "back.json")
	if code := migrateCmd([]string{db, "json:" + back}); code != 0 {
		t.Fatalf("migration sqlite -> json : code %d", code)
	}
	a, b := reopen(t, "json:"+src.path), reopen(t, "json:"+back)
	if !reflect.DeepEqual(view(a), view(b)) {
		t.Fatalf("données différentes après json -> sqlite -> json\n%s\n%s", view(a), view(b))
	}
}

// A database created by the previous version (schema 1, no push table) is upgraded in place.
func TestSchemaUpgradeFromV1(t *testing.T) {
	spec := "sqlite:" + filepath.Join(t.TempDir(), "old.db")
	s := reopen(t, spec)
	s.Users["alice"] = &User{Name: "alice", Creds: credsForPassword("pw"), Roster: map[string]*RosterItem{}}
	if err := s.Save(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.sql.db.Exec(`DROP TABLE push_subscriptions`); err != nil {
		t.Fatal(err)
	}
	s.sql.db.Exec(`UPDATE schema_version SET version = 1`)
	s.Close()
	up := reopen(t, spec)
	var v int
	up.sql.db.QueryRow(`SELECT version FROM schema_version`).Scan(&v)
	if v != schemaVersion {
		t.Fatalf("version %d après mise à niveau", v)
	}
	up.Users["alice"].Push = []PushSub{{Endpoint: "https://p/x", P256dh: "k", Auth: "a", Created: "t"}}
	if err := up.Save(); err != nil {
		t.Fatal(err)
	}
	if again := reopen(t, spec); len(again.Users["alice"].Push) != 1 || !checkPassword(again.Users["alice"], "pw") {
		t.Fatal("données perdues pendant la mise à niveau")
	}
}

// administration: settings are kept, deleted accounts disappear with all their rows
func TestSQLSettingsAndAccountDeletion(t *testing.T) {
	for name, spec := range backends(t) {
		t.Run(name, func(t *testing.T) {
			s := reopen(t, spec)
			src := sampleStore()
			s.Users, s.Rooms = src.Users, src.Rooms
			s.Settings = map[string]string{"motd": "Bienvenue 👋", "registration": "closed"}
			if err := s.Save(); err != nil {
				t.Fatal(err)
			}
			got := reopen(t, spec)
			if got.Settings["motd"] != "Bienvenue 👋" || got.Settings["registration"] != "closed" {
				t.Fatalf("paramètres perdus : %v", got.Settings)
			}
			delete(got.Users, "alice")
			got.Settings["registration"] = "open"
			if err := got.Save(); err != nil {
				t.Fatal(err)
			}
			last := reopen(t, spec)
			if last.Users["alice"] != nil || last.Users["bob"] == nil {
				t.Fatal("suppression de compte mal enregistrée")
			}
			if last.Settings["registration"] != "open" {
				t.Fatal("paramètre modifié perdu")
			}
			var n int
			last.sql.db.QueryRow(`SELECT COUNT(*) FROM archive WHERE owner = 'user:alice'`).Scan(&n)
			if n != 0 {
				t.Fatal("archive du compte supprimé encore présente")
			}
		})
	}
}

// MAM queries run in the database give the same pages as the in-memory implementation.
func TestArchiveQueriesSQLMatchMemory(t *testing.T) {
	for name, spec := range backends(t) {
		t.Run(name, func(t *testing.T) {
			s := reopen(t, spec)
			u := &User{Name: "a", Creds: map[string]*Creds{}, Roster: map[string]*RosterItem{}}
			s.Users["a"] = u
			words := []string{"Bonjour à tous", "réunion demain", "le café est prêt", "REUNION annulée", "photo 100%_ok"}
			for i := 0; i < 120; i++ {
				with := []string{"bob@x", "carol@x"}[i%2]
				body := words[i%len(words)]
				x := fmt.Sprintf("<message xmlns='jabber:client'><body>%s %d</body></message>", body, i)
				u.Archive = append(u.Archive, ArchivedMsg{ID: fmt.Sprintf("m%03d", i), With: with,
					Stamp: fmt.Sprintf("2026-11-%02dT10:00:00.000Z", 1+i/5), XML: x, Text: archiveTextXML(x)})
			}
			mem := append([]ArchivedMsg{}, u.Archive...)
			if err := s.Save(); err != nil {
				t.Fatal(err)
			}
			str := func(v string) *string { return &v }
			cases := []struct {
				f mamFilter
				p mamPaging
			}{
				{mamFilter{}, mamPaging{Max: 50}},
				{mamFilter{}, mamPaging{Max: 20, Before: str("")}},
				{mamFilter{}, mamPaging{Max: 20, Before: str("m050")}},
				{mamFilter{}, mamPaging{Max: 30, After: str("m100")}},
				{mamFilter{With: "bob@x"}, mamPaging{Max: 10, Before: str("")}},
				{mamFilter{Terms: []string{"reunion"}}, mamPaging{Max: 200}},
				{mamFilter{Terms: []string{"cafe", "pret"}}, mamPaging{Max: 5, Before: str("")}},
				{mamFilter{Terms: []string{"100%_"}}, mamPaging{Max: 200}},
				{mamFilter{Terms: []string{"_"}}, mamPaging{Max: 200}},
				{mamFilter{Start: "2026-11-05T00:00:00.000Z", End: "2026-11-08T10:00:00.999Z"}, mamPaging{Max: 200}},
				{mamFilter{With: "carol@x", Start: "2026-11-10T00:00:00.000Z"}, mamPaging{Max: 7, After: str("m060")}},
				{mamFilter{IDs: []string{"m001", "m077"}}, mamPaging{Max: 10}},
			}
			for i, c := range cases {
				want, ok1 := queryMemory(mem, c.f, c.p)
				got, ok2, err := s.sql.QueryArchive("user:a", c.f, c.p)
				if err != nil {
					t.Fatal(err)
				}
				ids := func(p mamPage) string {
					var b []string
					for _, m := range p.Items {
						b = append(b, m.ID)
					}
					return fmt.Sprintf("count=%d first=%d complete=%v %v", p.Count, p.First, p.Complete, b)
				}
				if ok1 != ok2 || ids(want) != ids(got) {
					t.Fatalf("cas %d :\n mémoire %v %s\n base    %v %s", i, ok1, ids(want), ok2, ids(got))
				}
				if i == 5 && want.Count != 48 {
					t.Fatalf("recherche « reunion » : %d résultats", want.Count)
				}
			}
			if _, ok, _ := s.sql.QueryArchive("user:a", mamFilter{}, mamPaging{Max: 5, After: str("inconnu")}); ok {
				t.Fatal("identifiant RSM inconnu accepté")
			}
			// a server store (not full) keeps nothing of the user archive in memory once written
			srvStore, err := OpenStore(spec)
			if err != nil {
				t.Fatal(err)
			}
			defer srvStore.Close()
			if len(srvStore.Users["a"].Archive) != 0 {
				t.Fatal("archive chargée en mémoire")
			}
		})
	}
}
