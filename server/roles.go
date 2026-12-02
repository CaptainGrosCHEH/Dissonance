package main

// Server roles: besides administrators (all rights), the administration can define roles with
// part of the rights (e.g. "Modérateur" = reports + connections + all the rooms) and give them
// to accounts. Settings "roles" (list) and "role_members" (account -> role).
//
//   get <me/>                 my rights (admin, list of permissions)
//   get <roles/>              roles and who has them        (administrators)
//   set <role-save id name><perm>…</perm></role-save>   <role-delete id/>   <role-assign name role/>

import (
	"encoding/json"
	"regexp"
	"sort"
	"strings"
)

var colorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func removeString(list []string, v string) []string {
	out := list[:0:0]
	for _, x := range list {
		if x != v {
			out = append(out, x)
		}
	}
	return out
}

type ServerRole struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Color string   `json:"color,omitempty"`
	Perms []string `json:"perms"`
}

// rights of administration a group can give (administrators have them all, plus settings,
// backups, groups). "moderate": moderator in every public room.
var rolePerms = []string{"moderate", "rooms", "users", "sessions", "reports", "invites", "announce", "files", "emojis", "logs"}

// rights of the community, given to everyone by the group "Tout le monde" (acl.go)
var communityPerms = []string{"view", "send", "attach", "voice", "speak", "create_rooms", "create_groups", "invite"}

const everyoneRole = "everyone"

func (srv *Server) serverRoles() []ServerRole {
	var out []ServerRole
	_ = json.Unmarshal([]byte(srv.setting("roles")), &out)
	for _, r := range out {
		if r.ID == everyoneRole {
			return out
		}
	}
	// the group of every account, created with the usual rights
	ev := ServerRole{ID: everyoneRole, Name: "Tout le monde", Perms: []string{"view", "send", "attach", "voice", "speak", "create_groups", "invite"}}
	if srv.setting("room_creation") != "staff" {
		ev.Perms = append(ev.Perms, "create_rooms")
	}
	return append([]ServerRole{ev}, out...)
}

// roleMembers: account -> its groups (older servers kept one group per account).
func (srv *Server) roleMembers() map[string][]string {
	raw := map[string]json.RawMessage{}
	_ = json.Unmarshal([]byte(srv.setting("role_members")), &raw)
	m := map[string][]string{}
	for u, v := range raw {
		var list []string
		if json.Unmarshal(v, &list) != nil {
			var one string
			if json.Unmarshal(v, &one) == nil && one != "" {
				list = []string{one}
			}
		}
		if len(list) > 0 {
			m[u] = list
		}
	}
	return m
}

// userRoles: the groups of an account, "Tout le monde" first.
func (srv *Server) userRoles(user string) []ServerRole {
	mine := map[string]bool{everyoneRole: true}
	for _, id := range srv.roleMembers()[user] {
		mine[id] = true
	}
	var out []ServerRole
	for _, r := range srv.serverRoles() {
		if mine[r.ID] {
			out = append(out, r)
		}
	}
	return out
}

// perms: the rights of administration of an account ("*" for an administrator).
func (srv *Server) perms(user string) map[string]bool {
	if srv.isAdmin(user) {
		return map[string]bool{"*": true}
	}
	out := map[string]bool{}
	for _, r := range srv.userRoles(user) {
		for _, p := range r.Perms {
			if contains(rolePerms, p) {
				out[p] = true
			}
		}
	}
	return out
}

func (srv *Server) can(user, perm string) bool {
	p := srv.perms(user)
	return p["*"] || (perm != "" && p[perm])
}

// userCan: a right of the community (view, send…), from the groups of the account.
func (srv *Server) userCan(user, perm string) bool {
	if user != "" && srv.isAdmin(user) {
		return true
	}
	for _, r := range srv.userRoles(user) {
		if contains(r.Perms, perm) {
			return true
		}
	}
	return false
}

func (srv *Server) roleName(user string) string {
	var names []string
	for _, r := range srv.userRoles(user) {
		if r.ID != everyoneRole {
			names = append(names, r.Name)
		}
	}
	return strings.Join(names, ", ")
}

// adminIQPerm: the right needed for each request of the administration ("" = administrators only,
// "any" = anyone with a role).
var adminIQPerm = map[string]string{
	"me": "any", "stats": "any", "role-move": "", "daily": "any", "settings:get": "any", "verify-user": "users",
	"users": "users", "create-user": "users", "set-password": "users", "disable-user": "users", "kick-user": "users", "reset-2fa": "users",
	"sessions": "sessions", "kick-session": "sessions",
	"reports": "reports", "report-close": "reports",
	"rooms": "rooms", "delete-room": "rooms", "set-room": "rooms",
	"invites": "invites", "invite-create": "invites", "invite-delete": "invites", "lockdown": "users",
	"announce":      "announce",
	"delete-upload": "files", "files": "files", "file-delete": "files", "set-quota": "files", "files-recount": "files",
	"logs": "logs", "audit": "logs",
}

// settings a role may change (the others: administrators only)
var settingPerm = map[string]string{"upload_days": "files", "user_emoji": "emojis", "gif_provider": "emojis", "gif_key": "emojis", "gif_url": "emojis"}

// adminAllowed: may this account make this administration request?
func (srv *Server) adminAllowed(user string, q *Elem, typ string) bool {
	p := srv.perms(user)
	if p["*"] {
		return true
	}
	if len(p) == 0 {
		return false
	}
	key := q.Name
	if q.Name == "settings" {
		if typ == "get" {
			return true
		}
		// only the settings of their rights, nothing else
		if q.Attr("registration") != "" || q.Attr("max-upload-mb") != "" || q.Attr("quota-mb") != "" || q.Child("motd", "") != nil {
			return false
		}
		for _, c := range q.Children {
			if c.Name == "setting" && !p[settingPerm[c.Attr("name")]] {
				return false
			}
		}
		return true
	}
	need, known := adminIQPerm[key]
	if !known || need == "" {
		return false
	}
	return need == "any" || p[need]
}

// global room moderators: an account with the "rooms" right moderates every room (as a room admin).
func (srv *Server) installRoomModerators() {
	globalRoomModerator = func(bare string) bool {
		j := ParseJID(bare)
		return j.Domain == srv.domain && (srv.can(j.Local, "rooms") || srv.can(j.Local, "moderate")) && !srv.isAdmin(j.Local)
	}
}

var globalRoomModerator = func(string) bool { return false }

func (srv *Server) handleRolesIQ(s *Session, el, q *Elem, act func(string)) bool {
	typ := el.Attr("type")
	ok := func(children ...*Elem) { s.SendElem(iqResult(el, srv.domain).Add(E(q.Name, nsAdmin).Add(children...))) }
	switch {
	case q.Name == "me" && typ == "get":
		p := srv.perms(s.user)
		var list []string
		for k := range p {
			list = append(list, k)
		}
		sort.Strings(list)
		ok(E("perms", nsAdmin, "admin", boolStr(p["*"]), "role", srv.roleName(s.user)).T(strings.Join(list, " ")))
	case q.Name == "roles" && typ == "get":
		var res []*Elem
		members := srv.roleMembers()
		for _, r := range srv.serverRoles() {
			re := E("role", nsAdmin, "id", r.ID, "name", r.Name, "perms", strings.Join(r.Perms, " "), "color", r.Color)
			var who []string
			for u, ids := range members {
				if contains(ids, r.ID) {
					who = append(who, u)
				}
			}
			sort.Strings(who)
			re.SetAttr("members", strings.Join(who, " "))
			res = append(res, re)
		}
		res = append(res, E("perms", nsAdmin).T(strings.Join(rolePerms, " ")), E("community", nsAdmin).T(strings.Join(communityPerms, " ")))
		ok(res...)
	case q.Name == "role-save" && typ == "set":
		name := trimLen(strings.TrimSpace(q.Attr("name")), 40)
		id := q.Attr("id")
		if name == "" {
			s.SendElem(withErrorText(stanzaError(el, "modify", "bad-request"), "nom du groupe attendu"))
			return true
		}
		var perms []string
		for _, f := range strings.Fields(q.Attr("perms")) {
			if (contains(rolePerms, f) || contains(communityPerms, f)) && !contains(perms, f) {
				perms = append(perms, f)
			}
		}
		color := q.Attr("color")
		if color != "" && !colorRe.MatchString(color) {
			color = ""
		}
		roles := srv.serverRoles()
		found := false
		for i := range roles {
			if roles[i].ID == id {
				if id == everyoneRole { // its rights only: no administration for everybody
					var keep []string
					for _, p := range perms {
						if contains(communityPerms, p) {
							keep = append(keep, p)
						}
					}
					perms, name = keep, roles[i].Name
				}
				roles[i].Name, roles[i].Perms, roles[i].Color, found = name, perms, color, true
			}
		}
		if !found {
			id = randID()
			roles = append(roles, ServerRole{ID: id, Name: name, Perms: perms, Color: color})
		}
		srv.saveJSONSetting("roles", roles)
		act("groupe « " + name + " » : " + strings.Join(perms, ", "))
		srv.aclChanged()
		ok(E("role", nsAdmin, "id", id))
	case q.Name == "role-move" && typ == "set": // order of the groups (up / down)
		roles := srv.serverRoles()
		for i, r := range roles {
			if r.ID != q.Attr("id") || r.ID == everyoneRole {
				continue
			}
			j := i - 1
			if q.Attr("dir") == "down" {
				j = i + 1
			}
			if j >= 1 && j < len(roles) {
				roles[i], roles[j] = roles[j], roles[i]
				srv.saveJSONSetting("roles", roles)
			}
			break
		}
		ok()
	case q.Name == "role-delete" && typ == "set":
		roles := srv.serverRoles()
		for i, r := range roles {
			if r.ID == q.Attr("id") && r.ID != everyoneRole {
				srv.saveJSONSetting("roles", append(roles[:i:i], roles[i+1:]...))
				m := srv.roleMembers()
				for u, ids := range m {
					m[u] = removeString(ids, r.ID)
				}
				srv.saveJSONSetting("role_members", m)
				srv.dropRoleFromACLs(r.ID)
				act("groupe supprimé : " + r.Name)
				break
			}
		}
		srv.aclChanged()
		ok()
	case q.Name == "role-assign" && typ == "set":
		// add='1' / add='0' with role: one group; role='' : no group at all
		name, id := strings.ToLower(q.Attr("name")), q.Attr("role")
		if srv.store.Users[name] == nil {
			s.SendElem(withErrorText(stanzaError(el, "cancel", "item-not-found"), "compte inconnu"))
			return true
		}
		m := srv.roleMembers()
		switch {
		case id == "":
			delete(m, name)
		case id == everyoneRole:
			s.SendElem(withErrorText(stanzaError(el, "modify", "bad-request"), "tout le monde est déjà dans ce groupe"))
			return true
		default:
			okRole := false
			for _, r := range srv.serverRoles() {
				okRole = okRole || r.ID == id
			}
			if !okRole {
				s.SendElem(withErrorText(stanzaError(el, "cancel", "item-not-found"), "groupe inconnu"))
				return true
			}
			if q.Attr("add") == "0" {
				m[name] = removeString(m[name], id)
			} else if !contains(m[name], id) {
				m[name] = append(m[name], id)
			}
		}
		if len(m[name]) == 0 {
			delete(m, name)
		}
		srv.saveJSONSetting("role_members", m)
		act(name + " : groupes « " + map[bool]string{true: "aucun", false: srv.roleName(name)}[len(m[name]) == 0] + " »")
		srv.aclChanged()
		ok()
	default:
		return false
	}
	return true
}

// refreshAllRoles: room roles follow the server roles (global moderators).
func (srv *Server) refreshAllRoles() {
	for _, room := range srv.store.Rooms {
		changed := false
		for _, o := range room.occupants {
			if r := room.roleOf(o.Bare); r != o.Role {
				changed = true
			}
		}
		if changed {
			srv.refreshRoles(room)
		}
	}
}
