package main

import (
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	_ "net/http/pprof"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"strings"
	"syscall"
	"time"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "migrate" {
		os.Exit(migrateCmd(os.Args[2:]))
	}
	listen := flag.String("listen", ":5280", "adresse HTTP d'écoute")
	domain := flag.String("domain", "localhost", "domaine XMPP")
	dataPath := flag.String("data", "data/store.json", "fichier de données JSON (si -db n'est pas utilisé)")
	dbSpec := flag.String("db", "", "base de données : sqlite:data/xmppchat.db (par défaut pour une nouvelle installation) ou mysql:utilisateur:motdepasse@tcp(hôte:3306)/base")
	webDir := flag.String("web", "", "servir l'application web depuis ce dossier au lieu de la version intégrée")
	register := flag.Bool("register", true, "autoriser l'inscription en ligne (XEP-0077)")
	certFile := flag.String("cert", "", "certificat TLS (optionnel)")
	keyFile := flag.String("key", "", "clé TLS (optionnel)")
	setupWizard := flag.Bool("setup", true, "assistant de premier lancement dans le navigateur pour un serveur neuf (false : le premier compte créé devient administrateur)")
	sourceURL := flag.String("source-url", defaultSourceURL, "adresse du code source montrée aux utilisateurs (licence AGPL : la vôtre si vous modifiez le programme)")
	publicURL := flag.String("public-url", "", "adresse publique HTTP(S) du serveur, ex. https://chat.exemple.fr (défaut : http://<domaine><port>)")
	uploadDir := flag.String("upload-dir", "", "dossier des fichiers envoyés (défaut : <dossier des données>/uploads)")
	maxUploadMB := flag.Int64("max-upload-mb", 100, "taille maximale d'un fichier (Mo)")
	stun := flag.String("stun", "", "serveurs STUN pour les appels, ex. stun.exemple.fr:3478 (séparés par des virgules)")
	turn := flag.String("turn", "", "serveurs TURN (coturn), ex. turn.exemple.fr:3478")
	turnSecret := flag.String("turn-secret", "", "secret partagé coturn (static-auth-secret)")
	pushOn := flag.Bool("push", true, "notifications push (Web Push) quand l'utilisateur est hors ligne")
	pushSubject := flag.String("push-contact", "", "contact pour les services de push (défaut : mailto:admin@<domaine>)")
	pushAllowHTTP := flag.Bool("push-allow-http", false, "tests uniquement : accepter des services de push en http ou sur le réseau local")
	pprofAddr := flag.String("pprof", "", "diagnostic : profilage Go sur cette adresse locale (ex. 127.0.0.1:6060)")
	fed := flag.Bool("federation", false, "fédération : échanger avec les autres serveurs XMPP (port 5269, enregistrement DNS SRV _xmpp-server._tcp conseillé)")
	fedListen := flag.String("federation-listen", ":5269", "adresse d'écoute de la fédération")
	fedInsecure := flag.Bool("federation-insecure", false, "accepter les certificats non vérifiables des autres serveurs (Dialback les authentifie quand même)")
	fedHosts := flag.String("federation-hosts", "", "adresses imposées pour certains domaines, ex. exemple.org=10.0.0.5:5269 (sans DNS)")
	admins := flag.String("admins", "", "comptes administrateurs, séparés par des virgules (ex. alice,bob) : section Administration de l'application")
	quotaMB := flag.Int64("upload-quota-mb", 2048, "espace maximal par utilisateur (Mo, 0 = illimité)")
	c2sAddr := flag.String("c2s", ":5222", "applications XMPP natives (Conversations, Gajim, Dino…) : adresse d'écoute STARTTLS (vide = désactivé)")
	c2sTLSAddr := flag.String("c2s-tls", ":5223", "applications XMPP natives : adresse d'écoute TLS direct (vide = désactivé)")
	acmeOn := flag.Bool("acme", false, "certificat Let's Encrypt automatique (le port 80 doit être joignable ; -listen :443 conseillé)")
	acmeEmail := flag.String("acme-email", "", "adresse e-mail transmise à Let's Encrypt (avis d'expiration)")
	acmeHTTP := flag.String("acme-http", ":80", "adresse d'écoute HTTP pour les vérifications Let's Encrypt (redirige le reste vers https)")
	acmeDir := flag.String("acme-directory", "", "annuaire ACME (défaut : Let's Encrypt ; tests : serveur Pebble)")
	acmeCA := flag.String("acme-ca", "", "tests : certificat racine supplémentaire pour joindre l'annuaire ACME")
	acmeSub := flag.Bool("acme-subdomains", false, "inclure conference.<domaine> et upload.<domaine> dans le certificat (enregistrements DNS nécessaires)")
	configPath := flag.String("config", "", "fichier de configuration (défaut : "+configName+" dans le dossier courant, sinon à côté du programme)")
	if len(os.Args) > 1 && (os.Args[1] == "exemple-config" || os.Args[1] == "example-config") {
		os.Stdout.WriteString(exampleConfig())
		return
	}
	flag.Parse()
	loadConfig(*configPath, len(os.Args) == 1)

	spec := *dataPath
	if *dbSpec != "" {
		spec = *dbSpec
	} else if !flagGiven("data") {
		spec = defaultStorage(*dataPath)
	}
	store, err := OpenStore(spec)
	if err != nil {
		log.Fatalf("chargement des données: %v", err)
	}
	installLogRing()
	// a chat server allocates many short-lived strings: collect less often (memory use stays small)
	if os.Getenv("GOGC") == "" {
		debug.SetGCPercent(400)
	}
	if *pprofAddr != "" {
		go func() { log.Println(http.ListenAndServe(*pprofAddr, nil)) }() // net/http/pprof handlers on the default mux
	}
	srv := NewServer(strings.ToLower(*domain), store, *register)
	for _, a := range parseList(*admins) {
		srv.admins = append(srv.admins, strings.ToLower(strings.SplitN(a, "@", 2)[0]))
	}
	pub := strings.TrimRight(*publicURL, "/")
	if pub == "" {
		port := ""
		if i := strings.LastIndex(*listen, ":"); i >= 0 {
			port = (*listen)[i:]
		}
		scheme := "http://"
		if *acmeOn || *certFile != "" {
			scheme = "https://"
			if port == ":443" {
				port = ""
			}
		}
		pub = scheme + srv.domain + port
	}
	srv.publicURL = pub
	srv.sourceURL = *sourceURL
	srv.listenAddr = *listen
	srv.dataDir = StoreDir(spec)
	udir := *uploadDir
	if udir == "" {
		udir = filepath.Join(StoreDir(spec), "uploads")
	}
	if err := os.MkdirAll(udir, 0o700); err != nil {
		log.Fatalf("dossier d'envoi: %v", err)
	}
	if *pushOn {
		subj := *pushSubject
		if subj == "" {
			subj = "mailto:admin@" + srv.domain
		}
		p, err := LoadPusher(StoreDir(spec), subj, *pushAllowHTTP)
		if err != nil {
			log.Fatalf("push : %v", err)
		}
		srv.pusher = p
	}
	srv.ice = &IceConfig{STUN: parseList(*stun), TURN: parseList(*turn), TURNSecret: *turnSecret, TTL: 12 * time.Hour}
	srv.upload = &Uploader{dir: udir, publicURL: pub, maxSize: *maxUploadMB << 20, quota: *quotaMB << 20, defMaxSize: *maxUploadMB << 20, defQuota: *quotaMB << 20, slots: map[string]*uploadSlot{}}
	srv.applyUploadSettings()
	srv.installRoomModerators()

	// TLS: Let's Encrypt, files given with -cert/-key, or (native apps only) self-signed
	var acme *ACME
	if *acmeOn {
		client := &http.Client{Timeout: 30 * time.Second}
		if *acmeCA != "" {
			pool, err := x509.SystemCertPool()
			if err != nil || pool == nil {
				pool = x509.NewCertPool()
			}
			if b, err := os.ReadFile(*acmeCA); err == nil {
				pool.AppendCertsFromPEM(b)
			}
			client.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}}
		}
		domains := []string{srv.domain}
		if *acmeSub {
			domains = append(domains, srv.mucDomain, srv.uploadDomain)
		}
		acme = NewACME(*acmeDir, domains, *acmeEmail, filepath.Join(StoreDir(spec), "letsencrypt"), client)
		go func() {
			if err := http.ListenAndServe(*acmeHTTP, acme.HTTPHandler(nil)); err != nil {
				log.Fatalf("Let's Encrypt : port HTTP %s : %v", *acmeHTTP, err)
			}
		}()
		if err := acme.Start(); err != nil {
			log.Printf("Let's Encrypt : %v (nouvel essai dans 12 h ; en attendant, pas de HTTPS)", err)
		}
		srv.getCert = acme.GetCertificate
	} else if *certFile != "" {
		c, err := tls.LoadX509KeyPair(*certFile, *keyFile)
		if err != nil {
			log.Fatalf("certificat : %v", err)
		}
		srv.getCert = func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return &c, nil }
	}
	if *c2sAddr != "" || *c2sTLSAddr != "" {
		if err := srv.ListenC2S(*c2sAddr, *c2sTLSAddr); err != nil {
			log.Printf("applications XMPP natives désactivées : %v", err)
		}
	}
	if store.sql != nil {
		store.sql.caps = func() (int, int) { return srv.archiveCap(false), srv.archiveCap(true) }
	}
	go srv.maintenance()

	if *fed {
		var cert *tls.Certificate
		if srv.getCert != nil {
			if c, err := srv.getCert(nil); err == nil {
				cert = c
			}
		}
		if cert == nil {
			c, err := SelfSignedCert(srv.domain)
			if err != nil {
				log.Fatalf("fédération : %v", err)
			}
			cert = c
			log.Printf("fédération : certificat auto-signé (donner -cert/-key pour un vrai certificat)")
		}
		srv.s2s = NewS2S(srv, cert, *fedInsecure)
		if hosts := parseList(*fedHosts); len(hosts) > 0 {
			static := map[string]string{}
			for _, h := range hosts {
				if k, v, ok := strings.Cut(h, "="); ok {
					static[strings.ToLower(k)] = v
				}
			}
			srv.s2s.pinned = func(d string) bool {
				if _, ok := static[d]; ok {
					return true
				}
				for k := range static {
					if strings.HasSuffix(d, "."+k) {
						return true
					}
				}
				return false
			}
			dns := srv.s2s.resolve
			srv.s2s.resolve = func(d string) []string {
				if v, ok := static[d]; ok {
					return []string{v}
				}
				// subdomains (conference.exemple.org) of a forced domain: same server
				for k, v := range static {
					if strings.HasSuffix(d, "."+k) {
						return []string{v}
					}
				}
				return dns(d)
			}
		}
		if err := srv.s2s.Listen(*fedListen); err != nil {
			log.Fatalf("fédération : %v", err)
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/xmpp-websocket", func(w http.ResponseWriter, r *http.Request) {
		ip := clientIP(r)
		if !connAcquire(ip) {
			http.Error(w, "trop de connexions depuis cette adresse", http.StatusTooManyRequests)
			return
		}
		defer connRelease(ip)
		ws, err := upgradeWS(w, r, "xmpp")
		if err != nil {
			return
		}
		s := newSession(srv, ws, ip)
		s.run(ws)
	})
	// XEP-0156: discovery of the WebSocket endpoint
	mux.HandleFunc("/.well-known/host-meta.json", func(w http.ResponseWriter, r *http.Request) {
		scheme := "ws"
		if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
			scheme = "wss"
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		json.NewEncoder(w).Encode(map[string]any{"links": []map[string]string{{
			"rel": "urn:xmpp:alt-connections:websocket", "href": scheme + "://" + r.Host + "/xmpp-websocket",
		}}})
	})
	mux.HandleFunc("/upload/", srv.handleUploadHTTP)
	srv.relay = newRelay(srv)
	mux.HandleFunc("/media", srv.relay.handleMedia)
	mux.HandleFunc("/config.json", srv.configHandler)
	mux.HandleFunc("/register/captcha", srv.captchaHandler)
	mux.HandleFunc("/invite/", srv.handleInviteLink)
	mux.HandleFunc("/invite-info", srv.handleInviteInfo)
	mux.HandleFunc("/metrics", srv.handleMetrics)
	mux.HandleFunc("/status", srv.handleStatus)
	mux.HandleFunc("/emojis.json", srv.handleEmojiList)
	mux.HandleFunc("/emojis/", srv.handleEmojiFile)
	mux.HandleFunc("/gif/search", srv.handleGifSearch)
	mux.HandleFunc("/admin/backup", srv.handleBackupHTTP)
	mux.HandleFunc("/account/export", srv.handleExportHTTP)
	mux.HandleFunc("/account/forgot", srv.handleForgotHTTP)
	mux.HandleFunc("/account/reset", srv.handleResetHTTP)
	srv.web = webFiles(*webDir)
	mux.HandleFunc("/lang/", srv.handleLang)
	mux.HandleFunc("/preview/img", srv.handlePreviewImage)
	mux.HandleFunc("/hooks/", srv.handleHookHTTP)
	mux.HandleFunc("/setup", srv.handleSetup)
	mux.HandleFunc("/setup/status", srv.handleSetup)
	mux.HandleFunc("/account/verify", srv.handleVerifyHTTP)
	mux.HandleFunc("/account/verify-resend", srv.handleVerifyResendHTTP)
	mux.Handle("/", webHandler(srv.web))

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sig
		srv.Flush()
		log.Printf("arrêt")
		os.Exit(0)
	}()
	log.Printf("serveur XMPP %q sur %s — ouvrir %s dans le navigateur", srv.domain, *listen, pub)
	// timeouts against slow clients holding connections (Slowloris); uploads and WebSockets
	// have no overall deadline (they set their own)
	srv.initSetup(*setupWizard, true)
	hs := &http.Server{Addr: *listen, Handler: securityHeaders(mux), ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10}
	if srv.getCert != nil {
		hs.TLSConfig = &tls.Config{GetCertificate: srv.getCert, MinVersion: tls.VersionTLS12}
		log.Fatal(hs.ListenAndServeTLS("", ""))
	}
	log.Fatal(hs.ListenAndServe())
}

// defaultSourceURL: where the source code of this program is published (AGPL-3.0, section 13:
// users of a server reached over the network must be offered the source of the version it runs).
const defaultSourceURL = "https://github.com/CaptainGrosCHEH/Dissonance"

func flagGiven(name string) bool {
	given := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == name {
			given = true
		}
	})
	return given
}

// defaultStorage: a new installation uses SQLite (data/xmppchat.db) when the binary includes it;
// an existing installation keeps its JSON file (migrate it with the migrate command).
func defaultStorage(jsonPath string) string {
	if _, err := os.Stat(jsonPath); err == nil {
		return jsonPath
	}
	for _, d := range sql.Drivers() {
		if d == "sqlite" {
			return "sqlite:" + filepath.Join(filepath.Dir(jsonPath), "xmppchat.db")
		}
	}
	return jsonPath
}
