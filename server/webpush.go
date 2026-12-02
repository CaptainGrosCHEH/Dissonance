package main

// Web Push: notifications to installed apps / browsers when the user is offline.
//   RFC 8030 (protocol), RFC 8291 (message encryption), RFC 8188 (aes128gcm), RFC 8292 (VAPID).
// Subscriptions are registered by the client over XMPP (urn:xmppchat:webpush:0).

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const nsWebPush = "urn:xmppchat:webpush:0"

type PushSub struct {
	Endpoint string `json:"endpoint"`
	P256dh   string `json:"p256dh"`
	Auth     string `json:"auth"`
	Preview  bool   `json:"preview"` // include message text
	Created  string `json:"created"`
}

type Pusher struct {
	key       *ecdsa.PrivateKey
	publicB64 string // uncompressed point, base64url: what browsers need as applicationServerKey
	subject   string // VAPID "sub" claim
	allowHTTP bool   // tests only: allow http:// and private-network endpoints
	client    *http.Client
}

var b64u = base64.RawURLEncoding

func decodeB64Any(s string) ([]byte, error) {
	s = strings.TrimRight(s, "=")
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.RawStdEncoding.DecodeString(s)
}

// LoadPusher loads (or creates) the VAPID key stored in dir/vapid.pem.
func LoadPusher(dir, subject string, allowHTTP bool) (*Pusher, error) {
	path := filepath.Join(dir, "vapid.pem")
	var key *ecdsa.PrivateKey
	if data, err := os.ReadFile(path); err == nil {
		block, _ := pem.Decode(data)
		if block == nil {
			return nil, errors.New("vapid.pem invalide")
		}
		key, err = x509.ParseECPrivateKey(block.Bytes)
		if err != nil {
			return nil, err
		}
	} else {
		key, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return nil, err
		}
		der, _ := x509.MarshalECPrivateKey(key)
		os.MkdirAll(dir, 0o700)
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), 0o600); err != nil {
			return nil, err
		}
		log.Printf("clé VAPID créée : %s", path)
	}
	pub, err := key.PublicKey.ECDH()
	if err != nil {
		return nil, err
	}
	client := publicHTTPClient(15 * time.Second) // endpoints come from clients: public addresses only
	if allowHTTP {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &Pusher{key: key, publicB64: b64u.EncodeToString(pub.Bytes()), subject: subject, allowHTTP: allowHTTP, client: client}, nil
}

// encryptPush implements RFC 8291 + RFC 8188 (single record). asPriv and salt are random in
// production; they are parameters so the RFC test vector can be checked.
func encryptPush(plaintext, uaPublic, authSecret []byte, asPriv *ecdh.PrivateKey, salt []byte) ([]byte, error) {
	uaKey, err := ecdh.P256().NewPublicKey(uaPublic)
	if err != nil {
		return nil, fmt.Errorf("clé p256dh invalide : %w", err)
	}
	shared, err := asPriv.ECDH(uaKey)
	if err != nil {
		return nil, err
	}
	asPublic := asPriv.PublicKey().Bytes()
	keyInfo := append(append([]byte("WebPush: info\x00"), uaPublic...), asPublic...)
	ikm, err := hkdf.Key(sha256.New, shared, authSecret, string(keyInfo), 32)
	if err != nil {
		return nil, err
	}
	prk, err := hkdf.Extract(sha256.New, ikm, salt)
	if err != nil {
		return nil, err
	}
	cek, _ := hkdf.Expand(sha256.New, prk, "Content-Encoding: aes128gcm\x00", 16)
	nonce, _ := hkdf.Expand(sha256.New, prk, "Content-Encoding: nonce\x00", 12)
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, _ := cipher.NewGCM(block)
	record := append(append([]byte(nil), plaintext...), 0x02) // last-record delimiter, no padding
	ct := gcm.Seal(nil, nonce, record, nil)
	header := make([]byte, 0, 16+4+1+len(asPublic))
	header = append(header, salt...)
	rs := make([]byte, 4)
	binary.BigEndian.PutUint32(rs, 4096)
	header = append(header, rs...)
	header = append(header, byte(len(asPublic)))
	header = append(header, asPublic...)
	return append(header, ct...), nil
}

// vapidAuth returns the Authorization header for an endpoint (RFC 8292).
func (p *Pusher) vapidAuth(endpoint string) (string, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	hdr := b64u.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`))
	claims, _ := json.Marshal(map[string]any{"aud": u.Scheme + "://" + u.Host, "exp": time.Now().Add(12 * time.Hour).Unix(), "sub": p.subject})
	signing := hdr + "." + b64u.EncodeToString(claims)
	h := sha256.Sum256([]byte(signing))
	r, s, err := ecdsa.Sign(rand.Reader, p.key, h[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return "vapid t=" + signing + "." + b64u.EncodeToString(sig) + ", k=" + p.publicB64, nil
}

func verifyES256(pub *ecdsa.PublicKey, signing string, sig []byte) bool {
	if len(sig) != 64 {
		return false
	}
	h := sha256.Sum256([]byte(signing))
	return ecdsa.Verify(pub, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

// endpointAllowed refuses endpoints that could be used to make the server call internal services.
func (p *Pusher) endpointAllowed(endpoint string) error {
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" {
		return errors.New("adresse invalide")
	}
	if p.allowHTTP {
		return nil
	}
	if u.Scheme != "https" {
		return errors.New("https requis")
	}
	ips, err := net.LookupIP(u.Hostname())
	if err != nil {
		return err
	}
	for _, ip := range ips {
		if !publicIP(ip) {
			return errInternalAddress
		}
	}
	return nil
}

type pushPayload struct {
	Type  string `json:"t"`
	Title string `json:"title"`
	Body  string `json:"body"`
	Tag   string `json:"tag"`
	URL   string `json:"url"`
}

// send delivers one notification; returns gone=true when the subscription no longer exists.
func (p *Pusher) send(sub PushSub, payload pushPayload, urgency string) (gone bool, err error) {
	if err := p.endpointAllowed(sub.Endpoint); err != nil {
		return true, err
	}
	ua, err := decodeB64Any(sub.P256dh)
	if err != nil {
		return true, err
	}
	auth, err := decodeB64Any(sub.Auth)
	if err != nil {
		return true, err
	}
	if !sub.Preview && payload.Type != "call" {
		payload.Body = "Nouveau message"
	}
	plain, _ := json.Marshal(payload)
	asPriv, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return false, err
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	body, err := encryptPush(plain, ua, auth, asPriv, salt)
	if err != nil {
		return true, err
	}
	auth2, err := p.vapidAuth(sub.Endpoint)
	if err != nil {
		return false, err
	}
	req, _ := http.NewRequest(http.MethodPost, sub.Endpoint, bytes.NewReader(body))
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", "86400")
	req.Header.Set("Urgency", urgency)
	if payload.Tag != "" {
		// collapse notifications of the same conversation (32 url-safe chars max)
		t := sha256.Sum256([]byte(payload.Tag))
		req.Header.Set("Topic", b64u.EncodeToString(t[:24]))
	}
	req.Header.Set("Authorization", auth2)
	res, err := p.client.Do(req)
	if err != nil {
		return false, err
	}
	res.Body.Close()
	switch {
	case res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone:
		return true, fmt.Errorf("abonnement expiré (%d)", res.StatusCode)
	case res.StatusCode >= 300:
		return false, fmt.Errorf("service de push : %s", res.Status)
	}
	return false, nil
}

func truncate(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n-1]) + "…"
}

// pushTo notifies a local user who has no connected device. Caller holds srv.mu.
func (srv *Server) pushTo(username string, payload pushPayload, urgency string) {
	srv.xmppPushNotify(username, payload) // XMPP applications (XEP-0357)
	if srv.pusher == nil {
		return
	}
	u := srv.store.Users[username]
	// a session waiting to be resumed (XEP-0198) counts as not connected: the push wakes the phone
	if u == nil || len(u.Push) == 0 || len(srv.attachedResources(username+"@"+srv.domain)) > 0 {
		return
	}
	subs := append([]PushSub(nil), u.Push...)
	p := srv.pusher
	go func() {
		for _, sub := range subs {
			gone, err := p.send(sub, payload, urgency)
			if err != nil {
				log.Printf("push %s : %v", username, err)
			}
			if gone {
				srv.mu.Lock()
				if u := srv.store.Users[username]; u != nil {
					kept := u.Push[:0]
					for _, s := range u.Push {
						if s.Endpoint != sub.Endpoint {
							kept = append(kept, s)
						}
					}
					u.Push = kept
					srv.save()
				}
				srv.mu.Unlock()
			}
		}
	}()
}

// handlePushIQ: <enable endpoint p256dh auth preview/> / <disable endpoint/>, sent to one's own server.
func (srv *Server) handlePushIQ(s *Session, el *Elem, q *Elem) {
	if srv.pusher == nil {
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
		return
	}
	u := srv.store.Users[s.user]
	ep := q.Attr("endpoint")
	kept := u.Push[:0]
	for _, sub := range u.Push {
		if sub.Endpoint != ep {
			kept = append(kept, sub)
		}
	}
	u.Push = kept
	if q.Name == "enable" {
		if err := srv.pusher.endpointAllowed(ep); err != nil {
			s.SendElem(stanzaError(el, "modify", "not-acceptable"))
			return
		}
		ua, err1 := decodeB64Any(q.Attr("p256dh"))
		auth, err2 := decodeB64Any(q.Attr("auth"))
		if err1 != nil || err2 != nil || len(ua) != 65 || len(auth) < 16 {
			s.SendElem(stanzaError(el, "modify", "bad-request"))
			return
		}
		u.Push = append(u.Push, PushSub{Endpoint: ep, P256dh: q.Attr("p256dh"), Auth: q.Attr("auth"), Preview: q.Attr("preview") != "0",
			Created: time.Now().UTC().Format(time.RFC3339)})
		if len(u.Push) > 10 {
			u.Push = u.Push[len(u.Push)-10:]
		}
	}
	srv.save()
	s.SendElem(iqResult(el, "").DelAttr("from"))
}

const (
	nsOMEMO  = "eu.siacs.conversations.axolotl"
	nsOMEMO2 = "urn:xmpp:omemo:2"
)

// pushBody: text of a notification. End-to-end encrypted messages (OMEMO) only carry a fallback
// text for other clients: the server cannot read them, so the notification just says so.
func pushBody(el *Elem) string {
	enc := el.Child("encrypted", nsOMEMO2)
	if enc == nil {
		enc = el.Child("encrypted", nsOMEMO)
	}
	if enc != nil {
		if enc.Child("payload", enc.NS) == nil {
			return "" // key transport, nothing to show
		}
		return "🔒 Message chiffré"
	}
	if el.Child("retract", nsRetract) != nil || el.Child("replace", nsCorrect) != nil {
		return "" // retractions and corrections: no new notification
	}
	return stripFallback(el, el.ChildText("body", ""), nsReply)
}
