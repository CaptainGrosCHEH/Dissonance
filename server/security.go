package main

// Account security (namespace urn:xmppchat:account:0, IQ to the server domain):
//   - two-factor authentication with a code generator app (TOTP, RFC 6238), optional or required
//     by the administration (setting "totp": off, optional, admins, required),
//   - application passwords for native XMPP apps (they cannot ask for the code),
//   - e-mail address, password change, and password reset by e-mail (SMTP settings in the
//     administration), personal data export.
//
//   get <security/>
//   set <totp-begin/>  <totp-enable code/>  <totp-disable code/>
//   set <app-password-create name/>  <app-password-delete id/>
//   set <email>adresse</email>  <change-password old new/>  get <export-token/>
//   before binding: set <verify xmlns='urn:xmppchat:2fa:0'><code/></verify>

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	nsAccount = "urn:xmppchat:account:0"
	ns2FA     = "urn:xmppchat:2fa:0"
)

type AppPassword struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Created  string            `json:"created"`
	LastUsed string            `json:"lastUsed,omitempty"`
	Creds    map[string]*Creds `json:"creds"` // same salt as the account password (SCRAM)
}

type UserSecurity struct {
	Email       string        `json:"email,omitempty"`
	TOTPSecret  string        `json:"totpSecret,omitempty"`
	TOTPEnabled bool          `json:"totpEnabled,omitempty"`
	TOTPLast    int64         `json:"totpLast,omitempty"` // last time step used (no replay)
	Recovery    []string      `json:"recovery,omitempty"` // SHA-256 of unused recovery codes
	Apps        []AppPassword `json:"apps,omitempty"`
	LastLogin   string        `json:"lastLogin,omitempty"`
	LastIP      string        `json:"lastIp,omitempty"`
	// devices that skip the code (checked "remember this device"), SHA-256 of their token
	Trusted []TrustedDevice `json:"trusted,omitempty"`
	// XMPP applications registered for push notifications (xmpppush.go, XEP-0357)
	XmppPush []XmppPushReg `json:"xmppPush,omitempty"`
	// e-mail confirmation at sign-up (verify.go)
	Unverified bool   `json:"unverified,omitempty"`
	VerifyHash string `json:"verifyHash,omitempty"` // SHA-256 of the link's token
	VerifySent string `json:"verifySent,omitempty"` // creation of the account (RFC 3339)
	// creation of the account (RFC 3339; empty for accounts made before 1.13)
	Created string `json:"created,omitempty"`
	// blocked addresses or domains (XEP-0191, blocking.go)
	Blocked []string `json:"blocked,omitempty"`
}

type TrustedDevice struct {
	Hash     string `json:"hash"`
	Created  string `json:"created"`
	LastUsed string `json:"lastUsed,omitempty"`
}

func (u *User) sec() *UserSecurity {
	if u.Security == nil {
		u.Security = &UserSecurity{}
	}
	return u.Security
}

// ---------- TOTP (RFC 6238: HMAC-SHA1, 30 s, 6 digits) ----------

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

func totpCode(secret string, step int64) string {
	key, err := b32.DecodeString(strings.ToUpper(strings.ReplaceAll(secret, " ", "")))
	if err != nil {
		return ""
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	m := hmac.New(sha1.New, key)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	v := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", v%1000000)
}

// totpCheck accepts the code of the current period, or of the previous/next one (clock drift);
// returns the step used (0: refused).
func totpCheck(secret, code string, last int64) int64 {
	code = strings.ReplaceAll(strings.TrimSpace(code), " ", "")
	if len(code) != 6 {
		return 0
	}
	now := time.Now().Unix() / 30
	for _, st := range []int64{now, now - 1, now + 1} {
		if st > last && subtle.ConstantTimeCompare([]byte(totpCode(secret, st)), []byte(code)) == 1 {
			return st
		}
	}
	return 0
}

func hashCode(c string) string {
	h := sha256.Sum256([]byte(strings.ToLower(strings.ReplaceAll(strings.TrimSpace(c), "-", ""))))
	return hex.EncodeToString(h[:])
}

// verifySecondFactor: a TOTP code, or one of the recovery codes (used once).
func (srv *Server) verifySecondFactor(u *User, code string) bool {
	sec := u.sec()
	if st := totpCheck(sec.TOTPSecret, code, sec.TOTPLast); st != 0 {
		sec.TOTPLast = st
		srv.save()
		return true
	}
	h := hashCode(code)
	for i, r := range sec.Recovery {
		if subtle.ConstantTimeCompare([]byte(r), []byte(h)) == 1 {
			sec.Recovery = append(sec.Recovery[:i:i], sec.Recovery[i+1:]...)
			srv.save()
			return true
		}
	}
	return false
}

// totpPolicy: off, optional (default), admins (required for administrators), required.
func (srv *Server) totpPolicy() string {
	switch p := srv.setting("totp"); p {
	case "off", "admins", "required":
		return p
	}
	return "optional"
}

func (srv *Server) totpRequired(user string) bool {
	switch srv.totpPolicy() {
	case "required":
		return true
	case "admins":
		return srv.isAdmin(user)
	}
	return false
}

// ---------- application passwords ----------

func newAppPassword() string {
	const letters = "abcdefghjkmnpqrstuvwxyz23456789"
	b := make([]byte, 16)
	rand.Read(b)
	var out strings.Builder
	for i, c := range b {
		if i > 0 && i%4 == 0 {
			out.WriteByte('-')
		}
		out.WriteByte(letters[int(c)%len(letters)])
	}
	return out.String()
}

// appCreds derives an application password with the salts of the account password, so SCRAM
// (which announces one salt) can check it too.
func appCreds(u *User, password string) map[string]*Creds {
	m := map[string]*Creds{}
	for name, h := range mechHashes {
		if c := u.Creds[name]; c != nil {
			m[name] = deriveCreds(h, password, c.Salt, c.Iter)
		}
	}
	return m
}

// checkAppPassword (PLAIN): the name of the matching application password.
func (s *Session) checkAppPassword(user, pass string) string {
	s.srv.mu.Lock()
	defer s.srv.mu.Unlock()
	u := s.srv.store.Users[user]
	if u == nil || u.Security == nil {
		return ""
	}
	for i := range u.Security.Apps {
		a := &u.Security.Apps[i]
		c := a.Creds["SCRAM-SHA-256"]
		if c == nil {
			continue
		}
		if d := deriveCreds(sha256.New, pass, c.Salt, c.Iter); subtle.ConstantTimeCompare(d.Stored, c.Stored) == 1 {
			a.LastUsed = time.Now().UTC().Format(time.RFC3339)
			s.srv.save()
			return a.Name
		}
	}
	return ""
}

// setPassword changes the account password; application passwords (derived with the old
// salts) are removed.
// setPassword changes the password: application passwords, trusted devices and every open
// session except `keep` (the one that asked for the change) are revoked. Caller holds srv.mu.
func (srv *Server) setPassword(u *User, pw string, keep *Session) {
	u.Creds = credsForPassword(pw)
	if u.Security != nil {
		u.Security.Apps, u.Security.Trusted = nil, nil
	}
	srv.save()
	for _, sess := range srv.sessions[u.Name+"@"+srv.domain] {
		if sess != keep {
			sess.SendElem(E("error", nsStreams).Add(E("not-authorized", nsStreamE), E("text", nsStreamE).T("mot de passe changé")))
			sess.terminateLocked()
		}
	}
}

// ---------- after authentication ----------

// afterAuth: what the session must do before binding (second factor), and login bookkeeping.
func (srv *Server) afterAuth(s *Session) {
	u := srv.store.Users[s.user]
	if u == nil {
		return
	}
	if u.Security != nil && u.Security.TOTPEnabled && s.appPass == "" {
		s.needOTP = true
	}
}

func (srv *Server) loggedIn(s *Session) {
	if u := srv.store.Users[s.user]; u != nil {
		sec := u.sec()
		sec.LastLogin = time.Now().UTC().Format(time.RFC3339)
		sec.LastIP = s.ip
		srv.save()
	}
	srv.countStat("logins")
}

// handleVerify: the code of the second factor, before binding.
func (s *Session) handleVerify(el *Elem) {
	q := el.Child("verify", ns2FA)
	s.srv.mu.Lock()
	defer s.srv.mu.Unlock()
	u := s.srv.store.Users[s.user]
	if q == nil || u == nil || el.Attr("type") != "set" {
		s.SendElem(stanzaError(el, "modify", "bad-request"))
		return
	}
	max := s.srv.limitLoginFailures()
	if max > 0 && s.srv.limits.count("otpfail:"+s.user, 15*time.Minute) >= max {
		s.SendElem(withErrorText(stanzaError(el, "wait", "resource-constraint"), "Trop d'essais : réessayez dans quelques minutes."))
		return
	}
	sec := u.sec()
	if tok := strings.TrimSpace(q.ChildText("token", ns2FA)); tok != "" {
		h := hashCode(tok)
		for i := range sec.Trusted {
			if subtle.ConstantTimeCompare([]byte(sec.Trusted[i].Hash), []byte(h)) == 1 {
				sec.Trusted[i].LastUsed = time.Now().UTC().Format(time.RFC3339)
				s.srv.save()
				s.needOTP = false
				s.SendElem(E("iq", nsClient, "type", "result", "id", el.Attr("id")))
				return
			}
		}
		s.srv.limits.record("otpfail:" + s.user)
		s.SendElem(withErrorText(stanzaError(el, "auth", "not-authorized"), "Appareil non reconnu."))
		return
	}
	code := q.Child("code", ns2FA)
	if code == nil || !s.srv.verifySecondFactor(u, code.Text) {
		s.srv.limits.record("otpfail:" + s.user)
		s.SendElem(withErrorText(stanzaError(el, "auth", "not-authorized"), "Code incorrect."))
		return
	}
	s.needOTP = false
	res := E("iq", nsClient, "type", "result", "id", el.Attr("id"))
	if code.Attr("remember") == "1" {
		tok := randID() + randID() + randID()
		sec.Trusted = append(sec.Trusted, TrustedDevice{Hash: hashCode(tok), Created: time.Now().UTC().Format(time.RFC3339)})
		if len(sec.Trusted) > 20 {
			sec.Trusted = sec.Trusted[len(sec.Trusted)-20:]
		}
		s.srv.save()
		res.Add(E("verify", ns2FA).Add(E("token", ns2FA).T(tok)))
	}
	s.SendElem(res)
}

func b64std(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

func withErrorText(e *Elem, text string) *Elem {
	if er := e.Child("error", ""); er != nil {
		er.Add(E("text", nsStanzas).T(text))
	}
	return e
}

// ---------- account IQ ----------

var pendingTOTP = struct {
	sync.Mutex
	m map[string]string // user -> secret being set up
}{m: map[string]string{}}

func (srv *Server) handleAccountIQ(s *Session, el *Elem, q *Elem) {
	u := srv.store.Users[s.user]
	typ := el.Attr("type")
	ok := func(children ...*Elem) {
		s.SendElem(iqResult(el, srv.domain).Add(E(q.Name, nsAccount).Add(children...)))
	}
	bad := func(cond, text string) { s.SendElem(withErrorText(stanzaError(el, "modify", cond), text)) }
	sec := u.sec()
	// a session opened with an application password may read its security page, nothing more:
	// otherwise a stolen app password would let one create others, change the e-mail address
	// (then reset the password by e-mail) or turn on a second factor and lock the owner out
	if s.appPass != "" && typ == "set" {
		s.SendElem(withErrorText(stanzaError(el, "auth", "forbidden"), "Connectez-vous avec le mot de passe du compte pour modifier la sécurité."))
		return
	}
	switch {
	case q.Name == "security" && typ == "get":
		res := []*Elem{
			E("email", nsAccount).T(sec.Email),
			E("totp", nsAccount, "enabled", boolStr(sec.TOTPEnabled), "policy", srv.totpPolicy(), "required", boolStr(srv.totpRequired(s.user)), "recovery-left", strconv.Itoa(len(sec.Recovery))),
			E("mail", nsAccount, "configured", boolStr(srv.smtpConfigured())),
			E("session", nsAccount, "app-password", s.appPass),
			E("trusted", nsAccount, "count", strconv.Itoa(len(sec.Trusted))),
		}
		for _, a := range sec.Apps {
			res = append(res, E("app", nsAccount, "id", a.ID, "name", a.Name, "created", a.Created, "last-used", a.LastUsed))
		}
		ok(res...)

	case q.Name == "totp-begin" && typ == "set":
		if srv.totpPolicy() == "off" {
			bad("not-allowed", "La double authentification est désactivée sur ce serveur.")
			return
		}
		secret := b32.EncodeToString(randBytes(20))
		pendingTOTP.Lock()
		pendingTOTP.m[s.user] = secret
		pendingTOTP.Unlock()
		uri := fmt.Sprintf("otpauth://totp/%s:%s?secret=%s&issuer=%s&algorithm=SHA1&digits=6&period=30",
			url.PathEscape("Dissonance ("+srv.domain+")"), url.PathEscape(s.bare()), secret, url.QueryEscape("Dissonance ("+srv.domain+")"))
		ok(E("secret", nsAccount).T(secret), E("uri", nsAccount).T(uri))

	case q.Name == "totp-enable" && typ == "set":
		pendingTOTP.Lock()
		secret := pendingTOTP.m[s.user]
		pendingTOTP.Unlock()
		if secret == "" {
			bad("bad-request", "Recommencez la configuration.")
			return
		}
		st := totpCheck(secret, q.Attr("code"), 0)
		if st == 0 {
			bad("not-acceptable", "Code incorrect : vérifiez l'heure du téléphone.")
			return
		}
		pendingTOTP.Lock()
		delete(pendingTOTP.m, s.user)
		pendingTOTP.Unlock()
		sec.TOTPSecret, sec.TOTPEnabled, sec.TOTPLast = secret, true, st
		var codes []*Elem
		sec.Recovery = nil
		for i := 0; i < 10; i++ {
			c := newAppPassword()[:9] // xxxx-xxxx
			sec.Recovery = append(sec.Recovery, hashCode(c))
			codes = append(codes, E("code", nsAccount).T(c))
		}
		srv.save()
		log.Printf("%s : double authentification activée", s.bare())
		ok(codes...)

	case q.Name == "totp-disable" && typ == "set":
		if !sec.TOTPEnabled {
			ok()
			return
		}
		if srv.totpRequired(s.user) {
			bad("not-allowed", "La double authentification est obligatoire sur ce serveur.")
			return
		}
		if !srv.verifySecondFactor(u, q.Attr("code")) {
			bad("not-authorized", "Code incorrect.")
			return
		}
		sec.TOTPSecret, sec.TOTPEnabled, sec.Recovery, sec.Trusted = "", false, nil, nil
		srv.save()
		log.Printf("%s : double authentification désactivée", s.bare())
		ok()

	case q.Name == "app-password-create" && typ == "set":
		name := trimLen(q.Attr("name"), 60)
		if name == "" {
			name = "Application"
		}
		if len(sec.Apps) >= 20 {
			bad("resource-constraint", "20 mots de passe d'application au maximum.")
			return
		}
		pw := newAppPassword()
		a := AppPassword{ID: randID(), Name: name, Created: time.Now().UTC().Format(time.RFC3339), Creds: appCreds(u, pw)}
		sec.Apps = append(sec.Apps, a)
		srv.save()
		ok(E("password", nsAccount, "id", a.ID).T(pw))

	case q.Name == "app-password-delete" && typ == "set":
		for i, a := range sec.Apps {
			if a.ID == q.Attr("id") {
				sec.Apps = append(sec.Apps[:i:i], sec.Apps[i+1:]...)
				srv.save()
				// sessions opened with it are closed
				for _, sess := range srv.sessions[s.bare()] {
					if sess.appPass == a.Name {
						sess.terminateLocked()
					}
				}
				break
			}
		}
		ok()

	case q.Name == "forget-devices" && typ == "set":
		sec.Trusted = nil
		srv.save()
		ok()

	case q.Name == "email" && typ == "set":
		// the address receives the password reset links: changing it needs the password
		if !checkPassword(u, q.Attr("password")) {
			bad("not-authorized", "Mot de passe actuel incorrect.")
			return
		}
		v := strings.TrimSpace(q.Text)
		if v != "" {
			if a, err := mail.ParseAddress(v); err != nil || a.Address != v {
				bad("not-acceptable", "Adresse e-mail invalide.")
				return
			}
		}
		sec.Email = v
		srv.save()
		ok()

	case q.Name == "change-password" && typ == "set":
		if !checkPassword(u, q.Attr("old")) {
			bad("not-authorized", "Mot de passe actuel incorrect.")
			return
		}
		pw := q.Attr("new")
		if err := srv.checkNewPassword(u.Name, pw); err != nil {
			bad("not-acceptable", err.Error())
			return
		}
		srv.withBreachCheck(pw, func(err error) { bad("not-acceptable", err.Error()) }, func() {
			if u := srv.store.Users[s.user]; u != nil {
				srv.setPassword(u, pw, s)
				log.Printf("%s : mot de passe changé", s.bare())
				ok()
			}
		})

	case q.Name == "export-token" && typ == "get" && s.appPass == "":
		tok := randID() + randID()
		exportTokens.Lock()
		exportTokens.m[tok] = exportToken{user: s.user, exp: time.Now().Add(2 * time.Minute)}
		exportTokens.Unlock()
		ok(E("url", nsAccount).T("/account/export?token=" + tok))

	default:
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
	}
}

// ---------- personal data export (RGPD) ----------

type exportToken struct {
	user string
	exp  time.Time
}

var exportTokens = struct {
	sync.Mutex
	m map[string]exportToken
}{m: map[string]exportToken{}}

func (srv *Server) handleExportHTTP(w http.ResponseWriter, r *http.Request) {
	tok := r.URL.Query().Get("token")
	exportTokens.Lock()
	t, ok := exportTokens.m[tok]
	delete(exportTokens.m, tok)
	exportTokens.Unlock()
	if !ok || time.Now().After(t.exp) {
		http.Error(w, "lien expiré", http.StatusForbidden)
		return
	}
	srv.mu.Lock()
	u := srv.store.Users[t.user]
	if u == nil {
		srv.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	db := srv.store.sql
	if db != nil {
		srv.flushStore()
	}
	out := map[string]any{
		"compte": u.Name + "@" + srv.domain, "contacts": u.Roster, "messagesHorsLigne": u.Offline, "pep": u.Pep,
		"espaceFichiersOctets": u.UploadBytes,
	}
	if u.Security != nil {
		out["email"] = u.Security.Email
		out["derniereConnexion"] = u.Security.LastLogin
	}
	archive := append([]ArchivedMsg{}, u.Archive...)
	srv.mu.Unlock()
	if db != nil {
		page, _, err := db.QueryArchive("user:"+t.user, mamFilter{}, mamPaging{Max: 1 << 30})
		if err == nil {
			archive = page.Items
		}
	}
	type msg struct {
		Date, Avec, XML string
	}
	var msgs []msg
	for _, m := range archive {
		msgs = append(msgs, msg{m.Stamp, m.With, m.XML})
	}
	out["messages"] = msgs
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="mes-donnees-%s.json"`, t.user))
	enc := json.NewEncoder(w)
	enc.SetIndent("", " ")
	enc.Encode(out)
}

// ---------- e-mail (SMTP) and password reset ----------

func (srv *Server) smtpConfigured() bool {
	return srv.setting("smtp_host") != "" && srv.setting("smtp_from") != ""
}

// sendMail sends a plain text e-mail with the SMTP settings of the administration.
func (srv *Server) sendMail(to, subject, body string) error {
	srv.mu.Lock()
	host, port, user, pass, from, mode := srv.setting("smtp_host"), srv.setting("smtp_port"), srv.setting("smtp_user"), srv.setting("smtp_password"), srv.setting("smtp_from"), srv.setting("smtp_tls")
	srv.mu.Unlock()
	if host == "" || from == "" {
		return errors.New("envoi d'e-mails non configuré")
	}
	if port == "" {
		port = map[string]string{"tls": "465", "none": "25"}[mode]
		if port == "" {
			port = "587"
		}
	}
	addr := net.JoinHostPort(host, port)
	var c *smtp.Client
	var err error
	tcfg := &tls.Config{ServerName: host, InsecureSkipVerify: srv.setting("smtp_insecure") == "1"}
	if mode == "tls" {
		conn, e := tls.DialWithDialer(&net.Dialer{Timeout: 15 * time.Second}, "tcp", addr, tcfg)
		if e != nil {
			return e
		}
		c, err = smtp.NewClient(conn, host)
	} else {
		conn, e := net.DialTimeout("tcp", addr, 15*time.Second)
		if e != nil {
			return e
		}
		c, err = smtp.NewClient(conn, host)
	}
	if err != nil {
		return err
	}
	defer c.Close()
	if mode != "tls" && mode != "none" {
		if ok, _ := c.Extension("STARTTLS"); !ok {
			return errors.New("le serveur SMTP ne propose pas STARTTLS")
		}
		if err := c.StartTLS(tcfg); err != nil {
			return err
		}
	}
	if user != "" {
		if err := c.Auth(smtp.PlainAuth("", user, pass, host)); err != nil {
			return err
		}
	}
	fromAddr := from
	if a, err := mail.ParseAddress(from); err == nil {
		fromAddr = a.Address
	}
	if err := c.Mail(fromAddr); err != nil {
		return err
	}
	if err := c.Rcpt(to); err != nil {
		return err
	}
	wc, err := c.Data()
	if err != nil {
		return err
	}
	msg := "From: " + from + "\r\nTo: " + to + "\r\nSubject: =?UTF-8?B?" + b64std([]byte(subject)) + "?=\r\n" +
		"Date: " + time.Now().Format(time.RFC1123Z) + "\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n" +
		strings.ReplaceAll(body, "\n", "\r\n")
	if _, err := wc.Write([]byte(msg)); err != nil {
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	return c.Quit()
}

var resetTokens = struct {
	sync.Mutex
	m map[string]exportToken
}{m: map[string]exportToken{}}

// POST /account/forgot (user): sends a link to the account's e-mail address. The answer is
// always the same (it does not tell whether the account exists).
func (srv *Server) handleForgotHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST", http.StatusMethodNotAllowed)
		return
	}
	ip := clientIP(r)
	if !srv.limits.allow("forgot:"+ip, 5, time.Hour) {
		http.Error(w, "Trop de demandes : réessayez plus tard.", http.StatusTooManyRequests)
		return
	}
	name := strings.ToLower(strings.TrimSpace(r.FormValue("user")))
	if i := strings.IndexByte(name, '@'); i >= 0 {
		name = name[:i]
	}
	srv.mu.Lock()
	u := srv.store.Users[name]
	email := ""
	if u != nil && u.Security != nil {
		email = u.Security.Email
	}
	pub := srv.publicURL
	srv.mu.Unlock()
	if email != "" {
		tok := randID() + randID() + randID()
		resetTokens.Lock()
		resetTokens.m[tok] = exportToken{user: name, exp: time.Now().Add(time.Hour)}
		resetTokens.Unlock()
		link := pub + "/?reset=" + tok
		go func() {
			err := srv.sendMail(email, "Dissonance — nouveau mot de passe ("+srv.domain+")",
				"Bonjour,\n\nUne demande de nouveau mot de passe a été faite pour le compte "+name+"@"+srv.domain+
					".\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable une heure) :\n\n"+link+
					"\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce message.\n")
			if err != nil {
				log.Printf("mot de passe oublié : envoi à %s impossible : %v", name, err)
			} else {
				log.Printf("mot de passe oublié : lien envoyé pour %s", name)
			}
		}()
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"message": "Si ce compte a une adresse e-mail, un lien vient d’y être envoyé."})
}

// POST /account/reset (token, password)
func (srv *Server) handleResetHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST", http.StatusMethodNotAllowed)
		return
	}
	tok, pw := r.FormValue("token"), r.FormValue("password")
	resetTokens.Lock()
	t, ok := resetTokens.m[tok]
	resetTokens.Unlock()
	if !ok || time.Now().After(t.exp) {
		http.Error(w, "Lien expiré ou déjà utilisé.", http.StatusForbidden)
		return
	}
	// the link stays valid until a password following the rules is chosen
	if err := srv.passwordAllowed(t.user, pw); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	resetTokens.Lock()
	_, still := resetTokens.m[tok]
	delete(resetTokens.m, tok)
	resetTokens.Unlock()
	if !still {
		http.Error(w, "Lien expiré ou déjà utilisé.", http.StatusForbidden)
		return
	}
	srv.mu.Lock()
	u := srv.store.Users[t.user]
	if u != nil {
		srv.setPassword(u, pw, nil)
	}
	srv.mu.Unlock()
	log.Printf("mot de passe réinitialisé par e-mail : %s", t.user)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"user": t.user})
}
