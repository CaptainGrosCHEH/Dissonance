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
	if srv.setting("room_creation") != "staff" {
		return true
	}
	l := localOf(bare, srv.domain)
	return l != "" && (srv.isAdmin(l) || srv.can(l, "rooms") || srv.can(l, "reports"))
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
