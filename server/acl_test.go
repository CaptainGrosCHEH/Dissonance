package main

import "testing"

func TestACL(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{"alice": {Name: "alice"}, "bob": {Name: "bob"}, "carol": {Name: "carol"}}, Rooms: map[string]*Room{}}, true)
	srv.saveJSONSetting("roles", []ServerRole{
		{ID: everyoneRole, Name: "Tout le monde", Perms: []string{"view", "send", "voice", "speak", "create_groups"}},
		{ID: "vip", Name: "VIP", Perms: []string{"attach", "create_rooms"}},
		{ID: "muet", Name: "Muets", Perms: nil},
	})
	srv.saveJSONSetting("role_members", map[string]any{"bob": []string{"vip"}, "carol": "muet"}) // old format for carol
	room := &Room{Name: "annonces", Config: RoomConfig{Public: true, Category: "Info"}, Affiliations: map[string]string{"alice@x": "owner"}}
	room.init()
	srv.store.Rooms["annonces"] = room
	can := func(who, p string) bool { return srv.roomCan(room, who+"@x", p) }

	if !can("bob", "attach") || can("carol", "attach") || !can("carol", "send") {
		t.Fatal("droits des groupes")
	}
	if !srv.mayCreateChannel("bob@x") || srv.mayCreateChannel("carol@x") || !srv.mayCreateGroup("carol@x") {
		t.Fatal("création")
	}
	// category: only VIP may write
	srv.saveCategoryACLs(map[string]ACL{"Info": {everyoneRole: {"send": "deny"}, "vip": {"send": "allow"}}})
	if can("carol", "send") || !can("bob", "send") || !can("alice", "send") {
		t.Fatal("catégorie : seuls les VIP (et le propriétaire) écrivent")
	}
	// room rule over the category: the "Muets" group cannot even see it
	room.ACL = ACL{"muet": {"view": "deny"}}
	if can("carol", "view") || !can("bob", "view") {
		t.Fatal("salon : groupe masqué")
	}
	// one "allow" of another group wins over a "deny"
	srv.saveJSONSetting("role_members", map[string]any{"carol": []string{"muet", "vip"}, "bob": []string{"vip"}})
	room.ACL = ACL{"muet": {"view": "deny"}, "vip": {"view": "allow"}}
	if !can("carol", "view") {
		t.Fatal("autorisé l’emporte")
	}
	// people of other servers: the rights of "Tout le monde", and the rules for it
	if srv.roomCan(room, "eve@ailleurs", "send") || !srv.roomCan(room, "eve@ailleurs", "view") {
		t.Fatal("autre serveur")
	}
	// private groups: no rules
	g := &Room{Name: "g", Config: RoomConfig{MembersOnly: true, Category: "Info"}, ACL: ACL{everyoneRole: {"send": "deny"}}}
	g.init()
	if !srv.roomCan(g, "carol@x", "send") {
		t.Fatal("groupe privé")
	}
	if got := srv.roomPermsOf(room, "bob@x"); got != "view send attach voice speak" {
		t.Errorf("droits : %q", got)
	}
	// "everyone" always exists, even when not saved
	srv.saveJSONSetting("roles", []ServerRole{{ID: "vip", Name: "VIP"}})
	if rs := srv.serverRoles(); rs[0].ID != everyoneRole || !contains(rs[0].Perms, "send") {
		t.Errorf("%v", rs)
	}
}
