package main

// Password policy (Administration → Sécurité et anti-abus → Mots de passe):
//   password_min      minimum length (default 8)
//   password_classes  kinds of characters required among lowercase, uppercase, digits, others (0–4)
//   password_common   refuse very common passwords and the username itself (default on)
//   password_breached refuse passwords found in public data breaches (Have I Been Pwned, off by
//                     default): only the first 5 characters of the SHA-1 of the password leave the
//                     server (k-anonymity); the check is skipped if the service does not answer.

import (
	"bufio"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

type passwordPolicy struct {
	Min      int  `json:"min"`
	Classes  int  `json:"classes"`
	Common   bool `json:"common"`
	Breached bool `json:"breached"`
}

func (srv *Server) passwordPolicy() passwordPolicy {
	p := passwordPolicy{Min: srv.intSetting("password_min", 8), Classes: srv.intSetting("password_classes", 0),
		Common: srv.setting("password_common") != "0", Breached: srv.setting("password_breached") == "1"}
	if p.Min < 6 {
		p.Min = 6
	}
	return p
}

// checkNewPassword: the local rules (no network). Caller holds srv.mu.
func (srv *Server) checkNewPassword(user, pw string) error {
	p := srv.passwordPolicy()
	n := utf8.RuneCountInString(pw)
	if n < p.Min {
		return fmt.Errorf("Mot de passe trop court : %d caractères au minimum.", p.Min)
	}
	if len(pw) > 1024 {
		return userErr("Mot de passe trop long.")
	}
	if p.Classes > 0 {
		var lo, up, di, ot bool
		for _, r := range pw {
			switch {
			case unicode.IsLower(r):
				lo = true
			case unicode.IsUpper(r):
				up = true
			case unicode.IsDigit(r):
				di = true
			default:
				ot = true
			}
		}
		kinds := 0
		for _, b := range []bool{lo, up, di, ot} {
			if b {
				kinds++
			}
		}
		if kinds < p.Classes {
			return fmt.Errorf("Mot de passe trop simple : mélangez au moins %d sortes de caractères (minuscules, majuscules, chiffres, symboles).", p.Classes)
		}
	}
	if p.Common {
		low := strings.ToLower(pw)
		if commonPasswords[low] || commonPasswords[strings.TrimRight(low, "0123456789!.?")] {
			return userErr("Mot de passe trop courant : choisissez-en un autre.")
		}
		if u := strings.ToLower(user); u != "" && (low == u || strings.TrimRight(low, "0123456789!.?") == u || low == reverse(u)) {
			return userErr("Le mot de passe ne doit pas être l’identifiant.")
		}
		if allSame(low) {
			return userErr("Mot de passe trop courant : choisissez-en un autre.")
		}
	}
	return nil
}

func allSame(s string) bool {
	for i := 1; i < len(s); i++ {
		if s[i] != s[0] {
			return false
		}
	}
	return true
}

var errBreached = userErr("Ce mot de passe figure dans des fuites de données publiques : choisissez-en un autre.")

// breachCache: answers of the breach service per SHA-1 prefix (1 hour).
var breachCache = struct {
	sync.Mutex
	m map[string]breachEntry
}{m: map[string]breachEntry{}}

type breachEntry struct {
	suffixes map[string]bool
	at       time.Time
}

var breachClient = publicHTTPClient(4 * time.Second)

// breachURL: the range API of Have I Been Pwned (changed by tests).
var breachURL = "https://api.pwnedpasswords.com/range/"

// passwordBreached asks the breach service (network: never call it with srv.mu held).
func passwordBreached(pw string) bool {
	h := sha1.Sum([]byte(pw))
	full := strings.ToUpper(hex.EncodeToString(h[:]))
	prefix, suffix := full[:5], full[5:]
	breachCache.Lock()
	e, ok := breachCache.m[prefix]
	breachCache.Unlock()
	if !ok || time.Since(e.at) > time.Hour {
		req, _ := http.NewRequest("GET", breachURL+prefix, nil)
		req.Header.Set("Add-Padding", "true")
		req.Header.Set("User-Agent", "Dissonance/"+appVersion)
		res, err := breachClient.Do(req)
		if err != nil {
			return false // service unreachable: the password is accepted
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return false
		}
		e = breachEntry{suffixes: map[string]bool{}, at: time.Now()}
		sc := bufio.NewScanner(http.MaxBytesReader(nil, res.Body, 4<<20))
		for sc.Scan() {
			line := sc.Text()
			if i := strings.IndexByte(line, ':'); i > 0 && strings.TrimSpace(line[i+1:]) != "0" {
				e.suffixes[strings.ToUpper(line[:i])] = true
			}
		}
		breachCache.Lock()
		if len(breachCache.m) > 5000 {
			breachCache.m = map[string]breachEntry{}
		}
		breachCache.m[prefix] = e
		breachCache.Unlock()
	}
	return e.suffixes[suffix]
}

// passwordAllowed: local rules, then (if enabled) the breach service. It takes srv.mu itself:
// call it without the lock.
func (srv *Server) passwordAllowed(user, pw string) error {
	srv.mu.Lock()
	err := srv.checkNewPassword(user, pw)
	breached := srv.passwordPolicy().Breached
	srv.mu.Unlock()
	if err != nil {
		return err
	}
	if breached && passwordBreached(pw) {
		return errBreached
	}
	return nil
}

// A short list of the most used passwords (international and French); the breach check covers
// the rest when enabled.
var commonPasswords = func() map[string]bool {
	m := map[string]bool{}
	for _, p := range strings.Fields(`
123456 1234567 12345678 123456789 1234567890 12345 1234 123123 111111 000000 654321 666666 121212
112233 123321 987654321 password password1 passw0rd p@ssw0rd p@ssword qwerty qwerty123 qwertyuiop
azerty azerty123 azertyuiop abc123 abcdef abcd1234 iloveyou loveyou letmein welcome welcome1
monkey dragon master shadow sunshine princess football baseball superman batman trustno1
whatever freedom ninja mustang michael charlie jordan jessica hello hello123 secret secret123
admin admin123 administrator root toor test test123 guest changeme default login motdepasse
motdepasse1 motdepasse123 soleil bonjour bonjour1 doudou chouchou loulou marseille paris
nicolas camille julien thomas alexandre jetaime jetaime1 coucou chocolat azerty1 qsdfgh
wxcvbn 1q2w3e4r 1q2w3e 1qaz2wsx zaq12wsx q1w2e3r4 asdfgh asdfghjkl zxcvbnm 159753 147258369
741852963 a1b2c3 aaaaaa abcabc minecraft pokemon starwars computer internet samsung google
dissonance discord xmpp jabber chat azertyui qwertz mdp mdp123 password123 pass1234 test1234
`) {
		m[p] = true
	}
	return m
}()

// withBreachCheck: called with srv.mu held. Without the breach check, then() runs at once;
// with it, the check runs in the background (without the lock) and then() or refused() follows,
// with srv.mu held again — the answer to the request comes a moment later.
func (srv *Server) withBreachCheck(pw string, refused func(error), then func()) {
	if !srv.passwordPolicy().Breached {
		then()
		return
	}
	go func() {
		bad := passwordBreached(pw)
		srv.mu.Lock()
		defer srv.mu.Unlock()
		if bad {
			refused(errBreached)
			return
		}
		then()
	}()
}

func reverse(s string) string {
	r := []rune(s)
	for i, j := 0, len(r)-1; i < j; i, j = i+1, j-1 {
		r[i], r[j] = r[j], r[i]
	}
	return string(r)
}
