package main

import (
	"crypto/pbkdf2"
	"encoding/base64"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestTOTP(t *testing.T) {
	// RFC 6238 test vector (SHA-1, secret "12345678901234567890", T = 59 s): 94287082 -> 287082
	secret := b32.EncodeToString([]byte("12345678901234567890"))
	if c := totpCode(secret, 59/30); c != "287082" {
		t.Fatalf("code %s", c)
	}
	now := time.Now().Unix() / 30
	if st := totpCheck(secret, totpCode(secret, now), 0); st != now {
		t.Fatal("code courant refusé")
	}
	if st := totpCheck(secret, totpCode(secret, now), now); st != 0 {
		t.Fatal("code rejoué accepté")
	}
	if st := totpCheck(secret, totpCode(secret, now-5), 0); st != 0 {
		t.Fatal("code périmé accepté")
	}
}

func TestLimiter(t *testing.T) {
	l := newLimiter()
	for i := 0; i < 3; i++ {
		if !l.allow("k", 3, time.Minute) {
			t.Fatal("refusé trop tôt")
		}
	}
	if l.allow("k", 3, time.Minute) {
		t.Fatal("4e accepté")
	}
	if !l.allow("autre", 3, time.Minute) || l.count("k", time.Minute) != 3 {
		t.Fatal("clés mélangées")
	}
	if !l.allow("k", 3, time.Nanosecond) {
		t.Fatal("fenêtre non glissante")
	}
}

func TestCaptchaOnce(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	id, q := srv.newCaptcha()
	words := map[string]int{}
	for i, w := range numberWords {
		words[w] = i
	}
	f := strings.Fields(q) // Combien font A op B ? …
	a, b := words[f[2]], words[f[4]]
	ans := map[string]int{"plus": a + b, "moins": a - b, "fois": a * b}[f[3]]
	if srv.checkCaptcha(id, "-1") || srv.checkCaptcha(id, itoa(ans)) {
		t.Fatal("une question ne vaut qu'une réponse")
	}
	id, q = srv.newCaptcha()
	f = strings.Fields(q)
	a, b = words[f[2]], words[f[4]]
	ans = map[string]int{"plus": a + b, "moins": a - b, "fois": a * b}[f[3]]
	if !srv.checkCaptcha(id, " "+itoa(ans)+" ") {
		t.Fatalf("bonne réponse refusée : %s", q)
	}
}

func itoa(n int) string { return strconv.Itoa(n) }

// scramClientFinal computes the client-final-message for a password (client side of SCRAM).
func scramClientFinal(t *testing.T, mech, password, clientFirstBare, serverFirst string) string {
	t.Helper()
	h := mechHashes[mech]
	a := parseScramAttrs(serverFirst)
	salt, _ := base64.StdEncoding.DecodeString(a["s"])
	iter, _ := strconv.Atoi(a["i"])
	salted, _ := pbkdf2.Key(h, password, salt, iter, h().Size())
	clientKey := hmacSum(h, salted, []byte("Client Key"))
	hh := h()
	hh.Write(clientKey)
	stored := hh.Sum(nil)
	withoutProof := "c=" + base64.StdEncoding.EncodeToString([]byte("n,,")) + ",r=" + a["r"]
	sig := hmacSum(h, stored, []byte(clientFirstBare+","+serverFirst+","+withoutProof))
	proof := make([]byte, len(sig))
	for i := range sig {
		proof[i] = clientKey[i] ^ sig[i]
	}
	return withoutProof + ",p=" + base64.StdEncoding.EncodeToString(proof)
}

func TestInvites(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	srv.saveInvites([]Invite{{Token: "a", Uses: 2}, {Token: "old", Uses: 5, Expires: time.Now().Add(-time.Hour).Format(time.RFC3339)}})
	if !srv.useInvite("a", "u1") || !srv.useInvite("a", "u2") || srv.useInvite("a", "u3") {
		t.Fatal("nombre d'utilisations non respecté")
	}
	if srv.useInvite("old", "u") || srv.useInvite("", "u") || srv.useInvite("inconnu", "u") {
		t.Fatal("invitation expirée ou inconnue acceptée")
	}
	if got := srv.invites()[0].Used; len(got) != 2 {
		t.Fatalf("utilisateurs : %v", got)
	}
}

func TestStripFallbackAndTombstone(t *testing.T) {
	el, _ := ParseElem([]byte(`<message xmlns='jabber:client' from='a@x/r' to='b@x' type='chat' id='m1'><body>&gt; Bob : 🙂 salut
Oui !</body><reply xmlns='urn:xmpp:reply:0' id='o1' to='b@x'/><fallback xmlns='urn:xmpp:fallback:0' for='urn:xmpp:reply:0'><body start='0' end='16'/></fallback></message>`))
	if got := stripFallback(el, el.ChildText("body", nsClient), nsReply); got != "Oui !" {
		t.Fatalf("%q", got)
	}
	if archiveText(el) != "oui !" {
		t.Fatalf("texte cherchable %q", archiveText(el))
	}
	x, text := tombstone(el.String(), "salon@c/mod", "spam")
	if text != "" || strings.Contains(x, "salut") || !strings.Contains(x, "retracted") || !strings.Contains(x, "spam") || !strings.Contains(x, `id="m1"`) {
		t.Fatalf("pierre tombale : %s", x)
	}
}

func TestAppPasswordSCRAM(t *testing.T) {
	u := &User{Name: "a", Creds: credsForPassword("principal")}
	u.Security = &UserSecurity{Apps: []AppPassword{{ID: "1", Name: "Téléphone", Creds: appCreds(u, "appli-secret")}}}
	lookup := func(string) *User { return u }
	for _, pw := range []string{"principal", "appli-secret"} {
		st, first, err := scramFirst("SCRAM-SHA-256", "n,,n=a,r=abc", lookup)
		if err != nil {
			t.Fatal(err)
		}
		final := scramClientFinal(t, "SCRAM-SHA-256", pw, "n=a,r=abc", first)
		if _, err := scramFinal(st, final, lookup); err != nil {
			t.Fatalf("%s refusé : %v", pw, err)
		}
		if (pw == "appli-secret") != (st.app == "Téléphone") {
			t.Fatalf("application reconnue : %q", st.app)
		}
	}
	st, first, _ := scramFirst("SCRAM-SHA-256", "n,,n=a,r=abc", lookup)
	if _, err := scramFinal(st, scramClientFinal(t, "SCRAM-SHA-256", "faux", "n=a,r=abc", first), lookup); err == nil {
		t.Fatal("mauvais mot de passe accepté")
	}
	// a new account password revokes the application passwords (other salt)
	srv := NewServer("x", &Store{Users: map[string]*User{"a": u}, Rooms: map[string]*Room{}}, true)
	srv.setPassword(u, "nouveau", nil)
	if len(u.Security.Apps) != 0 {
		t.Fatal("mots de passe d'application conservés")
	}
}
