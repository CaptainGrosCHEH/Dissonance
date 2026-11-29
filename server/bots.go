// Webhooks and bots.
//
// Incoming webhooks: a secret address per room (created by its owners and admins, or by the server
// administrators). Another program posts JSON to it ({"text": "…"} or {"content": "…"}, optional
// "username") and the text appears in the room as a message of the bot, marked
// <bot xmlns='urn:xmppchat:bot:0'/>. Formats of Slack and of the usual chat webhooks are accepted.
//
// Commands (bots): created by the server administrators. A message of a room starting with
// "/trigger" is sent (JSON, POST) to the address of the command, signed with HMAC-SHA256
// (header X-Dissonance-Signature: sha256=…, over "timestamp.body", timestamp in
// X-Dissonance-Timestamp); the answer ({"text": "…"} or plain text) is posted in the room.
// Encrypted messages cannot trigger a command (the server cannot read them).
package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const nsBot = "urn:xmppchat:bot:0"

type Bot struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"` // hook (incoming), command
	Name    string `json:"name"`
	Room    string `json:"room"` // room name (local part); commands: "" = every room
	Secret  string `json:"secret"`
	Trigger string `json:"trigger,omitempty"` // commands: "meteo" for /meteo
	URL     string `json:"url,omitempty"`     // commands: where the command is sent
	Desc    string `json:"desc,omitempty"`
	By      string `json:"by"`
	Created string `json:"created"`
	Uses    int    `json:"uses,omitempty"`
	Last    string `json:"last,omitempty"`
}

var triggerRe = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)

func (srv *Server) bots() []Bot {
	var list []Bot
	_ = json.Unmarshal([]byte(srv.setting("bots")), &list)
	return list
}

func (srv *Server) saveBots(list []Bot) {
	b, _ := json.Marshal(list)
	srv.setSetting("bots", string(b))
}

func (srv *Server) hookURL(b Bot) string { return srv.publicURL + "/hooks/" + b.ID + "/" + b.Secret }

// canManageHooks: owners and admins of the room, server administrators.
func (srv *Server) canManageHooks(user string, room *Room) bool {
	if l := localOf(user, srv.domain); l != "" && (srv.isAdmin(l) || srv.can(l, "rooms")) {
		return true
	}
	a := room.aff(user)
	return a == "owner" || a == "admin"
}

func botElem(b Bot, withSecret bool, srv *Server) *Elem {
	e := E("bot", nsBot, "id", b.ID, "kind", b.Kind, "name", b.Name, "room", b.Room, "by", b.By, "created", b.Created, "uses", strconv.Itoa(b.Uses))
	for k, v := range map[string]string{"trigger": b.Trigger, "url": b.URL, "description": b.Desc, "last": b.Last} {
		if v != "" {
			e.SetAttr(k, v)
		}
	}
	if withSecret {
		e.SetAttr("secret", b.Secret)
		if b.Kind == "hook" {
			e.SetAttr("hook-url", srv.hookURL(b))
		}
	}
	return e
}

// handleBotIQ: management over XMPP (srv.mu held).
func (srv *Server) handleBotIQ(s *Session, el *Elem, q *Elem) {
	user := s.bare()
	admin := srv.isAdmin(s.user)
	typ := el.Attr("type")
	res := iqResult(el, srv.domain)
	refuse := func(cond string) {
		s.SendElem(stanzaError(el, map[string]string{"forbidden": "auth", "item-not-found": "cancel"}[cond]+"", cond))
	}
	roomOf := func(v string) *Room { return srv.store.Rooms[strings.ToLower(ParseJID(v).Local)] }
	list := srv.bots()
	switch {
	case q.Name == "commands" && typ == "get":
		// the commands usable in a room (anyone: suggestions while typing "/")
		out := E("commands", nsBot)
		room := ParseJID(q.Attr("room")).Local
		for _, b := range list {
			if b.Kind == "command" && (b.Room == "" || b.Room == room) {
				out.Add(E("command", nsBot, "trigger", b.Trigger, "description", b.Desc, "name", b.Name))
			}
		}
		s.SendElem(res.Add(out))
	case q.Name == "list" && typ == "get":
		out := E("list", nsBot)
		if r := q.Attr("room"); r != "" {
			room := roomOf(r)
			if room == nil || !srv.canManageHooks(user, room) {
				refuse("forbidden")
				return
			}
			for _, b := range list {
				if b.Kind == "hook" && b.Room == room.Name {
					out.Add(botElem(b, true, srv))
				}
			}
		} else {
			if !admin {
				refuse("forbidden")
				return
			}
			for _, b := range list {
				out.Add(botElem(b, b.Kind == "hook", srv))
			}
		}
		s.SendElem(res.Add(out))
	case q.Name == "create" && typ == "set":
		name := trimLen(strings.TrimSpace(q.Attr("name")), 40)
		if name == "" {
			name = "Bot"
		}
		b := Bot{ID: strings.ToLower(randID()), Secret: randID() + randID() + randID(), Name: name, By: user, Created: time.Now().UTC().Format(time.RFC3339), Desc: trimLen(q.Attr("description"), 120)}
		switch q.Attr("kind") {
		case "hook":
			room := roomOf(q.Attr("room"))
			if room == nil || !srv.canManageHooks(user, room) {
				refuse("forbidden")
				return
			}
			b.Kind, b.Room = "hook", room.Name
		case "command":
			if !admin {
				refuse("forbidden")
				return
			}
			b.Kind, b.Trigger = "command", strings.ToLower(strings.TrimPrefix(strings.TrimSpace(q.Attr("trigger")), "/"))
			u, err := url.Parse(strings.TrimSpace(q.Attr("url")))
			if !triggerRe.MatchString(b.Trigger) || err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				s.SendElem(withErrorText(stanzaError(el, "modify", "bad-request"), "Commande : un mot (lettres, chiffres, - _) et une adresse http(s) sont nécessaires."))
				return
			}
			b.URL = u.String()
			if r := q.Attr("room"); r != "" {
				room := roomOf(r)
				if room == nil {
					refuse("item-not-found")
					return
				}
				b.Room = room.Name
			}
			for _, o := range list {
				if o.Kind == "command" && o.Trigger == b.Trigger && (o.Room == "" || b.Room == "" || o.Room == b.Room) {
					s.SendElem(withErrorText(stanzaError(el, "cancel", "conflict"), "Cette commande existe déjà."))
					return
				}
			}
		default:
			s.SendElem(stanzaError(el, "modify", "bad-request"))
			return
		}
		if len(list) >= 500 {
			s.SendElem(stanzaError(el, "wait", "resource-constraint"))
			return
		}
		srv.saveBots(append(list, b))
		srv.audit(user, b.Kind+" « "+b.Name+" » créé"+map[bool]string{true: " (salon " + b.Room + ")", false: ""}[b.Room != ""])
		s.SendElem(res.Add(botElem(b, true, srv)))
	case q.Name == "delete" && typ == "set":
		for i, b := range list {
			if b.ID != q.Attr("id") {
				continue
			}
			room := srv.store.Rooms[b.Room]
			if !(admin || (b.Kind == "hook" && room != nil && srv.canManageHooks(user, room))) {
				refuse("forbidden")
				return
			}
			srv.saveBots(append(list[:i:i], list[i+1:]...))
			srv.audit(user, b.Kind+" « "+b.Name+" » supprimé")
			s.SendElem(res)
			return
		}
		refuse("item-not-found")
	default:
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
	}
}

// botNick: the name a bot speaks under (never the nick of someone present).
func botNick(room *Room, name string) string {
	n := strings.TrimSpace(name)
	if n == "" || utf8.RuneCountInString(n) > 40 || strings.ContainsAny(n, "/@<>\n") {
		n = "Bot"
	}
	if room.occupants[n] != nil {
		n += " [bot]"
	}
	return n
}

// postAsBot puts a bot message in a room (srv.mu held).
func (srv *Server) postAsBot(room *Room, b Bot, nick, text string) {
	text = strings.TrimSpace(text)
	if text == "" {
		return
	}
	if utf8.RuneCountInString(text) > 4000 {
		text = string([]rune(text)[:4000]) + "…"
	}
	msg := E("message", nsClient, "type", "groupchat", "id", randID()).Add(
		E("body", nsClient).T(text), E("bot", nsBot, "id", b.ID, "name", b.Name))
	srv.roomBroadcastAs(room, msg, nil, botNick(room, firstNonEmpty(nick, b.Name)))
	srv.countStat("messages")
}

// handleHookHTTP: POST /hooks/<id>/<secret>
func (srv *Server) handleHookHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, "POST attendu", http.StatusMethodNotAllowed)
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/hooks/"), "/")
	if len(parts) != 2 {
		http.NotFound(w, r)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err != nil {
		http.Error(w, "lecture impossible", http.StatusBadRequest)
		return
	}
	var in struct {
		Text     string `json:"text"`
		Content  string `json:"content"`
		Username string `json:"username"`
	}
	ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	switch ct {
	case "application/x-www-form-urlencoded":
		v, _ := url.ParseQuery(string(body))
		if p := v.Get("payload"); p != "" { // Slack's form encoding
			_ = json.Unmarshal([]byte(p), &in)
		} else {
			in.Text, in.Username = v.Get("text"), v.Get("username")
		}
	case "text/plain":
		in.Text = string(body)
	default:
		if err := json.Unmarshal(body, &in); err != nil {
			http.Error(w, "JSON invalide", http.StatusBadRequest)
			return
		}
	}
	text := firstNonEmpty(in.Text, in.Content)
	srv.mu.Lock()
	defer srv.mu.Unlock()
	list := srv.bots()
	for i, b := range list {
		if b.Kind != "hook" || b.ID != parts[0] {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(b.Secret), []byte(parts[1])) != 1 {
			break
		}
		room := srv.store.Rooms[b.Room]
		if room == nil {
			http.Error(w, "salon supprimé", http.StatusGone)
			return
		}
		if strings.TrimSpace(text) == "" {
			http.Error(w, "texte vide", http.StatusBadRequest)
			return
		}
		if !srv.limits.allow("hook:"+b.ID, 30, time.Minute) {
			w.Header().Set("Retry-After", "60")
			http.Error(w, "trop de messages : réessayez dans une minute", http.StatusTooManyRequests)
			return
		}
		srv.postAsBot(room, b, in.Username, text)
		list[i].Uses++
		list[i].Last = time.Now().UTC().Format(time.RFC3339)
		srv.saveBots(list)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	http.Error(w, "webhook inconnu", http.StatusNotFound)
}

// botCommandClient: commands are created by administrators, who may point them at this machine.
var botCommandClient = &http.Client{Timeout: 6 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// roomCommand: a message "/trigger args" of a room (srv.mu held). Runs the command in a goroutine.
func (srv *Server) roomCommand(room *Room, o *Occupant, el *Elem) {
	body := strings.TrimSpace(el.ChildText("body", nsClient))
	if !strings.HasPrefix(body, "/") || el.Child("replace", nsCorrect) != nil {
		return
	}
	word, args, _ := strings.Cut(body[1:], " ")
	word = strings.ToLower(word)
	if !triggerRe.MatchString(word) {
		return
	}
	var cmd *Bot
	for _, b := range srv.bots() {
		if b.Kind == "command" && b.Trigger == word && (b.Room == "" || b.Room == room.Name) {
			b := b
			cmd = &b
			break
		}
	}
	if cmd == nil || !srv.limits.allow("cmd:"+o.Bare, 10, time.Minute) {
		return
	}
	payload, _ := json.Marshal(map[string]any{
		"command": word, "args": strings.TrimSpace(args), "text": body,
		"room": srv.roomJID(room), "roomName": room.Config.Name, "user": o.Bare, "nick": o.Nick,
		"messageId": el.Attr("id"), "timestamp": time.Now().UTC().Format(time.RFC3339),
	})
	go func(b Bot) {
		ts := strconv.FormatInt(time.Now().Unix(), 10)
		m := hmac.New(sha256.New, []byte(b.Secret))
		m.Write([]byte(ts + "."))
		m.Write(payload)
		req, _ := http.NewRequest("POST", b.URL, bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "Dissonance/"+appVersion)
		req.Header.Set("X-Dissonance-Timestamp", ts)
		req.Header.Set("X-Dissonance-Signature", "sha256="+hex.EncodeToString(m.Sum(nil)))
		reply, nick := "", ""
		res, err := botCommandClient.Do(req)
		if err != nil {
			log.Printf("commande /%s : %v", b.Trigger, err)
			reply = "⚠️ La commande /" + b.Trigger + " ne répond pas."
		} else {
			data, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
			res.Body.Close()
			ct, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
			switch {
			case res.StatusCode == http.StatusNoContent:
			case res.StatusCode >= 300:
				reply = "⚠️ La commande /" + b.Trigger + " a échoué (" + strconv.Itoa(res.StatusCode) + ")."
			case ct == "application/json":
				var out struct {
					Text, Content, Username string
				}
				_ = json.Unmarshal(data, &out)
				reply, nick = firstNonEmpty(out.Text, out.Content), out.Username
			default:
				reply = string(data)
			}
		}
		srv.mu.Lock()
		defer srv.mu.Unlock()
		if room := srv.store.Rooms[room.Name]; room != nil {
			srv.postAsBot(room, b, nick, reply)
		}
		list := srv.bots()
		for i := range list {
			if list[i].ID == b.ID {
				list[i].Uses++
				list[i].Last = time.Now().UTC().Format(time.RFC3339)
				srv.saveBots(list)
				break
			}
		}
	}(*cmd)
}
