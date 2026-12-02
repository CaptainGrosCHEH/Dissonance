package main

// Server administration (namespace urn:xmppchat:admin:0, IQ to the server domain), used by the
// "Administration" section of the web app. Only accounts listed with -admins (or made admins from
// the interface) can use it.
//
//   get  <stats/>                       figures of the server
//   get  <users q="" offset="" max=""/>  accounts
//   set  <create-user name password admin?/>  <delete-user name/>  <set-password name password/>
//   set  <disable-user name on/>  <kick-user name/>  <set-admin name on/>
//   get  <rooms/>                        every room;  set <delete-room name/>  <set-room name public? voice? title?/>
//   get  <settings/>  set <settings registration motd max-upload-mb quota-mb/>
//   set  <announce text/>                message to everyone (connected now, and later by offline storage)
//   set  <delete-upload url/>            removes a shared file
//   get  <logs/>                         recent server log lines
//   get  <backup-token/>                 one-time link to download a full backup (JSON)

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const nsAdmin = "urn:xmppchat:admin:0"

var startedAt = time.Now()

// ---------- settings changed from the interface (persisted with the data) ----------

func (srv *Server) setting(name string) string {
	if srv.store.Settings == nil {
		return ""
	}
	return srv.store.Settings[name]
}

func (srv *Server) setSetting(name, value string) {
	if srv.store.Settings == nil {
		srv.store.Settings = map[string]string{}
	}
	if value == "" {
		delete(srv.store.Settings, name)
	} else {
		srv.store.Settings[name] = value
	}
	srv.save()
}

func (srv *Server) listSetting(name string) []string {
	var out []string
	_ = json.Unmarshal([]byte(srv.setting(name)), &out)
	return out
}

func (srv *Server) setListSetting(name string, list []string) {
	sort.Strings(list)
	if len(list) == 0 {
		srv.setSetting(name, "")
		return
	}
	b, _ := json.Marshal(list)
	srv.setSetting(name, string(b))
}

func (srv *Server) isAdmin(user string) bool {
	return contains(srv.admins, user) || contains(srv.listSetting("admins"), user)
}

func (srv *Server) isDisabled(user string) bool { return contains(srv.listSetting("disabled"), user) }

// registrationMode: open, captcha (a question against robots), invite (code required) or
// closed; the -register flag unless changed from the interface.
func (srv *Server) registrationMode() string {
	switch m := srv.setting("registration"); m {
	case "open", "closed", "captcha", "invite":
		return m
	}
	if srv.allowRegister {
		return "open"
	}
	return "closed"
}

func (srv *Server) registrationOpen() bool { return srv.registrationMode() != "closed" }

// applyUploadSettings: upload limits changed from the interface override the flags.
func (srv *Server) applyUploadSettings() {
	if srv.upload == nil {
		return
	}
	if v, err := strconv.ParseInt(srv.setting("max_upload_mb"), 10, 64); err == nil && v > 0 {
		srv.upload.maxSize = v << 20
	} else {
		srv.upload.maxSize = srv.upload.defMaxSize
	}
	if v, err := strconv.ParseInt(srv.setting("quota_mb"), 10, 64); err == nil && v >= 0 {
		srv.upload.quota = v << 20
	} else {
		srv.upload.quota = srv.upload.defQuota
	}
}

// ---------- recent log lines ----------

type logRing struct {
	mu    sync.Mutex
	lines []string
	part  string
}

var serverLog = &logRing{}

func (l *logRing) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.part += string(p)
	for {
		i := strings.IndexByte(l.part, '\n')
		if i < 0 {
			break
		}
		l.lines = append(l.lines, l.part[:i])
		l.part = l.part[i+1:]
	}
	if len(l.lines) > 1000 {
		l.lines = append([]string(nil), l.lines[len(l.lines)-1000:]...)
	}
	return len(p), nil
}

func (l *logRing) recent() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}

func installLogRing() { log.SetOutput(io.MultiWriter(os.Stderr, serverLog)) }

// ---------- backup download ----------

var backupTokens = struct {
	sync.Mutex
	m map[string]time.Time
}{m: map[string]time.Time{}}

func (srv *Server) handleBackupHTTP(w http.ResponseWriter, r *http.Request) {
	tok := r.URL.Query().Get("token")
	backupTokens.Lock()
	exp, ok := backupTokens.m[tok]
	delete(backupTokens.m, tok)
	backupTokens.Unlock()
	if !ok || time.Now().After(exp) {
		http.Error(w, "lien expiré", http.StatusForbidden)
		return
	}
	srv.mu.Lock()
	persistent := map[string]*Room{}
	for k, rm := range srv.store.Rooms {
		if rm.Config.Persistent {
			persistent[k] = rm
		}
	}
	data, err := json.Marshal(struct {
		Users    map[string]*User  `json:"users"`
		Rooms    map[string]*Room  `json:"rooms"`
		Settings map[string]string `json:"settings,omitempty"`
	}{srv.store.Users, persistent, srv.store.Settings})
	db := srv.store.sql
	if db != nil {
		srv.flushStore()
	}
	srv.mu.Unlock()
	if err == nil && db != nil {
		// SQL: the archives are in the database, not in memory
		var full struct {
			Users    map[string]*User  `json:"users"`
			Rooms    map[string]*Room  `json:"rooms"`
			Settings map[string]string `json:"settings,omitempty"`
		}
		var arc map[string][]ArchivedMsg
		if err = json.Unmarshal(data, &full); err == nil {
			arc, err = db.AllArchives()
		}
		if err == nil {
			for n, u := range full.Users {
				u.Archive = arc["user:"+n]
			}
			for n, r := range full.Rooms {
				r.History = arc["room:"+n]
			}
			data, err = json.Marshal(full)
		}
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="sauvegarde-%s-%s.json"`, srv.domain, time.Now().Format("2006-01-02")))
	w.Write(data)
}

// ---------- IQ ----------

func (srv *Server) adminDisco(user string) bool { return srv.isAdmin(user) }

func (srv *Server) handleAdminIQ(s *Session, el *Elem, q *Elem) {
	typ := el.Attr("type")
	// an application password (XMPP app) gives no access to the administration
	if !srv.adminAllowed(s.user, q, typ) || s.appPass != "" {
		s.SendElem(stanzaError(el, "auth", "forbidden"))
		return
	}
	// role holders (not administrators) never act on administrators or on other role holders:
	// otherwise a moderator with the "users" right could take over an administrator account
	// (new password, 2FA removed) or create a new administrator.
	if !srv.isAdmin(s.user) {
		target := strings.ToLower(q.Attr("name"))
		switch q.Name {
		case "set-password", "disable-user", "kick-user", "reset-2fa", "kick-session", "set-quota", "delete-user":
			if target != "" && target != s.user && (srv.isAdmin(target) || len(srv.perms(target)) > 0) {
				s.SendElem(withErrorText(stanzaError(el, "auth", "forbidden"), "Réservé aux administrateurs pour ce compte."))
				return
			}
		case "create-user":
			if q.Attr("admin") == "1" {
				s.SendElem(withErrorText(stanzaError(el, "auth", "forbidden"), "Seul un administrateur crée un administrateur."))
				return
			}
		}
	}
	ok := func(children ...*Elem) { s.SendElem(iqResult(el, srv.domain).Add(E(q.Name, nsAdmin).Add(children...))) }
	bad := func(cond, text string) {
		e := stanzaError(el, "modify", cond)
		if text != "" {
			if er := e.Child("error", ""); er != nil {
				er.Add(E("text", nsStanzas).T(text))
			}
		}
		s.SendElem(e)
	}
	user := func() *User { return srv.store.Users[strings.ToLower(q.Attr("name"))] }
	act := func(what string) { srv.audit(s.user, what) }
	if srv.handleRolesIQ(s, el, q, act) {
		return
	}
	if strings.HasPrefix(q.Name, "language") {
		srv.adminLangIQ(s, el, q, ok)
		return
	}

	switch {
	case q.Name == "stats" && typ == "get":
		ok(srv.adminStats()...)

	case q.Name == "users" && typ == "get":
		search := strings.ToLower(q.Attr("q"))
		offset, _ := strconv.Atoi(q.Attr("offset"))
		max, _ := strconv.Atoi(q.Attr("max"))
		if max <= 0 || max > 500 {
			max = 100
		}
		var names []string
		for n := range srv.store.Users {
			if search == "" || strings.Contains(n, search) {
				names = append(names, n)
			}
		}
		sort.Strings(names)
		total := len(names)
		if offset > len(names) {
			offset = len(names)
		}
		names = names[offset:]
		if len(names) > max {
			names = names[:max]
		}
		res := E("users", nsAdmin, "total", strconv.Itoa(total))
		counts := srv.archiveCounts()
		for _, n := range names {
			u := srv.store.Users[n]
			friends := 0
			for _, it := range u.Roster {
				if it.Sub == "both" {
					friends++
				}
			}
			res.Add(E("user", nsAdmin, "name", n, "sessions", strconv.Itoa(len(srv.sessions[n+"@"+srv.domain])),
				"admin", boolStr(srv.isAdmin(n)), "disabled", boolStr(srv.isDisabled(n)), "friends", strconv.Itoa(friends),
				"messages", strconv.Itoa(counts["user:"+n]), "upload-bytes", strconv.FormatInt(u.UploadBytes, 10),
				"totp", boolStr(u.Security != nil && u.Security.TOTPEnabled), "email", secField(u, "email"), "last-login", secField(u, "login"), "last-ip", secField(u, "ip"),
				"unverified", boolStr(srv.unverified(n))))
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	case q.Name == "create-user" && typ == "set":
		name, pw := strings.ToLower(strings.TrimSpace(q.Attr("name"))), q.Attr("password")
		if !validUsername.MatchString(name) {
			bad("not-acceptable", "nom d'utilisateur invalide (lettres, chiffres, . _ -)")
			return
		}
		if err := srv.checkNewPassword(name, pw); err != nil {
			bad("not-acceptable", err.Error())
			return
		}
		if srv.store.Users[name] != nil {
			bad("conflict", "ce nom est déjà pris")
			return
		}
		srv.store.Users[name] = &User{Name: name, Creds: credsForPassword(pw), Roster: map[string]*RosterItem{}, Security: &UserSecurity{Created: time.Now().UTC().Format(time.RFC3339)}}
		if q.Attr("admin") == "1" {
			srv.setListSetting("admins", append(srv.listSetting("admins"), name))
		}
		srv.save()
		act("compte créé " + name)
		ok()

	case q.Name == "delete-user" && typ == "set":
		u := user()
		if u == nil {
			bad("item-not-found", "compte inconnu")
			return
		}
		if u.Name == s.user {
			bad("not-allowed", "impossible de supprimer son propre compte ici")
			return
		}
		srv.kickUser(u.Name, "compte supprimé")
		srv.deleteAccount(u.Name)
		srv.setListSetting("admins", remove(srv.listSetting("admins"), u.Name))
		srv.setListSetting("disabled", remove(srv.listSetting("disabled"), u.Name))
		act("compte supprimé " + u.Name)
		ok()

	case q.Name == "verify-user" && typ == "set":
		// confirms the e-mail address by hand (the person did not receive the link…)
		u := user()
		if u == nil {
			bad("item-not-found", "compte inconnu")
			return
		}
		confirmAccount(u)
		srv.save()
		act("adresse e-mail confirmée à la main pour " + u.Name)
		ok()

	case q.Name == "set-password" && typ == "set":
		u := user()
		if u == nil {
			bad("item-not-found", "compte inconnu")
			return
		}
		if err := srv.checkNewPassword(u.Name, q.Attr("password")); err != nil {
			bad("not-acceptable", err.Error())
			return
		}
		srv.setPassword(u, q.Attr("password"), nil)
		srv.save()
		act("mot de passe changé pour " + u.Name)
		ok()

	case q.Name == "disable-user" && typ == "set":
		u := user()
		if u == nil || u.Name == s.user {
			bad("not-allowed", "compte inconnu ou le vôtre")
			return
		}
		list := remove(srv.listSetting("disabled"), u.Name)
		if q.Attr("on") == "1" {
			list = append(list, u.Name)
			srv.kickUser(u.Name, "compte suspendu")
		}
		srv.setListSetting("disabled", list)
		act(map[bool]string{true: "compte suspendu ", false: "compte réactivé "}[q.Attr("on") == "1"] + u.Name)
		ok()

	case q.Name == "kick-user" && typ == "set":
		if u := user(); u != nil {
			srv.kickUser(u.Name, "déconnecté par un administrateur")
			act("déconnexion de " + u.Name)
		}
		ok()

	case q.Name == "set-admin" && typ == "set":
		u := user()
		if u == nil {
			bad("item-not-found", "compte inconnu")
			return
		}
		if contains(srv.admins, u.Name) && q.Attr("on") != "1" {
			bad("not-allowed", "administrateur défini au lancement du serveur (-admins)")
			return
		}
		list := remove(srv.listSetting("admins"), u.Name)
		if q.Attr("on") == "1" {
			list = append(list, u.Name)
		}
		srv.setListSetting("admins", list)
		act(map[bool]string{true: "administrateur ajouté ", false: "administrateur retiré "}[q.Attr("on") == "1"] + u.Name)
		ok()

	case q.Name == "rooms" && typ == "get":
		res := E("rooms", nsAdmin)
		var names []string
		for n := range srv.store.Rooms {
			names = append(names, n)
		}
		sort.Strings(names)
		counts := srv.archiveCounts()
		for _, n := range names {
			r := srv.store.Rooms[n]
			var owners []string
			for j, a := range r.Affiliations {
				if a == "owner" {
					owners = append(owners, j)
				}
			}
			sort.Strings(owners)
			res.Add(E("room", nsAdmin, "name", n, "jid", srv.roomJID(r), "title", r.Config.Name, "public", boolStr(r.Config.Public),
				"members-only", boolStr(r.Config.MembersOnly), "voice", boolStr(r.Config.Voice), "persistent", boolStr(r.Config.Persistent),
				"occupants", strconv.Itoa(len(r.occupants)), "members", strconv.Itoa(len(r.Affiliations)), "messages", strconv.Itoa(counts["room:"+n]),
				"owners", strings.Join(owners, " ")))
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	case q.Name == "delete-room" && typ == "set":
		r := srv.store.Rooms[q.Attr("name")]
		if r == nil {
			bad("item-not-found", "salon inconnu")
			return
		}
		srv.destroyRoom(r, "supprimé par un administrateur")
		act("salon supprimé " + r.Name)
		ok()

	case q.Name == "set-room" && typ == "set":
		r := srv.store.Rooms[q.Attr("name")]
		if r == nil {
			bad("item-not-found", "salon inconnu")
			return
		}
		if v := q.Attr("title"); strings.TrimSpace(v) != "" {
			r.Config.Name = strings.TrimSpace(v)
		}
		if v := q.Attr("public"); v != "" {
			r.Config.Public = v == "1"
		}
		if v := q.Attr("voice"); v != "" {
			r.Config.Voice = v == "1"
		}
		if v := q.Attr("owner"); v != "" {
			r.Affiliations[ParseJID(v).Bare()] = "owner"
		}
		srv.notifyRoomConfig(r)
		srv.announceRooms()
		srv.save()
		act("salon modifié " + r.Name)
		ok()

	case q.Name == "settings" && typ == "get":
		ok(srv.settingsElems()...)

	case q.Name == "settings" && typ == "set":
		if v := q.Attr("registration"); v == "open" || v == "closed" || v == "captcha" || v == "invite" {
			srv.setSetting("registration", v)
		}
		for _, c := range q.Children {
			if c.Name != "setting" {
				continue
			}
			if err := srv.applyAdminSetting(c.Attr("name"), c.Attr("value")+c.Text); err != nil {
				bad("not-acceptable", err.Error())
				return
			}
		}
		if q.Attr("motd") != "" || q.Child("motd", nsAdmin) != nil {
			srv.setSetting("motd", strings.TrimSpace(q.ChildText("motd", nsAdmin)+q.Attr("motd")))
		}
		for _, k := range []string{"max-upload-mb", "quota-mb"} {
			if v := q.Attr(k); v != "" {
				if n, err := strconv.ParseInt(v, 10, 64); err != nil || n < 0 {
					bad("not-acceptable", k+" : nombre attendu")
					return
				}
				srv.setSetting(strings.ReplaceAll(k, "-", "_"), v)
			}
		}
		srv.applyUploadSettings()
		act("paramètres modifiés")
		ok(srv.settingsElems()...)

	case q.Name == "announce" && typ == "set":
		text := strings.TrimSpace(q.ChildText("text", nsAdmin) + q.Attr("text"))
		if text == "" {
			bad("bad-request", "message vide")
			return
		}
		n := srv.announce(text)
		act(fmt.Sprintf("annonce envoyée à %d comptes", n))
		ok(E("sent", nsAdmin).T(strconv.Itoa(n)))

	case q.Name == "delete-upload" && typ == "set":
		if srv.upload == nil {
			bad("item-not-found", "")
			return
		}
		u := q.Attr("url")
		i := strings.Index(u, "/upload/")
		if i < 0 {
			bad("bad-request", "lien de fichier attendu (…/upload/…)")
			return
		}
		id := strings.SplitN(u[i+len("/upload/"):], "/", 2)[0]
		if id == "" || strings.ContainsAny(id, `./\`) {
			bad("bad-request", "lien invalide")
			return
		}
		if !srv.removeUpload(id) {
			bad("item-not-found", "fichier introuvable")
			return
		}
		act("fichier supprimé " + id)
		ok()

	case q.Name == "files" || q.Name == "file-delete" || q.Name == "set-quota" || q.Name == "files-recount":
		srv.adminFiles(s, el, q, act)

	case q.Name == "reset-2fa" && typ == "set":
		u := user()
		if u == nil {
			bad("item-not-found", "compte inconnu")
			return
		}
		if u.Security != nil {
			u.Security.TOTPEnabled, u.Security.TOTPSecret, u.Security.Recovery, u.Security.Trusted = false, "", nil, nil
			srv.save()
		}
		act("double authentification retirée pour " + u.Name)
		ok()

	case q.Name == "sessions" && typ == "get":
		res := E("sessions", nsAdmin)
		var keys []string
		for k := range srv.sessions {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			for _, sess := range srv.sessions[k] {
				kind := "web"
				if sess.tcp != nil {
					kind = "app"
				}
				e := E("session", nsAdmin, "user", sess.user, "resource", sess.resource, "ip", sess.ip, "kind", kind,
					"since", sess.since.UTC().Format(time.RFC3339), "app-password", sess.appPass)
				if sess.detached { // connection lost, waiting to be resumed (XEP-0198)
					e.SetAttr("waiting", "1")
				}
				res.Add(e)
			}
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	case q.Name == "kick-session" && typ == "set":
		if sess := srv.sessions[strings.ToLower(q.Attr("name"))+"@"+srv.domain][q.Attr("resource")]; sess != nil {
			sess.terminateLocked()
			act("session fermée : " + sess.full())
		}
		ok()

	case q.Name == "reports" && typ == "get":
		res := E("reports", nsAdmin)
		list := srv.reports()
		for i := len(list) - 1; i >= 0; i-- {
			r := list[i]
			res.Add(E("report", nsAdmin, "id", r.ID, "stamp", r.Stamp, "reporter", r.Reporter, "reason", r.Reason, "room", r.Room, "nick", r.Nick,
				"jid", r.JID, "stanza-id", r.StanzaID, "status", r.Status, "handled", r.Handled).Add(E("text", nsAdmin).T(r.Text), E("body", nsAdmin).T(r.Body)))
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	case q.Name == "report-close" && typ == "set":
		list := srv.reports()
		for i := range list {
			if list[i].ID != q.Attr("id") {
				continue
			}
			r := &list[i]
			note := strings.TrimSpace(q.Attr("action"))
			// remove the reported message from the room (moderation, for everyone)
			if note == "delete-message" && r.Room != "" && r.StanzaID != "" {
				if rm := srv.roomByJID(r.Room); rm != nil {
					by := srv.roomJID(rm)
					if srv.archiveModify("room:"+rm.Name, rm.History, true, r.StanzaID, "", func(x string) (string, string) { return tombstone(x, by, "signalement") }) {
						srv.roomBroadcast(rm, E("message", nsClient, "type", "groupchat", "id", randID()).Add(
							E("retract", nsRetract, "id", r.StanzaID).Add(E("moderated", nsModerate, "by", by), E("reason", nsModerate).T("signalement")),
							E("fallback", nsFallback, "for", nsRetract), E("body", nsClient).T("Un message a été supprimé par la modération."), E("store", nsHints)), nil)
					}
				}
			}
			r.Status, r.Handled = "closed", s.user+map[bool]string{true: " : message supprimé", false: ""}[note == "delete-message"]
			srv.saveReports(list)
			act("signalement traité (" + r.Reason + ", " + firstNonEmpty(r.JID, r.Nick) + ")" + map[bool]string{true: ", message supprimé", false: ""}[note == "delete-message"])
			break
		}
		ok()

	case q.Name == "invites" && typ == "get":
		res := E("invites", nsAdmin)
		for _, inv := range srv.invites() {
			e := E("invite", nsAdmin, "token", inv.Token, "created", inv.Created, "by", inv.By, "note", inv.Note,
				"uses", strconv.Itoa(inv.Uses), "expires", inv.Expires, "used", strings.Join(inv.Used, " "), "url", srv.inviteURL(inv.Token))
			if inv.Unlimited {
				e.SetAttr("unlimited", "1")
			}
			if inv.Room != "" {
				e.SetAttr("room", inv.Room+"@"+srv.mucDomain)
			}
			res.Add(e)
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	case q.Name == "invite-create" && typ == "set":
		uses, _ := strconv.Atoi(q.Attr("uses"))
		if uses <= 0 || uses > 1000 {
			uses = 1
		}
		inv := Invite{Token: randID() + randID(), Created: time.Now().UTC().Format(time.RFC3339), By: s.user, Note: trimLen(q.Attr("note"), 100), Uses: uses}
		if d, _ := strconv.Atoi(q.Attr("days")); d > 0 {
			inv.Expires = time.Now().UTC().AddDate(0, 0, d).Format(time.RFC3339)
		}
		srv.saveInvites(append(srv.invites(), inv))
		act(fmt.Sprintf("invitation créée (%d utilisation(s))", uses))
		ok(E("invite", nsAdmin, "token", inv.Token, "url", srv.inviteURL(inv.Token)))

	case q.Name == "server-icon" && typ == "set": // icon of the server: an uploaded picture, or "" to remove it
		if u := q.Attr("url"); u == "" {
			srv.setSetting("server_icon", "")
		} else {
			name, err := srv.importUpload(u, 512<<10)
			if err != nil {
				bad("bad-request", err.Error())
				return
			}
			srv.setSetting("server_icon", name)
		}
		act("icône du serveur changée")
		ok()

	case q.Name == "lockdown" && typ == "set":
		m, err := strconv.Atoi(q.Attr("minutes"))
		if err != nil || m < -1 || m > 10080 {
			bad("bad-request", "")
			return
		}
		srv.setLockdown(m)
		act(map[bool]string{true: "inscriptions rouvertes", false: "inscriptions suspendues (anti-raid)"}[m == 0])
		ok()

	case q.Name == "invite-delete" && typ == "set":
		list := srv.invites()
		for i, inv := range list {
			if inv.Token == q.Attr("token") {
				srv.saveInvites(append(list[:i:i], list[i+1:]...))
				act("invitation supprimée")
				break
			}
		}
		ok()

	case q.Name == "audit" && typ == "get":
		res := E("audit", nsAdmin)
		list := srv.auditLog()
		for i := len(list) - 1; i >= 0 && i >= len(list)-300; i-- {
			res.Add(E("entry", nsAdmin, "stamp", list[i].Stamp, "admin", list[i].Admin).T(list[i].What))
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	case q.Name == "daily" && typ == "get":
		days, _ := strconv.Atoi(q.Attr("days"))
		if days <= 0 || days > 60 {
			days = 30
		}
		s.SendElem(iqResult(el, srv.domain).Add(E("daily", nsAdmin).Add(srv.dailyStats(days)...)))

	case q.Name == "test-mail" && typ == "set":
		to := strings.TrimSpace(q.Attr("to"))
		srv.mu.Unlock()
		err := srv.sendMail(to, "Dissonance — essai ("+srv.domain+")", "Ce message confirme que l'envoi d'e-mails du serveur "+srv.domain+" fonctionne.\n")
		srv.mu.Lock()
		if err != nil {
			bad("remote-server-not-found", "Envoi impossible : "+err.Error())
			return
		}
		act("e-mail d'essai envoyé à " + to)
		ok()

	case q.Name == "logs" && typ == "get":
		res := E("logs", nsAdmin)
		for _, l := range serverLog.recent() {
			res.Add(E("line", nsAdmin).T(l))
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	case q.Name == "backup-token" && typ == "get":
		tok := randID() + randID()
		backupTokens.Lock()
		backupTokens.m[tok] = time.Now().Add(2 * time.Minute)
		backupTokens.Unlock()
		act("sauvegarde téléchargée")
		ok(E("url", nsAdmin).T("/admin/backup?token=" + tok))

	default:
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
	}
}

func (srv *Server) settingsElems() []*Elem {
	reg := "closed"
	if srv.registrationOpen() {
		reg = "open"
	}
	var maxMB, quotaMB int64
	if srv.upload != nil {
		maxMB, quotaMB = srv.upload.maxSize>>20, srv.upload.quota>>20
	}
	reg = srv.registrationMode()
	return append([]*Elem{
		E("registration", nsAdmin).T(reg),
		E("motd", nsAdmin).T(srv.setting("motd")),
		E("max-upload-mb", nsAdmin).T(strconv.FormatInt(maxMB, 10)),
		E("quota-mb", nsAdmin).T(strconv.FormatInt(quotaMB, 10)),
		E("admins", nsAdmin).T(strings.Join(append(append([]string{}, srv.admins...), srv.listSetting("admins")...), " ")),
		E("storage", nsAdmin).T(srv.storeKind()),
	}, srv.adminSettingElems()...)
}

func (srv *Server) storeKind() string {
	if srv.store.sql != nil {
		return srv.store.sql.dialect.name
	}
	return "json"
}

func (srv *Server) adminStats() []*Elem {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	online, sessions, msgs, uploads, public, voice := 0, 0, 0, int64(0), 0, 0
	for _, m := range srv.sessions {
		online++
		sessions += len(m)
	}
	roomMsgs := 0
	for k, n := range srv.archiveCounts() {
		if strings.HasPrefix(k, "user:") {
			msgs += n
		} else {
			roomMsgs += n
		}
	}
	for _, u := range srv.store.Users {
		uploads += u.UploadBytes
	}
	for _, r := range srv.store.Rooms {
		if r.Config.Public && !r.Config.MembersOnly {
			public++
		}
		if r.Config.Voice {
			voice++
		}
	}
	calls, inCalls := 0, 0
	if srv.relay != nil {
		calls, inCalls = srv.relay.counts()
	}
	st := func(k string, v any) *Elem { return E("stat", nsAdmin, "name", k).T(fmt.Sprint(v)) }
	return []*Elem{
		st("users", len(srv.store.Users)), st("online-users", online), st("sessions", sessions),
		st("rooms", len(srv.store.Rooms)), st("public-rooms", public), st("voice-rooms", voice),
		st("calls", calls), st("in-calls", inCalls),
		st("private-messages", msgs), st("room-messages", roomMsgs), st("upload-bytes", uploads),
		st("memory-bytes", ms.Alloc), st("goroutines", runtime.NumGoroutine()),
		st("uptime-seconds", int(time.Since(startedAt).Seconds())), st("storage", srv.storeKind()),
		st("go", runtime.Version()), st("cpus", runtime.NumCPU()), st("federation", boolStr(srv.s2s != nil)),
		st("open-reports", func() int {
			n := 0
			for _, r := range srv.reports() {
				if r.Status == "open" {
					n++
				}
			}
			return n
		}()),
	}
}

// kickUser closes every connection of an account.
func (srv *Server) kickUser(name, reason string) {
	for _, sess := range srv.sessions[name+"@"+srv.domain] {
		sess.SendElem(E("error", nsStreams).Add(E("policy-violation", nsStreamE), E("text", nsStreamE).T(reason)))
		sess.terminateLocked()
	}
}

// deleteAccount removes an account and its traces in rooms and in other people's lists.
func (srv *Server) deleteAccount(name string) {
	bare := name + "@" + srv.domain
	// the files the account shared go too
	for _, f := range srv.listUploads() {
		if f.User == name {
			srv.removeUpload(f.ID)
		}
	}
	srv.setQuota(name, -1)
	delete(srv.store.Users, name)
	for _, u := range srv.store.Users {
		if _, ok := u.Roster[bare]; ok {
			delete(u.Roster, bare)
			for _, sess := range srv.sessions[u.Name+"@"+srv.domain] {
				sess.SendElem(E("iq", nsClient, "type", "set", "id", randID(), "to", sess.full()).Add(
					E("query", nsRoster).Add(E("item", nsRoster, "jid", bare, "subscription", "remove"))))
			}
		}
		u.PendingIn = remove(u.PendingIn, bare)
	}
	for _, r := range srv.store.Rooms {
		delete(r.Affiliations, bare)
	}
	srv.save()
}

// announce sends a message from the server to every account (offline ones get it at next login).
func (srv *Server) announce(text string) int {
	n := 0
	for name, u := range srv.store.Users {
		bare := name + "@" + srv.domain
		msg := E("message", nsClient, "type", "headline", "from", srv.domain, "to", bare, "id", randID()).Add(
			E("subject", nsClient).T("Annonce"), E("body", nsClient).T(text), E("announcement", nsAdmin))
		if res := srv.sessions[bare]; len(res) > 0 {
			for _, sess := range res {
				m := msg.Copy()
				m.SetAttr("to", sess.full())
				sess.SendElem(m)
			}
		} else {
			off := msg.Copy()
			off.Add(E("delay", nsDelay, "from", srv.domain, "stamp", time.Now().UTC().Format("2006-01-02T15:04:05.000Z")))
			u.Offline = append(u.Offline, off.String())
		}
		n++
	}
	srv.save()
	return n
}

// sendMOTD: message of the day, at login.
func (srv *Server) sendMOTD(s *Session) {
	if motd := srv.setting("motd"); motd != "" {
		s.SendElem(E("message", nsClient, "type", "headline", "from", srv.domain, "to", s.full(), "id", randID()).Add(
			E("subject", nsClient).T("Message du jour"), E("body", nsClient).T(motd), E("motd", nsAdmin)))
	}
}

// notifyRoomConfig: status 104 to occupants (their client refreshes the room information).
func (srv *Server) notifyRoomConfig(room *Room) {
	roomJ := srv.roomJID(room)
	for _, o := range room.sortedOccupants() {
		for _, sess := range o.Sessions {
			sess.SendElem(E("message", nsClient, "type", "groupchat", "from", roomJ, "to", sess.full(), "id", randID()).Add(
				E("x", nsMUCUser).Add(E("status", nsMUCUser, "code", "104"))))
		}
	}
}

// ---------- other settings (validated) ----------

type settingDef struct {
	key, kind string // kind: choice, int, text, secret, list
	choices   []string
	min, max  int
}

var adminSettingDefs = []settingDef{
	{key: "registration", kind: "choice", choices: []string{"open", "captcha", "invite", "closed"}},
	{key: "totp", kind: "choice", choices: []string{"off", "optional", "admins", "required"}},
	{key: "email_verification", kind: "choice", choices: []string{"off", "required"}},
	{key: "email_domains", kind: "list"},
	{key: "register_per_hour", kind: "int", min: 0, max: 10000},
	{key: "login_failures", kind: "int", min: 0, max: 10000},
	{key: "messages_per_minute", kind: "int", min: 0, max: 100000},
	{key: "archive_days", kind: "int", min: 0, max: 36500},
	{key: "archive_user_max", kind: "int", min: 100, max: 10000000},
	{key: "archive_room_max", kind: "int", min: 100, max: 10000000},
	{key: "smtp_host", kind: "text"},
	{key: "smtp_port", kind: "int", min: 0, max: 65535},
	{key: "smtp_user", kind: "text"},
	{key: "smtp_password", kind: "secret"},
	{key: "smtp_from", kind: "text"},
	{key: "smtp_tls", kind: "choice", choices: []string{"starttls", "tls", "none"}},
	{key: "smtp_insecure", kind: "choice", choices: []string{"0", "1"}},
	{key: "ip_bans", kind: "list"},
	{key: "blocked_domains", kind: "list"},
	{key: "gif_provider", kind: "choice", choices: []string{"off", "tenor"}},
	{key: "default_language", kind: "text"}, // fr (default), auto (the browser's), or a language code
	{key: "gif_key", kind: "secret"},
	{key: "gif_url", kind: "text"},
	{key: "user_emoji", kind: "choice", choices: []string{"0", "1"}},
	{key: "metrics_token", kind: "secret"},
	{key: "upload_days", kind: "int", min: 0, max: 36500},
	{key: "password_min", kind: "int", min: 6, max: 128},
	{key: "password_classes", kind: "int", min: 0, max: 4},
	{key: "password_common", kind: "choice", choices: []string{"0", "1"}},
	{key: "password_breached", kind: "choice", choices: []string{"0", "1"}},
	{key: "link_previews", kind: "choice", choices: []string{"0", "1"}},
	{key: "server_name", kind: "text"},
	{key: "server_description", kind: "text"},
	{key: "welcome_room", kind: "text"},
	{key: "xmpp_push", kind: "choice", choices: []string{"1", "0"}},
	{key: "xmpp_push_content", kind: "choice", choices: []string{"none", "sender", "body"}},
	{key: "room_creation", kind: "choice", choices: []string{"all", "staff"}},
	{key: "participants_days", kind: "choice", choices: []string{"0", "7", "30", "90", "180", "365", "off"}},
	{key: "automod", kind: "choice", choices: []string{"0", "1"}},
	{key: "automod_words", kind: "list"},
	{key: "automod_action", kind: "choice", choices: []string{"block", "mute"}},
	{key: "automod_mute_minutes", kind: "int", min: 1, max: 10080},
	{key: "automod_max_links", kind: "int", min: 0, max: 100},
	{key: "automod_max_mentions", kind: "int", min: 0, max: 100},
	{key: "automod_new_minutes", kind: "int", min: 0, max: 43200},
	{key: "automod_duplicates", kind: "choice", choices: []string{"0", "1"}},
	{key: "automod_raid", kind: "int", min: 0, max: 10000},
}

func (srv *Server) applyAdminSetting(key, value string) error {
	value = strings.TrimSpace(value)
	for _, d := range adminSettingDefs {
		if d.key != key {
			continue
		}
		switch d.kind {
		case "choice":
			if value != "" && !contains(d.choices, value) {
				return fmt.Errorf("%s : valeur inconnue", key)
			}
			if key == "email_verification" && value == "required" && !srv.smtpConfigured() {
				return fmt.Errorf("configurez d’abord l’envoi d’e-mails (page E-mail) pour exiger la confirmation de l’adresse")
			}
			srv.setSetting(key, value)
		case "int":
			if value != "" {
				n, err := strconv.Atoi(value)
				if err != nil || n < d.min || n > d.max {
					return fmt.Errorf("%s : nombre entre %d et %d attendu", key, d.min, d.max)
				}
			}
			srv.setSetting(key, value)
		case "secret":
			if value == "********" {
				return nil // unchanged
			}
			srv.setSetting(key, value)
		case "list":
			var list []string
			sep := func(r rune) bool { return r == ',' || r == '\n' || r == ' ' || r == ';' }
			if key == "automod_words" { // expressions may contain spaces
				sep = func(r rune) bool { return r == ',' || r == '\n' || r == ';' }
			}
			for _, v := range strings.FieldsFunc(value, sep) {
				v = strings.ToLower(strings.TrimSpace(v))
				if v == "" {
					continue
				}
				if key == "ip_bans" {
					if _, _, err := net.ParseCIDR(v); err != nil && net.ParseIP(v) == nil {
						return fmt.Errorf("adresse IP invalide : %s", v)
					}
				}
				if !contains(list, v) {
					list = append(list, v)
				}
			}
			srv.setListSetting(key, list)
			if key == "ip_bans" {
				// connected people at a banned address are disconnected
				for _, m := range srv.sessions {
					for _, sess := range m {
						if srv.ipBanned(sess.ip) {
							sess.terminateLocked()
						}
					}
				}
			}
		default:
			if key == "default_language" {
				value = strings.ToLower(value)
				if value != "" && value != "auto" && !langCodeRe.MatchString(value) {
					return fmt.Errorf("%s : code de langue attendu (fr, en…) ou auto", key)
				}
			}
			if key == "server_name" {
				value = trimLen(value, 40)
			}
			if key == "server_description" {
				value = trimLen(value, 200)
			}
			if key == "welcome_room" { // a public room of this server, or "" (the first text room)
				value = strings.ToLower(strings.TrimSpace(value))
				if i := strings.IndexByte(value, '@'); i >= 0 {
					value = value[:i]
				}
				if r := srv.store.Rooms[value]; value != "" && (r == nil || !r.Config.Public || r.Config.MembersOnly) {
					return fmt.Errorf("%s : salon public introuvable", key)
				}
			}
			srv.setSetting(key, value)
		}
		return nil
	}
	return fmt.Errorf("paramètre inconnu : %s", key)
}

func (srv *Server) adminSettingElems() []*Elem {
	var out []*Elem
	for _, d := range adminSettingDefs {
		v := srv.setting(d.key)
		switch d.kind {
		case "secret":
			if v != "" {
				v = "********"
			}
		case "list":
			v = strings.Join(srv.listSetting(d.key), "\n")
		}
		if d.key == "registration" {
			v = srv.registrationMode()
		}
		if d.key == "totp" {
			v = srv.totpPolicy()
		}
		out = append(out, E("setting", nsAdmin, "name", d.key, "value", v))
	}
	lock := ""
	if t := srv.lockdownUntil(); !t.IsZero() {
		lock = t.UTC().Format(time.RFC3339)
		if srv.setting("lockdown_until") == "forever" {
			lock = "forever"
		}
	}
	return append(out, E("setting", nsAdmin, "name", "lockdown_until", "value", lock))
}

func secField(u *User, f string) string {
	if u.Security == nil {
		return ""
	}
	switch f {
	case "email":
		return u.Security.Email
	case "login":
		return u.Security.LastLogin
	case "ip":
		return u.Security.LastIP
	}
	return ""
}
