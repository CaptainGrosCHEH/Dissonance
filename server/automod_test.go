package main

import (
	"strings"
	"testing"
	"time"
)

func TestAutomod(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	room := &Room{Name: "general"}
	room.init()
	o := &Occupant{Bare: "bob@x", Nick: "bob", Role: "participant"}
	msg := func(body string) *Elem {
		return E("message", nsClient, "type", "groupchat").Add(E("body", nsClient).T(body))
	}
	check := func(body string) string { return srv.automodCheck(room, o, msg(body)) }
	if err := srv.applyAdminSetting("automod_words", "patate\ncon*\ngros mot"); err != nil {
		t.Fatal(err)
	}
	if check("PATATE !") != "" {
		t.Error("désactivé : rien n’est bloqué")
	}
	srv.setSetting("automod", "1")
	for body, blocked := range map[string]bool{
		"PÂTATE !": true, "une p4t4te": true, "connard": true, "Bonjour": false, "les patates": false,
		"un gros   mot ici": true, "gros": false, "économie": false, "c'est conne": true,
	} {
		if got := check(body) != ""; got != blocked {
			t.Errorf("%q : bloqué=%v", body, got)
		}
	}
	srv.setSetting("automod_max_links", "1")
	if check("https://a.fr et www.b.fr") == "" || check("voir https://a.fr") != "" {
		t.Error("limite de liens")
	}
	srv.setSetting("automod_max_mentions", "2")
	if check("@a @b @c") == "" || check("@a @b") != "" {
		t.Error("limite de mentions")
	}
	// recent account: no links for 60 minutes
	srv.store.Users["bob"] = &User{Name: "bob", Security: &UserSecurity{Created: time.Now().UTC().Format(time.RFC3339)}}
	srv.setSetting("automod_new_minutes", "60")
	if !strings.Contains(check("https://a.fr"), "récents") || check("salut") != "" {
		t.Error("comptes récents")
	}
	// repetition
	srv.setSetting("automod_duplicates", "1")
	if check("coucou") != "" || check("Coucou") != "" || check("coucou") == "" {
		t.Error("message répété")
	}
	// mute action
	srv.setSetting("automod_action", "mute")
	check("patate")
	if !room.muted("bob@x") {
		t.Error("muet")
	}
	// exemptions
	o2 := &Occupant{Bare: "mod@x", Nick: "mod", Role: "moderator"}
	if srv.automodCheck(room, o2, msg("patate")) != "" {
		t.Error("modérateur exempté")
	}
	// encrypted: no word filter
	enc := msg("patate")
	enc.Add(E("encrypted", nsOMEMO))
	o3 := &Occupant{Bare: "eve@x", Nick: "eve", Role: "participant"}
	if srv.automodCheck(room, o3, enc) != "" {
		t.Error("message chiffré")
	}
}

func TestAntiRaid(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	srv.setSetting("automod_raid", "3")
	for i := 0; i < 3; i++ {
		srv.noteSignup()
	}
	if srv.lockedDown() {
		t.Fatal("3 inscriptions : pas encore")
	}
	srv.noteSignup()
	if !srv.lockedDown() {
		t.Fatal("4e inscription : verrouillé")
	}
	srv.setLockdown(0)
	if srv.lockedDown() {
		t.Fatal("déverrouillé")
	}
	srv.setLockdown(-1)
	if !srv.lockedDown() {
		t.Fatal("verrouillé jusqu’à nouvel ordre")
	}
}
