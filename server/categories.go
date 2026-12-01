// Groups of rooms ("catégories"), like the folders of the channel list of other chat apps.
// A room belongs to a category through its configuration (RoomConfig.Category); the order of the
// categories is kept in the setting "room_categories" (JSON list). Requests to the rooms service
// (namespace urn:xmppchat:rooms):
//
//	<categories/> (get): the ordered list — everyone;
//	<categories><item name='…'/>…</categories> (set): the new list (order, new ones, deleted ones —
//	  the rooms of a deleted category go back to "no category");
//	<rename from='…' to='…'/> (set); <move room='jid' category='…' [before='jid']/> (set).
//
// Changes are made by administrators and moderators (right "rooms"), and announced to everyone.
package main

import (
	"encoding/json"
	"strings"
)

func (srv *Server) roomCategories() []string {
	var list []string
	_ = json.Unmarshal([]byte(srv.setting("room_categories")), &list)
	return list
}

func (srv *Server) saveCategories(list []string) {
	seen := map[string]bool{}
	out := []string{}
	for _, c := range list {
		c = trimLen(strings.TrimSpace(c), 40)
		if c != "" && !seen[strings.ToLower(c)] && len(out) < 100 {
			seen[strings.ToLower(c)] = true
			out = append(out, c)
		}
	}
	b, _ := json.Marshal(out)
	srv.setSetting("room_categories", string(b))
}

// mayManageRooms: administrators and moderators (right "rooms"). srv.mu held.
func (srv *Server) mayManageRooms(bare string) bool {
	l := localOf(bare, srv.domain)
	return l != "" && (srv.isAdmin(l) || srv.can(l, "rooms"))
}

func (srv *Server) categoriesIQ(s *Session, el, q *Elem) {
	res := iqResult(el, srv.mucDomain)
	if el.Attr("type") == "get" && q.Name == "categories" {
		out := E("categories", nsRoomsChanged)
		for _, c := range srv.roomCategories() {
			out.Add(E("item", nsRoomsChanged, "name", c))
		}
		if srv.mayManageRooms(s.bare()) {
			out.SetAttr("manage", "1")
		}
		s.SendElem(res.Add(out))
		return
	}
	if el.Attr("type") != "set" || !srv.mayManageRooms(s.bare()) {
		s.SendElem(stanzaError(el, "auth", "forbidden"))
		return
	}
	switch q.Name {
	case "categories":
		var list []string
		for _, it := range q.Children {
			if it.Name == "item" {
				list = append(list, it.Attr("name"))
			}
		}
		srv.saveCategories(list)
		keep := map[string]bool{}
		for _, c := range srv.roomCategories() {
			keep[c] = true
		}
		acls := srv.categoryACLs()
		for c := range acls {
			if !keep[c] {
				delete(acls, c)
			}
		}
		srv.saveCategoryACLs(acls)
		for _, r := range srv.store.Rooms {
			if r.Config.Category != "" && !keep[r.Config.Category] && !r.Config.MembersOnly {
				r.Config.Category = ""
			}
		}
		srv.audit(s.user, "catégories de salons modifiées")
	case "rename":
		from, to := strings.TrimSpace(q.Attr("from")), trimLen(strings.TrimSpace(q.Attr("to")), 40)
		if from == "" || to == "" {
			s.SendElem(stanzaError(el, "modify", "bad-request"))
			return
		}
		list := srv.roomCategories()
		for i, c := range list {
			if c == from {
				list[i] = to
			}
		}
		srv.saveCategories(list)
		for _, r := range srv.store.Rooms {
			if r.Config.Category == from {
				r.Config.Category = to
			}
		}
		if acls := srv.categoryACLs(); acls[from] != nil {
			acls[to] = acls[from]
			delete(acls, from)
			srv.saveCategoryACLs(acls)
		}
		srv.audit(s.user, "catégorie « "+from+" » renommée en « "+to+" »")
	case "move":
		room := srv.store.Rooms[strings.ToLower(ParseJID(q.Attr("room")).Local)]
		if room == nil || room.Config.MembersOnly {
			s.SendElem(stanzaError(el, "cancel", "item-not-found"))
			return
		}
		cat := trimLen(strings.TrimSpace(q.Attr("category")), 40)
		room.Config.Category = cat
		if cat != "" && !contains(srv.roomCategories(), cat) {
			srv.saveCategories(append(srv.roomCategories(), cat))
		}
	default:
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
		return
	}
	srv.save()
	s.SendElem(res)
	srv.aclChanged() // a room moved to another category may follow other rules
}
