package main

// Supervision:
//   /metrics  Prometheus text format (accounts, connections, rooms, calls, messages, storage,
//             memory…). Reserved: from this machine, or with the token of the administration
//             (setting metrics_token: "Authorization: Bearer <jeton>" or ?token=<jeton>).
//   /status   public health check for Uptime Kuma & co: 200 {"status":"ok"} or 503.

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const appVersion = "1.18.1"

// counters since the start (Prometheus counters), next to the daily statistics.
type counters struct {
	mu sync.Mutex
	m  map[string]int64
}

var totals = counters{m: map[string]int64{}}

func countTotal(name string) {
	totals.mu.Lock()
	totals.m[name]++
	totals.mu.Unlock()
}

var archiveCountCache struct {
	at   time.Time
	user int
	room int
}

func (srv *Server) metricsAllowed(r *http.Request) bool {
	srv.mu.Lock()
	tok := srv.setting("metrics_token")
	srv.mu.Unlock()
	if tok != "" {
		got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if got == "" {
			got = r.URL.Query().Get("token")
		}
		if subtle.ConstantTimeCompare([]byte(got), []byte(tok)) == 1 {
			return true
		}
	}
	// without a token: only from this machine (not through a reverse proxy)
	ip := net.ParseIP(ipOf(r.RemoteAddr))
	return ip != nil && ip.IsLoopback() && r.Header.Get("X-Forwarded-For") == "" && r.Header.Get("X-Real-IP") == ""
}

func (srv *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	if !srv.metricsAllowed(r) {
		http.Error(w, "jeton requis (Administration → Paramètres généraux → Supervision)", http.StatusUnauthorized)
		return
	}
	var b strings.Builder
	metric := func(name, typ, help string, v any, labels ...string) {
		if !strings.Contains(b.String(), "# HELP "+name+" ") {
			fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s %s\n", name, help, name, typ)
		}
		l := ""
		if len(labels) > 0 {
			var parts []string
			for i := 0; i+1 < len(labels); i += 2 {
				parts = append(parts, fmt.Sprintf(`%s=%q`, labels[i], labels[i+1]))
			}
			l = "{" + strings.Join(parts, ",") + "}"
		}
		fmt.Fprintf(&b, "%s%s %v\n", name, l, v)
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	srv.mu.Lock()
	web, app, online := 0, 0, len(srv.sessions)
	for _, m := range srv.sessions {
		for _, s := range m {
			if s.tcp != nil {
				app++
			} else {
				web++
			}
		}
	}
	rooms, public, voice, occupants := len(srv.store.Rooms), 0, 0, 0
	for _, rm := range srv.store.Rooms {
		if rm.Config.Public && !rm.Config.MembersOnly {
			public++
		}
		if rm.Config.Voice {
			voice++
		}
		occupants += len(rm.occupants)
	}
	var uploads int64
	disabled, totp := len(srv.listSetting("disabled")), 0
	for _, u := range srv.store.Users {
		uploads += u.UploadBytes
		if u.Security != nil && u.Security.TOTPEnabled {
			totp++
		}
	}
	users := len(srv.store.Users)
	if time.Since(archiveCountCache.at) > time.Minute {
		archiveCountCache.user, archiveCountCache.room = 0, 0
		for k, n := range srv.archiveCounts() {
			if strings.HasPrefix(k, "user:") {
				archiveCountCache.user += n
			} else {
				archiveCountCache.room += n
			}
		}
		archiveCountCache.at = time.Now()
	}
	openReports := 0
	for _, rep := range srv.reports() {
		if rep.Status == "open" {
			openReports++
		}
	}
	fed := 0
	if srv.s2s != nil {
		fed = srv.s2s.connections()
	}
	storage := srv.storeKind()
	srv.mu.Unlock()
	calls, inCalls := 0, 0
	if srv.relay != nil {
		calls, inCalls = srv.relay.counts()
	}

	metric("xmppchat_info", "gauge", "Version et stockage.", 1, "version", appVersion, "storage", storage, "go", runtime.Version())
	metric("xmppchat_uptime_seconds", "gauge", "Durée de fonctionnement.", int(time.Since(startedAt).Seconds()))
	metric("xmppchat_accounts", "gauge", "Comptes.", users)
	metric("xmppchat_accounts_disabled", "gauge", "Comptes suspendus.", disabled)
	metric("xmppchat_accounts_2fa", "gauge", "Comptes avec double authentification.", totp)
	metric("xmppchat_online_accounts", "gauge", "Comptes connectés.", online)
	metric("xmppchat_sessions", "gauge", "Connexions ouvertes, par type.", web, "kind", "web")
	metric("xmppchat_sessions", "gauge", "Connexions ouvertes, par type.", app, "kind", "app")
	metric("xmppchat_rooms", "gauge", "Salons, par type.", rooms, "kind", "all")
	metric("xmppchat_rooms", "gauge", "Salons, par type.", public, "kind", "public")
	metric("xmppchat_rooms", "gauge", "Salons, par type.", voice, "kind", "voice")
	metric("xmppchat_room_occupants", "gauge", "Personnes présentes dans les salons.", occupants)
	metric("xmppchat_calls", "gauge", "Salons vocaux en cours.", calls)
	metric("xmppchat_call_participants", "gauge", "Personnes dans un salon vocal.", inCalls)
	metric("xmppchat_archived_messages", "gauge", "Messages archivés.", archiveCountCache.user, "kind", "private")
	metric("xmppchat_archived_messages", "gauge", "Messages archivés.", archiveCountCache.room, "kind", "room")
	metric("xmppchat_upload_bytes", "gauge", "Espace occupé par les fichiers envoyés.", uploads)
	metric("xmppchat_open_reports", "gauge", "Signalements en attente.", openReports)
	metric("xmppchat_federation_connections", "gauge", "Connexions avec d'autres serveurs XMPP.", fed)
	totals.mu.Lock()
	keys := make([]string, 0, len(totals.m))
	for k := range totals.m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		metric("xmppchat_events_total", "counter", "Événements depuis le démarrage.", totals.m[k], "event", k)
	}
	totals.mu.Unlock()
	metric("xmppchat_memory_bytes", "gauge", "Mémoire utilisée (tas Go).", ms.Alloc)
	metric("xmppchat_memory_sys_bytes", "gauge", "Mémoire obtenue du système.", ms.Sys)
	metric("xmppchat_goroutines", "gauge", "Goroutines.", runtime.NumGoroutine())
	metric("xmppchat_gc_total", "counter", "Passages du ramasse-miettes.", ms.NumGC)
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.Write([]byte(b.String()))
}

// /status: is the server working (and its database reachable)?
func (srv *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	status, code := "ok", http.StatusOK
	if srv.store.sql != nil {
		if err := srv.store.sql.db.PingContext(r.Context()); err != nil {
			status, code = "base de données injoignable", http.StatusServiceUnavailable
		}
	}
	srv.mu.Lock()
	online := len(srv.sessions)
	srv.mu.Unlock()
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]any{"status": status, "version": appVersion, "uptime": int(time.Since(startedAt).Seconds()), "online": online})
}
