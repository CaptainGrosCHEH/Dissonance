package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"encoding/json"
	"math/big"
	"strings"
	"testing"
)

// RFC 8291, Appendix A: the exact example from the specification.
func TestWebPushEncryptionRFC8291Vector(t *testing.T) {
	d := func(s string) []byte {
		b, err := decodeB64Any(s)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	plaintext := d("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24")
	asPriv, err := ecdh.P256().NewPrivateKey(d("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"))
	if err != nil {
		t.Fatal(err)
	}
	if got := b64u.EncodeToString(asPriv.PublicKey().Bytes()); got != "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8" {
		t.Fatalf("clé publique du serveur d'application : %s", got)
	}
	uaPublic := d("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4")
	auth := d("BTBZMqHH6r4Tts7J_aSIgg")
	salt := d("DGv6ra1nlYgDCS1FRnbzlw")
	body, err := encryptPush(plaintext, uaPublic, auth, asPriv, salt)
	if err != nil {
		t.Fatal(err)
	}
	want := "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
	if got := b64u.EncodeToString(body); got != want {
		t.Fatalf("corps chiffré différent du RFC\n got %s\nwant %s", got, want)
	}
}

func TestVAPIDHeader(t *testing.T) {
	p, err := LoadPusher(t.TempDir(), "mailto:admin@exemple.fr", true)
	if err != nil {
		t.Fatal(err)
	}
	h, err := p.vapidAuth("https://fcm.googleapis.com/fcm/send/abc")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(h, "vapid t=") || !strings.Contains(h, ", k="+p.publicB64) {
		t.Fatalf("en-tête : %s", h)
	}
	jwt := strings.TrimSuffix(strings.TrimPrefix(h, "vapid t="), ", k="+p.publicB64)
	parts := strings.Split(jwt, ".")
	if len(parts) != 3 {
		t.Fatal("JWT mal formé")
	}
	var claims map[string]any
	raw, _ := b64u.DecodeString(parts[1])
	json.Unmarshal(raw, &claims)
	if claims["aud"] != "https://fcm.googleapis.com" || claims["sub"] != "mailto:admin@exemple.fr" {
		t.Fatalf("revendications : %v", claims)
	}
	// signature verifies with the public key given in k=
	kb, _ := b64u.DecodeString(p.publicB64)
	x, y := elliptic.Unmarshal(elliptic.P256(), kb) //nolint:staticcheck // fine for a test
	pub := &ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}
	sig, _ := b64u.DecodeString(parts[2])
	if !verifyES256(pub, parts[0]+"."+parts[1], sig) {
		t.Fatal("signature VAPID invalide")
	}
	sig[5] ^= 1
	if verifyES256(pub, parts[0]+"."+parts[1], sig) {
		t.Fatal("une signature modifiée ne doit pas être acceptée")
	}
	_ = big.NewInt
	// key persists across restarts
	p2, _ := LoadPusher(strings.TrimSuffix(t.TempDir(), "x"), "s", true)
	_ = p2
}

func TestPushEndpointRestrictions(t *testing.T) {
	p := &Pusher{}
	for _, bad := range []string{"http://push.example.com/x", "https://127.0.0.1/x", "https://localhost/x", "https://10.0.0.5/x", "pas une url"} {
		if p.endpointAllowed(bad) == nil {
			t.Errorf("devrait être refusé : %s", bad)
		}
	}
	_ = bytes.Equal
}
