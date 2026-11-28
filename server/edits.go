package main

// Message corrections (XEP-0308), retractions (XEP-0424), moderation (XEP-0425) and replies
// (XEP-0461, with fallback XEP-0428) in the archives:
//   - a retracted message is replaced by a tombstone in the archives (only by its author;
//     in rooms also by moderators),
//   - a corrected message is no longer found by the search (the correction is).

import (
	"log"
	"strconv"
	"strings"
	"time"
)

const (
	nsCorrect  = "urn:xmpp:message-correct:0"
	nsRetract  = "urn:xmpp:message-retract:1"
	nsModerate = "urn:xmpp:message-moderate:1"
	nsFallback = "urn:xmpp:fallback:0"
	nsReply    = "urn:xmpp:reply:0"
)

// stripFallback removes the parts of the body that are a fallback for the given namespaces
// (e.g. the quote of a reply). Positions are in code points (XEP-0426).
func stripFallback(el *Elem, body string, nss ...string) string {
	type rng struct{ a, b int }
	var cut []rng
	for _, fb := range el.Children {
		if fb.Name != "fallback" || fb.NS != nsFallback {
			continue
		}
		for _, ns := range nss {
			if fb.Attr("for") != ns {
				continue
			}
			whole := true
			for _, b := range fb.Children {
				if b.Name != "body" {
					continue
				}
				whole = false
				s, e1 := strconv.Atoi(b.Attr("start"))
				e, e2 := strconv.Atoi(b.Attr("end"))
				if e1 == nil && e2 == nil && s >= 0 && e > s {
					cut = append(cut, rng{s, e})
				}
			}
			if whole {
				return ""
			}
		}
	}
	if len(cut) == 0 {
		return body
	}
	r := []rune(body)
	keep := make([]bool, len(r))
	for i := range keep {
		keep[i] = true
	}
	for _, c := range cut {
		for i := c.a; i < c.b && i < len(r); i++ {
			keep[i] = false
		}
	}
	var b strings.Builder
	for i, ch := range r {
		if keep[i] {
			b.WriteRune(ch)
		}
	}
	return b.String()
}

// tombstone: what remains of a retracted message in the archive.
func tombstone(old string, moderator, reason string) (string, string) {
	el, err := ParseElem([]byte(old))
	if err != nil {
		return old, ""
	}
	t := E("message", nsClient)
	for _, a := range []string{"from", "to", "type", "id"} {
		if v := el.Attr(a); v != "" {
			t.SetAttr(a, v)
		}
	}
	for _, c := range el.Children {
		if (c.Name == "stanza-id" && c.NS == nsSID) || (c.Name == "occupant-id" && c.NS == nsOccID) || (c.Name == "x" && c.NS == nsMUCUser) || (c.Name == "origin-id" && c.NS == nsSID) {
			t.Add(c.Copy())
		}
	}
	r := E("retracted", nsRetract, "stamp", time.Now().UTC().Format(time.RFC3339))
	if moderator != "" {
		r.Add(E("moderated", nsModerate, "by", moderator))
		if reason != "" {
			r.Add(E("reason", nsModerate).T(reason))
		}
	}
	return t.Add(r).String(), ""
}

// archiveModify changes an archived message: found by archive id (rooms: the stanza-id) or by
// the id of the original stanza, and only if written by `author` (bare JID). Caller holds srv.mu.
func (srv *Server) archiveModify(owner string, mem []ArchivedMsg, byArchiveID bool, id, author string, fn func(xml string) (string, string)) bool {
	if id == "" {
		return false
	}
	found := false
	for i := len(mem) - 1; i >= 0; i-- {
		m := &mem[i]
		if ((byArchiveID && m.ID == id) || (!byArchiveID && m.MsgID == id)) && (author == "" || m.From == author) {
			m.XML, m.Text = fn(m.XML)
			found = true
			break
		}
	}
	if srv.store.sql != nil {
		srv.flushStore()
		n, err := srv.store.sql.ModifyArchived(owner, byArchiveID, id, author, fn)
		if err != nil {
			log.Printf("archive : modification impossible : %v", err)
		}
		return found || n > 0
	}
	if found {
		srv.save()
	}
	return found
}

// chatEdits applies a 1:1 correction or retraction to the archives of the local parties.
func (srv *Server) chatEdits(el *Elem, from, to JID) {
	r := el.Child("retract", nsRetract)
	c := el.Child("replace", nsCorrect)
	if r == nil && c == nil {
		return
	}
	for _, side := range []JID{from, to} {
		if side.Domain != srv.domain {
			continue
		}
		u := srv.store.Users[side.Local]
		if u == nil {
			continue
		}
		if r != nil {
			srv.archiveModify("user:"+side.Local, u.Archive, false, r.Attr("id"), from.Bare(), func(x string) (string, string) { return tombstone(x, "", "") })
		} else {
			srv.archiveModify("user:"+side.Local, u.Archive, false, c.Attr("id"), from.Bare(), func(x string) (string, string) { return x, "" })
		}
	}
}

// roomEdits: a correction hides the original from the search; a retraction (by its author)
// replaces it by a tombstone. false: retraction refused (not the author).
func (srv *Server) roomEdits(room *Room, el *Elem, author string) bool {
	if r := el.Child("retract", nsRetract); r != nil {
		return srv.archiveModify("room:"+room.Name, room.History, true, r.Attr("id"), author, func(x string) (string, string) { return tombstone(x, "", "") })
	}
	if c := el.Child("replace", nsCorrect); c != nil {
		srv.archiveModify("room:"+room.Name, room.History, false, c.Attr("id"), author, func(x string) (string, string) { return x, "" })
	}
	return true
}

// moderate (XEP-0425): a moderator retracts someone's message in a room.
func (srv *Server) moderate(s *Session, el *Elem, room *Room, occ *Occupant, q *Elem) {
	roomJ := srv.roomJID(room)
	aff := room.aff(s.bare())
	if occ == nil || (occ.Role != "moderator" && aff != "owner" && aff != "admin") {
		s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
		return
	}
	id := q.Attr("id")
	reason := strings.TrimSpace(q.ChildText("reason", nsModerate))
	by := roomJ + "/" + occ.Nick
	if !srv.archiveModify("room:"+room.Name, room.History, true, id, "", func(x string) (string, string) { return tombstone(x, by, reason) }) {
		s.SendElem(mucErr(roomJ, el, "cancel", "item-not-found"))
		return
	}
	retract := E("retract", nsRetract, "id", id).Add(E("moderated", nsModerate, "by", by).Add(E("occupant-id", nsOccID, "id", occupantID(roomJ, occ.Bare))))
	if reason != "" {
		retract.Add(E("reason", nsModerate).T(reason))
	}
	msg := E("message", nsClient, "type", "groupchat", "from", roomJ, "id", randID()).Add(retract,
		E("fallback", nsFallback, "for", nsRetract),
		E("body", nsClient).T("Un message a été supprimé par la modération."),
		E("store", nsHints))
	srv.roomBroadcast(room, msg, nil)
	s.SendElem(iqResult(el, roomJ))
	log.Printf("salon %s : message %s supprimé par %s (modération)", room.Name, id, occ.Nick)
}
