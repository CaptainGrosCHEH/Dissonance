package main

import (
	"strings"
	"testing"
)

func frame(kind byte, key bool) []byte {
	f := make([]byte, mediaHeaderSize+4)
	f[0] = kind
	if key {
		f[1] = 1
	}
	return f
}

// A slow receiver must not stall the call: its frames are dropped, and its video only resumes
// on a keyframe (which is requested from the sender), so the decoder never sees a broken stream.
func TestRelaySlowReceiverResyncsOnKeyframe(t *testing.T) {
	r := newRelay(nil)
	cr := &CallRoom{jid: "r@conference.x", peers: map[uint16]*CallPeer{}}
	sender := &CallPeer{ID: 1, CanSpeak: true, room: cr, out: make(chan peerOut, 16), needKey: map[uint16]bool{}}
	slow := &CallPeer{ID: 2, room: cr, out: make(chan peerOut, 2), needKey: map[uint16]bool{}}
	fast := &CallPeer{ID: 3, room: cr, out: make(chan peerOut, 64), needKey: map[uint16]bool{}}
	cr.peers[1], cr.peers[2], cr.peers[3] = sender, slow, fast

	for i := 0; i < 5; i++ {
		r.forward(sender, frame(2, i == 0))
	}
	if len(slow.out) != 2 || len(fast.out) != 5 {
		t.Fatalf("lent=%d rapide=%d, attendu 2 et 5", len(slow.out), len(fast.out))
	}
	if !slow.needKey[1] {
		t.Fatal("le récepteur lent devrait attendre une image clé")
	}
	if len(sender.out) != 1 || !strings.Contains((<-sender.out).text, "keyframe") {
		t.Fatal("une image clé devrait être demandée à l'émetteur")
	}

	// drain: deltas are still skipped for the slow receiver until a keyframe arrives
	<-slow.out
	<-slow.out
	r.forward(sender, frame(2, false))
	if len(slow.out) != 0 {
		t.Fatal("une image intermédiaire ne doit pas être envoyée avant l'image clé")
	}
	r.forward(sender, frame(2, true))
	if len(slow.out) != 1 || slow.needKey[1] {
		t.Fatal("l'image clé doit être transmise et relancer le flux")
	}
	r.forward(sender, frame(2, false))
	if len(slow.out) != 2 {
		t.Fatal("le flux doit reprendre après l'image clé")
	}

	// audio is simply dropped when full, never gated
	<-slow.out
	<-slow.out
	for i := 0; i < 4; i++ {
		r.forward(sender, frame(1, false))
	}
	if len(slow.out) != 2 || slow.needKey[1] {
		t.Fatal("audio : abandon simple sans attente d'image clé")
	}
	// a sender never receives its own frames
	for len(sender.out) > 0 {
		if m := <-sender.out; m.binary != nil {
			t.Fatal("l'émetteur a reçu son propre flux")
		}
	}
}

// Listeners (voice channel restricted to members, or muted people) send nothing to the others.
func TestRelayDropsListeners(t *testing.T) {
	r := newRelay(nil)
	cr := &CallRoom{jid: "r@conference.x", peers: map[uint16]*CallPeer{}}
	listener := &CallPeer{ID: 1, room: cr, out: make(chan peerOut, 4), needKey: map[uint16]bool{}}
	other := &CallPeer{ID: 2, CanSpeak: true, room: cr, out: make(chan peerOut, 4), needKey: map[uint16]bool{}}
	cr.peers[1], cr.peers[2] = listener, other
	r.forward(listener, frame(1, false))
	r.forward(other, frame(1, false))
	if len(other.out) != 0 || len(listener.out) != 1 {
		t.Fatalf("auditeur %d, autre %d", len(other.out), len(listener.out))
	}
}
