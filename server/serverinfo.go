// Identity of the server (Administration → Paramètres généraux): name, description and icon.
// Shown in the applications, and shared with other servers: Dissonance adds a form
// (XEP-0128, FORM_TYPE urn:xmppchat:server-info:0) to the disco#info of its domain and of its
// rooms service, so another Dissonance server's users see this icon next to its rooms.
//
// Who may create public rooms ("room_creation"): everyone (default) or only the staff —
// administrators and server roles with the right "rooms" or "reports". Others can still create
// private groups.
package main

import "strings"

const nsServerInfo = "urn:xmppchat:server-info:0"

func (srv *Server) serverName() string {
	if n := strings.TrimSpace(srv.setting("server_name")); n != "" {
		return n
	}
	return srv.domain
}

// serverIconURL: absolute address of the icon, "" when none.
func (srv *Server) serverIconURL() string {
	if f := srv.setting("server_icon"); f != "" && validEmojiFile.MatchString(f) {
		return srv.publicURL + "/emojis/" + f
	}
	return ""
}

// serverInfoForm: the XEP-0128 extension of disco#info (srv.mu held).
func (srv *Server) serverInfoForm() *Elem {
	return E("x", nsData, "type", "result").Add(
		dataField("FORM_TYPE", "hidden", "", nsServerInfo),
		dataField("name", "text-single", "Nom", srv.serverName()),
		dataField("description", "text-single", "Description", srv.setting("server_description")),
		dataField("icon", "text-single", "Icône", srv.serverIconURL()),
		dataField("web", "text-single", "Adresse web", srv.publicURL),
		dataField("software", "text-single", "Logiciel", "Dissonance "+appVersion),
	)
}

// mayCreateChannel: may this account create public rooms? (srv.mu held)
func (srv *Server) mayCreateChannel(bare string) bool {
	l := localOf(bare, srv.domain)
	return l != "" && (srv.userCan(l, "create_rooms") || srv.can(l, "rooms"))
}

// mayCreateGroup: may this account create private groups? (srv.mu held)
func (srv *Server) mayCreateGroup(bare string) bool {
	l := localOf(bare, srv.domain)
	return l != "" && (srv.userCan(l, "create_groups") || srv.can(l, "rooms"))
}

// myPermsForm: the rights of the community of the one asking, for the applications (disco#info).
func (srv *Server) myPermsForm(user string) *Elem {
	var list []string
	for _, p := range communityPerms {
		if srv.userCan(user, p) {
			list = append(list, p)
		}
	}
	return E("x", nsData, "type", "result").Add(
		dataField("FORM_TYPE", "hidden", "", "urn:xmppchat:my-perms:0"),
		dataField("perms", "text-single", "Mes droits", strings.Join(list, " ")))
}

// formMakesChannel: would this configuration form leave the room public and open?
func formMakesChannel(c RoomConfig, x *Elem) bool {
	pub, members := c.Public, c.MembersOnly
	for _, f := range x.Children {
		v := f.ChildText("value", nsData)
		b := v == "1" || v == "true"
		switch f.Attr("var") {
		case "muc#roomconfig_publicroom":
			pub = b
		case "muc#roomconfig_membersonly":
			members = b
		}
	}
	return pub && !members
}

// welcomeRoom: where new members and first logins arrive ("" = the first text room of the list).
func (srv *Server) welcomeRoom() string {
	if r := srv.store.Rooms[srv.setting("welcome_room")]; r != nil && r.Config.Public && !r.Config.MembersOnly {
		return srv.roomJID(r)
	}
	return ""
}
