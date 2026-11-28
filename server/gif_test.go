package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGifSearchProxy(t *testing.T) {
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search" || r.URL.Query().Get("key") != "k" || r.URL.Query().Get("q") != "chat" {
			http.Error(w, "bad", 400)
			return
		}
		w.Write([]byte(`{"next":"2","results":[{"id":"1","content_description":"chat","media_formats":{"gif":{"url":"http://x/a.gif","dims":[10,20],"size":5},"tinygif":{"url":"http://x/s.gif"}}}]}`))
	}))
	defer fake.Close()
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	srv.setSetting("gif_provider", "tenor")
	srv.setSetting("gif_key", "k")
	srv.setSetting("gif_url", fake.URL)
	rec := httptest.NewRecorder()
	srv.handleGifSearch(rec, httptest.NewRequest("GET", "/gif/search?q=chat", nil))
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var out struct {
		Results []struct {
			URL, Preview  string
			Width, Height int
		}
	}
	json.Unmarshal(rec.Body.Bytes(), &out)
	if len(out.Results) != 1 || out.Results[0].URL != "http://x/a.gif" || out.Results[0].Height != 20 || strings.Contains(rec.Body.String(), `"k"`) {
		t.Fatal(rec.Body.String())
	}
}
