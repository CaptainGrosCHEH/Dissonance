package main

// Multi-User Chat (XEP-0045) service with message archive (XEP-0313) and stanza IDs (XEP-0359).
// Public rooms ("salons") and private invite-only groups are the same thing with different config.

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"log"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	nsMUC      = "http://jabber.org/protocol/muc"
	nsMUCUser  = "http://jabber.org/protocol/muc#user"
	nsMUCAdmin = "http://jabber.org/protocol/muc#admin"
	nsMUCOwner = "http://jabber.org/protocol/muc#owner"
	nsData     = "jabber:x:data"
	nsMAM      = "urn:xmpp:mam:2"
	nsRSM      = "http://jabber.org/protocol/rsm"
	nsSID      = "urn:xmpp:sid:0"
	nsPrivate  = "jabber:iq:private"
	nsOccID    = "urn:xmpp:occupant-id:0"

	maxRoomHistory = 5000
)

type RoomConfig struct {
	Name          string `json:"name"`
	Desc          string `json:"desc,omitempty"`
	Persistent    bool   `json:"persistent"`
	MembersOnly   bool   `json:"membersOnly"`
	Public        bool   `json:"public"`
	AllowInvites  bool   `json:"allowInvites"`
	ChangeSubject bool   `json:"changeSubject"`
	Voice         bool   `json:"voice,omitempty"`      // voice channel (shown and joined)
	Moderated     bool   `json:"moderated,omitempty"`  // only members (and more) write; others are visitors
	VoiceSpeak    string `json:"voiceSpeak,omitempty"` // voice channels: "" everybody talks, "members", "stage" (moderators give the floor)
	Category      string `json:"category,omitempty"`   // group of channels in the list
	SlowMode      int    `json:"slowMode,omitempty"`   // seconds between two messages of a participant
}

// Voice channels: a room flag of this server, ignored by other clients (they see a normal room).
const (
	featVoiceChannel = "urn:xmppchat:voice-channel"
	fieldVoice       = "x-xmppchat#roomconfig_voice"
	fieldVoiceSpeak  = "x-xmppchat#roomconfig_voicespeak"
	fieldCategory    = "x-xmppchat#roomconfig_category"
	fieldSlowMode    = "x-xmppchat#roomconfig_slowmode"
	nsMute           = "urn:xmppchat:mute:0"
	nsMarkers        = "urn:xmpp:chat-markers:0"
	nsReads          = "urn:xmppchat:reads:0"
)

type ArchivedMsg struct {
	ID    string `json:"id"`
	Stamp string `json:"stamp"`
	Nick  string `json:"nick"`
	From  string `json:"from,omitempty"` // real bare JID of the author (rooms)
	With  string `json:"with,omitempty"` // conversation partner (user archive)
	XML   string `json:"xml"`
	Text  string `json:"text,omitempty"` // searchable text (folded), see archiveText
	MsgID string `json:"mid,omitempty"`  // id of the original stanza (corrections, 1:1 retractions)
}

type Room struct {
	Name         string            `json:"name"`
	Config       RoomConfig        `json:"config"`
	Affiliations map[string]string `json:"affiliations"`
	Subject      string            `json:"subject,omitempty"`
	SubjectNick  string            `json:"subjectNick,omitempty"`
	// people without voice (muted by a moderator): bare JID -> end (RFC 3339, "" = until lifted)
	Mutes map[string]string `json:"mutes,omitempty"`
	// pinned messages (stanza-ids, newest first) and polls (by stanza-id of their message)
	Pins    []string         `json:"pins,omitempty"`
	Polls   map[string]*Poll `json:"polls,omitempty"`
	History []ArchivedMsg    `json:"history,omitempty"`
	// public rooms: people who took part, also when they are not connected (participants.go)
	Seen map[string]*SeenEntry `json:"seen,omitempty"`
	// permissions of the room, group by group (acl.go)
	ACL ACL `json:"acl,omitempty"`

	occupants map[string]*Occupant
	reads     map[string]string // last message seen (stanza-id) by bare JID; in memory only
}

type Occupant struct {
	Nick     string
	Bare     string
	Role     string
	Sessions map[string]*Session // full JID -> session
	Pres     *Elem
	// presence as seen by the others, serialized once (big rooms: sent to every newcomer)
	cache struct {
		pres            *Elem
		role, aff, full string
		raw             string
	}
}

// presenceRaw: the occupant's current presence for other occupants, with toMarker as recipient.
func (srv *Server) presenceRaw(room *Room, o *Occupant) string {
	aff, full := room.aff(o.Bare), o.anyFull()
	c := &o.cache
	if c.raw == "" || c.pres != o.Pres || c.role != o.Role || c.aff != aff || c.full != full {
		c.raw = srv.occupantPresenceTo(room, o, toMarker, false, nil, "").String()
		c.pres, c.role, c.aff, c.full = o.Pres, o.Role, aff, full
	}
	return c.raw
}

func (r *Room) init() {
	if r.Affiliations == nil {
		r.Affiliations = map[string]string{}
	}
	r.occupants = map[string]*Occupant{}
}

var validRoomName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,99}$`)

func (srv *Server) roomJID(r *Room) string { return r.Name + "@" + srv.mucDomain }

func (r *Room) aff(bare string) string {
	a, ok := r.Affiliations[bare]
	if !ok {
		a = "none"
	}
	// accounts with the "rooms" right of the server moderate every room (not the private groups)
	if (a == "none" || a == "member") && !r.Config.MembersOnly && globalRoomModerator(bare) {
		return "admin"
	}
	return a
}

// roleOf: the role of someone in the room, from the affiliation, the moderation of the room
// and the mutes.
func (r *Room) roleOf(bare string) string {
	a := r.aff(bare)
	switch a {
	case "owner", "admin":
		return "moderator"
	case "outcast":
		return "none"
	}
	if r.muted(bare) {
		return "visitor"
	}
	if r.Config.Moderated && a == "none" {
		return "visitor"
	}
	return "participant"
}

func (r *Room) muted(bare string) bool {
	end, ok := r.Mutes[bare]
	if !ok {
		return false
	}
	if end == "" {
		return true
	}
	t, err := time.Parse(time.RFC3339, end)
	return err == nil && time.Now().Before(t)
}

// canSpeak: may talk in the voice channel (stage rooms: see Server.canSpeakIn).
func (r *Room) canSpeak(bare string) bool {
	role := r.roleOf(bare)
	if role == "visitor" || role == "none" {
		return false
	}
	switch r.Config.VoiceSpeak {
	case "members":
		return affRank[r.aff(bare)] >= affRank["member"]
	case "stage":
		return role == "moderator" || affRank[r.aff(bare)] >= affRank["admin"]
	}
	return true
}

// canSpeakIn: canSpeak, plus the people given the floor in a stage room. Called with srv.mu held.
func (srv *Server) canSpeakIn(r *Room, bare string) bool {
	if r.canSpeak(bare) {
		return srv.roomCan(r, bare, "speak")
	}
	role := r.roleOf(bare)
	return r.Config.VoiceSpeak == "stage" && role != "visitor" && role != "none" && srv.relay != nil && srv.relay.isSpeaker(srv.roomJID(r), bare) && srv.roomCan(r, bare, "speak")
}

func voiceSpeakValue(v string) string {
	if v == "" {
		return "all"
	}
	return v
}

func roleForAff(a string) string {
	switch a {
	case "owner", "admin":
		return "moderator"
	case "outcast":
		return "none"
	}
	return "participant"
}

func (r *Room) occupantOf(full string) *Occupant {
	for _, o := range r.occupants {
		if _, ok := o.Sessions[full]; ok {
			return o
		}
	}
	return nil
}

func (r *Room) occupantsOfBare(bare string) []*Occupant {
	var out []*Occupant
	for _, o := range r.occupants {
		if o.Bare == bare {
			out = append(out, o)
		}
	}
	return out
}

func (r *Room) sortedOccupants() []*Occupant {
	out := make([]*Occupant, 0, len(r.occupants))
	for _, o := range r.occupants {
		out = append(out, o)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Nick < out[j].Nick })
	return out
}

func (o *Occupant) anyFull() string {
	keys := make([]string, 0, len(o.Sessions))
	for k := range o.Sessions {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	if len(keys) == 0 {
		return o.Bare
	}
	return keys[0]
}

func mucErr(room string, orig *Elem, errType, cond string) *Elem {
	e := stanzaError(orig, errType, cond)
	if room != "" && orig.Attr("to") == "" {
		e.SetAttr("from", room)
	}
	return e
}

// ---------- dispatch ----------

func (srv *Server) handleMUC(s *Session, el *Elem) {
	to := ParseJID(el.Attr("to"))
	if to.Local == "" {
		if el.Name == "iq" {
			srv.mucServiceIQ(s, el)
		}
		return
	}
	room := srv.store.Rooms[to.Local]
	switch el.Name {
	case "presence":
		srv.mucPresence(s, el, to, room)
	case "message":
		srv.mucMessage(s, el, to, room)
	case "iq":
		srv.mucIQ(s, el, to, room)
	}
}

func (srv *Server) mucServiceIQ(s *Session, el *Elem) {
	if len(el.Children) > 0 && el.Children[0].NS == nsACL && (el.Attr("type") == "get" || el.Attr("type") == "set") {
		srv.categoryACLIQ(s, el, el.Children[0])
		return
	}
	if len(el.Children) > 0 && el.Children[0].NS == nsRoomsChanged && (el.Attr("type") == "get" || el.Attr("type") == "set") {
		srv.categoriesIQ(s, el, el.Children[0])
		return
	}
	if el.Attr("type") != "get" || len(el.Children) == 0 {
		if t := el.Attr("type"); t == "get" || t == "set" {
			s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
		}
		return
	}
	q := el.Children[0]
	res := iqResult(el, srv.mucDomain)
	switch q.NS {
	case nsDiscoI:
		s.SendElem(res.Add(E("query", nsDiscoI).Add(
			E("identity", nsDiscoI, "category", "conference", "type", "text", "name", "Salons et groupes"),
			E("feature", nsDiscoI, "var", nsMUC), E("feature", nsDiscoI, "var", nsDiscoI),
			E("feature", nsDiscoI, "var", nsDiscoT), E("feature", nsDiscoI, "var", nsMAM), srv.serverInfoForm())))
	case nsDiscoT:
		items := E("query", nsDiscoT)
		names := make([]string, 0)
		for n, r := range srv.store.Rooms {
			if r.Config.Public && !r.Config.MembersOnly && srv.roomCan(r, s.bare(), "view") {
				names = append(names, n)
			}
		}
		sort.Strings(names)
		for _, n := range names {
			r := srv.store.Rooms[n]
			items.Add(E("item", nsDiscoT, "jid", srv.roomJID(r), "name", r.Config.Name))
		}
		s.SendElem(res.Add(items))
	default:
		s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
	}
}

// ---------- presence: join / leave / nick change ----------

func (srv *Server) occupantPresence(room *Room, o *Occupant, to *Session, unavailable bool, codes []string, newNick string) *Elem {
	return srv.occupantPresenceTo(room, o, to.full(), unavailable, codes, newNick)
}

func (srv *Server) occupantPresenceTo(room *Room, o *Occupant, to string, unavailable bool, codes []string, newNick string) *Elem {
	var p *Elem
	if o.Pres != nil && !unavailable {
		p = o.Pres.Copy()
		p.Attrs = nil
		p.RemoveChildren("x", nsMUC)
		p.RemoveChildren("x", nsMUCUser)
	} else {
		p = E("presence", nsClient)
	}
	p.SetAttr("from", srv.roomJID(room)+"/"+o.Nick).SetAttr("to", to)
	if unavailable {
		p.SetAttr("type", "unavailable")
	}
	role := o.Role
	if unavailable && newNick == "" {
		role = "none"
	}
	item := E("item", nsMUCUser, "affiliation", room.aff(o.Bare), "role", role, "jid", o.anyFull(), "nick", newNick)
	x := E("x", nsMUCUser).Add(item)
	for _, c := range codes {
		x.Add(E("status", nsMUCUser, "code", c))
	}
	return p.Add(x)
}

// broadcastOccupant sends an occupant's presence to every occupant session.
func (srv *Server) broadcastOccupant(room *Room, o *Occupant, unavailable bool, codes []string, newNick string) {
	// the same stanza for everybody but the occupant itself: serialized once
	var raw string
	if !unavailable && len(codes) == 0 && newNick == "" {
		raw = srv.presenceRaw(room, o)
	} else {
		raw = srv.occupantPresenceTo(room, o, toMarker, unavailable, codes, newNick).String()
	}
	for _, other := range room.sortedOccupants() {
		for _, sess := range other.Sessions {
			if other == o {
				sess.SendElem(srv.occupantPresence(room, o, sess, unavailable, append([]string{"110"}, codes...), newNick))
				continue
			}
			sess.Send(strings.Replace(raw, toMarker, attrEscape(sess.full()), 1))
		}
	}
}

// voiceAllowed: voice rooms and private groups have voice; public text rooms only text.
func (r *Room) voiceAllowed() bool { return r.Config.Voice || r.Config.MembersOnly }

const nsMesh = "urn:xmppchat:mesh:0"

func (srv *Server) mucPresence(s *Session, el *Elem, to JID, room *Room) {
	typ := el.Attr("type")
	roomJ := to.Bare()
	if room != nil && !room.voiceAllowed() {
		// no peer-to-peer voice in a text room: the "in the call" marker is not relayed
		var kept []*Elem
		for _, c := range el.Children {
			if c.NS != nsMesh {
				kept = append(kept, c)
			}
		}
		el.Children = kept
	}
	if typ == "unavailable" {
		if room != nil {
			if o := room.occupantOf(s.full()); o != nil {
				srv.leaveRoom(room, o, s, nil)
			}
		}
		return
	}
	if typ != "" {
		return
	}
	nick := strings.TrimSpace(to.Resource)
	if nick == "" || len(nick) > 64 {
		s.SendElem(mucErr(roomJ, el, "modify", "jid-malformed"))
		return
	}
	created := false
	if room == nil {
		if !validRoomName.MatchString(to.Local) {
			s.SendElem(mucErr(roomJ, el, "modify", "jid-malformed"))
			return
		}
		if !srv.mayCreateChannel(s.bare()) && !srv.mayCreateGroup(s.bare()) {
			s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Vous n’avez pas la permission de créer des salons ni des groupes."))
			return
		}
		room = &Room{Name: to.Local, Config: RoomConfig{Name: to.Local, Public: true, AllowInvites: true, ChangeSubject: true},
			Affiliations: map[string]string{s.bare(): "owner"}}
		if !srv.mayCreateChannel(s.bare()) { // no right to create public rooms: this one starts as a private group
			room.Config.Public, room.Config.MembersOnly = false, true
		}
		room.init()
		srv.store.Rooms[to.Local] = room
		created = true
	}
	if o := room.occupantOf(s.full()); o != nil {
		if o.Nick == nick { // presence update (status, show)
			o.Pres = el.Copy()
			srv.broadcastOccupant(room, o, false, nil, "")
			return
		}
		srv.changeNick(s, el, room, o, nick)
		return
	}
	a := room.aff(s.bare())
	if a == "outcast" {
		s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
		return
	}
	if !created && !srv.roomCan(room, s.bare(), "view") { // permissions (acl.go)
		s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Vous n’avez pas accès à ce salon."))
		return
	}
	if room.Config.MembersOnly && a == "none" {
		s.SendElem(mucErr(roomJ, el, "auth", "registration-required"))
		return
	}
	o := room.occupants[nick]
	if o != nil && o.Bare != s.bare() {
		s.SendElem(mucErr(roomJ, el, "cancel", "conflict"))
		return
	}
	// a user's other device may already be in the room under another nick: reuse it
	if o == nil {
		if mine := room.occupantsOfBare(s.bare()); len(mine) > 0 {
			o = mine[0]
		}
	}
	newOcc := o == nil
	if newOcc {
		o = &Occupant{Nick: nick, Bare: s.bare(), Role: room.roleOf(s.bare()), Sessions: map[string]*Session{}}
		room.occupants[nick] = o
		srv.noteSeen(room, o.Bare, nick, false)
	}
	o.Sessions[s.full()] = s
	o.Pres = el.Copy()

	// 1. existing occupants to the newcomer
	me := attrEscape(s.full())
	for _, other := range room.sortedOccupants() {
		if other != o {
			s.Send(strings.Replace(srv.presenceRaw(room, other), toMarker, me, 1))
		}
	}
	// 2. newcomer's presence (self-presence last, with status codes)
	codes := []string{"100"}
	if created {
		codes = append(codes, "201")
	}
	if newOcc {
		srv.broadcastOccupant(room, o, false, codes, "")
	} else {
		s.SendElem(srv.occupantPresence(room, o, s, false, append([]string{"110"}, codes...), ""))
	}
	// 3. history
	maxStanzas := 20
	var since time.Time
	if xe := el.Child("x", nsMUC); xe != nil {
		if h := xe.Child("history", nsMUC); h != nil {
			if v := h.Attr("maxstanzas"); v != "" {
				maxStanzas, _ = strconv.Atoi(v)
			}
			if v := h.Attr("since"); v != "" {
				since, _ = time.Parse(time.RFC3339, v)
			}
		}
	}
	hist := room.History
	if maxStanzas >= 0 && len(hist) > maxStanzas {
		hist = hist[len(hist)-maxStanzas:]
	}
	for _, m := range hist {
		if !since.IsZero() {
			if t, err := time.Parse(time.RFC3339, m.Stamp); err == nil && !t.After(since) {
				continue
			}
		}
		msg, err := ParseElem([]byte(m.XML))
		if err != nil {
			continue
		}
		msg.SetAttr("to", s.full())
		msg.Add(E("delay", nsDelay, "from", srv.roomJID(room), "stamp", m.Stamp))
		s.SendElem(msg)
	}
	// 4. subject (always sent; marks the end of the join)
	subjFrom := srv.roomJID(room)
	if room.SubjectNick != "" {
		subjFrom += "/" + room.SubjectNick
	}
	s.SendElem(E("message", nsClient, "type", "groupchat", "from", subjFrom, "to", s.full(), "id", randID()).Add(E("subject", nsClient).T(room.Subject)))
	if created {
		srv.save()
	}
}

func (srv *Server) changeNick(s *Session, el *Elem, room *Room, o *Occupant, nick string) {
	if other := room.occupants[nick]; other != nil && other != o {
		s.SendElem(mucErr(srv.roomJID(room), el, "cancel", "conflict"))
		return
	}
	srv.broadcastOccupant(room, o, true, []string{"303"}, nick)
	delete(room.occupants, o.Nick)
	o.Nick = nick
	o.Pres = el.Copy()
	room.occupants[nick] = o
	srv.noteSeen(room, o.Bare, nick, false)
	srv.broadcastOccupant(room, o, false, nil, "")
}

// leaveRoom removes one session; when the occupant has no session left it leaves the room.
func (srv *Server) leaveRoom(room *Room, o *Occupant, s *Session, codes []string) {
	if s != nil {
		s.SendElem(srv.occupantPresence(room, o, s, true, append([]string{"110"}, codes...), ""))
		delete(o.Sessions, s.full())
		if len(o.Sessions) > 0 {
			return
		}
	}
	delete(room.occupants, o.Nick)
	if contains(codes, "307") || contains(codes, "301") { // kicked or banned: no longer listed
		srv.forgetSeen(room, o.Bare)
	} else {
		srv.noteSeen(room, o.Bare, o.Nick, true)
	}
	for _, other := range room.sortedOccupants() {
		for _, sess := range other.Sessions {
			sess.SendElem(srv.occupantPresence(room, o, sess, true, codes, ""))
		}
	}
	srv.maybeDropRoom(room)
}

// removeOccupant kicks an occupant entirely (all their sessions), e.g. kick/ban.
func (srv *Server) removeOccupant(room *Room, o *Occupant, codes []string, reason string) {
	for _, sess := range o.Sessions {
		p := srv.occupantPresence(room, o, sess, true, append([]string{"110"}, codes...), "")
		if reason != "" {
			p.Child("x", nsMUCUser).Child("item", nsMUCUser).Add(E("reason", nsMUCUser).T(reason))
		}
		sess.SendElem(p)
	}
	o.Sessions = map[string]*Session{}
	srv.leaveRoom(room, o, nil, codes)
	if srv.relay != nil {
		go srv.relay.eject(srv.roomJID(room), o.Bare)
	}
}

func (srv *Server) maybeDropRoom(room *Room) {
	if len(room.occupants) == 0 && !room.Config.Persistent {
		delete(srv.store.Rooms, room.Name)
	}
}

// mucSessionGone is called when a client disconnects.
func (srv *Server) mucSessionGone(s *Session) {
	for _, room := range srv.store.Rooms {
		if o := room.occupantOf(s.full()); o != nil {
			delete(o.Sessions, s.full())
			if len(o.Sessions) == 0 {
				srv.leaveRoom(room, o, nil, nil)
			}
		}
	}
}

// ---------- messages ----------

func (srv *Server) mucMessage(s *Session, el *Elem, to JID, room *Room) {
	roomJ := to.Bare()
	typ := el.Attr("type")
	if room == nil {
		if typ != "error" {
			s.SendElem(mucErr(roomJ, el, "cancel", "item-not-found"))
		}
		return
	}
	o := room.occupantOf(s.full())
	if x := el.Child("x", nsMUCUser); x != nil && typ != "groupchat" && (x.Child("invite", nsMUCUser) != nil || x.Child("decline", nsMUCUser) != nil) {
		srv.mucInvites(s, room, x)
		return
	}
	switch {
	case typ == "groupchat":
		if o == nil {
			s.SendElem(mucErr(roomJ, el, "modify", "not-acceptable"))
			return
		}
		if to.Resource != "" {
			s.SendElem(mucErr(roomJ, el, "modify", "bad-request"))
			return
		}
		if subj := el.Child("subject", nsClient); subj != nil && el.Child("body", nsClient) == nil {
			if !room.Config.ChangeSubject && o.Role != "moderator" {
				s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
				return
			}
			room.Subject = subj.Text
			room.SubjectNick = o.Nick
			for _, other := range room.sortedOccupants() {
				for _, sess := range other.Sessions {
					sess.SendElem(E("message", nsClient, "type", "groupchat", "from", roomJ+"/"+o.Nick, "to", sess.full(), "id", el.Attr("id")).
						Add(E("subject", nsClient).T(room.Subject)))
				}
			}
			srv.save()
			return
		}
		// typing notifications and read markers (no text): never refused, never archived
		if el.Child("body", nsClient) == nil && el.Child("reactions", nsReactions) == nil && el.Child("retract", nsRetract) == nil {
			if o.Role == "visitor" && el.Child("displayed", nsMarkers) == nil {
				return
			}
			if d := el.Child("displayed", nsMarkers); d != nil && d.Attr("id") != "" {
				if room.reads == nil {
					room.reads = map[string]string{}
				}
				room.reads[o.Bare] = d.Attr("id")
			}
			out := el.Copy()
			out.Add(E("no-store", nsHints))
			srv.roomBroadcast(room, out, o)
			return
		}
		// visitors (muted, or not members of a moderated room) cannot write
		if o.Role == "visitor" {
			txt := "Vous n'avez pas la parole dans ce salon."
			if end := room.Mutes[o.Bare]; end != "" {
				if t, err := time.Parse(time.RFC3339, end); err == nil {
					txt = "Vous n'avez pas la parole dans ce salon jusqu'à " + t.Local().Format("15:04") + "."
				}
			}
			s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), txt))
			return
		}
		// slow mode: one message every N seconds (moderators excepted)
		if n := room.Config.SlowMode; n > 0 && o.Role != "moderator" && el.Child("body", nsClient) != nil && el.Child("replace", nsCorrect) == nil && el.Child("retract", nsRetract) == nil {
			if !srv.limits.allow("slow:"+room.Name+":"+o.Bare, 1, time.Duration(n)*time.Second) {
				s.SendElem(withErrorText(mucErr(roomJ, el, "wait", "policy-violation"), fmt.Sprintf("Mode lent : un message toutes les %d secondes.", n)))
				return
			}
		}
		// permissions (acl.go)
		if el.Child("body", nsClient) != nil && el.Child("retract", nsRetract) == nil {
			if !srv.roomCan(room, o.Bare, "send") {
				s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Vous n’avez pas la permission d’écrire dans ce salon."))
				return
			}
			if el.Child("x", "jabber:x:oob") != nil && !srv.roomCan(room, o.Bare, "attach") {
				s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Vous n’avez pas la permission d’envoyer des fichiers dans ce salon."))
				return
			}
		}
		// automatic moderation (automod.go)
		if el.Child("body", nsClient) != nil {
			if txt := srv.automodCheck(room, o, el); txt != "" {
				s.SendElem(withErrorText(mucErr(roomJ, el, "modify", "policy-violation"), txt))
				return
			}
		}
		// corrections and retractions of earlier messages (only by their author)
		if !srv.roomEdits(room, el, o.Bare) {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		out := el.Copy()
		out.RemoveChildren("bot", nsBot) // only the server marks bot messages
		srv.roomBroadcast(room, out, o)
		srv.roomCommand(room, o, el)
		// private groups: notify members who are not connected at all
		if body := pushBody(el); room.Config.MembersOnly && body != "" {
			for jid, aff := range room.Affiliations {
				m := ParseJID(jid)
				if aff == "outcast" || jid == o.Bare || m.Domain != srv.domain {
					continue
				}
				srv.pushTo(m.Local, pushPayload{Type: "group", Title: room.Config.Name, Body: o.Nick + " : " + truncate(body, 120), Tag: "room:" + roomJ, URL: "/#room:" + roomJ}, "normal")
			}
		}
	case to.Resource != "" && (typ == "chat" || typ == "" || typ == "normal"):
		// private message to another occupant
		if o == nil {
			s.SendElem(mucErr(roomJ, el, "modify", "not-acceptable"))
			return
		}
		target := room.occupants[to.Resource]
		if target == nil {
			s.SendElem(mucErr(roomJ, el, "cancel", "item-not-found"))
			return
		}
		for _, sess := range target.Sessions {
			m := el.Copy()
			m.SetAttr("from", roomJ+"/"+o.Nick).SetAttr("to", sess.full())
			m.RemoveChildren("x", nsMUCUser)
			m.Add(E("x", nsMUCUser))
			sess.SendElem(m)
		}
	}
}

// deliverToUser routes a server-generated message to a local user, storing it offline if needed.
func (srv *Server) deliverToUser(el *Elem) {
	to := ParseJID(el.Attr("to"))
	u := srv.store.Users[to.Local]
	if to.Domain != srv.domain && srv.s2s != nil && !srv.isLocalDomain(to.Domain) {
		srv.s2s.route(el) // invitation to someone of another server
		return
	}
	if u == nil || to.Domain != srv.domain {
		return
	}
	if to.Resource != "" {
		if t := srv.sessions[to.Bare()][to.Resource]; t != nil {
			t.SendElem(el)
			return
		}
	}
	sent := false
	for _, r := range srv.availableResources(to.Bare()) {
		if r.priority >= 0 {
			r.SendElem(el)
			sent = true
		}
	}
	if !sent && el.Child("body", nsClient) != nil {
		off := el.Copy()
		off.Add(E("delay", nsDelay, "from", srv.domain, "stamp", time.Now().UTC().Format("2006-01-02T15:04:05.000Z")))
		u.Offline = append(u.Offline, off.String())
		srv.save()
	}
}

func (srv *Server) mucInvites(s *Session, room *Room, x *Elem) {
	roomJ := srv.roomJID(room)
	inviterAff := room.aff(s.bare())
	isOcc := room.occupantOf(s.full()) != nil
	changed := false
	for _, c := range x.Children {
		switch c.Name {
		case "invite":
			invitee := ParseJID(c.Attr("to")).Bare()
			if invitee == "" || (!isOcc && inviterAff == "none") || inviterAff == "outcast" {
				continue
			}
			if room.Config.MembersOnly {
				if !room.Config.AllowInvites && inviterAff != "owner" && inviterAff != "admin" {
					s.SendElem(E("message", nsClient, "type", "error", "from", roomJ, "to", s.full()).Add(
						E("error", nsClient, "type", "auth").Add(E("forbidden", nsStanzas))))
					continue
				}
				if room.aff(invitee) == "outcast" {
					continue
				}
				if room.aff(invitee) == "none" {
					room.Affiliations[invitee] = "member"
					changed = true
				}
			}
			reason := c.ChildText("reason", nsMUCUser)
			inv := E("invite", nsMUCUser, "from", s.bare())
			if reason != "" {
				inv.Add(E("reason", nsMUCUser).T(reason))
			}
			srv.deliverToUser(E("message", nsClient, "from", roomJ, "to", invitee, "id", randID()).Add(
				E("x", nsMUCUser).Add(inv),
				E("body", nsClient).T(s.user+" vous invite dans « "+room.Config.Name+" » ("+roomJ+")")))
			if ij := ParseJID(invitee); ij.Domain == srv.domain {
				srv.pushTo(ij.Local, pushPayload{Type: "invite", Title: "Invitation", Body: srv.displayName(s.user) + " vous invite dans « " + room.Config.Name + " »", Tag: "invite:" + roomJ, URL: "/"}, "normal")
			}
		case "decline":
			inviter := ParseJID(c.Attr("to")).Bare()
			if inviter == "" {
				continue
			}
			dec := E("decline", nsMUCUser, "from", s.bare())
			if r := c.ChildText("reason", nsMUCUser); r != "" {
				dec.Add(E("reason", nsMUCUser).T(r))
			}
			srv.deliverToUser(E("message", nsClient, "from", roomJ, "to", inviter, "id", randID()).Add(E("x", nsMUCUser).Add(dec)))
		}
	}
	if changed {
		srv.save()
	}
}

// ---------- IQs to a room ----------

func (srv *Server) mucIQ(s *Session, el *Elem, to JID, room *Room) {
	typ := el.Attr("type")
	if typ == "result" || typ == "error" {
		return
	}
	roomJ := to.Bare()
	if room == nil {
		s.SendElem(mucErr(roomJ, el, "cancel", "item-not-found"))
		return
	}
	if to.Resource != "" || len(el.Children) == 0 {
		s.SendElem(mucErr(roomJ, el, "cancel", "service-unavailable"))
		return
	}
	q := el.Children[0]
	myAff := room.aff(s.bare())
	occ := room.occupantOf(s.full())
	switch {
	case q.NS == nsDiscoI && typ == "get":
		info := srv.roomInfo(room)
		if x := info.Child("x", nsData); x != nil { // the rights of the one asking (acl.go)
			x.Add(dataField("x-dissonance#perms", "text-single", "Mes droits", srv.roomPermsOf(room, s.bare())))
		}
		s.SendElem(iqResult(el, roomJ).Add(info))
	case q.NS == nsDiscoT && typ == "get":
		s.SendElem(iqResult(el, roomJ).Add(E("query", nsDiscoT)))
	case q.NS == nsPing && typ == "get":
		if occ == nil {
			s.SendElem(mucErr(roomJ, el, "cancel", "not-acceptable"))
		} else {
			s.SendElem(iqResult(el, roomJ))
		}
	case q.NS == nsMUCAdmin && typ == "get":
		item := q.Child("item", nsMUCAdmin)
		want := ""
		if item != nil {
			want = item.Attr("affiliation")
		}
		if myAff == "none" || myAff == "outcast" || want == "" {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		res := E("query", nsMUCAdmin)
		jids := make([]string, 0)
		for j, a := range room.Affiliations {
			if a == want {
				jids = append(jids, j)
			}
		}
		sort.Strings(jids)
		for _, j := range jids {
			res.Add(E("item", nsMUCAdmin, "jid", j, "affiliation", want))
		}
		s.SendElem(iqResult(el, roomJ).Add(res))
	case q.NS == nsMUCAdmin && typ == "set":
		srv.mucAdminSet(s, el, room, q)
	case q.NS == nsMUCOwner && typ == "get":
		if myAff != "owner" {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		s.SendElem(iqResult(el, roomJ).Add(E("query", nsMUCOwner).Add(srv.roomConfigForm(room))))
	case q.NS == nsMUCOwner && typ == "set":
		if myAff != "owner" {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		if d := q.Child("destroy", nsMUCOwner); d != nil {
			srv.destroyRoom(room, d.ChildText("reason", nsMUCOwner))
			s.SendElem(iqResult(el, roomJ))
			return
		}
		if x := q.Child("x", nsData); x != nil && x.Attr("type") == "submit" {
			wasPublic := room.Config.Public && !room.Config.MembersOnly
			if wasPublic && !formMakesChannel(room.Config, x) && !srv.mayCreateGroup(s.bare()) {
				s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Vous n’avez pas la permission de créer des groupes privés."))
				return
			}
			if !wasPublic && formMakesChannel(room.Config, x) && !srv.mayCreateChannel(s.bare()) {
				if len(room.History) == 0 && len(room.occupants) <= 1 { // just created for this: nothing left behind
					srv.destroyRoom(room, "")
				}
				s.SendElem(withErrorText(mucErr(roomJ, el, "cancel", "not-allowed"), "Vous n’avez pas la permission de créer des salons publics : vous pouvez créer un groupe privé."))
				return
			}
			srv.applyRoomConfig(room, x)
			if wasPublic || (room.Config.Public && !room.Config.MembersOnly) {
				srv.announceRooms()
			}
		}
		s.SendElem(iqResult(el, roomJ))
	case q.NS == nsACL:
		srv.roomACLIQ(s, el, q, room)
	case q.NS == nsRoomPeople:
		var me *Occupant
		if mine := room.occupantsOfBare(s.bare()); len(mine) > 0 {
			me = mine[0]
		}
		srv.participantsIQ(s, el, q, room, me)
	case q.NS == nsGroupCall:
		srv.groupCallIQ(s, el, room, occ, q)
	case q.NS == nsPins:
		srv.pinsIQ(s, el, room, occ, q)
	case q.NS == nsPoll:
		srv.pollIQ(s, el, room, occ, q)
	case q.NS == nsReads && q.Name == "reads" && typ == "get":
		// where each person stopped reading (read markers seen since the server started);
		// private rooms: for their members only
		if myAff == "outcast" || (room.Config.MembersOnly && occ == nil && affRank[myAff] < affRank["member"]) {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		res := E("reads", nsReads)
		for bare, id := range room.reads {
			nick := ""
			for _, o2 := range room.occupants {
				if o2.Bare == bare {
					nick = o2.Nick
				}
			}
			res.Add(E("read", nsReads, "jid", bare, "nick", nick, "id", id))
		}
		s.SendElem(iqResult(el, roomJ).Add(res))
	case q.NS == nsModerate && q.Name == "moderate" && typ == "set":
		srv.moderate(s, el, room, occ, q)
	case q.NS == nsMAM && q.Name == "query" && typ == "get":
		s.SendElem(iqResult(el, roomJ).Add(E("query", nsMAM).Add(mamForm())))
	case q.NS == nsMAM && q.Name == "query" && typ == "set":
		allowed := myAff != "outcast" && (!room.Config.MembersOnly || myAff != "none" || occ != nil)
		if !allowed {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		srv.mamQuery(s, el, room, q)
	default:
		s.SendElem(mucErr(roomJ, el, "cancel", "service-unavailable"))
	}
}

func dataField(varName, typ, label string, values ...string) *Elem {
	f := E("field", nsData, "var", varName, "type", typ, "label", label)
	for _, v := range values {
		f.Add(E("value", nsData).T(v))
	}
	return f
}

func boolStr(b bool) string {
	if b {
		return "1"
	}
	return "0"
}

func (srv *Server) roomInfo(room *Room) *Elem {
	c := room.Config
	q := E("query", nsDiscoI).Add(E("identity", nsDiscoI, "category", "conference", "type", "text", "name", c.Name))
	feats := []string{nsMUC, nsMAM, nsSID, nsOccID, nsGroupCall, nsModerate, nsRetract, "muc_nonanonymous", "muc_unsecured"}
	feats = append(feats, map[bool]string{true: "muc_moderated", false: "muc_unmoderated"}[c.Moderated])
	feats = append(feats, map[bool]string{true: "muc_persistent", false: "muc_temporary"}[c.Persistent])
	feats = append(feats, map[bool]string{true: "muc_membersonly", false: "muc_open"}[c.MembersOnly])
	feats = append(feats, map[bool]string{true: "muc_public", false: "muc_hidden"}[c.Public])
	if c.Voice {
		feats = append(feats, featVoiceChannel)
	}
	for _, f := range feats {
		q.Add(E("feature", nsDiscoI, "var", f))
	}
	q.Add(E("x", nsData, "type", "result").Add(
		dataField("FORM_TYPE", "hidden", "", "http://jabber.org/protocol/muc#roominfo"),
		dataField("muc#roominfo_description", "text-single", "Description", c.Desc),
		dataField("muc#roominfo_subject", "text-single", "Sujet", room.Subject),
		dataField("muc#roominfo_occupants", "text-single", "Participants", strconv.Itoa(len(room.occupants))),
		dataField(fieldCategory, "text-single", "Catégorie", c.Category),
		dataField(fieldVoiceSpeak, "text-single", "Qui parle", voiceSpeakValue(c.VoiceSpeak)),
		dataField(fieldSlowMode, "text-single", "Mode lent", strconv.Itoa(c.SlowMode)),
	))
	return q
}

func (srv *Server) roomConfigForm(room *Room) *Elem {
	c := room.Config
	return E("x", nsData, "type", "form").Add(
		E("title", nsData).T("Configuration de "+c.Name),
		dataField("FORM_TYPE", "hidden", "", "http://jabber.org/protocol/muc#roomconfig"),
		dataField("muc#roomconfig_roomname", "text-single", "Nom", c.Name),
		dataField("muc#roomconfig_roomdesc", "text-single", "Description", c.Desc),
		dataField("muc#roomconfig_persistentroom", "boolean", "Permanent", boolStr(c.Persistent)),
		dataField("muc#roomconfig_membersonly", "boolean", "Réservé aux membres", boolStr(c.MembersOnly)),
		dataField("muc#roomconfig_publicroom", "boolean", "Visible dans l'annuaire", boolStr(c.Public)),
		dataField("muc#roomconfig_allowinvites", "boolean", "Les membres peuvent inviter", boolStr(c.AllowInvites)),
		dataField("muc#roomconfig_changesubject", "boolean", "Tout le monde peut changer le sujet", boolStr(c.ChangeSubject)),
		dataField("muc#roomconfig_whois", "list-single", "Adresses visibles par", "anyone"),
		dataField(fieldVoice, "boolean", "Salon vocal", boolStr(c.Voice)),
		dataField("muc#roomconfig_moderatedroom", "boolean", "Seuls les membres écrivent (salon modéré)", boolStr(c.Moderated)),
		dataField(fieldVoiceSpeak, "list-single", "Qui parle dans le vocal", voiceSpeakValue(c.VoiceSpeak)),
		dataField(fieldCategory, "text-single", "Catégorie", c.Category),
		dataField(fieldSlowMode, "text-single", "Mode lent (secondes)", strconv.Itoa(c.SlowMode)),
	)
}

func (srv *Server) applyRoomConfig(room *Room, x *Elem) {
	c := &room.Config
	wasMembersOnly := c.MembersOnly
	for _, f := range x.Children {
		if f.Name != "field" {
			continue
		}
		v := f.ChildText("value", nsData)
		b := v == "1" || v == "true"
		switch f.Attr("var") {
		case "muc#roomconfig_roomname":
			if strings.TrimSpace(v) != "" {
				c.Name = strings.TrimSpace(v)
			}
		case "muc#roomconfig_roomdesc":
			c.Desc = v
		case "muc#roomconfig_persistentroom":
			c.Persistent = b
		case "muc#roomconfig_membersonly":
			c.MembersOnly = b
		case "muc#roomconfig_publicroom":
			c.Public = b
		case "muc#roomconfig_allowinvites":
			c.AllowInvites = b
		case "muc#roomconfig_changesubject":
			c.ChangeSubject = b
		case fieldVoice:
			c.Voice = b
		case "muc#roomconfig_moderatedroom":
			c.Moderated = b
		case fieldVoiceSpeak:
			switch v {
			case "members", "stage":
				c.VoiceSpeak = v
			default:
				c.VoiceSpeak = ""
			}
		case fieldCategory:
			c.Category = trimLen(v, 40)
		case fieldSlowMode:
			if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n >= 0 && n <= 3600 {
				c.SlowMode = n
			}
		}
	}
	srv.refreshRoles(room)
	if c.MembersOnly && !wasMembersOnly {
		// current occupants become members; nobody is kicked by the switch itself
		for _, o := range room.occupants {
			if room.aff(o.Bare) == "none" {
				room.Affiliations[o.Bare] = "member"
			}
		}
	}
	roomJ := srv.roomJID(room)
	for _, o := range room.sortedOccupants() {
		for _, sess := range o.Sessions {
			sess.SendElem(E("message", nsClient, "type", "groupchat", "from", roomJ, "to", sess.full(), "id", randID()).Add(
				E("x", nsMUCUser).Add(E("status", nsMUCUser, "code", "104"))))
		}
	}
	srv.save()
	srv.maybeDropRoom(room)
}

func (srv *Server) destroyRoom(room *Room, reason string) {
	roomJ := srv.roomJID(room)
	for _, o := range room.sortedOccupants() {
		for _, sess := range o.Sessions {
			d := E("destroy", nsMUCUser)
			if reason != "" {
				d.Add(E("reason", nsMUCUser).T(reason))
			}
			sess.SendElem(E("presence", nsClient, "type", "unavailable", "from", roomJ+"/"+o.Nick, "to", sess.full()).Add(
				E("x", nsMUCUser).Add(E("item", nsMUCUser, "affiliation", "none", "role", "none"), d, E("status", nsMUCUser, "code", "110"))))
		}
	}
	delete(srv.store.Rooms, room.Name)
	srv.save()
	if room.Config.Public && !room.Config.MembersOnly {
		srv.announceRooms()
	}
}

const nsRoomsChanged = "urn:xmppchat:rooms"

// announceRooms tells every connected user that the directory of public rooms changed (created,
// renamed, made private, deleted), so that clients list new channels at once.
// Other clients ignore this headline message. Caller holds srv.mu.
func (srv *Server) announceRooms() {
	for _, byRes := range srv.sessions {
		for _, sess := range byRes {
			sess.SendElem(E("message", nsClient, "type", "headline", "from", srv.mucDomain, "to", sess.full(), "id", randID()).Add(E("rooms", nsRoomsChanged)))
		}
	}
}

var affRank = map[string]int{"outcast": 0, "none": 1, "member": 2, "admin": 3, "owner": 4}

func (srv *Server) mucAdminSet(s *Session, el *Elem, room *Room, q *Elem) {
	roomJ := srv.roomJID(room)
	me := room.aff(s.bare())
	if me != "owner" && me != "admin" {
		s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
		return
	}
	// validate everything first (the request is atomic)
	type change struct {
		jid, aff, nick, role, reason string
		duration                     int // mute: seconds (0 = until lifted)
	}
	var changes []change
	newAffs := map[string]string{}
	for k, v := range room.Affiliations {
		newAffs[k] = v
	}
	for _, it := range q.Children {
		if it.Name != "item" {
			continue
		}
		ch := change{jid: ParseJID(it.Attr("jid")).Bare(), aff: it.Attr("affiliation"), nick: it.Attr("nick"), role: it.Attr("role"), reason: it.ChildText("reason", nsMUCAdmin)}
		if ch.aff != "" {
			if _, ok := affRank[ch.aff]; !ok || ch.jid == "" {
				s.SendElem(mucErr(roomJ, el, "modify", "bad-request"))
				return
			}
			cur := room.aff(ch.jid)
			if me == "admin" && (affRank[cur] >= affRank["admin"] || affRank[ch.aff] >= affRank["admin"]) {
				s.SendElem(mucErr(roomJ, el, "auth", "not-allowed"))
				return
			}
			if ch.aff == "none" {
				delete(newAffs, ch.jid)
			} else {
				newAffs[ch.jid] = ch.aff
			}
		} else if ch.role != "" {
			target := room.occupants[ch.nick]
			if target == nil && ch.jid != "" && (ch.role == "visitor" || ch.role == "participant") {
				// mute or unmute someone who is not there (by address)
				target = &Occupant{Bare: ch.jid}
			}
			if target == nil {
				s.SendElem(mucErr(roomJ, el, "cancel", "item-not-found"))
				return
			}
			taff := room.aff(target.Bare)
			switch ch.role {
			case "none", "visitor", "participant":
				// kick, take or give the voice: not on owners, and admins only by owners
				if taff == "owner" || (affRank[taff] >= affRank["admin"] && me != "owner") {
					s.SendElem(mucErr(roomJ, el, "auth", "not-allowed"))
					return
				}
			default:
				s.SendElem(mucErr(roomJ, el, "auth", "not-allowed"))
				return
			}
			ch.jid = target.Bare
			if d := it.Child("duration", nsMute); d != nil {
				ch.duration, _ = strconv.Atoi(strings.TrimSpace(d.Text))
			}
		} else {
			s.SendElem(mucErr(roomJ, el, "modify", "bad-request"))
			return
		}
		changes = append(changes, ch)
	}
	owners := 0
	for _, a := range newAffs {
		if a == "owner" {
			owners++
		}
	}
	if owners == 0 {
		s.SendElem(mucErr(roomJ, el, "cancel", "conflict"))
		return
	}
	room.Affiliations = newAffs
	for _, ch := range changes {
		if ch.role == "none" {
			if t := room.occupants[ch.nick]; t != nil {
				srv.removeOccupant(room, t, []string{"307"}, ch.reason)
				log.Printf("salon %s : %s exclu par %s", room.Name, ch.nick, s.bare())
			}
			continue
		}
		if ch.role == "visitor" || ch.role == "participant" {
			if room.Mutes == nil {
				room.Mutes = map[string]string{}
			}
			if ch.role == "visitor" {
				end := ""
				if ch.duration > 0 {
					end = time.Now().Add(time.Duration(ch.duration) * time.Second).UTC().Format(time.RFC3339)
				}
				room.Mutes[ch.jid] = end
				log.Printf("salon %s : %s rendu muet par %s (%ds)", room.Name, ch.jid, s.bare(), ch.duration)
			} else {
				delete(room.Mutes, ch.jid)
			}
			srv.refreshRoles(room)
			continue
		}
		for _, o := range room.occupantsOfBare(ch.jid) {
			switch {
			case ch.aff == "outcast":
				srv.removeOccupant(room, o, []string{"301"}, ch.reason)
			case ch.aff == "none" && room.Config.MembersOnly:
				srv.removeOccupant(room, o, []string{"321"}, ch.reason)
			default:
				o.Role = room.roleOf(o.Bare)
				srv.broadcastOccupant(room, o, false, nil, "")
			}
		}
	}
	srv.refreshRoles(room) // voice channel permissions follow the affiliations
	s.SendElem(iqResult(el, roomJ))
}

// roomBroadcast archives a groupchat message and sends it to every occupant. o: the author
// (nil: a message from the room itself). Returns the stanza-id.
func (srv *Server) roomBroadcast(room *Room, out *Elem, o *Occupant) string {
	return srv.roomBroadcastAs(room, out, o, "")
}

// roomBroadcastAs: botNick names the author of a message that comes from no occupant (webhooks, bots).
func (srv *Server) roomBroadcastAs(room *Room, out *Elem, o *Occupant, botNick string) string {
	roomJ := srv.roomJID(room)
	from, nick, bare := roomJ, "", ""
	if o != nil {
		from, nick, bare = roomJ+"/"+o.Nick, o.Nick, o.Bare
	} else if botNick != "" {
		from, nick = roomJ+"/"+botNick, botNick
	}
	out.SetAttr("from", from).DelAttr("to")
	out.RemoveChildren("stanza-id", nsSID)
	out.RemoveChildren("delay", nsDelay)
	out.RemoveChildren("x", nsMUCUser)
	out.RemoveChildren("occupant-id", nsOccID)
	id := randID()
	if o != nil {
		// non-anonymous room: expose the author's real JID (kept in the archive too)
		out.Add(E("x", nsMUCUser).Add(E("item", nsMUCUser, "jid", o.Bare)))
		out.Add(E("occupant-id", nsOccID, "id", occupantID(roomJ, o.Bare)))
	}
	out.Add(E("stanza-id", nsSID, "id", id, "by", roomJ))
	if p := out.Child("poll", nsPoll); p != nil && o != nil {
		srv.registerPoll(room, id, o.Bare, p)
	}
	if out.Child("no-store", nsHints) == nil {
		room.History = appendArchiveList(room.History, ArchivedMsg{ID: id, Stamp: time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
			Nick: nick, From: bare, MsgID: out.Attr("id"), XML: out.String(), Text: archiveText(out)}, srv.archiveCap(true))
	}
	// serialized once for every occupant (rooms can have hundreds of people): only "to" differs
	out.SetAttr("to", toMarker)
	raw := out.String()
	for _, other := range room.sortedOccupants() {
		for _, sess := range other.Sessions {
			sess.Send(strings.Replace(raw, toMarker, attrEscape(sess.full()), 1))
		}
	}
	if room.Config.Persistent {
		srv.save()
	}
	return id
}

// refreshRoles recomputes everybody's role (moderation, mutes) and tells the room what changed.
func (srv *Server) refreshRoles(room *Room) {
	for _, o := range room.sortedOccupants() {
		if r := room.roleOf(o.Bare); r != o.Role && r != "none" {
			o.Role = r
			srv.broadcastOccupant(room, o, false, nil, "")
		}
	}
	if srv.relay != nil {
		roomJ := srv.roomJID(room)
		go srv.relay.updateSpeak(roomJ, func(bare string) bool {
			srv.mu.Lock()
			defer srv.mu.Unlock()
			return srv.canSpeakIn(room, bare)
		})
	}
	srv.save()
}

// expireMutes gives the voice back when a mute ends (maintenance, every minute).
func (srv *Server) expireMutes() {
	now := time.Now()
	for _, room := range srv.store.Rooms {
		changed := false
		for bare, end := range room.Mutes {
			if end == "" {
				continue
			}
			if t, err := time.Parse(time.RFC3339, end); err != nil || !now.Before(t) {
				delete(room.Mutes, bare)
				changed = true
			}
		}
		if changed {
			srv.refreshRoles(room)
		}
	}
}

func (srv *Server) mamQuery(s *Session, el *Elem, room *Room, q *Elem) {
	srv.archiveQuery(s, el, q, "room:"+room.Name, srv.roomJID(room), room.History, true, !room.Config.Persistent)
}

// occupantID (XEP-0421) is stable per user and room, and does not reveal the JID.
func occupantID(room, bare string) string {
	h := sha256.Sum256([]byte(room + "\x00" + bare))
	return base64.RawURLEncoding.EncodeToString(h[:12])
}

// toMarker stands for the recipient in a stanza serialized once and sent to many sessions.
const toMarker = "@@xmppchat-recipient@@"

func attrEscape(v string) string {
	var b strings.Builder
	escAttr(&b, v)
	return b.String()
}
