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
	"sort"
	"strings"
)

type ServerRole struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Perms []string `json:"perms"`
}

// rights a role can give (administrators have them all, plus settings, backups, roles).
var rolePerms = []string{"users", "sessions", "reports", "rooms", "invites", "announce", "files", "emojis", "logs"}

func (srv *Server) serverRoles() []ServerRole {
	var out []ServerRole
	_ = json.Unmarshal([]byte(srv.setting("roles")), &out)
	return out
}

func (srv *Server) roleMembers() map[string]string {
	m := map[string]string{}
	_ = json.Unmarshal([]byte(srv.setting("role_members")), &m)
	return m
}

// perms: the rights of an account ("*" for an administrator).
func (srv *Server) perms(user string) map[string]bool {
	if srv.isAdmin(user) {
		return map[string]bool{"*": true}
	}
	out := map[string]bool{}
	id := srv.roleMembers()[user]
	if id == "" {
		return out
	}
	for _, r := range srv.serverRoles() {
		if r.ID == id {
			for _, p := range r.Perms {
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

func (srv *Server) roleName(user string) string {
	id := srv.roleMembers()[user]
	for _, r := range srv.serverRoles() {
		if r.ID == id {
			return r.Name
		}
	}
	return ""
}

// adminIQPerm: the right needed for each request of the administration ("" = administrators only,
// "any" = anyone with a role).
var adminIQPerm = map[string]string{
	"me": "any", "stats": "any", "daily": "any", "settings:get": "any", "verify-user": "users",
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
		return j.Domain == srv.domain && srv.can(j.Local, "rooms") && !srv.isAdmin(j.Local)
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
			re := E("role", nsAdmin, "id", r.ID, "name", r.Name, "perms", strings.Join(r.Perms, " "))
			var who []string
			for u, id := range members {
				if id == r.ID {
					who = append(who, u)
				}
			}
			sort.Strings(who)
			re.SetAttr("members", strings.Join(who, " "))
			res = append(res, re)
		}
		res = append(res, E("perms", nsAdmin).T(strings.Join(rolePerms, " ")))
		ok(res...)
	case q.Name == "role-save" && typ == "set":
		name := trimLen(q.Attr("name"), 40)
		if name == "" {
			s.SendElem(withErrorText(stanzaError(el, "modify", "bad-request"), "nom du rôle attendu"))
			return true
		}
		var perms []string
		for _, f := range strings.Fields(q.Attr("perms")) {
			if contains(rolePerms, f) && !contains(perms, f) {
				perms = append(perms, f)
			}
		}
		roles := srv.serverRoles()
		id := q.Attr("id")
		found := false
		for i := range roles {
			if roles[i].ID == id {
				roles[i].Name, roles[i].Perms, found = name, perms, true
			}
		}
		if !found {
			id = randID()
			roles = append(roles, ServerRole{ID: id, Name: name, Perms: perms})
		}
		srv.saveJSONSetting("roles", roles)
		act("rôle « " + name + " » : " + strings.Join(perms, ", "))
		srv.refreshAllRoles()
		ok(E("role", nsAdmin, "id", id))
	case q.Name == "role-delete" && typ == "set":
		roles := srv.serverRoles()
		for i, r := range roles {
			if r.ID == q.Attr("id") {
				srv.saveJSONSetting("roles", append(roles[:i:i], roles[i+1:]...))
				m := srv.roleMembers()
				for u, id := range m {
					if id == r.ID {
						delete(m, u)
					}
				}
				srv.saveJSONSetting("role_members", m)
				act("rôle supprimé : " + r.Name)
				break
			}
		}
		srv.refreshAllRoles()
		ok()
	case q.Name == "role-assign" && typ == "set":
		name, id := strings.ToLower(q.Attr("name")), q.Attr("role")
		if srv.store.Users[name] == nil {
			s.SendElem(withErrorText(stanzaError(el, "cancel", "item-not-found"), "compte inconnu"))
			return true
		}
		m := srv.roleMembers()
		if id == "" {
			delete(m, name)
		} else {
			okRole := false
			for _, r := range srv.serverRoles() {
				okRole = okRole || r.ID == id
			}
			if !okRole {
				s.SendElem(withErrorText(stanzaError(el, "cancel", "item-not-found"), "rôle inconnu"))
				return true
			}
			m[name] = id
		}
		srv.saveJSONSetting("role_members", m)
		act(name + " : rôle « " + map[bool]string{true: "aucun", false: srv.roleName(name)}[id == ""] + " »")
		srv.refreshAllRoles()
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
