package main

import (
	"testing"
	"time"
)

func TestSeenRetention(t *testing.T) {
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	room := &Room{Name: "agora", Config: RoomConfig{Public: true, Persistent: true}}
	room.init()
	srv.store.Rooms["agora"] = room
	old := time.Now().AddDate(0, 0, -10).UTC().Format(time.RFC3339)
	recent := time.Now().AddDate(0, 0, -2).UTC().Format(time.RFC3339)
	room.Seen = map[string]*SeenEntry{"vieux@x": {Nick: "vieux", Last: old}, "recent@x": {Nick: "recent", Last: recent}, "la@x": {Nick: "la"}}
	srv.setSetting("participants_days", "7")
	srv.purgeSeen()
	if room.Seen["vieux@x"] != nil || room.Seen["recent@x"] == nil || room.Seen["la@x"] == nil {
		t.Fatalf("7 jours : %v", room.Seen)
	}
	srv.setSetting("participants_days", "0")
	srv.noteSeen(room, "nouveau@x", "nouveau", false)
	if room.Seen["nouveau@x"] == nil {
		t.Fatal("retenu")
	}
	srv.setSetting("participants_days", "off")
	srv.noteSeen(room, "autre@x", "autre", false)
	if room.Seen["autre@x"] != nil {
		t.Error("XMPP habituel : rien de retenu")
	}
	srv.purgeSeen()
	if len(room.Seen) != 0 {
		t.Errorf("XMPP habituel : tout est effacé, reste %v", room.Seen)
	}
}
