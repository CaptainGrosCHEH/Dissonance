package main

// The web app (client/www) is embedded in the binary, so the server works on its own from any
// folder. `-web <dir>` serves a folder instead (handy while developing the client).

import (
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"os"
	"strings"
)

//go:embed all:web
var embeddedWeb embed.FS

// webFiles: the files of the web application, from -web or built into the binary.
func webFiles(dir string) fs.FS {
	if dir != "" {
		if st, err := os.Stat(dir); err != nil || !st.IsDir() {
			log.Fatalf("dossier web introuvable : %s", dir)
		}
		log.Printf("application web servie depuis %s", dir)
		return os.DirFS(dir)
	}
	sub, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		log.Fatal(err)
	}
	if _, err := fs.Stat(sub, "index.html"); err != nil {
		log.Printf("attention : application web absente du binaire (construire client/ puis recompiler)")
	} else {
		log.Printf("application web intégrée au serveur")
	}
	return sub
}

func webHandler(files fs.FS) http.Handler { return http.FileServer(http.FS(files)) }

// captchaHandler: a question against robots for the registration form (mode "captcha").
func (srv *Server) captchaHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	id, q := srv.newCaptcha()
	json.NewEncoder(w).Encode(map[string]string{"id": id, "question": q})
}

// configHandler tells the web app which XMPP domain this server hosts.
func (srv *Server) configHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-cache")
	srv.mu.Lock()
	cfg := map[string]any{"domain": srv.domain, "registration": srv.registrationOpen(), "registrationMode": srv.registrationMode(),
		"passwordReset": srv.smtpConfigured(), "gif": srv.setting("gif_provider") == "tenor" && srv.setting("gif_key") != "",
		"version": appVersion, "source": srv.sourceURL, "defaultLanguage": srv.defaultLanguage(),
		"emailVerification": srv.emailVerification() && srv.smtpConfigured(),
		"passwordPolicy":    srv.passwordPolicy(), "setup": srv.setupPending(), "linkPreviews": srv.previewsOn(),
		"serverName": srv.serverName(), "serverIcon": srv.serverIconURL(), "welcomeRoom": srv.welcomeRoom(), "roomCreation": map[bool]string{true: "staff", false: "all"}[srv.setting("room_creation") == "staff"]}
	srv.mu.Unlock()
	if srv.pusher != nil {
		cfg["vapidPublicKey"] = srv.pusher.publicB64
	}
	json.NewEncoder(w).Encode(cfg)
}

// securityHeaders: headers sent with every HTTP answer. The application page gets a strict
// Content-Security-Policy: even if some text escaped the interface, no outside script could run,
// and no other site can frame the page (clickjacking). Uploaded files set their own, stricter one.
func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()")
		secure := r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"
		if secure {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		if r.URL.Path != "/harness.html" { // test page of the client library (uses eval)
			remote := "https:"
			if !secure {
				remote = "https: http:" // server tried without TLS: files of other test servers
			}
			h.Set("Content-Security-Policy", "default-src 'self'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; "+
				"img-src 'self' data: blob: "+remote+"; media-src 'self' blob: "+remote+"; connect-src 'self' ws: wss: "+remote+"; "+
				"worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
		}
		next.ServeHTTP(w, r)
	})
}

// defaultLanguage: language of the interface for whoever has not chosen one (administration).
func (srv *Server) defaultLanguage() string {
	l := strings.ToLower(strings.TrimSpace(srv.setting("default_language")))
	if l == "auto" || langCodeRe.MatchString(l) {
		return l
	}
	return "fr"
}
