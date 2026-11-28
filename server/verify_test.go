package main

import (
	"strings"
	"testing"
	"time"
)

func TestSignupEmail(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	srv.store.Users["ann"] = &User{Name: "ann", Security: &UserSecurity{Email: "ann@exemple.fr"}}
	for in, want := range map[string]string{
		"bob@exemple.fr": "", "Bob.Martin@Sous.Exemple.fr": "", "pas-une-adresse": "invalide",
		"x <bob@exemple.fr>": "invalide", "ANN@exemple.fr": "déjà utilisée",
	} {
		_, err := srv.checkSignupEmail(in)
		if (want == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), want)) {
			t.Errorf("%q : %v", in, err)
		}
	}
	srv.setListSetting("email_domains", []string{"exemple.fr"})
	if _, err := srv.checkSignupEmail("bob@ailleurs.org"); err == nil {
		t.Error("domaine non autorisé accepté")
	}
	if e, err := srv.checkSignupEmail("bob@sous.exemple.fr"); err != nil || e != "bob@sous.exemple.fr" {
		t.Errorf("sous-domaine : %q %v", e, err)
	}
	if got := maskEmail("dora@exemple.fr"); got != "d…a@exemple.fr" {
		t.Errorf("maskEmail = %q", got)
	}
}

func TestPurgeUnverified(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	old := time.Now().Add(-8 * 24 * time.Hour).UTC().Format(time.RFC3339)
	recent := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	srv.store.Users["old"] = &User{Name: "old", Roster: map[string]*RosterItem{}, Security: &UserSecurity{Unverified: true, VerifySent: old}}
	srv.store.Users["new"] = &User{Name: "new", Roster: map[string]*RosterItem{}, Security: &UserSecurity{Unverified: true, VerifySent: recent}}
	srv.store.Users["ok"] = &User{Name: "ok", Roster: map[string]*RosterItem{}, Security: &UserSecurity{VerifySent: ""}}
	srv.purgeUnverified()
	if srv.store.Users["old"] != nil || srv.store.Users["new"] == nil || srv.store.Users["ok"] == nil {
		t.Fatalf("purge : %v %v %v", srv.store.Users["old"] != nil, srv.store.Users["new"] != nil, srv.store.Users["ok"] != nil)
	}
	if !srv.unverified("new") || srv.unverified("ok") {
		t.Fatal("unverified()")
	}
	confirmAccount(srv.store.Users["new"])
	if srv.unverified("new") {
		t.Fatal("confirmAccount")
	}
}
