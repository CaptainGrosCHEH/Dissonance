package main

// Pinned messages and polls in rooms.
//
// Pins (urn:xmppchat:pins:0, IQ to the room): get <pins/> (the messages), set <pin id/> and
// <unpin id/> (moderators). The room tells everybody with <pins-changed/>.
//
// Polls (urn:xmppchat:poll:0): a groupchat message carrying
//   <poll multiple="0|1" anonymous="0|1"><question/><option id>texte</option>…</poll>
// (and a text body for other apps). The room counts the votes:
//   set <vote poll="stanza-id"><choice id/>…</vote>    set <close poll/> (author or moderators)
//   get <results poll/>  →  <results poll closed><option id count>[<voter jid nick/>]</option></results>
// and sends <results/> to everybody after each vote (not archived).

import (
	"sort"
	"strconv"
	"strings"
)

const (
	nsPins = "urn:xmppchat:pins:0"
	nsPoll = "urn:xmppchat:poll:0"
)

type Poll struct {
	Author    string              `json:"author"`
	Options   []string            `json:"options"` // ids
	Multiple  bool                `json:"multiple,omitempty"`
	Anonymous bool                `json:"anonymous,omitempty"`
	Closed    bool                `json:"closed,omitempty"`
	Votes     map[string][]string `json:"votes,omitempty"` // bare JID -> option ids
	Nicks     map[string]string   `json:"nicks,omitempty"` // bare JID -> nick when voting
}

const maxPolls = 200

func (srv *Server) registerPoll(room *Room, id, author string, p *Elem) {
	poll := &Poll{Author: author, Multiple: p.Attr("multiple") == "1", Anonymous: p.Attr("anonymous") == "1", Votes: map[string][]string{}, Nicks: map[string]string{}}
	for _, o := range p.Children {
		if o.Name == "option" && o.Attr("id") != "" && len(poll.Options) < 20 && !contains(poll.Options, o.Attr("id")) {
			poll.Options = append(poll.Options, o.Attr("id"))
		}
	}
	if len(poll.Options) < 2 {
		return
	}
	if room.Polls == nil {
		room.Polls = map[string]*Poll{}
	}
	room.Polls[id] = poll
	if len(room.Polls) > maxPolls {
		// the oldest polls are forgotten (ids are random: keep those of the newest messages)
		keep := map[string]bool{}
		for i := len(room.History) - 1; i >= 0 && len(keep) < maxPolls; i-- {
			if room.Polls[room.History[i].ID] != nil {
				keep[room.History[i].ID] = true
			}
		}
		keep[id] = true
		for k := range room.Polls {
			if !keep[k] {
				delete(room.Polls, k)
			}
		}
	}
}

func (srv *Server) pollResults(room *Room, id string, p *Poll) *Elem {
	res := E("results", nsPoll, "poll", id, "closed", boolStr(p.Closed), "voters", strconv.Itoa(len(p.Votes)))
	for _, opt := range p.Options {
		oe := E("option", nsPoll, "id", opt)
		n := 0
		var voters []string
		for who, choices := range p.Votes {
			if contains(choices, opt) {
				n++
				voters = append(voters, who)
			}
		}
		oe.SetAttr("count", strconv.Itoa(n))
		if !p.Anonymous {
			sort.Strings(voters)
			for _, v := range voters {
				oe.Add(E("voter", nsPoll, "jid", v, "nick", p.Nicks[v]))
			}
		}
		res.Add(oe)
	}
	return res
}

func (srv *Server) isRoomModerator(room *Room, bare string) bool {
	a := room.aff(bare)
	return a == "owner" || a == "admin"
}

func (srv *Server) pollIQ(s *Session, el *Elem, room *Room, occ *Occupant, q *Elem) {
	roomJ := srv.roomJID(room)
	typ := el.Attr("type")
	if aff := room.aff(s.bare()); aff == "outcast" || (room.Config.MembersOnly && occ == nil && affRank[aff] < affRank["member"]) {
		s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
		return
	}
	id := q.Attr("poll")
	p := room.Polls[id]
	if p == nil {
		s.SendElem(mucErr(roomJ, el, "cancel", "item-not-found"))
		return
	}
	broadcast := func() {
		srv.save()
		msg := E("message", nsClient, "type", "groupchat", "id", randID()).Add(srv.pollResults(room, id, p), E("no-store", nsHints))
		srv.roomBroadcast(room, msg, nil)
	}
	switch {
	case q.Name == "results" && typ == "get":
		s.SendElem(iqResult(el, roomJ).Add(srv.pollResults(room, id, p)))
	case q.Name == "vote" && typ == "set":
		if occ == nil || occ.Role == "visitor" {
			s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Vous n'avez pas la parole dans ce salon."))
			return
		}
		if p.Closed {
			s.SendElem(withErrorText(mucErr(roomJ, el, "cancel", "not-allowed"), "Ce sondage est clos."))
			return
		}
		var choices []string
		for _, c := range q.Children {
			if c.Name == "choice" && contains(p.Options, c.Attr("id")) && !contains(choices, c.Attr("id")) {
				choices = append(choices, c.Attr("id"))
			}
		}
		if len(choices) > 1 && !p.Multiple {
			choices = choices[:1]
		}
		if p.Votes == nil {
			p.Votes, p.Nicks = map[string][]string{}, map[string]string{}
		}
		if len(choices) == 0 {
			delete(p.Votes, occ.Bare) // vote withdrawn
		} else {
			p.Votes[occ.Bare] = choices
			p.Nicks[occ.Bare] = occ.Nick
		}
		s.SendElem(iqResult(el, roomJ))
		broadcast()
	case q.Name == "close" && typ == "set":
		if occ == nil || (occ.Bare != p.Author && !srv.isRoomModerator(room, occ.Bare)) {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		p.Closed = true
		s.SendElem(iqResult(el, roomJ))
		broadcast()
	default:
		s.SendElem(mucErr(roomJ, el, "cancel", "bad-request"))
	}
}

func (srv *Server) pinsIQ(s *Session, el *Elem, room *Room, occ *Occupant, q *Elem) {
	roomJ := srv.roomJID(room)
	typ := el.Attr("type")
	switch {
	case q.Name == "pins" && typ == "get":
		if room.Config.MembersOnly && occ == nil && affRank[room.aff(s.bare())] < affRank["member"] {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		res := E("pins", nsPins)
		for _, id := range room.Pins {
			m, ok := srv.archivedRoomMessage(room, id)
			if !ok {
				continue
			}
			inner, err := ParseElem([]byte(m.XML))
			if err != nil {
				continue
			}
			res.Add(E("pinned", nsPins, "id", id, "stamp", m.Stamp).Add(inner))
		}
		s.SendElem(iqResult(el, roomJ).Add(res))
	case (q.Name == "pin" || q.Name == "unpin") && typ == "set":
		if occ == nil || !srv.isRoomModerator(room, occ.Bare) {
			s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Seuls les modérateurs épinglent des messages."))
			return
		}
		id := strings.TrimSpace(q.Attr("id"))
		var pins []string
		for _, p := range room.Pins {
			if p != id {
				pins = append(pins, p)
			}
		}
		if q.Name == "pin" {
			if _, ok := srv.archivedRoomMessage(room, id); !ok {
				s.SendElem(mucErr(roomJ, el, "cancel", "item-not-found"))
				return
			}
			pins = append([]string{id}, pins...)
			if len(pins) > 50 {
				pins = pins[:50]
			}
		}
		room.Pins = pins
		srv.save()
		s.SendElem(iqResult(el, roomJ))
		srv.roomBroadcast(room, E("message", nsClient, "type", "groupchat", "id", randID()).Add(
			E("pins-changed", nsPins, "by", occ.Nick, "action", q.Name, "id", id), E("no-store", nsHints)), nil)
	default:
		s.SendElem(mucErr(roomJ, el, "cancel", "bad-request"))
	}
}

// archivedRoomMessage finds a message of a room by its stanza-id (memory, then database).
func (srv *Server) archivedRoomMessage(room *Room, id string) (ArchivedMsg, bool) {
	for i := len(room.History) - 1; i >= 0; i-- {
		if room.History[i].ID == id {
			return room.History[i], true
		}
	}
	if srv.store.sql != nil && room.Config.Persistent {
		srv.flushStore()
		page, ok, err := srv.store.sql.QueryArchive("room:"+room.Name, mamFilter{Room: true, IDs: []string{id}}, mamPaging{Max: 1})
		if err == nil && ok && len(page.Items) == 1 {
			return page.Items[0], true
		}
	}
	return ArchivedMsg{}, false
}
