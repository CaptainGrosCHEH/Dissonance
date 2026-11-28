package main

// Automatic certificates from Let's Encrypt (ACME, RFC 8555) with the HTTP-01 challenge:
// the server answers on port 80 (/.well-known/acme-challenge/), gets a certificate for the
// domain (and its conference. and upload. subdomains when -acme-subdomains is set), keeps it in
// the data folder and renews it 30 days before it expires. Standard library only.

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const letsEncryptURL = "https://acme-v02.api.letsencrypt.org/directory"

type ACME struct {
	dirURL  string
	domains []string
	email   string
	folder  string
	client  *http.Client

	mu     sync.Mutex
	cert   *tls.Certificate
	tokens map[string]string // HTTP-01 token -> key authorization

	key    *ecdsa.PrivateKey // account key
	kid    string            // account URL
	dir    acmeDirectory
	nonces []string
}

type acmeDirectory struct {
	NewNonce   string `json:"newNonce"`
	NewAccount string `json:"newAccount"`
	NewOrder   string `json:"newOrder"`
}

func acmeB64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func NewACME(dirURL string, domains []string, email, folder string, client *http.Client) *ACME {
	if dirURL == "" {
		dirURL = letsEncryptURL
	}
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	os.MkdirAll(folder, 0o700)
	return &ACME{dirURL: dirURL, domains: domains, email: email, folder: folder, client: client, tokens: map[string]string{}}
}

// HTTPHandler answers the challenges; other requests go to next (nil: redirect to https).
func (a *ACME) HTTPHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if tok, ok := strings.CutPrefix(r.URL.Path, "/.well-known/acme-challenge/"); ok {
			a.mu.Lock()
			ka := a.tokens[tok]
			a.mu.Unlock()
			if ka == "" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			io.WriteString(w, ka)
			return
		}
		if next != nil {
			next.ServeHTTP(w, r)
			return
		}
		http.Redirect(w, r, "https://"+r.Host+r.URL.RequestURI(), http.StatusMovedPermanently)
	})
}

func (a *ACME) GetCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cert == nil {
		return nil, errors.New("certificat pas encore obtenu")
	}
	return a.cert, nil
}

func (a *ACME) certPath() string { return filepath.Join(a.folder, "certificat.pem") }

// Start loads the stored certificate, obtains one if needed (blocking up to the first attempt),
// then renews it in the background.
func (a *ACME) Start() error {
	if c, err := tls.LoadX509KeyPair(a.certPath(), a.certPath()); err == nil {
		if leaf, err := x509.ParseCertificate(c.Certificate[0]); err == nil && a.covers(leaf) {
			c.Leaf = leaf
			a.cert = &c
		}
	}
	var firstErr error
	if a.needsRenewal() {
		firstErr = a.obtain()
	}
	go func() {
		for {
			time.Sleep(12 * time.Hour)
			if a.needsRenewal() {
				if err := a.obtain(); err != nil {
					log.Printf("Let's Encrypt : renouvellement : %v (nouvel essai plus tard)", err)
				}
			}
		}
	}()
	return firstErr
}

func (a *ACME) covers(leaf *x509.Certificate) bool {
	for _, d := range a.domains {
		if leaf.VerifyHostname(d) != nil {
			return false
		}
	}
	return true
}

func (a *ACME) needsRenewal() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cert == nil || a.cert.Leaf == nil || time.Until(a.cert.Leaf.NotAfter) < 30*24*time.Hour
}

// ---------- protocol ----------

func (a *ACME) accountKey() error {
	if a.key != nil {
		return nil
	}
	p := filepath.Join(a.folder, "compte.pem")
	if b, err := os.ReadFile(p); err == nil {
		if blk, _ := pem.Decode(b); blk != nil {
			if k, err := x509.ParseECPrivateKey(blk.Bytes); err == nil {
				a.key = k
				return nil
			}
		}
	}
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	der, _ := x509.MarshalECPrivateKey(k)
	if err := os.WriteFile(p, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		return err
	}
	a.key = k
	return nil
}

func (a *ACME) jwk() map[string]string {
	pad := func(b *big.Int) string {
		buf := make([]byte, 32)
		return acmeB64(b.FillBytes(buf))
	}
	return map[string]string{"crv": "P-256", "kty": "EC", "x": pad(a.key.X), "y": pad(a.key.Y)}
}

func (a *ACME) thumbprint() string {
	j := a.jwk()
	h := sha256.Sum256([]byte(fmt.Sprintf(`{"crv":"%s","kty":"%s","x":"%s","y":"%s"}`, j["crv"], j["kty"], j["x"], j["y"])))
	return acmeB64(h[:])
}

func (a *ACME) nonce() (string, error) {
	if n := len(a.nonces); n > 0 {
		v := a.nonces[n-1]
		a.nonces = a.nonces[:n-1]
		return v, nil
	}
	resp, err := a.client.Head(a.dir.NewNonce)
	if err != nil {
		return "", err
	}
	resp.Body.Close()
	if v := resp.Header.Get("Replay-Nonce"); v != "" {
		return v, nil
	}
	return "", errors.New("pas de nonce")
}

// post sends a JWS-signed request (payload nil = POST-as-GET).
func (a *ACME) post(url string, payload any, out any) (*http.Response, []byte, error) {
	for attempt := 0; ; attempt++ {
		nonce, err := a.nonce()
		if err != nil {
			return nil, nil, err
		}
		prot := map[string]any{"alg": "ES256", "nonce": nonce, "url": url}
		if a.kid != "" {
			prot["kid"] = a.kid
		} else {
			prot["jwk"] = a.jwk()
		}
		pb, _ := json.Marshal(prot)
		var body string
		if payload != nil {
			b, _ := json.Marshal(payload)
			body = acmeB64(b)
		}
		signing := acmeB64(pb) + "." + body
		h := sha256.Sum256([]byte(signing))
		r, s, err := ecdsa.Sign(rand.Reader, a.key, h[:])
		if err != nil {
			return nil, nil, err
		}
		sig := make([]byte, 64)
		r.FillBytes(sig[:32])
		s.FillBytes(sig[32:])
		jws, _ := json.Marshal(map[string]string{"protected": acmeB64(pb), "payload": body, "signature": acmeB64(sig)})
		resp, err := a.client.Post(url, "application/jose+json", bytes.NewReader(jws))
		if err != nil {
			return nil, nil, err
		}
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if v := resp.Header.Get("Replay-Nonce"); v != "" {
			a.nonces = append(a.nonces, v)
		}
		if resp.StatusCode >= 400 {
			var prob struct{ Type, Detail string }
			json.Unmarshal(data, &prob)
			if strings.HasSuffix(prob.Type, ":badNonce") && attempt < 3 {
				continue
			}
			return resp, data, fmt.Errorf("%s : %s %s", url, prob.Type, prob.Detail)
		}
		if out != nil {
			json.Unmarshal(data, out)
		}
		return resp, data, nil
	}
}

type acmeOrder struct {
	Status         string   `json:"status"`
	Authorizations []string `json:"authorizations"`
	Finalize       string   `json:"finalize"`
	Certificate    string   `json:"certificate"`
}

type acmeAuthz struct {
	Status     string `json:"status"`
	Identifier struct {
		Value string `json:"value"`
	} `json:"identifier"`
	Challenges []struct {
		Type   string `json:"type"`
		URL    string `json:"url"`
		Token  string `json:"token"`
		Status string `json:"status"`
	} `json:"challenges"`
}

func (a *ACME) obtain() error {
	log.Printf("Let's Encrypt : demande d'un certificat pour %s", strings.Join(a.domains, ", "))
	if err := a.accountKey(); err != nil {
		return err
	}
	resp, err := a.client.Get(a.dirURL)
	if err != nil {
		return fmt.Errorf("annuaire ACME : %w", err)
	}
	err = json.NewDecoder(resp.Body).Decode(&a.dir)
	resp.Body.Close()
	if err != nil {
		return fmt.Errorf("annuaire ACME : %w", err)
	}
	a.kid = ""
	acct := map[string]any{"termsOfServiceAgreed": true}
	if a.email != "" {
		acct["contact"] = []string{"mailto:" + a.email}
	}
	resp, _, err = a.post(a.dir.NewAccount, acct, nil)
	if err != nil {
		return fmt.Errorf("compte : %w", err)
	}
	a.kid = resp.Header.Get("Location")

	var ids []map[string]string
	for _, d := range a.domains {
		ids = append(ids, map[string]string{"type": "dns", "value": d})
	}
	var order acmeOrder
	resp, _, err = a.post(a.dir.NewOrder, map[string]any{"identifiers": ids}, &order)
	if err != nil {
		return fmt.Errorf("commande : %w", err)
	}
	orderURL := resp.Header.Get("Location")
	thumb := a.thumbprint()
	for _, az := range order.Authorizations {
		var authz acmeAuthz
		if _, _, err := a.post(az, nil, &authz); err != nil {
			return err
		}
		if authz.Status == "valid" {
			continue
		}
		var chURL, token string
		for _, c := range authz.Challenges {
			if c.Type == "http-01" {
				chURL, token = c.URL, c.Token
			}
		}
		if chURL == "" {
			return fmt.Errorf("%s : pas de défi http-01", authz.Identifier.Value)
		}
		a.mu.Lock()
		a.tokens[token] = token + "." + thumb
		a.mu.Unlock()
		if _, _, err := a.post(chURL, map[string]any{}, nil); err != nil {
			return err
		}
		ok := false
		for i := 0; i < 60; i++ {
			time.Sleep(time.Second)
			if _, _, err := a.post(az, nil, &authz); err != nil {
				return err
			}
			if authz.Status == "valid" {
				ok = true
				break
			}
			if authz.Status == "invalid" {
				break
			}
		}
		a.mu.Lock()
		delete(a.tokens, token)
		a.mu.Unlock()
		if !ok {
			return fmt.Errorf("%s : vérification refusée (le port 80 doit être joignable depuis Internet)", authz.Identifier.Value)
		}
	}
	// key and certificate request
	certKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{Subject: pkix.Name{CommonName: a.domains[0]}, DNSNames: a.domains}, certKey)
	if err != nil {
		return err
	}
	if _, _, err := a.post(order.Finalize, map[string]string{"csr": acmeB64(csr)}, &order); err != nil {
		return fmt.Errorf("finalisation : %w", err)
	}
	for i := 0; i < 60 && order.Status != "valid"; i++ {
		if order.Status == "invalid" {
			return errors.New("commande refusée")
		}
		time.Sleep(time.Second)
		if _, _, err := a.post(orderURL, nil, &order); err != nil {
			return err
		}
	}
	if order.Certificate == "" {
		return errors.New("certificat non délivré")
	}
	_, chain, err := a.post(order.Certificate, nil, nil)
	if err != nil {
		return err
	}
	der, _ := x509.MarshalECPrivateKey(certKey)
	pemData := append(append([]byte{}, chain...), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der})...)
	c, err := tls.X509KeyPair(pemData, pemData)
	if err != nil {
		return fmt.Errorf("certificat reçu illisible : %w", err)
	}
	c.Leaf, _ = x509.ParseCertificate(c.Certificate[0])
	if err := os.WriteFile(a.certPath(), pemData, 0o600); err != nil {
		return err
	}
	a.mu.Lock()
	a.cert = &c
	a.mu.Unlock()
	log.Printf("Let's Encrypt : certificat obtenu, valable jusqu'au %s", c.Leaf.NotAfter.Format("02/01/2006"))
	return nil
}

var _ crypto.Signer = (*ecdsa.PrivateKey)(nil)
