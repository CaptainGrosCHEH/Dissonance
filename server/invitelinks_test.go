package main

import (
	"testing"
	"time"
)

func TestInviteLinks(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	srv.store.Rooms["groupe"] = &Room{Name: "groupe", Config: RoomConfig{Name: "Groupe", MembersOnly: true}, Affiliations: map[string]string{"bad@x": "outcast"}}
	srv.saveInvites([]Invite{
		{Token: "libre", Unlimited: true},
		{Token: "un", Uses: 1, Room: "groupe"},
		{Token: "vieux", Unlimited: true, Expires: time.Now().Add(-time.Minute).Format(time.RFC3339)},
	})
	// no limit of uses
	for _, u := range []string{"a", "b", "c"} {
		if !srv.useInvite("libre", u) {
			t.Fatal("lien sans limite refusé")
		}
	}
	// expired, even without limit
	if srv.useInvite("vieux", "d") {
		t.Fatal("lien expiré accepté")
	}
	// a private group: membership given, one use per account, then used up for the others
	room, err := srv.redeemInvite("un", "alice")
	if err != nil || room == nil || room.Affiliations["alice@x"] != "member" {
		t.Fatalf("groupe : %v %v", room, err)
	}
	if _, err := srv.redeemInvite("un", "alice"); err != nil {
		t.Fatalf("la même personne peut rouvrir son lien : %v", err)
	}
	if _, err := srv.redeemInvite("un", "bob"); err == nil {
		t.Fatal("lien à usage unique réutilisé")
	}
	// banned from the room
	srv.saveInvites(append(srv.invites(), Invite{Token: "deux", Unlimited: true, Room: "groupe"}))
	if _, err := srv.redeemInvite("deux", "bad"); err == nil {
		t.Fatal("personne bannie admise par un lien")
	}
	if c := inviteCode(); len(c) != 10 {
		t.Fatalf("code : %q", c)
	}
}
