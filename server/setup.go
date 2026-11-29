package main

// First-run wizard. A new server (no account, no administrator named by -admins) shows a
// configuration assistant instead of the login page: administrator account, sign-ups, e-mail,
// security, language. Sign-ups through XMPP stay closed until it is finished, so nobody else can
// take the administrator account. Opening the assistant needs a code shown in the server's
// console (and log): someone who only knows the address cannot use it. On Windows, the browser
// opens by itself on the assistant. -setup=false brings back the former behaviour (the first
// account created becomes administrator).

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"log"
	"net/http"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

// setupPending: the assistant has not been completed on this new server. Caller holds srv.mu.
func (srv *Server) setupPending() bool {
	return srv.setupToken != "" && len(srv.store.Users) == 0 && len(srv.admins) == 0 && len(srv.listSetting("admins")) == 0
}

// initSetup: called at start-up; prints the address of the assistant when it is needed.
func (srv *Server) initSetup(enabled bool, openBrowser bool) {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if !enabled || len(srv.store.Users) > 0 || len(srv.admins) > 0 || len(srv.listSetting("admins")) > 0 {
		return
	}
	srv.setupToken = setupCode()
	local := "http://localhost" + portOf(srv.listenAddr)
	line := strings.Repeat("=", 72)
	log.Printf("\n%s\n  NOUVEAU SERVEUR : terminez la configuration dans le navigateur\n    %s/?setup=%s\n  (ou %s/?setup=%s)\n  Code d'installation : %s\n%s", line, local, srv.setupToken, srv.publicURL, srv.setupToken, srv.setupToken, line)
	if openBrowser && runtime.GOOS == "windows" {
		url := local + "/?setup=" + srv.setupToken
		go func() {
			time.Sleep(time.Second)
			exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
		}()
	}
}

func portOf(listen string) string {
	if i := strings.LastIndexByte(listen, ':'); i >= 0 {
		if p := listen[i:]; p != ":80" {
			return p
		}
		return ""
	}
	return ""
}

type setupRequest struct {
	Token    string `json:"token"`
	Language string `json:"language"`
	Admin    struct {
		User     string `json:"user"`
		Password string `json:"password"`
		Email    string `json:"email"`
	} `json:"admin"`
	Registration      string            `json:"registration"`
	EmailVerification bool              `json:"emailVerification"`
	TOTP              string            `json:"totp"`
	PasswordMin       int               `json:"passwordMin"`
	PasswordClasses   int               `json:"passwordClasses"`
	SMTP              map[string]string `json:"smtp"`
}

// /setup/status (GET) and /setup (POST).
func (srv *Server) handleSetup(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/setup/status" {
		srv.mu.Lock()
		pending := srv.setupPending()
		srv.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"pending": pending, "domain": srv.domain, "publicUrl": srv.publicURL, "version": appVersion})
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "POST", http.StatusMethodNotAllowed)
		return
	}
	if !srv.limits.allow("setup:"+clientIP(r), 20, time.Hour) {
		http.Error(w, "Trop de demandes : réessayez plus tard.", http.StatusTooManyRequests)
		return
	}
	var req setupRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		http.Error(w, "Requête invalide.", http.StatusBadRequest)
		return
	}
	fail := func(code int, text string) { http.Error(w, text, code) }
	srv.mu.Lock()
	pending, tok := srv.setupPending(), srv.setupToken
	srv.mu.Unlock()
	if !pending {
		fail(http.StatusConflict, "Le serveur est déjà configuré.")
		return
	}
	if subtle.ConstantTimeCompare([]byte(strings.ToUpper(strings.TrimSpace(req.Token))), []byte(tok)) != 1 {
		fail(http.StatusForbidden, "Code d’installation incorrect : il est affiché dans la console du serveur.")
		return
	}
	user := strings.ToLower(strings.TrimSpace(req.Admin.User))
	if !validUsername.MatchString(user) {
		fail(http.StatusBadRequest, "Identifiant invalide (lettres, chiffres, . _ -).")
		return
	}
	// the rules chosen in the assistant apply to the administrator's password too
	srv.mu.Lock()
	if req.PasswordMin >= 6 {
		srv.applyAdminSetting("password_min", itoaInt(req.PasswordMin))
	}
	if req.PasswordClasses >= 0 && req.PasswordClasses <= 4 {
		srv.applyAdminSetting("password_classes", itoaInt(req.PasswordClasses))
	}
	srv.mu.Unlock()
	if err := srv.passwordAllowed(user, req.Admin.Password); err != nil {
		fail(http.StatusBadRequest, err.Error())
		return
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if !srv.setupPending() {
		fail(http.StatusConflict, "Le serveur est déjà configuré.")
		return
	}
	var email string
	if e := strings.TrimSpace(req.Admin.Email); e != "" {
		var err error
		if email, err = srv.checkSignupEmail(e); err != nil {
			fail(http.StatusBadRequest, err.Error())
			return
		}
	}
	// settings (the same checks as in the administration)
	for k, v := range req.SMTP {
		if strings.HasPrefix(k, "smtp_") {
			if err := srv.applyAdminSetting(k, v); err != nil {
				fail(http.StatusBadRequest, err.Error())
				return
			}
		}
	}
	for k, v := range map[string]string{"registration": req.Registration, "totp": req.TOTP, "default_language": req.Language} {
		if v != "" {
			if err := srv.applyAdminSetting(k, v); err != nil {
				fail(http.StatusBadRequest, err.Error())
				return
			}
		}
	}
	if req.EmailVerification {
		if err := srv.applyAdminSetting("email_verification", "required"); err != nil {
			fail(http.StatusBadRequest, err.Error())
			return
		}
	}
	u := &User{Name: user, Creds: credsForPassword(req.Admin.Password), Roster: map[string]*RosterItem{}, Security: &UserSecurity{Created: time.Now().UTC().Format(time.RFC3339)}}
	if email != "" {
		u.sec().Email = email
	}
	srv.store.Users[user] = u
	srv.setListSetting("admins", []string{user})
	srv.setupToken = ""
	srv.save()
	srv.audit(user, "configuration initiale terminée (assistant)")
	log.Printf("configuration initiale terminée : administrateur %s@%s", user, srv.domain)
	json.NewEncoder(w).Encode(map[string]string{"user": user, "jid": user + "@" + srv.domain})
}

func itoaInt(n int) string { b, _ := json.Marshal(n); return string(b) }

// setupCode: 12 random characters from an alphabet without look-alikes (0/O, 1/I/L), as XXXX-XXXX-XXXX.
func setupCode() string {
	const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	out := make([]byte, 0, 14)
	for i, c := range b {
		if i == 4 || i == 8 {
			out = append(out, '-')
		}
		out = append(out, abc[int(c)%len(abc)])
	}
	return string(out)
}
