package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestWebhooksAndCommands(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	room := &Room{Name: "general", Config: RoomConfig{Name: "Général", Public: true}}
	room.init()
	srv.store.Rooms["general"] = room
	hook := Bot{ID: "h1", Kind: "hook", Name: "CI", Room: "general", Secret: "s3cret"}
	srv.saveBots([]Bot{hook})
	post := func(path, ct, body string) int {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", path, strings.NewReader(body))
		r.Header.Set("Content-Type", ct)
		srv.handleHookHTTP(w, r)
		return w.Code
	}
	if c := post("/hooks/h1/wrong", "application/json", `{"text":"x"}`); c != 404 {
		t.Errorf("mauvais secret : %d", c)
	}
	if c := post("/hooks/h1/s3cret", "application/json", `{"content":"Build OK","username":"Jenkins"}`); c != 204 {
		t.Fatalf("envoi : %d", c)
	}
	last := room.History[len(room.History)-1]
	if last.Nick != "Jenkins" || !strings.Contains(last.XML, "Build OK") || !strings.Contains(last.XML, nsBot) {
		t.Errorf("%+v", last)
	}
	if c := post("/hooks/h1/s3cret", "application/x-www-form-urlencoded", `payload=`+`%7B%22text%22%3A%22slack%22%7D`); c != 204 || !strings.Contains(room.History[len(room.History)-1].XML, "slack") {
		t.Errorf("format Slack : %d", c)
	}
	if srv.bots()[0].Uses != 2 {
		t.Error("compteur")
	}
	// a bot cannot take the nick of someone present
	room.occupants["Jenkins"] = &Occupant{Nick: "Jenkins", Bare: "j@x"}
	if botNick(room, "Jenkins") != "Jenkins [bot]" {
		t.Error("pseudo du bot")
	}

	// command: signed request, answer posted
	var got map[string]any
	var sigOK bool
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		m := hmac.New(sha256.New, []byte("cmdsecret"))
		m.Write([]byte(r.Header.Get("X-Dissonance-Timestamp") + "."))
		m.Write(body)
		sigOK = r.Header.Get("X-Dissonance-Signature") == "sha256="+hex.EncodeToString(m.Sum(nil))
		_ = json.Unmarshal(body, &got)
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"text":"Il fait beau à ` + got["args"].(string) + `"}`))
	}))
	defer fake.Close()
	srv.saveBots(append(srv.bots(), Bot{ID: "c1", Kind: "command", Name: "Météo", Trigger: "meteo", URL: fake.URL, Secret: "cmdsecret"}))
	o := &Occupant{Nick: "bob", Bare: "bob@x", Role: "participant"}
	srv.mu.Lock()
	n := len(room.History)
	srv.roomCommand(room, o, E("message", nsClient, "type", "groupchat", "id", "m1").Add(E("body", nsClient).T("/meteo Paris")))
	srv.mu.Unlock()
	deadline := time.Now().Add(3 * time.Second)
	for {
		srv.mu.Lock()
		done := len(room.History) > n
		srv.mu.Unlock()
		if done || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !sigOK || got["user"] != "bob@x" || got["command"] != "meteo" {
		t.Errorf("requête : %v %v", sigOK, got)
	}
	if len(room.History) <= n || !strings.Contains(room.History[len(room.History)-1].XML, "Il fait beau à Paris") {
		t.Fatal("réponse du bot absente")
	}
}
