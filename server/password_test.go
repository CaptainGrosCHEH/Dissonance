package main

import (
	"crypto/sha1"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPasswordPolicy(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	for _, c := range []struct {
		pw string
		ok bool
	}{{"court", false}, {"password", false}, {"motdepasse", false}, {"aaaaaaaaaa", false}, {"alice", false}, {"alice2024", false}, {"ecila", false}, {"Cheval-Agrafe", true}} {
		if err := srv.checkNewPassword("alice", c.pw); (err == nil) != c.ok {
			t.Errorf("%q: %v", c.pw, err)
		}
	}
	srv.setSetting("password_min", "12")
	srv.setSetting("password_classes", "3")
	if srv.checkNewPassword("alice", "Cheval-Agrafe") != nil {
		t.Error("13 caractères, 3 sortes : accepté")
	}
	if srv.checkNewPassword("alice", "chevalagrafe") == nil {
		t.Error("une seule sorte : refusé")
	}
	if srv.checkNewPassword("alice", "Ch3val-x") == nil {
		t.Error("trop court : refusé")
	}

	// breach check (k-anonymity: only 5 hex characters leave the server)
	h := sha1.Sum([]byte("Fuite-Connue-42"))
	full := strings.ToUpper(hex.EncodeToString(h[:]))
	var asked string
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.URL.Path
		w.Write([]byte(full[5:] + ":12\r\n0000000000000000000000000000000000A:0\r\n"))
	}))
	defer fake.Close()
	oldURL, oldClient := breachURL, breachClient
	breachURL, breachClient = fake.URL+"/range/", fake.Client()
	defer func() { breachURL, breachClient = oldURL, oldClient }()
	srv.setSetting("password_breached", "1")
	if err := srv.passwordAllowed("alice", "Fuite-Connue-42"); err == nil {
		t.Error("mot de passe divulgué accepté")
	}
	if asked != "/range/"+full[:5] {
		t.Errorf("requête %q", asked)
	}
	if err := srv.passwordAllowed("alice", "Autre-Phrase-77"); err != nil {
		t.Error(err)
	}
}
