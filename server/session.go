package main

import (
	"encoding/base64"
	"log"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	nsFraming  = "urn:ietf:params:xml:ns:xmpp-framing"
	nsStreams  = "http://etherx.jabber.org/streams"
	nsStreamE  = "urn:ietf:params:xml:ns:xmpp-streams"
	nsSASL     = "urn:ietf:params:xml:ns:xmpp-sasl"
	nsBind     = "urn:ietf:params:xml:ns:xmpp-bind"
	nsSession  = "urn:ietf:params:xml:ns:xmpp-session"
	nsStanzas  = "urn:ietf:params:xml:ns:xmpp-stanzas"
	nsClient   = "jabber:client"
	nsRoster   = "jabber:iq:roster"
	nsRegister = "jabber:iq:register"
	nsRegFeat  = "http://jabber.org/features/iq-register"
	nsDiscoI   = "http://jabber.org/protocol/disco#info"
	nsDiscoT   = "http://jabber.org/protocol/disco#items"
	nsPing     = "urn:xmpp:ping"
	nsCarbons  = "urn:xmpp:carbons:2"
	nsForward  = "urn:xmpp:forward:0"
	nsDelay    = "urn:xmpp:delay"
	nsHints    = "urn:xmpp:hints"
)

// clientConn: how stanzas reach the client (WebSocket, or a TCP stream for native apps).
type clientConn interface {
	WriteTexts(msgs []string) error
	Close()
}

type Session struct {
	srv     *Server
	ws      clientConn
	tcp     *tcpStream // native XMPP apps (port 5222/5223); nil for WebSocket
	ip      string     // address of the client
	appPass string     // name of the application password used to log in ("" = account password)
	// asked for the block list: receives its changes (XEP-0191)
	blockingAsked bool
	needOTP       bool // two-factor authentication: a code must be given before binding
	restart       bool // TCP: the stream restarts (after SASL)
	since         time.Time
	id            string
	user          string
	resource      string
	authed        bool
	bound         bool
	boundFlag     atomic.Bool // bound, readable from other goroutines
	scram         *scramState

	// outgoing queue, bounded in bytes (a room of 1000 people sends 1000 presences at once)
	qmu     sync.Mutex
	qcond   *sync.Cond
	queue   []string
	qbytes  int
	qclosed bool
	writing bool

	// presence state (guarded by srv.mu)
	available bool
	presence  *Elem
	priority  int
	carbons   bool
	directed  map[string]bool // directed presences sent to other servers (rooms there), by full JID

	remote string // set for a person of another server in our rooms: full JID, stanzas go out by federation

	// Stream Management (sm.go)
	sm          smState     // counters and unacknowledged stanzas (guarded by qmu)
	detached    bool        // connection lost, waiting to be resumed (guarded by srv.mu and qmu)
	hibernate   *time.Timer // end of the wait (guarded by srv.mu)
	gen         int         // changes when the session moves to another connection (guarded by qmu)
	noResume    atomic.Bool // closed on purpose (</stream>, kicked…): no hibernation
	resumedInto *Session    // set by <resume/>: the reading loop continues with that session
}

// loginTimeout: a connection that has not logged in (password, second factor, bind) by then is
// closed, so idle connections cannot pile up.
const loginTimeout = 3 * time.Minute

func newSession(srv *Server, ws clientConn, ip string) *Session {
	s := &Session{srv: srv, ws: ws, id: randID(), ip: ip, since: time.Now()}
	s.qcond = sync.NewCond(&s.qmu)
	time.AfterFunc(loginTimeout, func() {
		if !s.boundFlag.Load() {
			s.ws.Close()
		}
	})
	return s
}

func (s *Session) full() string {
	if s.remote != "" {
		return s.remote
	}
	return s.user + "@" + s.srv.domain + "/" + s.resource
}
func (s *Session) bare() string {
	if s.remote != "" {
		return ParseJID(s.remote).Bare()
	}
	return s.user + "@" + s.srv.domain
}

// maxQueueBytes: a client that falls this far behind is disconnected.
const maxQueueBytes = 16 << 20

// Send never blocks; a client that can't keep up is disconnected.
func (s *Session) Send(x string) {
	if s.remote != "" {
		if s.srv.s2s != nil {
			s.srv.s2s.routeRaw(ParseJID(s.remote).Domain, x)
		}
		return
	}
	s.qmu.Lock()
	defer s.qmu.Unlock()
	if s.sm.enabled || s.detached {
		if !s.smOutgoing(x) {
			return
		}
	}
	if s.qclosed {
		return
	}
	if s.qbytes+len(x) > maxQueueBytes {
		s.qclosed = true
		s.queue = nil
		log.Printf("session %s (%s) : trop de données en attente, déconnexion", s.id, s.user)
		go s.ws.Close()
		s.qcond.Broadcast()
		return
	}
	s.queue = append(s.queue, x)
	s.qbytes += len(x)
	s.qcond.Signal()
}

func (s *Session) SendElem(e *Elem) { s.Send(e.String()) }

func (s *Session) closeQueue() {
	s.qmu.Lock()
	s.qclosed = true
	s.qcond.Broadcast()
	s.qmu.Unlock()
}

func (s *Session) writer() {
	s.qmu.Lock()
	gen, ws := s.gen, s.ws
	s.qmu.Unlock()
	for {
		s.qmu.Lock()
		for len(s.queue) == 0 && !s.qclosed && s.gen == gen {
			s.qcond.Wait()
		}
		if len(s.queue) == 0 || s.gen != gen {
			s.qmu.Unlock()
			return // closed, or the session moved to another connection (resumed)
		}
		batch := s.queue
		s.queue = nil
		s.qbytes = 0
		s.writing = true
		s.qmu.Unlock()
		err := ws.WriteTexts(batch)
		s.qmu.Lock()
		s.writing = false
		same := s.gen == gen
		s.qmu.Unlock()
		if err != nil {
			ws.Close()
			if same {
				s.closeQueue()
			}
			return
		}
	}
}

// end: the connection of this reading loop is over (gen: the session's connection it served).
// A resumable session hibernates instead of ending (sm.go).
func (s *Session) end(gen int) {
	s.srv.mu.Lock()
	s.qmu.Lock()
	current := s.gen == gen
	resumable := s.sm.resumable && s.bound && !s.noResume.Load()
	ws := s.ws
	s.qmu.Unlock()
	if !current { // resumed on another connection meanwhile: nothing to end
		s.srv.mu.Unlock()
		return
	}
	if resumable && !s.detached {
		s.detachLocked()
		s.srv.mu.Unlock()
		return
	}
	if !s.detached {
		s.srv.endSessionLocked(s)
	}
	s.srv.mu.Unlock()
	s.closeQueue()
	ws.Close()
}

// loopEnd: what a reading loop calls when its connection ends: the session it serves now (after a
// resumption, the resumed one) with the connection generation it took over.
func loopEnd(s **Session, gen *int) func() {
	return func() { (*s).end(*gen) }
}

// run: a WebSocket session (RFC 7395).
func (s *Session) run(ws *WSConn) {
	gen := 0
	defer loopEnd(&s, &gen)()
	go s.writer()
	ws.ReadTimeout = 2 * time.Minute
	stop := make(chan struct{})
	defer close(stop)
	go ws.KeepAlive(50*time.Second, stop)
	if s.srv.ipBannedLocked(s.ip) {
		s.streamError("policy-violation")
		return
	}
	for {
		data, err := ws.ReadMessage()
		if err != nil {
			return
		}
		el, err := ParseElem(data)
		if err != nil {
			s.streamError("not-well-formed")
			return
		}
		if !s.handle(el) {
			return
		}
		if s.resumedInto != nil { // <resume/>: this connection now serves the old session
			next := s.resumedInto
			s.resumedInto = nil
			s = next
			s.qmu.Lock()
			gen = s.gen
			s.qmu.Unlock()
		}
	}
}

func (s *Session) streamError(cond string) {
	s.noResume.Store(true)
	if s.tcp != nil {
		s.Send(`<stream:error><` + cond + ` xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error></stream:stream>`)
		return
	}
	s.SendElem(E("error", nsStreams).Add(E(cond, nsStreamE)))
	s.SendElem(E("close", nsFraming))
}

// sendFeatures: <stream:features> (with the "stream" prefix on TCP: some apps expect it).
func (s *Session) sendFeatures() {
	f := s.features()
	if s.tcp == nil {
		s.SendElem(f)
		return
	}
	var b strings.Builder
	b.WriteString("<stream:features>")
	for _, c := range f.Children {
		b.WriteString(c.String())
	}
	b.WriteString("</stream:features>")
	s.Send(b.String())
}

func (s *Session) features() *Elem {
	f := E("features", nsStreams)
	switch {
	case s.tcp != nil && !s.tcp.secure && !s.authed:
		// TLS first: passwords never travel in clear
		f.Add(E("starttls", nsTLS).Add(E("required", nsTLS)))
	case !s.authed:
		m := E("mechanisms", nsSASL)
		for _, n := range []string{"SCRAM-SHA-256", "SCRAM-SHA-1", "PLAIN"} {
			m.Add(E("mechanism", nsSASL).T(n))
		}
		f.Add(m)
		s.srv.mu.Lock()
		open := s.srv.registrationOpen()
		s.srv.mu.Unlock()
		if open {
			f.Add(E("register", nsRegFeat))
		}
	case !s.bound:
		f.Add(E("bind", nsBind))
		f.Add(E("session", nsSession).Add(E("optional", nsSession)))
		f.Add(E("sm", nsSM)) // XEP-0198: resume a previous session, or enable after binding
	}
	return f
}

// handle processes one top-level element; returns false to end the session.
func (s *Session) handle(el *Elem) bool {
	if el.NS == nsFraming {
		switch el.Name {
		case "open":
			if strings.ToLower(el.Attr("to")) != s.srv.domain {
				s.streamError("host-unknown")
				return false
			}
			s.SendElem(E("open", nsFraming, "from", s.srv.domain, "id", randID(), "version", "1.0", "xml:lang", "en"))
			s.sendFeatures()
			return true
		case "close":
			s.noResume.Store(true) // closed on purpose: no hibernation
			s.SendElem(E("close", nsFraming))
			return false
		}
		return true
	}
	if !s.authed {
		return s.handlePreAuth(el)
	}
	if !s.bound {
		if el.NS == nsSM && el.Name == "resume" && !s.needOTP {
			s.resume(el)
			return true
		}
		if el.NS == nsSM {
			s.Send("<failed xmlns='" + nsSM + "'><unexpected-request xmlns='" + nsStanzas + "'/></failed>")
			return true
		}
		if el.Name == "iq" && el.NS == nsClient && el.Child("verify", ns2FA) != nil {
			s.handleVerify(el)
			return true
		}
		if el.Name == "iq" && el.NS == nsClient {
			if b := el.Child("bind", nsBind); b != nil && el.Attr("type") == "set" && s.needOTP {
				// two-factor authentication: the code first
				e := withErrorText(stanzaError(el, "auth", "not-authorized"), "Code de double authentification requis.")
				if er := e.Child("error", ""); er != nil {
					er.Add(E("otp-required", ns2FA))
				}
				s.SendElem(e)
				return true
			}
			if b := el.Child("bind", nsBind); b != nil && el.Attr("type") == "set" {
				s.srv.mu.Lock()
				res := strings.TrimSpace(b.ChildText("resource", nsBind))
				s.srv.bind(s, res)
				s.SendElem(E("iq", nsClient, "type", "result", "id", el.Attr("id")).Add(
					E("bind", nsBind).Add(E("jid", nsBind).T(s.full()))))
				s.srv.sendMOTD(s)
				s.srv.loggedIn(s)
				s.srv.mu.Unlock()
				return true
			}
		}
		s.streamError("not-authorized")
		return false
	}
	if el.NS == nsSM {
		return s.handleSM(el)
	}
	if el.NS != nsClient || (el.Name != "iq" && el.Name != "message" && el.Name != "presence") {
		s.streamError("unsupported-stanza-type")
		return false
	}
	s.srv.mu.Lock()
	s.srv.handleStanza(s, el)
	s.srv.mu.Unlock()
	s.smCounted()
	return true
}

func saslFailure(cond string) *Elem {
	return E("failure", nsSASL).Add(E(cond, nsSASL))
}

func (s *Session) lookupUser(name string) *User {
	s.srv.mu.Lock()
	defer s.srv.mu.Unlock()
	return s.srv.store.Users[name]
}

func (s *Session) authSuccess(user string, extra string) {
	s.srv.mu.Lock()
	disabled := s.srv.isDisabled(user)
	unverified := s.srv.unverified(user)
	s.srv.mu.Unlock()
	if disabled || unverified {
		s.scram = nil
		f := saslFailure("account-disabled")
		if unverified && !disabled {
			f.Add(E("text", nsSASL).T(textUnverified))
		}
		s.SendElem(f)
		return
	}
	s.authed = true
	s.user = user
	s.scram = nil
	s.restart = s.tcp != nil
	s.srv.mu.Lock()
	s.srv.afterAuth(s)
	s.srv.mu.Unlock()
	succ := E("success", nsSASL)
	if extra != "" {
		succ.T(base64.StdEncoding.EncodeToString([]byte(extra)))
	}
	s.SendElem(succ)
}

// loginBlocked: too many failed logins from this address recently (administration: login_failures).
func (s *Session) loginBlocked() bool {
	s.srv.mu.Lock()
	max := s.srv.limitLoginFailures()
	s.srv.mu.Unlock()
	return max > 0 && s.srv.limits.count("loginfail:"+s.ip, 15*time.Minute) >= max
}

func (s *Session) authFailed(cond, user string) {
	s.scram = nil
	if cond == "not-authorized" {
		s.srv.limits.record("loginfail:" + s.ip)
		countTotal("login_failures")
		log.Printf("connexion refusée : %q depuis %s", user, s.ip)
	}
	s.SendElem(saslFailure(cond))
}

func (s *Session) handlePreAuth(el *Elem) bool {
	switch {
	case el.NS == nsSASL && el.Name == "auth" && s.loginBlocked():
		s.SendElem(E("failure", nsSASL).Add(E("temporary-auth-failure", nsSASL), E("text", nsSASL).T("Trop d'essais : réessayez dans quelques minutes.")))
		return true
	case el.NS == nsSASL && el.Name == "auth":
		mech := el.Attr("mechanism")
		payload, err := base64.StdEncoding.DecodeString(strings.TrimSpace(el.Text))
		if err != nil {
			s.SendElem(saslFailure("incorrect-encoding"))
			return true
		}
		switch {
		case mech == "PLAIN":
			user, pass, err := parsePlain(payload)
			if err != nil {
				s.SendElem(saslFailure("malformed-request"))
				return true
			}
			if u := s.lookupUser(user); u != nil && checkPassword(u, pass) {
				s.authSuccess(user, "")
			} else if app := s.checkAppPassword(user, pass); app != "" {
				s.appPass = app
				s.authSuccess(user, "")
			} else {
				s.authFailed("not-authorized", user)
			}
		case mechHashes[mech] != nil:
			st, first, err := scramFirst(mech, string(payload), s.lookupUser)
			if err != nil {
				s.SendElem(saslFailure("malformed-request"))
				return true
			}
			s.scram = st
			s.SendElem(E("challenge", nsSASL).T(base64.StdEncoding.EncodeToString([]byte(first))))
		default:
			s.SendElem(saslFailure("invalid-mechanism"))
		}
		return true
	case el.NS == nsSASL && el.Name == "response":
		if s.scram == nil {
			s.SendElem(saslFailure("malformed-request"))
			return true
		}
		payload, err := base64.StdEncoding.DecodeString(strings.TrimSpace(el.Text))
		if err != nil {
			s.scram = nil
			s.SendElem(saslFailure("incorrect-encoding"))
			return true
		}
		final, err := scramFinal(s.scram, string(payload), s.lookupUser)
		if err != nil {
			s.authFailed(err.Error(), s.scram.user)
			return true
		}
		s.appPass = s.scram.app
		s.authSuccess(s.scram.user, final)
		return true
	case el.NS == nsSASL && el.Name == "abort":
		s.scram = nil
		s.SendElem(saslFailure("aborted"))
		return true
	case el.NS == nsClient && el.Name == "iq" && el.Child("query", nsRegister) != nil:
		if el.Attr("type") == "set" {
			// password rules first, without the server lock (the breach check uses the network)
			user, pass := registerCredentials(el.Child("query", nsRegister))
			if err := s.srv.passwordAllowed(user, pass); err != nil {
				s.SendElem(withErrorText(stanzaError(el, "modify", "not-acceptable"), err.Error()))
				return true
			}
		}
		s.srv.mu.Lock()
		if s.srv.setupPending() {
			s.srv.mu.Unlock()
			s.SendElem(withErrorText(stanzaError(el, "cancel", "not-allowed"), "Le serveur n’est pas encore configuré : terminez l’assistant de premier lancement."))
			return true
		}
		if !s.srv.registrationOpen() {
			s.srv.mu.Unlock()
			s.SendElem(stanzaError(el, "cancel", "not-allowed"))
			return true
		}
		reply := s.srv.handleRegister(el, s.ip)
		s.srv.mu.Unlock()
		s.SendElem(reply)
		return true
	}
	s.streamError("not-authorized")
	return false
}
