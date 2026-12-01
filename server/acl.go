// Permissions (ACL) of the rooms.
//
// Groups (roles.go) give rights to accounts: "Tout le monde" (every account, and people of other
// servers) and the groups made by the administration. Five rights of the community can be
// changed for a category of rooms and for one room, group by group: allowed, refused, or as
// above ("hérité"):
//
//	view   see the room (listed, can join; otherwise it is hidden and closed)
//	send   write messages
//	attach send files
//	voice  join the voice call
//	speak  talk in the voice call (otherwise: listen)
//
// Order: rights of the groups → category → room. At each level, the rule of "Tout le monde"
// applies first, then the other groups of the person (one "allowed" wins over "refused").
// Administrators, and the owners and admins of a room, keep every right in it. Private groups
// (members only) only follow the rights of the groups.
//
// Requests (namespace urn:xmppchat:acl:0):
//
//	to a room:            <acl/> (get / set with <rule group perm value='allow|deny|'/>)
//	to the rooms service: <acl category='…'/> (get / set)
//
// Room rules: owners and admins of the room, and the right "rooms"; category rules: right "rooms".
package main

import (
	"encoding/json"
	"strings"
)

const nsACL = "urn:xmppchat:acl:0"

// rights that can be changed per category and per room
var aclPerms = []string{"view", "send", "attach", "voice", "speak"}

// ACL: group -> right -> "allow" | "deny"
type ACL map[string]map[string]string

func (srv *Server) categoryACLs() map[string]ACL {
	m := map[string]ACL{}
	_ = json.Unmarshal([]byte(srv.setting("category_acl")), &m)
	return m
}

func (srv *Server) saveCategoryACLs(m map[string]ACL) {
	for k, v := range m {
		if len(v) == 0 {
			delete(m, k)
		}
	}
	srv.saveJSONSetting("category_acl", m)
}

// applyACL: one level of rules on a right (nil = no rule here).
func applyACL(acl ACL, groups []string, perm string) *bool {
	if acl == nil {
		return nil
	}
	var res *bool
	if v := acl[everyoneRole][perm]; v != "" {
		b := v == "allow"
		res = &b
	}
	anyAllow, anyDeny := false, false
	for _, g := range groups {
		if g == everyoneRole {
			continue
		}
		switch acl[g][perm] {
		case "allow":
			anyAllow = true
		case "deny":
			anyDeny = true
		}
	}
	if anyAllow {
		t := true
		return &t
	}
	if anyDeny {
		f := false
		return &f
	}
	return res
}

// roomCan: may this address do this in the room? srv.mu held.
func (srv *Server) roomCan(room *Room, bare, perm string) bool {
	j := ParseJID(bare)
	local := ""
	if j.Domain == srv.domain {
		local = j.Local
	}
	if local != "" && srv.isAdmin(local) {
		return true
	}
	if a := room.aff(bare); a == "owner" || a == "admin" {
		return true
	}
	groups := []string{everyoneRole}
	if local != "" {
		groups = append(groups, srv.roleMembers()[local]...)
	}
	allowed := srv.userCan(local, perm)
	if local == "" { // another server: the rights of "Tout le monde"
		allowed = false
		for _, r := range srv.serverRoles() {
			if r.ID == everyoneRole {
				allowed = contains(r.Perms, perm)
			}
		}
	}
	if room.Config.MembersOnly || !contains(aclPerms, perm) {
		return allowed
	}
	if c := strings.TrimSpace(room.Config.Category); c != "" {
		if v := applyACL(srv.categoryACLs()[c], groups, perm); v != nil {
			allowed = *v
		}
	}
	if v := applyACL(room.ACL, groups, perm); v != nil {
		allowed = *v
	}
	return allowed
}

// roomPermsOf: the rights of someone in a room, for the applications ("view send …").
func (srv *Server) roomPermsOf(room *Room, bare string) string {
	var out []string
	for _, p := range aclPerms {
		if srv.roomCan(room, bare, p) {
			out = append(out, p)
		}
	}
	return strings.Join(out, " ")
}

// aclChanged: rights changed (groups, rules): people who may no longer see a room leave it,
// voice rights are updated, the applications reload the room list. srv.mu held.
func (srv *Server) aclChanged() {
	srv.refreshAllRoles()
	for _, room := range srv.store.Rooms {
		for _, o := range room.sortedOccupants() {
			if !srv.roomCan(room, o.Bare, "view") {
				for _, sess := range o.Sessions {
					srv.leaveRoom(room, o, sess, []string{"321"})
				}
			}
		}
		if srv.relay != nil {
			roomJ, rm := srv.roomJID(room), room
			go srv.relay.updateSpeak(roomJ, func(bare string) bool {
				srv.mu.Lock()
				defer srv.mu.Unlock()
				return srv.canSpeakIn(rm, bare)
			})
		}
	}
	srv.announceRooms()
}

func (srv *Server) dropRoleFromACLs(id string) {
	for _, room := range srv.store.Rooms {
		delete(room.ACL, id)
	}
	m := srv.categoryACLs()
	for _, a := range m {
		delete(a, id)
	}
	srv.saveCategoryACLs(m)
}

func aclElem(acl ACL, srv *Server) *Elem {
	out := E("acl", nsACL)
	for _, r := range srv.serverRoles() {
		out.Add(E("group", nsACL, "id", r.ID, "name", r.Name, "color", r.Color))
	}
	for g, perms := range acl {
		for p, v := range perms {
			out.Add(E("rule", nsACL, "group", g, "perm", p, "value", v))
		}
	}
	return out
}

func parseACL(q *Elem, srv *Server) ACL {
	known := map[string]bool{}
	for _, r := range srv.serverRoles() {
		known[r.ID] = true
	}
	acl := ACL{}
	for _, it := range q.Children {
		g, p, v := it.Attr("group"), it.Attr("perm"), it.Attr("value")
		if it.Name != "rule" || !known[g] || !contains(aclPerms, p) || (v != "allow" && v != "deny") {
			continue
		}
		if acl[g] == nil {
			acl[g] = map[string]string{}
		}
		acl[g][p] = v
	}
	return acl
}

// roomACLIQ: rules of a room (srv.mu held).
func (srv *Server) roomACLIQ(s *Session, el, q *Elem, room *Room) {
	roomJ := srv.roomJID(room)
	a := room.aff(s.bare())
	if a != "owner" && a != "admin" && !srv.mayManageRooms(s.bare()) {
		s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
		return
	}
	if el.Attr("type") == "get" {
		s.SendElem(iqResult(el, roomJ).Add(aclElem(room.ACL, srv)))
		return
	}
	room.ACL = parseACL(q, srv)
	if len(room.ACL) == 0 {
		room.ACL = nil
	}
	srv.save()
	srv.audit(s.user, "permissions du salon "+room.Name+" modifiées")
	s.SendElem(iqResult(el, roomJ))
	srv.aclChanged()
}

// categoryACLIQ: rules of a category (rooms service, srv.mu held).
func (srv *Server) categoryACLIQ(s *Session, el, q *Elem) {
	cat := strings.TrimSpace(q.Attr("category"))
	if cat == "" || !srv.mayManageRooms(s.bare()) {
		s.SendElem(stanzaError(el, "auth", "forbidden"))
		return
	}
	m := srv.categoryACLs()
	if el.Attr("type") == "get" {
		s.SendElem(iqResult(el, srv.mucDomain).Add(aclElem(m[cat], srv)))
		return
	}
	m[cat] = parseACL(q, srv)
	srv.saveCategoryACLs(m)
	srv.audit(s.user, "permissions de la catégorie « "+cat+" » modifiées")
	s.SendElem(iqResult(el, srv.mucDomain))
	srv.aclChanged()
}
