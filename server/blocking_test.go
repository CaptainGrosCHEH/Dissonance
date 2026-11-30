package main

import "testing"

func TestBlocks(t *testing.T) {
	u := &User{Name: "alice", Security: &UserSecurity{Blocked: []string{"bob@x", "spam.example"}}}
	for j, want := range map[string]bool{"bob@x": true, "bob@x/phone": true, "carol@x": false, "eve@spam.example/a": true, "spam.example": true, "bob@y": false} {
		if got := blocks(u, ParseJID(j)); got != want {
			t.Errorf("%s : %v", j, got)
		}
	}
	if blocks(&User{Name: "z"}, ParseJID("bob@x")) {
		t.Error("liste vide")
	}
	q := E("block", nsBlocking).Add(E("item", nsBlocking, "jid", "Bob@X/res"), E("item", nsBlocking, "jid", "spam.example"), E("item", nsBlocking, "jid", ""))
	items := blockItems(q)
	if len(items) != 2 || items[0] != "bob@x" || items[1] != "spam.example" {
		t.Errorf("%v", items)
	}
}
