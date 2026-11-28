package main

import (
	"bytes"
	"net"
	"strings"
	"testing"
)

func TestPublicIP(t *testing.T) {
	for addr, want := range map[string]bool{
		"8.8.8.8": true, "2001:4860:4860::8888": true, "93.184.216.34": true,
		"127.0.0.1": false, "::1": false, "10.1.2.3": false, "192.168.1.1": false, "172.16.0.1": false,
		"169.254.169.254": false, "100.64.1.1": false, "0.0.0.0": false, "::": false, "fe80::1": false,
		"fc00::1": false, "224.0.0.1": false, "::ffff:127.0.0.1": false, "::ffff:10.0.0.1": false,
	} {
		if got := publicIP(net.ParseIP(addr)); got != want {
			t.Errorf("publicIP(%s) = %v, attendu %v", addr, got, want)
		}
	}
	if err := publicOnlyControl("tcp", "127.0.0.1:5269", nil); err == nil {
		t.Error("connexion vers 127.0.0.1 acceptée")
	}
}

func TestStreamReaderLimits(t *testing.T) {
	// one huge text: refused without keeping it all in memory
	huge := "<stream:stream xmlns='jabber:server' xmlns:stream='http://etherx.jabber.org/streams'><message>" +
		strings.Repeat("a", 3<<20) + "</message>"
	sr := newStreamReader(strings.NewReader(huge), false)
	if _, err := sr.header(); err != nil {
		t.Fatal(err)
	}
	if _, err := sr.next(); err == nil {
		t.Fatal("stanza de 3 Mo acceptée")
	}
	// deep nesting
	deep := "<stream:stream xmlns='jabber:server' xmlns:stream='http://etherx.jabber.org/streams'><message>" +
		strings.Repeat("<a>", 500) + strings.Repeat("</a>", 500) + "</message>"
	sr = newStreamReader(strings.NewReader(deep), false)
	sr.header()
	if _, err := sr.next(); err == nil {
		t.Fatal("imbrication de 500 niveaux acceptée")
	}
	// ordinary stanzas one after the other still pass
	ok := "<stream:stream xmlns='jabber:server' xmlns:stream='http://etherx.jabber.org/streams'>" +
		strings.Repeat("<message to='a@b'><body>"+strings.Repeat("x", 500<<10)+"</body></message>", 5)
	sr = newStreamReader(strings.NewReader(ok), false)
	sr.header()
	for i := 0; i < 5; i++ {
		if _, err := sr.next(); err != nil {
			t.Fatalf("stanza %d : %v", i, err)
		}
	}
	if _, err := ParseElem([]byte(strings.Repeat("<a>", 100) + strings.Repeat("</a>", 100))); err == nil {
		t.Fatal("ParseElem : imbrication de 100 niveaux acceptée")
	}
	if _, err := ParseElem(bytes.Repeat([]byte("x"), 1)); err == nil {
		t.Fatal("texte sans élément accepté")
	}
}

func TestConnPerIP(t *testing.T) {
	ip := "203.0.113.7"
	for i := 0; i < maxConnsPerIP; i++ {
		if !connAcquire(ip) {
			t.Fatalf("connexion %d refusée", i)
		}
	}
	if connAcquire(ip) {
		t.Fatal("limite par adresse non appliquée")
	}
	connRelease(ip)
	if !connAcquire(ip) {
		t.Fatal("place libérée non réutilisable")
	}
	for i := 0; i < maxConnsPerIP; i++ {
		connRelease(ip)
	}
	if !connAcquire("127.0.0.1") {
		t.Fatal("boucle locale limitée")
	}
}
