// Blocking another account (XEP-0191 Blocking Command, urn:xmpp:blocking).
// The list is kept with the account (UserSecurity.Blocked): bare addresses, or whole domains.
// The server then drops what a blocked address sends (messages, calls, presence, friend requests,
// from this server or another one), stops sending it the user's presence, and refuses what the user
// would send to it. In rooms, the applications hide the messages of blocked people.
package main

import (
	"sort"
	"strings"
)

const (
	nsBlocking       = "urn:xmpp:blocking"
	nsBlockingErrors = "urn:xmpp:blocking:errors"
)

// blocks: has this account blocked j (its address or its whole domain)?
func blocks(u *User, j JID) bool {
	if u == nil || u.Security == nil || len(u.Security.Blocked) == 0 {
		return false
	}
	bare := j.Bare()
	for _, b := range u.Security.Blocked {
		if b == bare || b == j.Domain || b == j.String() {
			return true
		}
	}
	return false
}

// blockedBetween: is one of these two addresses blocked by the other (local accounts only)?
func (srv *Server) blockedBetween(a, b JID) bool {
	if a.Domain == srv.domain && blocks(srv.store.Users[a.Local], b) {
		return true
	}
	return b.Domain == srv.domain && blocks(srv.store.Users[b.Local], a)
}

func blockItems(q *Elem) []string {
	var out []string
	for _, it := range q.Children {
		if it.Name != "item" {
			continue
		}
		j := ParseJID(it.Attr("jid"))
		v := j.Bare()
		if j.Local == "" {
			v = j.Domain
		}
		if v != "" {
			out = append(out, strings.ToLower(v))
		}
	}
	return out
}

// handleBlockingIQ: <blocklist/> (get), <block/> and <unblock/> (set). srv.mu held.
func (srv *Server) handleBlockingIQ(s *Session, el *Elem, q *Elem) {
	u := srv.store.Users[s.user]
	sec := u.sec()
	typ := el.Attr("type")
	switch {
	case q.Name == "blocklist" && typ == "get":
		s.blockingAsked = true
		out := E("blocklist", nsBlocking)
		for _, b := range sec.Blocked {
			out.Add(E("item", nsBlocking, "jid", b))
		}
		s.SendElem(iqResult(el, s.bare()).Add(out))
	case q.Name == "block" && typ == "set":
		items := blockItems(q)
		if len(items) == 0 {
			s.SendElem(stanzaError(el, "modify", "bad-request"))
			return
		}
		var added []string
		for _, b := range items {
			if b == s.bare() || b == srv.domain {
				continue
			}
			if !contains(sec.Blocked, b) {
				if len(sec.Blocked) >= 1000 {
					s.SendElem(stanzaError(el, "wait", "resource-constraint"))
					return
				}
				sec.Blocked = append(sec.Blocked, b)
				added = append(added, b)
			}
		}
		sort.Strings(sec.Blocked)
		srv.save()
		s.SendElem(iqResult(el, s.bare()))
		srv.blockingPush(s.user, "block", added)
		for _, b := range added {
			srv.hidePresences(u, b)
		}
	case q.Name == "unblock" && typ == "set":
		items := blockItems(q)
		removed := items
		if len(items) == 0 { // everything
			removed = sec.Blocked
			sec.Blocked = nil
		} else {
			keep := sec.Blocked[:0]
			for _, b := range sec.Blocked {
				if !contains(items, b) {
					keep = append(keep, b)
				}
			}
			sec.Blocked = keep
		}
		srv.save()
		s.SendElem(iqResult(el, s.bare()))
		srv.blockingPush(s.user, "unblock", items)
		for _, b := range removed {
			srv.showPresencesAgain(u, b)
		}
	default:
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
	}
}

// blockingPush tells the user's connections that asked for the list (XEP-0191 pushes).
func (srv *Server) blockingPush(user, what string, items []string) {
	q := E(what, nsBlocking)
	for _, b := range items {
		q.Add(E("item", nsBlocking, "jid", b))
	}
	for _, r := range srv.resources(user + "@" + srv.domain) {
		if r.blockingAsked {
			r.SendElem(E("iq", nsClient, "type", "set", "id", "push"+randID(), "to", r.full()).Add(q.Copy()))
		}
	}
}

// hidePresences: the blocked address appears offline to the user, and the user to it.
func (srv *Server) hidePresences(u *User, blocked string) {
	me := u.Name + "@" + srv.domain
	bj := ParseJID(blocked)
	if bj.Local == "" {
		return // whole domain: presences stop from now on
	}
	for _, r := range srv.resources(me) {
		r.SendElem(E("presence", nsClient, "type", "unavailable", "from", blocked, "to", r.full()))
	}
	if bj.Domain == srv.domain {
		for _, r := range srv.availableResources(blocked) {
			for _, mine := range srv.availableResources(me) {
				r.SendElem(E("presence", nsClient, "type", "unavailable", "from", mine.full(), "to", r.full()))
			}
		}
	} else if srv.s2s != nil {
		for _, mine := range srv.availableResources(me) {
			srv.s2s.route(E("presence", nsClient, "type", "unavailable", "from", mine.full(), "to", blocked))
		}
	}
}

// showPresencesAgain after unblocking: presences are exchanged again where the friendship allows.
func (srv *Server) showPresencesAgain(u *User, unblocked string) {
	me := u.Name + "@" + srv.domain
	it := u.Roster[unblocked]
	if it == nil {
		return
	}
	uj := ParseJID(unblocked)
	for _, mine := range srv.availableResources(me) {
		if it.Sub == "to" || it.Sub == "both" {
			if uj.Domain == srv.domain {
				srv.sendPresencesOf(unblocked, mine)
			} else if srv.s2s != nil {
				srv.s2s.route(E("presence", nsClient, "type", "probe", "from", me, "to", unblocked))
			}
		}
		if (it.Sub == "from" || it.Sub == "both") && mine.presence != nil {
			p := mine.presence.Copy()
			p.SetAttr("from", mine.full())
			if uj.Domain == srv.domain {
				for _, r := range srv.availableResources(unblocked) {
					q := p.Copy()
					q.SetAttr("to", r.full())
					r.SendElem(q)
				}
			} else if srv.s2s != nil {
				p.SetAttr("to", unblocked)
				srv.s2s.route(p)
			}
		}
	}
}

// blockedOutbound: the user sends something to an address they blocked → refused (not-acceptable).
func blockedError(el *Elem) *Elem {
	e := stanzaError(el, "cancel", "not-acceptable")
	if er := e.Child("error", ""); er != nil {
		er.Add(E("blocked", nsBlockingErrors))
	}
	return e
}
