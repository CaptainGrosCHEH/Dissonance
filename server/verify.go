package main

// E-mail confirmation at sign-up (administration: email_verification = required).
// The account is created at once but cannot log in until its owner opens the link sent to the
// address given in the form. Unconfirmed accounts are deleted after verifyDays days, so names are
// not kept forever by robots. An administrator can confirm an account by hand. Optionally, only
// some e-mail domains are accepted (email_domains: example.org, one per line).

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/mail"
	"strconv"
	"strings"
	"time"
)

const verifyDays = 7

// textUnverified: the text of the login refusal (the application recognises it to offer a new e-mail).
const textUnverified = "Adresse e-mail non confirmée : ouvrez le lien reçu par e-mail (ou demandez un nouvel envoi)."

func (srv *Server) emailVerification() bool { return srv.setting("email_verification") == "required" }

func tokenHash(tok string) string {
	h := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(h[:])
}

// checkSignupEmail: a valid address, of an allowed domain, not used by another account. Caller holds srv.mu.
func (srv *Server) checkSignupEmail(email string) (string, error) {
	email = strings.TrimSpace(email)
	a, err := mail.ParseAddress(email)
	if err != nil || a.Address != email || !strings.Contains(email, "@") || len(email) > 254 {
		return "", userErr("Adresse e-mail invalide.")
	}
	email = strings.ToLower(email)
	domain := email[strings.LastIndexByte(email, '@')+1:]
	if allowed := srv.listSetting("email_domains"); len(allowed) > 0 {
		ok := false
		for _, d := range allowed {
			if domain == d || strings.HasSuffix(domain, "."+d) {
				ok = true
			}
		}
		if !ok {
			return "", userErr("Les inscriptions sont réservées à certaines adresses e-mail.")
		}
	}
	for _, u := range srv.store.Users {
		if u.Security != nil && strings.EqualFold(u.Security.Email, email) {
			return "", userErr("Cette adresse e-mail est déjà utilisée par un compte.")
		}
	}
	return email, nil
}

// startVerification marks the account as unconfirmed and sends the link. Caller holds srv.mu.
func (srv *Server) startVerification(u *User, email string) {
	tok := randID() + randID() + randID()
	sec := u.sec()
	sec.Email, sec.Unverified, sec.VerifyHash = email, true, tokenHash(tok)
	if sec.VerifySent == "" { // creation time: a new link does not postpone the deletion
		sec.VerifySent = time.Now().UTC().Format(time.RFC3339)
	}
	link := srv.publicURL + "/?verify=" + tok
	name, domain := u.Name, srv.domain
	go func() {
		err := srv.sendMail(email, "Dissonance — confirmez votre adresse ("+domain+")",
			"Bonjour,\n\nLe compte "+name+"@"+domain+" vient d'être créé avec cette adresse e-mail.\n"+
				"Pour l'activer, ouvrez ce lien (valable "+strconv.Itoa(verifyDays)+" jours) :\n\n"+link+
				"\n\nSans confirmation, le compte sera supprimé. Si vous n'êtes pas à l'origine de cette inscription, ignorez ce message.\n")
		if err != nil {
			log.Printf("confirmation d'adresse : envoi pour %s impossible : %v", name, err)
		} else {
			log.Printf("confirmation d'adresse : lien envoyé pour %s", name)
		}
	}()
}

// unverified: the account waits for the confirmation of its e-mail address. Caller holds srv.mu.
func (srv *Server) unverified(user string) bool {
	u := srv.store.Users[user]
	return u != nil && u.Security != nil && u.Security.Unverified
}

func confirmAccount(u *User) {
	if u.Security != nil {
		u.Security.Unverified, u.Security.VerifyHash, u.Security.VerifySent = false, "", ""
	}
}

// POST /account/verify (token): opens the account.
func (srv *Server) handleVerifyHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST", http.StatusMethodNotAllowed)
		return
	}
	if !srv.limits.allow("verify:"+clientIP(r), 30, time.Hour) {
		http.Error(w, "Trop de demandes : réessayez plus tard.", http.StatusTooManyRequests)
		return
	}
	tok := r.FormValue("token")
	srv.mu.Lock()
	var found *User
	if len(tok) >= 20 {
		h := tokenHash(tok)
		for _, u := range srv.store.Users {
			if u.Security != nil && u.Security.Unverified && u.Security.VerifyHash == h {
				found = u
				break
			}
		}
	}
	if found != nil {
		confirmAccount(found)
		srv.save()
		srv.audit(found.Name, "adresse e-mail confirmée")
	}
	srv.mu.Unlock()
	if found == nil {
		http.Error(w, "Lien invalide ou déjà utilisé.", http.StatusBadRequest)
		return
	}
	log.Printf("adresse e-mail confirmée : %s", found.Name)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"user": found.Name, "message": "Adresse confirmée : vous pouvez vous connecter."})
}

// POST /account/verify-resend (user): a new link, for an account still unconfirmed. The answer is
// the same whether the account exists or not.
func (srv *Server) handleVerifyResendHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST", http.StatusMethodNotAllowed)
		return
	}
	name := strings.ToLower(strings.TrimSpace(r.FormValue("user")))
	if i := strings.IndexByte(name, '@'); i >= 0 {
		name = name[:i]
	}
	if !srv.limits.allow("verify-resend:"+clientIP(r), 5, time.Hour) || !srv.limits.allow("verify-resend-user:"+name, 3, time.Hour) {
		http.Error(w, "Trop de demandes : réessayez plus tard.", http.StatusTooManyRequests)
		return
	}
	srv.mu.Lock()
	if u := srv.store.Users[name]; u != nil && u.Security != nil && u.Security.Unverified && u.Security.Email != "" {
		srv.startVerification(u, u.Security.Email)
		srv.save()
	}
	srv.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"message": "Si ce compte attend sa confirmation, un nouveau lien vient d’être envoyé."})
}

// purgeUnverified deletes the accounts never confirmed after verifyDays days. Caller holds srv.mu.
func (srv *Server) purgeUnverified() {
	limit := time.Now().Add(-verifyDays * 24 * time.Hour)
	for name, u := range srv.store.Users {
		if u.Security == nil || !u.Security.Unverified {
			continue
		}
		if t, err := time.Parse(time.RFC3339, u.Security.VerifySent); err == nil && t.Before(limit) {
			srv.kickUser(name, "compte non confirmé")
			srv.deleteAccount(name)
			log.Printf("compte jamais confirmé supprimé : %s", name)
		}
	}
}

// maskEmail: "a…e@example.org", to remind the user where the link went without showing the address.
func maskEmail(e string) string {
	at := strings.LastIndexByte(e, '@')
	if at < 2 {
		return e
	}
	r := []rune(e[:at])
	return string(r[0]) + "…" + string(r[len(r)-1]) + e[at:]
}

// userErr: an error whose text is shown to the user (extracted for translation, see client/build.mjs).
func userErr(text string) error { return errors.New(text) }
