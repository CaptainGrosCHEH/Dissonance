// Automatic moderation of public rooms (Administration → Modération automatique):
//   - banned words (case and accents ignored, a few look-alike digits, * = any letters),
//   - at most N links / N mentions in a message,
//   - recent accounts cannot send links or files for their first N minutes,
//   - the same message repeated 3 times within a minute,
//   - anti-raid: an unusual burst of sign-ups closes them for 30 minutes (or by hand).
//
// Room moderators, owners and administrators are exempt, and so are server administrators and
// the moderation team (right "reports"). End-to-end encrypted messages cannot be read by the server,
// so only their repetition is checked. Every blocked message is written to the audit log.
package main

import (
	"crypto/sha256"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type automodRules struct {
	On          bool
	Words       []*regexp.Regexp
	Action      string // block, mute
	MuteMinutes int
	MaxLinks    int
	MaxMentions int
	NewMinutes  int
	Duplicates  bool
}

var foldMap = func() map[rune]string {
	m := map[rune]string{'œ': "oe", 'æ': "ae", 'ß': "ss", '0': "o", '1': "i", '3': "e", '4': "a", '5': "s", '7': "t", '@': "a", '$': "s", '€': "e"}
	for _, g := range []string{"aàáâãäåā", "cç", "eèéêëē", "iìíîïī", "nñ", "oòóôõöø", "uùúûüū", "yýÿ"} {
		r := []rune(g)
		for _, c := range r[1:] {
			m[c] = string(r[0])
		}
	}
	return m
}()

// foldForMod: lower case, no accents, look-alike digits as letters, anything else as a space.
func foldForMod(s string) string {
	var b strings.Builder
	for _, c := range strings.ToLower(s) {
		if f, ok := foldMap[c]; ok {
			b.WriteString(f)
		} else if c >= 'a' && c <= 'z' || c == '*' {
			b.WriteRune(c)
		} else {
			b.WriteByte(' ')
		}
	}
	return b.String()
}

// wordPattern: a banned word or expression ("con*", "gros mot") as a regexp on folded text.
func wordPattern(w string) *regexp.Regexp {
	f := strings.Join(strings.Fields(foldForMod(w)), " ")
	if strings.Trim(f, "* ") == "" {
		return nil
	}
	parts := strings.Split(f, "*")
	for i, p := range parts {
		parts[i] = strings.ReplaceAll(regexp.QuoteMeta(p), " ", " +")
	}
	re, err := regexp.Compile(`(^| )` + strings.Join(parts, `[a-z]*`) + `( |$)`)
	if err != nil {
		return nil
	}
	return re
}

var automodCache struct {
	sync.Mutex
	key   string
	words []*regexp.Regexp
}

func (srv *Server) automodRules() automodRules {
	r := automodRules{
		On: srv.setting("automod") == "1", Action: srv.setting("automod_action"),
		MuteMinutes: srv.intSetting("automod_mute_minutes", 10), MaxLinks: srv.intSetting("automod_max_links", 0),
		MaxMentions: srv.intSetting("automod_max_mentions", 0), NewMinutes: srv.intSetting("automod_new_minutes", 0),
		Duplicates: srv.setting("automod_duplicates") == "1",
	}
	if r.Action != "mute" {
		r.Action = "block"
	}
	key := srv.setting("automod_words")
	automodCache.Lock()
	if automodCache.key != key || automodCache.words == nil {
		automodCache.key, automodCache.words = key, []*regexp.Regexp{}
		for _, w := range srv.listSetting("automod_words") {
			if re := wordPattern(w); re != nil {
				automodCache.words = append(automodCache.words, re)
			}
		}
	}
	r.Words = automodCache.words
	automodCache.Unlock()
	return r
}

var (
	linkRe    = regexp.MustCompile(`(?i)\b(https?://|www\.)\S+`)
	mentionRe = regexp.MustCompile(`(^|\s)@[^\s@]+`)
)

// recent messages of each account (repetition check), in memory only
var automodRecent = struct {
	sync.Mutex
	m map[string][]recentMsg
}{m: map[string][]recentMsg{}}

type recentMsg struct {
	sum [32]byte
	at  time.Time
}

// automodCheck: "" when the message may go, otherwise the sentence shown to its author.
// Called with srv.mu held, for messages with a body sent to a room.
func (srv *Server) automodCheck(room *Room, o *Occupant, el *Elem) string {
	r := srv.automodRules()
	if l := localOf(o.Bare, srv.domain); !r.On || o.Role == "moderator" || (l != "" && (srv.isAdmin(l) || srv.can(l, "reports"))) {
		return ""
	}
	if a := room.aff(o.Bare); a == "owner" || a == "admin" {
		return ""
	}
	if el.Child("retract", nsRetract) != nil {
		return ""
	}
	encrypted := el.Child("encrypted", nsOMEMO) != nil || el.Child("encrypted", nsOMEMO2) != nil
	body := el.ChildText("body", nsClient)
	if r.Duplicates && el.Child("replace", nsCorrect) == nil && strings.TrimSpace(body) != "" {
		sum := sha256.Sum256([]byte(strings.Join(strings.Fields(strings.ToLower(body)), " ")))
		if encrypted {
			// each encrypted copy differs: compare the payload instead (same text sent again = new payload,
			// so this only catches clients that resend identical stanzas)
			sum = sha256.Sum256([]byte(el.Child("encrypted", "").String()))
		}
		now := time.Now()
		automodRecent.Lock()
		keep := automodRecent.m[o.Bare][:0]
		same := 0
		for _, m := range automodRecent.m[o.Bare] {
			if now.Sub(m.at) < time.Minute {
				keep = append(keep, m)
				if m.sum == sum {
					same++
				}
			}
		}
		if same < 2 {
			keep = append(keep, recentMsg{sum, now})
		}
		if len(keep) > 20 {
			keep = keep[len(keep)-20:]
		}
		automodRecent.m[o.Bare] = keep
		if len(automodRecent.m) > 10000 {
			automodRecent.m = map[string][]recentMsg{}
		}
		automodRecent.Unlock()
		if same >= 2 {
			return srv.automodHit(room, o, r, "message répété", "Message bloqué par la modération automatique : message répété.")
		}
	}
	if encrypted {
		return ""
	}
	if len(r.Words) > 0 {
		f := " " + strings.Join(strings.Fields(foldForMod(body)), " ") + " "
		for _, re := range r.Words {
			if re.MatchString(f) {
				return srv.automodHit(room, o, r, "mot interdit", "Message bloqué par la modération automatique : il contient un mot interdit.")
			}
		}
	}
	links := len(linkRe.FindAllString(body, -1))
	if r.MaxLinks > 0 && links > r.MaxLinks {
		return srv.automodHit(room, o, r, "trop de liens", "Message bloqué par la modération automatique : trop de liens.")
	}
	if r.MaxMentions > 0 && len(mentionRe.FindAllString(body, -1)) > r.MaxMentions {
		return srv.automodHit(room, o, r, "trop de mentions", "Message bloqué par la modération automatique : trop de mentions.")
	}
	if r.NewMinutes > 0 && (links > 0 || el.Child("x", "jabber:x:oob") != nil) {
		if u := srv.store.Users[localOf(o.Bare, srv.domain)]; u != nil && u.Security != nil && u.Security.Created != "" {
			if t, err := time.Parse(time.RFC3339, u.Security.Created); err == nil && time.Since(t) < time.Duration(r.NewMinutes)*time.Minute {
				return srv.automodHit(room, o, r, "compte récent", "Message bloqué par la modération automatique : les comptes récents ne peuvent pas encore envoyer de liens ni de fichiers.")
			}
		}
	}
	return ""
}

func localOf(bare, domain string) string {
	if l, d, ok := strings.Cut(bare, "@"); ok && d == domain {
		return l
	}
	return ""
}

func (srv *Server) automodHit(room *Room, o *Occupant, r automodRules, why, text string) string {
	what := "modération automatique : message de " + o.Bare + " bloqué dans " + room.Name + " (" + why + ")"
	if r.Action == "mute" && r.MuteMinutes > 0 {
		if room.Mutes == nil {
			room.Mutes = map[string]string{}
		}
		room.Mutes[o.Bare] = time.Now().Add(time.Duration(r.MuteMinutes) * time.Minute).UTC().Format(time.RFC3339)
		srv.refreshRoles(room)
		what += ", muet " + strconv.Itoa(r.MuteMinutes) + " min"
	}
	srv.countStat("automod")
	srv.audit("automod", what)
	return text
}

// --- anti-raid -------------------------------------------------------------------------------

var signupTimes struct {
	sync.Mutex
	list []time.Time
}

// lockdownUntil: sign-ups (except with an invitation) are suspended until then; zero = open.
func (srv *Server) lockdownUntil() time.Time {
	v := srv.setting("lockdown_until")
	if v == "forever" {
		return time.Now().Add(100 * 365 * 24 * time.Hour)
	}
	t, _ := time.Parse(time.RFC3339, v)
	if !t.IsZero() && time.Now().After(t) {
		return time.Time{}
	}
	return t
}

func (srv *Server) lockedDown() bool { return !srv.lockdownUntil().IsZero() }

// noteSignup: counts sign-ups; more than automod_raid within 10 minutes closes them for 30 minutes.
// Called with srv.mu held.
func (srv *Server) noteSignup() {
	limit := srv.intSetting("automod_raid", 0)
	now := time.Now()
	signupTimes.Lock()
	keep := signupTimes.list[:0]
	for _, t := range signupTimes.list {
		if now.Sub(t) < 10*time.Minute {
			keep = append(keep, t)
		}
	}
	signupTimes.list = append(keep, now)
	n := len(signupTimes.list)
	signupTimes.Unlock()
	if limit > 0 && n > limit && !srv.lockedDown() {
		srv.setSetting("lockdown_until", now.Add(30*time.Minute).UTC().Format(time.RFC3339))
		srv.audit("automod", "afflux d’inscriptions ("+strconv.Itoa(n)+" en 10 min) : inscriptions suspendues 30 min")
	}
}

// setLockdown: minutes > 0 for a while, < 0 until lifted by hand, 0 lifts it.
func (srv *Server) setLockdown(minutes int) {
	switch {
	case minutes == 0:
		srv.setSetting("lockdown_until", "")
	case minutes < 0:
		srv.setSetting("lockdown_until", "forever")
	default:
		srv.setSetting("lockdown_until", time.Now().Add(time.Duration(minutes)*time.Minute).UTC().Format(time.RFC3339))
	}
}
