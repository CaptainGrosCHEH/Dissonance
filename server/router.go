package main

import (
	"crypto/tls"
	"io/fs"
	"log"
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Server struct {
	mu            sync.Mutex
	domain        string
	mucDomain     string
	uploadDomain  string
	upload        *Uploader
	ice           *IceConfig
	relay         *Relay
	saveTimer     *time.Timer
	pusher        *Pusher
	allowRegister bool
	admins        []string // accounts given with -admins
	s2s           *S2S     // federation with other XMPP servers (nil = disabled)
	// push of the XMPP applications (xmpppush.go): answers awaited, last notification per application
	xpushPending map[string]xpushWait
	// resumable sessions by Stream Management id (sm.go)
	smSessions map[string]*Session
	xpushLast  map[string]time.Time
	store      *Store
	sessions   map[string]map[string]*Session // bare -> resource -> session
	// people of other servers in our rooms (federation), by full JID
	remoteSessions map[string]*Session

	// TLS for native apps (and the web server with -acme)
	tlsOnce sync.Once
	tlsCfg  *tls.Config
	getCert func(*tls.ClientHelloInfo) (*tls.Certificate, error)

	publicURL  string                    // https://chat.example.org (links in e-mails)
	sourceURL  string                    // source code of the running version (AGPL)
	setupToken string                    // code of the first-run assistant (setup.go)
	listenAddr string                    // -listen
	dataDir    string                    // folder of the data (custom emojis…)
	web        fs.FS                     // files of the web application (built-in languages)
	limits     *limiter                  // rate limits (registrations, logins, messages, reports)
	daily      map[string]map[string]int // daily statistics
	dailyDirty bool
}

func NewServer(domain string, store *Store, allowRegister bool) *Server {
	return &Server{domain: domain, mucDomain: "conference." + domain, uploadDomain: "upload." + domain, store: store, allowRegister: allowRegister, sessions: map[string]map[string]*Session{}, limits: newLimiter(),
		xpushPending: map[string]xpushWait{}, xpushLast: map[string]time.Time{}, smSessions: map[string]*Session{}}
}

// ---------- JIDs ----------

type JID struct{ Local, Domain, Resource string }

func ParseJID(s string) JID {
	var j JID
	if i := strings.IndexByte(s, '/'); i >= 0 {
		j.Resource = s[i+1:]
		s = s[:i]
	}
	if i := strings.IndexByte(s, '@'); i >= 0 {
		j.Local = strings.ToLower(s[:i])
		s = s[i+1:]
	}
	j.Domain = strings.ToLower(s)
	return j
}

func (j JID) Bare() string {
	if j.Local == "" {
		return j.Domain
	}
	return j.Local + "@" + j.Domain
}

func (j JID) String() string {
	if j.Resource == "" {
		return j.Bare()
	}
	return j.Bare() + "/" + j.Resource
}

// save schedules a write of the data file (coalesced: at most every 500 ms). Caller holds srv.mu.
func (srv *Server) save() {
	if srv.saveTimer != nil {
		return
	}
	srv.saveTimer = time.AfterFunc(500*time.Millisecond, func() {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		srv.saveTimer = nil
		if err := srv.store.Save(); err != nil {
			log.Printf("store save: %v", err)
		}
	})
}

// Flush writes pending data immediately (shutdown).
func (srv *Server) Flush() {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if srv.saveTimer != nil {
		srv.saveTimer.Stop()
		srv.saveTimer = nil
	}
	if err := srv.store.Save(); err != nil {
		log.Printf("store save: %v", err)
	}
}

// ---------- session registry ----------

func (srv *Server) bind(s *Session, res string) {
	if res == "" || len(res) > 256 {
		res = "r" + randID()
	}
	m := srv.sessions[s.bare()]
	if m == nil {
		m = map[string]*Session{}
		srv.sessions[s.bare()] = m
	}
	if _, taken := m[res]; taken {
		res = res + "-" + randID()
	}
	s.resource = res
	s.bound = true
	s.boundFlag.Store(true)
	m[res] = s
}

func (srv *Server) unbind(s *Session) {
	if !s.bound {
		return
	}
	srv.mucSessionGone(s)
	// rooms and people on other servers that got a directed presence: tell them we left
	if srv.s2s != nil {
		for to := range s.directed {
			srv.s2s.route(E("presence", nsClient, "type", "unavailable", "from", s.full(), "to", to))
		}
		s.directed = nil
	}
	if s.available {
		s.available = false
		unav := E("presence", nsClient, "from", s.full(), "type", "unavailable")
		srv.broadcastPresence(s, unav)
	}
	if m := srv.sessions[s.bare()]; m != nil && m[s.resource] == s {
		delete(m, s.resource)
		if len(m) == 0 {
			delete(srv.sessions, s.bare())
		}
	}
	s.bound = false
}

func (srv *Server) resources(bare string) []*Session {
	var out []*Session
	for _, s := range srv.sessions[bare] {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].resource < out[j].resource })
	return out
}

func (srv *Server) availableResources(bare string) []*Session {
	var out []*Session
	for _, s := range srv.resources(bare) {
		if s.available {
			out = append(out, s)
		}
	}
	return out
}

// ---------- errors ----------

func stanzaError(orig *Elem, errType, cond string) *Elem {
	e := E(orig.Name, nsClient, "type", "error", "id", orig.Attr("id"))
	if from := orig.Attr("to"); from != "" {
		e.SetAttr("from", from)
	}
	if to := orig.Attr("from"); to != "" {
		e.SetAttr("to", to)
	}
	return e.Add(E("error", nsClient, "type", errType).Add(E(cond, nsStanzas)))
}

func iqResult(orig *Elem, from string) *Elem {
	return E("iq", nsClient, "type", "result", "id", orig.Attr("id"), "to", orig.Attr("from"), "from", from)
}

// ---------- dispatch ----------

func (srv *Server) handleStanza(s *Session, el *Elem) {
	el.SetAttr("from", s.full())
	// flood protection: messages per minute and per connection (administration: messages_per_minute)
	if el.Name == "message" && el.Child("body", nsClient) != nil {
		if typ := el.Attr("type"); typ != "error" {
			if !srv.limits.allow("msg:"+s.id, srv.limitMessagesPerMin(), time.Minute) {
				e := stanzaError(el, "wait", "policy-violation")
				if er := e.Child("error", ""); er != nil {
					er.Add(E("text", nsStanzas).T("Trop de messages : patientez un instant."))
				}
				s.SendElem(e)
				return
			}
			srv.countStat("messages")
		}
	}
	if to := el.Attr("to"); to != "" {
		j := ParseJID(to)
		el.SetAttr("to", j.String())
		// blocking (XEP-0191), between people (not rooms or services)
		if j.Local != "" && j.Domain != srv.mucDomain && j.Bare() != s.bare() {
			typ := el.Attr("type")
			if blocks(srv.store.Users[s.user], j) {
				if (el.Name == "message" && typ != "error") || (el.Name == "iq" && (typ == "get" || typ == "set")) {
					s.SendElem(blockedError(el))
				}
				return
			}
			if j.Domain == srv.domain && blocks(srv.store.Users[j.Local], ParseJID(s.full())) {
				if (el.Name == "message" && typ != "error" && typ != "groupchat") || (el.Name == "iq" && (typ == "get" || typ == "set")) {
					s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
				}
				return
			}
		}
		if !srv.isLocalDomain(j.Domain) && j.Domain != "" {
			srv.routeRemote(s, el, j)
			return
		}
		if j.Domain == srv.mucDomain {
			srv.handleMUC(s, el)
			return
		}
		if j.Domain == srv.uploadDomain && srv.upload != nil {
			if el.Name == "iq" {
				srv.handleUploadIQ(s, el)
			}
			return
		}
	}
	switch el.Name {
	case "iq":
		srv.handleIQ(s, el)
	case "message":
		srv.handleMessage(s, el)
	case "presence":
		srv.handlePresence(s, el)
	}
}

func (srv *Server) handleIQ(s *Session, el *Elem) {
	typ := el.Attr("type")
	if el.Attr("id") == "" || (typ != "get" && typ != "set" && typ != "result" && typ != "error") {
		s.SendElem(stanzaError(el, "modify", "bad-request"))
		return
	}
	to := ParseJID(el.Attr("to"))
	if el.Attr("to") == "" || (to.Local == "" && to.Domain == srv.domain && to.Resource == "") || (to.Bare() == s.bare() && to.Resource == "") {
		if typ == "result" || typ == "error" {
			return
		}
		srv.handleServerIQ(s, el, to)
		return
	}
	if to.Domain != srv.domain {
		if typ == "get" || typ == "set" {
			s.SendElem(stanzaError(el, "cancel", "remote-server-not-found"))
		}
		return
	}
	if to.Resource != "" {
		if target := srv.sessions[to.Bare()][to.Resource]; target != nil {
			target.SendElem(el)
			return
		}
	}
	if owner := srv.store.Users[to.Local]; owner != nil && to.Resource == "" && len(el.Children) > 0 {
		if ps := el.Children[0]; ps.NS == nsPubsub && ps.Name == "pubsub" {
			srv.handlePubsubForeign(s, el, ps, owner)
			return
		}
		if q := el.Children[0]; q.NS == nsDiscoI && typ == "get" {
			s.SendElem(iqResult(el, to.Bare()).Add(E("query", nsDiscoI).Add(
				E("identity", nsDiscoI, "category", "account", "type", "registered"),
				E("identity", nsDiscoI, "category", "pubsub", "type", "pep"))))
			return
		}
	}
	if typ == "get" || typ == "set" {
		s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
	}
}

func (srv *Server) handleServerIQ(s *Session, el *Elem, to JID) {
	typ := el.Attr("type")
	from := srv.domain
	if to.Local != "" {
		from = s.bare()
	}
	var q *Elem
	if len(el.Children) > 0 {
		q = el.Children[0]
	}
	if q == nil {
		s.SendElem(stanzaError(el, "modify", "bad-request"))
		return
	}
	switch {
	case q.NS == nsRoster && q.Name == "query":
		srv.handleRosterIQ(s, el, q)
	case q.NS == nsPing && typ == "get":
		s.SendElem(iqResult(el, from))
	case q.NS == nsSession && typ == "set":
		s.SendElem(iqResult(el, from))
	case q.NS == nsPush && (q.Name == "enable" || q.Name == "disable"):
		srv.handleXmppPushIQ(s, el, q)
	case q.NS == nsCarbons && typ == "set" && (q.Name == "enable" || q.Name == "disable"):
		s.carbons = q.Name == "enable"
		s.SendElem(iqResult(el, from))
	case q.NS == nsDiscoI && typ == "get":
		res := E("query", nsDiscoI)
		if node := q.Attr("node"); node != "" {
			res.SetAttr("node", node)
		}
		if to.Local != "" {
			res.Add(E("identity", nsDiscoI, "category", "account", "type", "registered"),
				E("identity", nsDiscoI, "category", "pubsub", "type", "pep"))
			for _, f := range pepFeatures {
				res.Add(E("feature", nsDiscoI, "var", f))
			}
			if srv.xmppPushOn() {
				res.Add(E("feature", nsDiscoI, "var", nsPush))
			}
		} else {
			res.Add(E("identity", nsDiscoI, "category", "server", "type", "im", "name", "Dissonance"))
			for _, f := range []string{nsDiscoI, nsDiscoT, nsRoster, nsPing, nsCarbons, nsPrivate, nsExtDisco, "msgoffline"} {
				res.Add(E("feature", nsDiscoI, "var", f))
			}
			if len(srv.perms(s.user)) > 0 {
				res.Add(E("feature", nsDiscoI, "var", nsAdmin)) // administrator, or a server role
			}
			if srv.xmppPushOn() {
				res.Add(E("feature", nsDiscoI, "var", nsPush))
			}
			res.Add(srv.serverInfoForm(), srv.myPermsForm(s.user))
		}
		s.SendElem(iqResult(el, from).Add(res))
	case q.NS == nsDiscoT && typ == "get":
		items := E("query", nsDiscoT)
		if to.Local == "" {
			items.Add(E("item", nsDiscoT, "jid", srv.mucDomain, "name", "Salons et groupes"))
			if srv.upload != nil {
				items.Add(E("item", nsDiscoT, "jid", srv.uploadDomain, "name", "Envoi de fichiers"))
			}
		}
		s.SendElem(iqResult(el, from).Add(items))
	case q.NS == nsExtDisco && q.Name == "services" && typ == "get" && to.Local == "":
		srv.handleExtDisco(s, el, q)
	case q.NS == nsPubsub && q.Name == "pubsub" && (to.Local == "" || to.Bare() == s.bare()):
		srv.handlePubsubOwn(s, el, q)
	case q.NS == nsMAM && q.Name == "query" && typ == "get":
		s.SendElem(iqResult(el, s.bare()).Add(E("query", nsMAM).Add(mamForm())))
	case q.NS == nsMAM && q.Name == "query" && typ == "set":
		srv.handleUserMAM(s, el, q)
	case q.NS == nsWebPush && typ == "set" && (q.Name == "enable" || q.Name == "disable"):
		srv.handlePushIQ(s, el, q)
	case q.NS == nsPrivate && q.Name == "query":
		srv.handlePrivate(s, el, q)
	case q.NS == nsEmoji && to.Local == "":
		srv.handleEmojiIQ(s, el, q)
	case q.NS == nsAccount && to.Local == "":
		srv.handleAccountIQ(s, el, q)
	case q.NS == nsReport && q.Name == "report" && to.Local == "":
		srv.handleReport(s, el, q)
	case q.NS == nsAdmin && to.Local == "":
		srv.handleAdminIQ(s, el, q)
	case q.NS == nsBlocking:
		srv.handleBlockingIQ(s, el, q)
	case q.NS == nsInvite && to.Local == "":
		srv.handleInviteIQ(s, el, q)
	case q.NS == nsBot && to.Local == "":
		srv.handleBotIQ(s, el, q)
	case q.NS == nsPreview && q.Name == "preview" && typ == "get" && to.Local == "":
		srv.handlePreviewIQ(s, el, q)
	default:
		s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
	}
}

// ---------- registration (XEP-0077) ----------

var validUsername = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

// registerCredentials: username and password of a sign-up request (legacy fields or data form).
func registerCredentials(q *Elem) (user, pass string) {
	user = strings.ToLower(strings.TrimSpace(q.ChildText("username", nsRegister)))
	pass = q.ChildText("password", nsRegister)
	if x := q.Child("x", nsData); x != nil {
		for _, f := range x.Children {
			v := f.ChildText("value", nsData)
			if f.Attr("var") == "username" && user == "" {
				user = strings.ToLower(strings.TrimSpace(v))
			}
			if f.Attr("var") == "password" && pass == "" {
				pass = v
			}
		}
	}
	return
}

func (srv *Server) handleRegister(el *Elem, ip string) *Elem {
	q := el.Child("query", nsRegister)
	reply := E("iq", nsClient, "id", el.Attr("id"), "type", "result")
	mode := srv.registrationMode()
	withText := func(e *Elem, text string) *Elem {
		if er := e.Child("error", ""); er != nil {
			er.Add(E("text", nsStanzas).T(text))
		}
		return e
	}
	switch el.Attr("type") {
	case "get":
		res := E("query", nsRegister).Add(
			E("instructions", nsRegister).T("Choisissez un identifiant et un mot de passe."),
			E("username", nsRegister), E("password", nsRegister))
		// data form (XEP-0004) for the extra fields: question against robots, or invitation
		form := E("x", nsData, "type", "form").Add(dataField("FORM_TYPE", "hidden", "", nsRegister),
			dataField("username", "text-single", "Identifiant"), dataField("password", "text-private", "Mot de passe"))
		if srv.emailVerification() {
			// legacy field (XMPP apps) and form field: the address that receives the confirmation link
			res.Add(E("email", nsRegister))
			form.Add(dataField("email", "text-single", "Adresse e-mail (un lien de confirmation y sera envoyé)"))
			res.Child("instructions", nsRegister).Text = "Choisissez un identifiant et un mot de passe, et indiquez votre adresse e-mail : un lien de confirmation y sera envoyé."
		}
		switch mode {
		case "captcha":
			id, question := srv.newCaptcha()
			form.Add(dataField("challenge", "hidden", "", id), dataField("captcha", "text-single", question))
		case "invite":
			form.Add(dataField("invite", "text-single", "Code d'invitation"))
		}
		return reply.Add(res.Add(form))
	case "set":
		user := strings.ToLower(strings.TrimSpace(q.ChildText("username", nsRegister)))
		pass := q.ChildText("password", nsRegister)
		fields := map[string]string{}
		if x := q.Child("x", nsData); x != nil {
			for _, f := range x.Children {
				fields[f.Attr("var")] = strings.TrimSpace(f.ChildText("value", nsData))
			}
			if user == "" {
				user = strings.ToLower(fields["username"])
			}
			if pass == "" {
				pass = fields["password"]
			}
		}
		if !validUsername.MatchString(user) {
			return stanzaError(el, "modify", "not-acceptable")
		}
		if err := srv.checkNewPassword(user, pass); err != nil {
			return withText(stanzaError(el, "modify", "not-acceptable"), err.Error())
		}
		if srv.store.Users[user] != nil {
			return stanzaError(el, "cancel", "conflict")
		}
		if srv.ipBanned(ip) {
			return stanzaError(el, "auth", "forbidden")
		}
		// limit per address (not for this machine itself: administration scripts, tests)
		if a := net.ParseIP(ip); (a == nil || !a.IsLoopback()) && srv.limitRegisterPerHour() > 0 && srv.limits.count("register:"+ip, time.Hour) >= srv.limitRegisterPerHour() {
			return withText(stanzaError(el, "wait", "resource-constraint"), "Trop de comptes créés depuis cette adresse : réessayez plus tard.")
		}
		email := ""
		if srv.emailVerification() {
			if !srv.smtpConfigured() {
				return withText(stanzaError(el, "cancel", "service-unavailable"), "Inscriptions momentanément impossibles : l’envoi d’e-mails n’est pas configuré.")
			}
			raw := strings.TrimSpace(q.ChildText("email", nsRegister))
			if raw == "" {
				raw = fields["email"]
			}
			if raw == "" {
				return withText(stanzaError(el, "modify", "not-acceptable"), "Indiquez votre adresse e-mail : un lien de confirmation y sera envoyé.")
			}
			var err error
			if email, err = srv.checkSignupEmail(raw); err != nil {
				return withText(stanzaError(el, "modify", "not-acceptable"), err.Error())
			}
		}
		invite := strings.TrimSpace(q.ChildText("invite", nsRegister))
		if invite == "" {
			invite = fields["invite"]
		}
		// an invitation link (invitelinks.go) replaces the question against robots
		if mode != "invite" && invite != "" {
			if srv.useInvite(invite, user) {
				mode = "invited"
			} else if mode == "captcha" {
				return withText(stanzaError(el, "auth", "not-authorized"), "Code d'invitation invalide ou expiré.")
			} else {
				invite = ""
			}
		}
		// anti-raid (automod.go): only invitations still work
		if srv.lockedDown() && mode != "invite" && mode != "invited" {
			return withText(stanzaError(el, "wait", "resource-constraint"), "Inscriptions suspendues pour le moment (afflux inhabituel de nouveaux comptes) : réessayez plus tard.")
		}
		switch mode {
		case "captcha":
			if !srv.checkCaptcha(fields["challenge"], fields["captcha"]) {
				return withText(stanzaError(el, "modify", "not-acceptable"), "Réponse à la question incorrecte.")
			}
		case "invite":
			if !srv.useInvite(invite, user) {
				return withText(stanzaError(el, "auth", "not-authorized"), "Code d'invitation invalide ou expiré.")
			}
		}
		srv.limits.record("register:" + ip)
		srv.countStat("registrations")
		first := len(srv.store.Users) == 0
		nu := &User{Name: user, Creds: credsForPassword(pass), Roster: map[string]*RosterItem{}}
		nu.sec().Created = time.Now().UTC().Format(time.RFC3339)
		srv.store.Users[user] = nu
		srv.noteSignup()
		if email != "" {
			srv.startVerification(nu, email)
			// tells the application that the account waits for its confirmation (other clients ignore it)
			reply.Add(E("query", nsRegister).Add(E("pending", nsAccount, "email", maskEmail(email))))
		}
		// the very first account of a new server administers it (unless -admins names someone)
		if first && len(srv.admins) == 0 && len(srv.listSetting("admins")) == 0 {
			srv.setListSetting("admins", []string{user})
			log.Printf("%s@%s : premier compte du serveur, administrateur", user, srv.domain)
		}
		srv.save()
		log.Printf("compte créé : %s@%s (%s%s)", user, srv.domain, ip, map[bool]string{true: ", invitation " + invite, false: ""}[invite != ""])
		return reply
	}
	return stanzaError(el, "modify", "bad-request")
}

// ---------- roster (RFC 6121) ----------

func rosterItemElem(it *RosterItem) *Elem {
	e := E("item", nsRoster, "jid", it.JID, "subscription", it.Sub, "name", it.Name, "ask", it.Ask)
	for _, g := range it.Groups {
		e.Add(E("group", nsRoster).T(g))
	}
	return e
}

func (srv *Server) rosterPush(user *User, it *RosterItem) {
	bare := user.Name + "@" + srv.domain
	for _, r := range srv.resources(bare) {
		r.SendElem(E("iq", nsClient, "type", "set", "id", "push"+randID(), "to", r.full()).Add(
			E("query", nsRoster).Add(rosterItemElem(it))))
	}
}

func (srv *Server) handleRosterIQ(s *Session, el *Elem, q *Elem) {
	user := srv.store.Users[s.user]
	if el.Attr("type") == "get" {
		res := E("query", nsRoster)
		keys := make([]string, 0, len(user.Roster))
		for k := range user.Roster {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			res.Add(rosterItemElem(user.Roster[k]))
		}
		s.SendElem(iqResult(el, "").DelAttr("from").Add(res))
		return
	}
	item := q.Child("item", nsRoster)
	if item == nil || len(q.Children) != 1 {
		s.SendElem(stanzaError(el, "modify", "bad-request"))
		return
	}
	jid := ParseJID(item.Attr("jid")).Bare()
	if jid == "" || jid == s.bare() {
		s.SendElem(stanzaError(el, "modify", "not-acceptable"))
		return
	}
	if item.Attr("subscription") == "remove" {
		it := user.Roster[jid]
		if it == nil {
			s.SendElem(stanzaError(el, "cancel", "item-not-found"))
			return
		}
		if it.Sub == "to" || it.Sub == "both" || it.Ask != "" {
			srv.outboundSubscription(s, jid, "unsubscribe")
		}
		if it.Sub == "from" || it.Sub == "both" {
			srv.outboundSubscription(s, jid, "unsubscribed")
		}
		delete(user.Roster, jid)
		srv.save()
		srv.rosterPush(user, &RosterItem{JID: jid, Sub: "remove"})
		s.SendElem(iqResult(el, "").DelAttr("from"))
		return
	}
	it := user.Roster[jid]
	if it == nil {
		it = &RosterItem{JID: jid, Sub: "none"}
		user.Roster[jid] = it
	}
	it.Name = item.Attr("name")
	it.Groups = nil
	for _, g := range item.Children {
		if g.Name == "group" && strings.TrimSpace(g.Text) != "" {
			it.Groups = append(it.Groups, strings.TrimSpace(g.Text))
		}
	}
	srv.save()
	s.SendElem(iqResult(el, "").DelAttr("from"))
	srv.rosterPush(user, it)
}

// ---------- messages ----------

func isCarbonEligible(el *Elem) bool {
	t := el.Attr("type")
	if t != "chat" && !(t == "normal" || t == "") {
		return false
	}
	if t != "chat" && el.Child("body", "") == nil {
		return false
	}
	if el.Child("private", nsCarbons) != nil || el.Child("no-copy", nsHints) != nil {
		return false
	}
	return true
}

func carbonWrap(kind string, owner *Session, msg *Elem) *Elem {
	return E("message", nsClient, "from", owner.bare(), "to", owner.full(), "type", msg.Attr("type")).Add(
		E(kind, nsCarbons).Add(E("forwarded", nsForward).Add(msg.Copy())))
}

func (srv *Server) handleMessage(s *Session, el *Elem) {
	to := ParseJID(el.Attr("to"))
	typ := el.Attr("type")
	if el.Attr("to") == "" {
		return
	}
	if to.Domain != srv.domain || to.Local == "" {
		if typ != "error" {
			s.SendElem(stanzaError(el, "cancel", "remote-server-not-found"))
		}
		return
	}
	if srv.store.Users[to.Local] == nil {
		if typ != "error" && typ != "groupchat" {
			s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
		}
		return
	}
	if archivable(el) {
		id := srv.archiveChat(el, ParseJID(s.full()), to)
		el.RemoveChildren("stanza-id", nsSID)
		el.Add(E("stanza-id", nsSID, "id", id, "by", to.Bare()))
	}
	carbon := isCarbonEligible(el)
	// sent carbons to the sender's other resources
	if carbon {
		for _, r := range srv.resources(s.bare()) {
			if r != s && r.carbons && r.full() != to.String() {
				r.SendElem(carbonWrap("sent", r, el))
			}
		}
	}
	var delivered []*Session
	if to.Resource != "" {
		if t := srv.sessions[to.Bare()][to.Resource]; t != nil {
			t.SendElem(el)
			delivered = append(delivered, t)
		}
	}
	if len(delivered) == 0 {
		if to.Resource != "" && typ != "chat" && typ != "normal" && typ != "" {
			return // headline/groupchat/error to offline resource: drop
		}
		for _, r := range srv.availableResources(to.Bare()) {
			if r.priority >= 0 {
				r.SendElem(el)
				delivered = append(delivered, r)
			}
		}
	}
	if len(delivered) == 0 || allHibernating(delivered) {
		// nobody connected, or only sessions waiting to be resumed (XEP-0198): wake the phones
		if prop := el.Child("propose", "urn:xmpp:jingle-message:0"); prop != nil {
			video := false
			for _, d := range prop.Children {
				if d.Attr("media") == "video" {
					video = true
				}
			}
			kind := "Appel vocal"
			if video {
				kind = "Appel vidéo"
			}
			srv.pushTo(to.Local, pushPayload{Type: "call", Title: srv.displayName(s.user), Body: kind + " entrant", Tag: "call", URL: "/#dm:" + s.bare()}, "high")
		}
		if body := pushBody(el); body != "" && (typ == "chat" || typ == "normal" || typ == "") {
			srv.pushTo(to.Local, pushPayload{Type: "message", Title: srv.displayName(s.user), Body: truncate(body, 140), Tag: "dm:" + s.bare(), URL: "/#dm:" + s.bare()}, "high")
		}
	}
	if len(delivered) == 0 {
		if (typ == "chat" || typ == "normal" || typ == "") && hasContent(el) && el.Child("no-store", nsHints) == nil {
			off := el.Copy()
			off.Add(E("delay", nsDelay, "from", srv.domain, "stamp", time.Now().UTC().Format("2006-01-02T15:04:05.000Z")))
			u := srv.store.Users[to.Local]
			u.Offline = append(u.Offline, off.String())
			if len(u.Offline) > 1000 {
				u.Offline = u.Offline[len(u.Offline)-1000:]
			}
			srv.save()
		}
		return
	}
	// received carbons to the recipient's other resources (only when addressed to a full JID)
	if carbon && to.Resource != "" {
		for _, r := range srv.resources(to.Bare()) {
			if r.carbons && r.resource != to.Resource {
				r.SendElem(carbonWrap("received", r, el))
			}
		}
	}
}

// ---------- presence ----------

func (srv *Server) contactsWithSub(user *User, subs ...string) []string {
	var out []string
	for jid, it := range user.Roster {
		for _, sb := range subs {
			if it.Sub == sb {
				out = append(out, jid)
				break
			}
		}
	}
	sort.Strings(out)
	return out
}

func (srv *Server) broadcastPresence(s *Session, pres *Elem) {
	user := srv.store.Users[s.user]
	for _, jid := range srv.contactsWithSub(user, "from", "both") {
		if srv.blockedBetween(ParseJID(s.bare()), ParseJID(jid)) {
			continue
		}
		if d := ParseJID(jid).Domain; d != srv.domain {
			if srv.s2s != nil {
				p := pres.Copy()
				p.SetAttr("from", s.full()).SetAttr("to", jid)
				srv.s2s.route(p)
			}
			continue
		}
		for _, r := range srv.availableResources(jid) {
			p := pres.Copy()
			p.SetAttr("to", r.full())
			r.SendElem(p)
		}
	}
	for _, r := range srv.availableResources(s.bare()) {
		if r != s {
			p := pres.Copy()
			p.SetAttr("to", r.full())
			r.SendElem(p)
		}
	}
}

func (srv *Server) sendPresencesOf(bare string, to *Session) {
	if srv.blockedBetween(ParseJID(bare), ParseJID(to.bare())) {
		return
	}
	for _, r := range srv.availableResources(bare) {
		if r == to || r.presence == nil {
			continue
		}
		p := r.presence.Copy()
		p.SetAttr("to", to.full())
		to.SendElem(p)
	}
}

func (srv *Server) handlePresence(s *Session, el *Elem) {
	typ := el.Attr("type")
	switch typ {
	case "subscribe", "subscribed", "unsubscribe", "unsubscribed":
		to := ParseJID(el.Attr("to"))
		if to.Local == "" || to.Domain != srv.domain || to.Bare() == s.bare() {
			return
		}
		srv.outboundSubscription(s, to.Bare(), typ)
		return
	case "probe":
		to := ParseJID(el.Attr("to"))
		if c := srv.store.Users[to.Local]; c != nil && to.Domain == srv.domain {
			if it := c.Roster[s.bare()]; it != nil && (it.Sub == "from" || it.Sub == "both") {
				srv.sendPresencesOf(to.Bare(), s)
			}
		}
		return
	case "", "unavailable":
	default:
		if typ != "error" {
			s.SendElem(stanzaError(el, "modify", "bad-request"))
		}
		return
	}
	if el.Attr("to") != "" { // directed presence
		to := ParseJID(el.Attr("to"))
		if to.Domain != srv.domain {
			return
		}
		if to.Resource != "" {
			if t := srv.sessions[to.Bare()][to.Resource]; t != nil {
				t.SendElem(el)
			}
			return
		}
		for _, r := range srv.availableResources(to.Bare()) {
			p := el.Copy()
			p.SetAttr("to", r.full())
			r.SendElem(p)
		}
		return
	}
	if typ == "unavailable" {
		if s.available {
			s.available = false
			s.presence = nil
			srv.broadcastPresence(s, el)
		}
		return
	}
	initial := !s.available
	s.available = true
	s.priority, _ = strconv.Atoi(strings.TrimSpace(el.ChildText("priority", nsClient)))
	s.presence = el.Copy()
	srv.broadcastPresence(s, el)
	if !initial {
		return
	}
	user := srv.store.Users[s.user]
	for _, jid := range srv.contactsWithSub(user, "to", "both") {
		if ParseJID(jid).Domain != srv.domain {
			if srv.s2s != nil && !blocks(user, ParseJID(jid)) { // contacts on other servers: ask their server
				srv.s2s.route(E("presence", nsClient, "type", "probe", "from", s.bare(), "to", jid))
			}
			continue
		}
		srv.sendPresencesOf(jid, s)
	}
	srv.sendPresencesOf(s.bare(), s) // own other resources
	for _, from := range user.PendingIn {
		s.SendElem(E("presence", nsClient, "type", "subscribe", "from", from, "to", s.bare()))
	}
	if s.priority >= 0 && len(user.Offline) > 0 {
		for _, raw := range user.Offline {
			s.Send(raw)
		}
		user.Offline = nil
		srv.save()
	}
}

// routeRemote: a stanza of a local user for another server (federation).
func (srv *Server) routeRemote(s *Session, el *Elem, to JID) {
	typ := el.Attr("type")
	if srv.s2s == nil || srv.domainBlocked(to.Domain) {
		if typ != "error" && typ != "result" && !(el.Name == "presence" && typ != "") {
			s.SendElem(stanzaError(el, "cancel", "remote-server-not-found"))
		}
		return
	}
	switch el.Name {
	case "presence":
		switch typ {
		case "subscribe", "subscribed", "unsubscribe", "unsubscribed":
			if to.Local != "" {
				srv.remoteSubscription(s, to.Bare(), typ)
			}
			return
		case "":
			if s.directed == nil {
				s.directed = map[string]bool{}
			}
			s.directed[to.String()] = true
		case "unavailable":
			delete(s.directed, to.String())
		}
	case "message":
		if archivable(el) && to.Local != "" {
			id := srv.archiveChat(el, ParseJID(s.full()), to)
			_ = id
		}
		if isCarbonEligible(el) {
			for _, r := range srv.resources(s.bare()) {
				if r != s && r.carbons {
					r.SendElem(carbonWrap("sent", r, el))
				}
			}
		}
	}
	srv.s2s.route(el)
}

// outboundSubscription implements RFC 6121 subscription state transitions on both rosters
// (both accounts are local, so the server applies outbound and inbound processing at once).
func (srv *Server) outboundSubscription(s *Session, contact string, typ string) {
	me := srv.store.Users[s.user]
	cj := ParseJID(contact)
	if cj.Domain != srv.domain {
		if srv.s2s != nil {
			srv.remoteSubscription(s, contact, typ)
		}
		return
	}
	other := srv.store.Users[cj.Local]
	myBare := s.bare()
	if other == nil {
		return
	}
	mine := me.Roster[contact]
	theirs := other.Roster[myBare]
	deliver := func(t string) {
		for _, r := range srv.availableResources(contact) {
			r.SendElem(E("presence", nsClient, "type", t, "from", myBare, "to", r.full()))
		}
	}
	changed := false
	switch typ {
	case "subscribe":
		if mine == nil {
			mine = &RosterItem{JID: contact, Sub: "none"}
			me.Roster[contact] = mine
		}
		if mine.Sub == "to" || mine.Sub == "both" {
			srv.save()
			return
		}
		mine.Ask = "subscribe"
		srv.rosterPush(me, mine)
		changed = true
		if theirs != nil && (theirs.Sub == "from" || theirs.Sub == "both") {
			// already approved: answer on the contact's behalf
			srv.applySubscribed(me, mine, contact)
		} else {
			if !contains(other.PendingIn, myBare) {
				other.PendingIn = append(other.PendingIn, myBare)
			}
			deliver("subscribe")
			srv.pushTo(cj.Local, pushPayload{Type: "contact", Title: "Demande de contact", Body: srv.displayName(me.Name) + " (" + myBare + ") veut vous ajouter", Tag: "contact:" + myBare, URL: "/"}, "normal")
		}
	case "subscribed":
		pending := contains(me.PendingIn, contact)
		me.PendingIn = remove(me.PendingIn, contact)
		if mine == nil {
			mine = &RosterItem{JID: contact, Sub: "none"}
			me.Roster[contact] = mine
		}
		if mine.Sub == "from" || mine.Sub == "both" {
			break
		}
		if !pending && (theirs == nil || theirs.Ask != "subscribe") {
			// pre-approval is not supported; ignore unsolicited approvals
			changed = true
			break
		}
		if mine.Sub == "none" {
			mine.Sub = "from"
		} else {
			mine.Sub = "both"
		}
		srv.rosterPush(me, mine)
		changed = true
		if theirs != nil {
			// updates their roster, notifies them and sends them my current presence
			srv.applySubscribed(other, theirs, myBare)
		} else {
			deliver("subscribed")
		}
	case "unsubscribe":
		if mine != nil && (mine.Sub == "to" || mine.Sub == "both" || mine.Ask != "") {
			mine.Ask = ""
			if mine.Sub == "to" {
				mine.Sub = "none"
			} else if mine.Sub == "both" {
				mine.Sub = "from"
			}
			srv.rosterPush(me, mine)
			changed = true
		}
		other.PendingIn = remove(other.PendingIn, myBare)
		if theirs != nil && (theirs.Sub == "from" || theirs.Sub == "both") {
			if theirs.Sub == "from" {
				theirs.Sub = "none"
			} else {
				theirs.Sub = "to"
			}
			srv.rosterPush(other, theirs)
			changed = true
		}
		deliver("unsubscribe")
	case "unsubscribed":
		me.PendingIn = remove(me.PendingIn, contact)
		changed = true
		if mine != nil && (mine.Sub == "from" || mine.Sub == "both") {
			if mine.Sub == "from" {
				mine.Sub = "none"
			} else {
				mine.Sub = "to"
			}
			srv.rosterPush(me, mine)
		}
		if theirs != nil && (theirs.Sub == "to" || theirs.Sub == "both" || theirs.Ask != "") {
			theirs.Ask = ""
			if theirs.Sub == "to" {
				theirs.Sub = "none"
			} else if theirs.Sub == "both" {
				theirs.Sub = "from"
			}
			srv.rosterPush(other, theirs)
		}
		deliver("unsubscribed")
		for _, r := range srv.availableResources(myBare) {
			for _, c := range srv.availableResources(contact) {
				c.SendElem(E("presence", nsClient, "type", "unavailable", "from", r.full(), "to", c.full()))
			}
		}
	}
	if changed {
		srv.save()
	}
}

// applySubscribed: subscriber's item for contact moves to "to"/"both".
func (srv *Server) applySubscribed(subscriber *User, it *RosterItem, contact string) {
	it.Ask = ""
	if it.Sub == "none" {
		it.Sub = "to"
	} else if it.Sub == "from" {
		it.Sub = "both"
	}
	srv.rosterPush(subscriber, it)
	subBare := subscriber.Name + "@" + srv.domain
	for _, r := range srv.availableResources(subBare) {
		r.SendElem(E("presence", nsClient, "type", "subscribed", "from", contact, "to", r.full()))
		srv.sendPresencesOf(contact, r)
	}
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func remove(list []string, v string) []string {
	out := list[:0]
	for _, x := range list {
		if x != v {
			out = append(out, x)
		}
	}
	return out
}

// ---------- private XML storage (XEP-0049), used for bookmarks (XEP-0048) ----------

func (srv *Server) handlePrivate(s *Session, el *Elem, q *Elem) {
	if len(q.Children) != 1 || q.Children[0].NS == "" || strings.HasPrefix(q.Children[0].NS, "jabber:") {
		s.SendElem(stanzaError(el, "modify", "not-acceptable"))
		return
	}
	payload := q.Children[0]
	u := srv.store.Users[s.user]
	res := iqResult(el, "").DelAttr("from")
	if el.Attr("type") == "get" {
		out := E(payload.Name, payload.NS)
		if raw, ok := u.Private[payload.NS]; ok {
			if parsed, err := ParseElem([]byte(raw)); err == nil {
				out = parsed
			}
		}
		s.SendElem(res.Add(E("query", nsPrivate).Add(out)))
		return
	}
	if u.Private == nil {
		u.Private = map[string]string{}
	}
	u.Private[payload.NS] = payload.String()
	srv.save()
	s.SendElem(res)
}

// displayName: the user's published nickname (XEP-0172), else the account name.
func (srv *Server) displayName(user string) string {
	if u := srv.store.Users[user]; u != nil {
		if n := u.Pep["http://jabber.org/protocol/nick"]; n != nil && len(n.Items) > 0 {
			if e, err := ParseElem([]byte(n.Items[len(n.Items)-1].XML)); err == nil && strings.TrimSpace(e.Text) != "" {
				return strings.TrimSpace(e.Text)
			}
		}
	}
	return user
}
