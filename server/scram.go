package main

// SASL SCRAM-SHA-1 / SCRAM-SHA-256 (RFC 5802, RFC 7677) and PLAIN (RFC 4616).

import (
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"hash"
	"strconv"
	"strings"
	"time"
)

// scramIterations for new passwords (existing ones keep theirs until changed): 10 000 like Prosody
// and ejabberd today; slows down guessing from a stolen database.
const scramIterations = 10000

var mechHashes = map[string]func() hash.Hash{
	"SCRAM-SHA-256": sha256.New,
	"SCRAM-SHA-1":   sha1.New,
}

type Creds struct {
	Salt   []byte
	Iter   int
	Stored []byte
	Server []byte
}

func randBytes(n int) []byte {
	b := make([]byte, n)
	rand.Read(b)
	return b
}

func randID() string { return base64.RawURLEncoding.EncodeToString(randBytes(9)) }

func hmacSum(h func() hash.Hash, key, data []byte) []byte {
	m := hmac.New(h, key)
	m.Write(data)
	return m.Sum(nil)
}

func makeCreds(h func() hash.Hash, password string) *Creds {
	salt := randBytes(16)
	return deriveCreds(h, password, salt, scramIterations)
}

func deriveCreds(h func() hash.Hash, password string, salt []byte, iter int) *Creds {
	size := h().Size()
	salted, _ := pbkdf2.Key(h, password, salt, iter, size)
	clientKey := hmacSum(h, salted, []byte("Client Key"))
	hh := h()
	hh.Write(clientKey)
	return &Creds{Salt: salt, Iter: iter, Stored: hh.Sum(nil), Server: hmacSum(h, salted, []byte("Server Key"))}
}

func credsForPassword(password string) map[string]*Creds {
	m := map[string]*Creds{}
	for name, h := range mechHashes {
		m[name] = makeCreds(h, password)
	}
	return m
}

func checkPassword(u *User, password string) bool {
	c := u.Creds["SCRAM-SHA-256"]
	if c == nil {
		return false
	}
	d := deriveCreds(sha256.New, password, c.Salt, c.Iter)
	return subtle.ConstantTimeCompare(d.Stored, c.Stored) == 1
}

type scramState struct {
	mech            string
	user            string
	gs2             string
	clientFirstBare string
	serverFirst     string
	nonce           string
	app             string // name of the application password that matched
}

func scramUnescape(s string) string {
	return strings.NewReplacer("=2C", ",", "=3D", "=").Replace(s)
}

func parseScramAttrs(s string) map[string]string {
	m := map[string]string{}
	for _, p := range strings.Split(s, ",") {
		if len(p) >= 2 && p[1] == '=' {
			m[p[:1]] = p[2:]
		}
	}
	return m
}

// scramFirst handles client-first-message; returns server-first-message.
func scramFirst(mech string, msg string, lookup func(string) *User) (*scramState, string, error) {
	// gs2-header: "n,," or "y,,"; "p=" (channel binding) is not supported.
	parts := strings.SplitN(msg, ",", 3)
	if len(parts) != 3 || (parts[0] != "n" && parts[0] != "y") || parts[1] != "" {
		return nil, "", errors.New("malformed-request")
	}
	gs2 := parts[0] + "," + parts[1] + ","
	bare := parts[2]
	a := parseScramAttrs(bare)
	user := strings.ToLower(scramUnescape(a["n"]))
	cnonce := a["r"]
	if user == "" || cnonce == "" {
		return nil, "", errors.New("malformed-request")
	}
	u := lookup(user)
	var c *Creds
	if u != nil {
		c = u.Creds[mech]
	}
	if c == nil {
		// fake credentials so we don't reveal account existence
		c = &Creds{Salt: randBytes(16), Iter: scramIterations}
	}
	st := &scramState{mech: mech, user: user, gs2: gs2, clientFirstBare: bare, nonce: cnonce + randID()}
	st.serverFirst = "r=" + st.nonce + ",s=" + base64.StdEncoding.EncodeToString(c.Salt) + ",i=" + strconv.Itoa(c.Iter)
	return st, st.serverFirst, nil
}

// scramFinal verifies client-final-message; returns server-final-message.
func scramFinal(st *scramState, msg string, lookup func(string) *User) (string, error) {
	idx := strings.LastIndex(msg, ",p=")
	if idx < 0 {
		return "", errors.New("malformed-request")
	}
	withoutProof := msg[:idx]
	proof, err := base64.StdEncoding.DecodeString(msg[idx+3:])
	if err != nil {
		return "", errors.New("malformed-request")
	}
	a := parseScramAttrs(withoutProof)
	if a["c"] != base64.StdEncoding.EncodeToString([]byte(st.gs2)) || a["r"] != st.nonce {
		return "", errors.New("not-authorized")
	}
	u := lookup(st.user)
	if u == nil || u.Creds[st.mech] == nil {
		return "", errors.New("not-authorized")
	}
	h := mechHashes[st.mech]
	authMsg := []byte(st.clientFirstBare + "," + st.serverFirst + "," + withoutProof)
	verify := func(c *Creds) bool {
		sig := hmacSum(h, c.Stored, authMsg)
		if len(proof) != len(sig) {
			return false
		}
		clientKey := make([]byte, len(sig))
		for i := range sig {
			clientKey[i] = proof[i] ^ sig[i]
		}
		hh := h()
		hh.Write(clientKey)
		return subtle.ConstantTimeCompare(hh.Sum(nil), c.Stored) == 1
	}
	c := u.Creds[st.mech]
	if !verify(c) {
		// application passwords share the salt of the account password
		var match *Creds
		if u.Security != nil {
			for i := range u.Security.Apps {
				a := &u.Security.Apps[i]
				if ac := a.Creds[st.mech]; ac != nil && string(ac.Salt) == string(c.Salt) && verify(ac) {
					match, st.app = ac, a.Name
					a.LastUsed = time.Now().UTC().Format(time.RFC3339)
					break
				}
			}
		}
		if match == nil {
			return "", errors.New("not-authorized")
		}
		c = match
	}
	return "v=" + base64.StdEncoding.EncodeToString(hmacSum(h, c.Server, authMsg)), nil
}

// parsePlain decodes a PLAIN message: [authzid] NUL authcid NUL passwd.
func parsePlain(msg []byte) (string, string, error) {
	parts := strings.Split(string(msg), "\x00")
	if len(parts) != 3 {
		return "", "", errors.New("malformed-request")
	}
	return strings.ToLower(parts[1]), parts[2], nil
}
