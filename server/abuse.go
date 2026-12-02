package main

// Protection against abuse:
//   - reports of messages by users (urn:xmppchat:report:0), reviewed in the administration,
//   - rate limits per IP address (account creations, failed logins) and per session (messages),
//   - IP bans, blocked federated domains,
//   - an audit log of administration actions.

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"
)

const nsReport = "urn:xmppchat:report:0"

type Report struct {
	ID       string `json:"id"`
	Stamp    string `json:"stamp"`
	Reporter string `json:"reporter"`
	Reason   string `json:"reason"`
	Text     string `json:"text,omitempty"`
	Room     string `json:"room,omitempty"`
	Nick     string `json:"nick,omitempty"`
	JID      string `json:"jid,omitempty"`
	StanzaID string `json:"stanzaId,omitempty"`
	MsgID    string `json:"msgId,omitempty"`
	Body     string `json:"body,omitempty"`
	Status   string `json:"status"` // open, closed
	Handled  string `json:"handled,omitempty"`
}

const maxReports = 500

func (srv *Server) reports() []Report {
	var out []Report
	_ = json.Unmarshal([]byte(srv.setting("reports")), &out)
	return out
}

func (srv *Server) saveReports(list []Report) {
	if len(list) > maxReports {
		list = list[len(list)-maxReports:]
	}
	if len(list) == 0 {
		srv.setSetting("reports", "")
		return
	}
	b, _ := json.Marshal(list)
	srv.setSetting("reports", string(b))
}

func trimLen(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > n {
		r = r[:n]
	}
	return string(r)
}

func (srv *Server) handleReport(s *Session, el *Elem, q *Elem) {
	if el.Attr("type") != "set" {
		s.SendElem(stanzaError(el, "cancel", "bad-request"))
		return
	}
	if !srv.limits.allow("report:"+s.user, 10, time.Hour) {
		s.SendElem(stanzaError(el, "wait", "resource-constraint"))
		return
	}
	reason := q.Attr("reason")
	switch reason {
	case "spam", "abuse", "illegal", "other":
	default:
		reason = "other"
	}
	r := Report{
		ID: randID(), Stamp: time.Now().UTC().Format(time.RFC3339), Reporter: s.bare(), Reason: reason,
		Text: trimLen(q.ChildText("text", ""), 1000), Room: ParseJID(q.Attr("room")).Bare(), Nick: trimLen(q.Attr("nick"), 100),
		JID: ParseJID(q.Attr("jid")).Bare(), StanzaID: trimLen(q.Attr("stanza-id"), 64), MsgID: trimLen(q.Attr("id"), 128),
		Body: trimLen(q.ChildText("body", ""), 2000), Status: "open",
	}
	// in our rooms, take the message from the archive rather than trusting the reporter
	if rm := srv.roomByJID(r.Room); rm != nil && r.StanzaID != "" {
		for i := len(rm.History) - 1; i >= 0; i-- {
			if m := rm.History[i]; m.ID == r.StanzaID {
				r.Nick, r.JID = m.Nick, m.From
				if el, err := ParseElem([]byte(m.XML)); err == nil {
					r.Body = trimLen(el.ChildText("body", nsClient), 2000)
				}
				break
			}
		}
	}
	srv.saveReports(append(srv.reports(), r))
	s.SendElem(iqResult(el, srv.domain))
	log.Printf("signalement de %s (%s) : %s %s", s.bare(), reason, r.Room, r.JID)
	// online administrators are told at once
	for user := range srv.sessions {
		name := ParseJID(user).Local
		if !srv.can(name, "reports") {
			continue
		}
		for _, sess := range srv.sessions[user] {
			sess.SendElem(E("message", nsClient, "type", "headline", "from", srv.domain, "to", sess.full(), "id", randID()).Add(
				E("subject", nsClient).T("Nouveau signalement"),
				E("body", nsClient).T(fmt.Sprintf("%s a signalé un message de %s : %s", s.bare(), firstNonEmpty(r.Nick, r.JID), reasonLabel(reason))),
				E("report", nsReport, "id", r.ID)))
		}
	}
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}

func reasonLabel(r string) string {
	return map[string]string{"spam": "spam", "abuse": "harcèlement ou insultes", "illegal": "contenu illégal"}[r] + map[bool]string{true: "autre motif"}[r == "other"]
}

func (srv *Server) roomByJID(jid string) *Room {
	j := ParseJID(jid)
	if j.Domain != srv.mucDomain {
		return nil
	}
	return srv.store.Rooms[j.Local]
}

// ---------- rate limits ----------

// limiter counts events per key over a sliding window (in memory).
type limiter struct {
	mu sync.Mutex
	m  map[string][]time.Time
}

func newLimiter() *limiter { return &limiter{m: map[string][]time.Time{}} }

// allow records an event for key and reports whether at most max happened within window.
func (l *limiter) allow(key string, max int, window time.Duration) bool {
	if max <= 0 {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	ev := l.m[key]
	i := 0
	for i < len(ev) && now.Sub(ev[i]) > window {
		i++
	}
	ev = ev[i:]
	if len(ev) >= max {
		l.m[key] = ev
		return false
	}
	l.m[key] = append(ev, now)
	return true
}

// count returns the events of key within window, without recording one.
func (l *limiter) count(key string, window time.Duration) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	now := time.Now()
	for _, t := range l.m[key] {
		if now.Sub(t) <= window {
			n++
		}
	}
	return n
}

// record adds an event without checking.
func (l *limiter) record(key string) {
	l.mu.Lock()
	l.m[key] = append(l.m[key], time.Now())
	l.mu.Unlock()
}

func (l *limiter) reset(key string) {
	l.mu.Lock()
	delete(l.m, key)
	l.mu.Unlock()
}

// cleanup forgets old keys (called periodically).
func (l *limiter) cleanup(older time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	for k, ev := range l.m {
		if len(ev) == 0 || now.Sub(ev[len(ev)-1]) > older {
			delete(l.m, k)
		}
	}
}

// ---------- IP addresses ----------

// clientIP: the address of the client (X-Forwarded-For is trusted only from a proxy on this machine or -trust-proxy).
func ipOf(remote string) string {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		return remote
	}
	return host
}

// ipBanned: banned addresses and networks (administration: ip_bans, one address or CIDR per entry).
func (srv *Server) ipBanned(ip string) bool {
	addr := net.ParseIP(ip)
	if addr == nil {
		return false
	}
	for _, b := range srv.listSetting("ip_bans") {
		if strings.Contains(b, "/") {
			if _, n, err := net.ParseCIDR(b); err == nil && n.Contains(addr) {
				return true
			}
		} else if ip2 := net.ParseIP(b); ip2 != nil && ip2.Equal(addr) {
			return true
		}
	}
	return false
}

// domainBlocked: federation refused with these domains (and their subdomains).
func (srv *Server) domainBlocked(domain string) bool {
	domain = strings.ToLower(domain)
	for _, d := range srv.listSetting("blocked_domains") {
		if domain == d || strings.HasSuffix(domain, "."+d) {
			return true
		}
	}
	return false
}

// limits set from the administration (0 = no limit)
func (srv *Server) limitRegisterPerHour() int { return srv.intSetting("register_per_hour", 5) }
func (srv *Server) limitLoginFailures() int   { return srv.intSetting("login_failures", 10) }
func (srv *Server) limitMessagesPerMin() int  { return srv.intSetting("messages_per_minute", 60) }

// ---------- audit log ----------

type AuditEntry struct {
	Stamp string `json:"stamp"`
	Admin string `json:"admin"`
	What  string `json:"what"`
}

func (srv *Server) audit(admin, what string) {
	log.Printf("admin %s : %s", admin, what)
	var list []AuditEntry
	_ = json.Unmarshal([]byte(srv.setting("audit")), &list)
	list = append(list, AuditEntry{Stamp: time.Now().UTC().Format(time.RFC3339), Admin: admin, What: what})
	if len(list) > 1000 {
		list = list[len(list)-1000:]
	}
	b, _ := json.Marshal(list)
	srv.setSetting("audit", string(b))
}

func (srv *Server) auditLog() []AuditEntry {
	var list []AuditEntry
	_ = json.Unmarshal([]byte(srv.setting("audit")), &list)
	return list
}

// ---------- daily statistics ----------

// statsDay: counters of today (messages, logins, registrations), kept 60 days.
func (srv *Server) countStat(name string) {
	countTotal(name)
	day := time.Now().UTC().Format("2006-01-02")
	if srv.daily == nil {
		_ = json.Unmarshal([]byte(srv.setting("stats_daily")), &srv.daily)
		if srv.daily == nil {
			srv.daily = map[string]map[string]int{}
		}
	}
	d := srv.daily[day]
	if d == nil {
		d = map[string]int{}
		srv.daily[day] = d
		cut := time.Now().UTC().AddDate(0, 0, -60).Format("2006-01-02")
		for k := range srv.daily {
			if k < cut {
				delete(srv.daily, k)
			}
		}
	}
	d[name]++
	srv.dailyDirty = true
}

// flushStats writes the counters (at most once a minute, from maintenance).
func (srv *Server) flushStats() {
	if !srv.dailyDirty {
		return
	}
	srv.dailyDirty = false
	b, _ := json.Marshal(srv.daily)
	srv.setSetting("stats_daily", string(b))
}

func (srv *Server) dailyStats(days int) []*Elem {
	if srv.daily == nil {
		_ = json.Unmarshal([]byte(srv.setting("stats_daily")), &srv.daily)
	}
	var out []*Elem
	for i := days - 1; i >= 0; i-- {
		day := time.Now().UTC().AddDate(0, 0, -i).Format("2006-01-02")
		d := srv.daily[day]
		out = append(out, E("day", nsAdmin, "date", day, "messages", strconv.Itoa(d["messages"]), "logins", strconv.Itoa(d["logins"]),
			"registrations", strconv.Itoa(d["registrations"]), "rooms", strconv.Itoa(d["rooms"])))
	}
	return out
}

// ---------- question against robots (registration) ----------

var numberWords = []string{"zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze"}

var captchas = struct {
	sync.Mutex
	m map[string]captcha
}{m: map[string]captcha{}}

type captcha struct {
	answer string
	exp    time.Time
}

func (srv *Server) newCaptcha() (id, question string) {
	b := make([]byte, 3)
	rand.Read(b)
	a, c := int(b[0])%10+2, int(b[1])%10+1
	op := int(b[2]) % 3
	var q string
	var ans int
	switch op {
	case 0:
		q, ans = fmt.Sprintf("Combien font %s plus %s ? (en chiffres)", numberWords[a], numberWords[c]), a+c
	case 1:
		if c > a {
			a, c = c, a
		}
		q, ans = fmt.Sprintf("Combien font %s moins %s ? (en chiffres)", numberWords[a], numberWords[c]), a-c
	default:
		a, c = a%6+1, c%5+2
		q, ans = fmt.Sprintf("Combien font %s fois %s ? (en chiffres)", numberWords[a], numberWords[c]), a*c
	}
	id = randID()
	captchas.Lock()
	now := time.Now()
	for k, v := range captchas.m {
		if now.After(v.exp) {
			delete(captchas.m, k)
		}
	}
	captchas.m[id] = captcha{answer: strconv.Itoa(ans), exp: now.Add(15 * time.Minute)}
	captchas.Unlock()
	return id, q
}

func (srv *Server) checkCaptcha(id, answer string) bool {
	captchas.Lock()
	defer captchas.Unlock()
	c, ok := captchas.m[id]
	delete(captchas.m, id) // one attempt per question
	return ok && time.Now().Before(c.exp) && strings.TrimSpace(answer) == c.answer
}

// ---------- invitations ----------

type Invite struct {
	Token   string   `json:"token"`
	Created string   `json:"created"`
	By      string   `json:"by"`
	Note    string   `json:"note,omitempty"`
	Uses    int      `json:"uses"`    // remaining (0 = used up)
	Expires string   `json:"expires"` // RFC 3339, "" = never
	Used    []string `json:"used,omitempty"`
	// links made by members (invitelinks.go): the room to open, no limit of uses
	Room      string `json:"room,omitempty"`
	Unlimited bool   `json:"unlimited,omitempty"`
}

func (srv *Server) invites() []Invite {
	var out []Invite
	_ = json.Unmarshal([]byte(srv.setting("invites")), &out)
	return out
}

func (srv *Server) saveInvites(list []Invite) {
	if len(list) == 0 {
		srv.setSetting("invites", "")
		return
	}
	b, _ := json.Marshal(list)
	srv.setSetting("invites", string(b))
}

func (srv *Server) useInvite(token, user string) bool {
	if token == "" {
		return false
	}
	list := srv.invites()
	for i := range list {
		inv := &list[i]
		if inv.Token != token {
			continue
		}
		if !inv.valid() {
			return false
		}
		if !inv.Unlimited {
			inv.Uses--
		}
		inv.Used = append(inv.Used, user)
		srv.saveInvites(list)
		return true
	}
	return false
}
