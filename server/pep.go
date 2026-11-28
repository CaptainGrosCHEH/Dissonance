package main

// Personal Eventing Protocol (XEP-0163), minimal: publish / retract / retrieve on one's own
// account, with publish-options for access_model and max_items. Used for XEP-0402 bookmarks
// (the format of Conversations, Gajim, Dino…) and later for avatars and nicknames.
// Also: per-user message archive (XEP-0313) for 1:1 chats.

import (
	"strconv"
	"time"
)

const (
	nsPubsub       = "http://jabber.org/protocol/pubsub"
	nsPubsubEvent  = "http://jabber.org/protocol/pubsub#event"
	nsPubsubOwner  = "http://jabber.org/protocol/pubsub#owner"
	nsPubsubErrs   = "http://jabber.org/protocol/pubsub#errors"
	maxUserArchive = 20000
)

type PepItem struct {
	ID  string `json:"id"`
	XML string `json:"xml"`
}

type PepNode struct {
	Items    []PepItem `json:"items"`
	Access   string    `json:"access"`   // presence (default), open, whitelist
	MaxItems int       `json:"maxItems"` // 0 = unlimited
}

var pepFeatures = []string{
	nsPubsub, nsPubsub + "#publish", nsPubsub + "#publish-options", nsPubsub + "#retract-items",
	nsPubsub + "#retrieve-items", nsPubsub + "#persistent-items", nsPubsub + "#auto-create",
	nsPubsub + "#access-presence", nsPubsub + "#access-whitelist", nsPubsub + "#access-open",
	nsPubsub + "#item-ids", nsMAM,
}

func pubsubErr(el *Elem, errType, cond, psCond string) *Elem {
	e := stanzaError(el, errType, cond)
	if psCond != "" {
		e.Child("error", nsClient).Add(E(psCond, nsPubsubErrs))
	}
	return e
}

func parsePublishOptions(ps *Elem) (access string, maxItems int, maxSet bool) {
	po := ps.Child("publish-options", nsPubsub)
	if po == nil {
		return
	}
	x := po.Child("x", nsData)
	if x == nil {
		return
	}
	for _, f := range x.Children {
		v := f.ChildText("value", nsData)
		switch f.Attr("var") {
		case "pubsub#access_model":
			access = v
		case "pubsub#max_items":
			maxSet = true
			if v != "max" {
				maxItems, _ = strconv.Atoi(v)
			}
		}
	}
	return
}

// pepAudience: who receives notifications for a node of user u.
func (srv *Server) pepAudience(u *User, n *PepNode) []*Session {
	bare := u.Name + "@" + srv.domain
	out := append([]*Session(nil), srv.availableResources(bare)...)
	if n.Access == "presence" || n.Access == "open" {
		for _, jid := range srv.contactsWithSub(u, "from", "both") {
			out = append(out, srv.availableResources(jid)...)
		}
	}
	return out
}

func (srv *Server) pepNotify(u *User, node string, n *PepNode, inner *Elem) {
	bare := u.Name + "@" + srv.domain
	for _, r := range srv.pepAudience(u, n) {
		r.SendElem(E("message", nsClient, "from", bare, "to", r.full(), "type", "headline", "id", randID()).Add(
			E("event", nsPubsubEvent).Add(E("items", nsPubsubEvent, "node", node).Add(inner.Copy()))))
	}
}

func itemsElem(node string, n *PepNode, ids map[string]bool, max int) *Elem {
	items := E("items", nsPubsub, "node", node)
	list := n.Items
	if max > 0 && len(list) > max {
		list = list[len(list)-max:]
	}
	for _, it := range list {
		if ids != nil && !ids[it.ID] {
			continue
		}
		item := E("item", nsPubsub, "id", it.ID)
		if p, err := ParseElem([]byte(it.XML)); err == nil {
			item.Add(p)
		}
		items.Add(item)
	}
	return items
}

// handlePubsubOwn: pubsub requests addressed to one's own account.
func (srv *Server) handlePubsubOwn(s *Session, el *Elem, ps *Elem) {
	u := srv.store.Users[s.user]
	typ := el.Attr("type")
	res := iqResult(el, "").DelAttr("from")
	if typ == "get" {
		it := ps.Child("items", nsPubsub)
		if it == nil {
			s.SendElem(pubsubErr(el, "cancel", "feature-not-implemented", "unsupported"))
			return
		}
		node := it.Attr("node")
		n := u.Pep[node]
		if n == nil {
			s.SendElem(stanzaError(el, "cancel", "item-not-found"))
			return
		}
		var ids map[string]bool
		for _, c := range it.Children {
			if c.Name == "item" {
				if ids == nil {
					ids = map[string]bool{}
				}
				ids[c.Attr("id")] = true
			}
		}
		max, _ := strconv.Atoi(it.Attr("max_items"))
		s.SendElem(res.Add(E("pubsub", nsPubsub).Add(itemsElem(node, n, ids, max))))
		return
	}
	if pub := ps.Child("publish", nsPubsub); pub != nil {
		node := pub.Attr("node")
		item := pub.Child("item", nsPubsub)
		if node == "" || item == nil || len(item.Children) != 1 {
			s.SendElem(pubsubErr(el, "modify", "bad-request", "item-required"))
			return
		}
		access, maxItems, maxSet := parsePublishOptions(ps)
		if u.Pep == nil {
			u.Pep = map[string]*PepNode{}
		}
		n := u.Pep[node]
		if n == nil {
			n = &PepNode{Access: "presence", MaxItems: 1}
			u.Pep[node] = n
		}
		if access != "" {
			if access != "presence" && access != "open" && access != "whitelist" {
				s.SendElem(pubsubErr(el, "modify", "conflict", "precondition-not-met"))
				return
			}
			n.Access = access
		}
		if maxSet {
			n.MaxItems = maxItems
		}
		id := item.Attr("id")
		if id == "" {
			id = randID()
		}
		payload := item.Children[0].String()
		kept := n.Items[:0]
		for _, it := range n.Items {
			if it.ID != id {
				kept = append(kept, it)
			}
		}
		n.Items = append(kept, PepItem{ID: id, XML: payload})
		if n.MaxItems > 0 && len(n.Items) > n.MaxItems {
			n.Items = n.Items[len(n.Items)-n.MaxItems:]
		}
		srv.save()
		s.SendElem(res.Add(E("pubsub", nsPubsub).Add(E("publish", nsPubsub, "node", node).Add(E("item", nsPubsub, "id", id)))))
		ev := E("item", nsPubsubEvent, "id", id)
		ev.Children = []*Elem{item.Children[0].Copy()}
		srv.pepNotify(u, node, n, ev)
		return
	}
	if ret := ps.Child("retract", nsPubsub); ret != nil {
		node := ret.Attr("node")
		n := u.Pep[node]
		if n == nil {
			s.SendElem(stanzaError(el, "cancel", "item-not-found"))
			return
		}
		var gone []string
		for _, c := range ret.Children {
			if c.Name != "item" {
				continue
			}
			kept := n.Items[:0]
			for _, it := range n.Items {
				if it.ID == c.Attr("id") {
					gone = append(gone, it.ID)
				} else {
					kept = append(kept, it)
				}
			}
			n.Items = kept
		}
		srv.save()
		s.SendElem(res)
		if v := ret.Attr("notify"); v == "true" || v == "1" {
			for _, id := range gone {
				srv.pepNotify(u, node, n, E("retract", nsPubsubEvent, "id", id))
			}
		}
		return
	}
	s.SendElem(pubsubErr(el, "cancel", "feature-not-implemented", "unsupported"))
}

// handlePubsubForeign: a contact reading someone's PEP node.
func (srv *Server) handlePubsubForeign(s *Session, el *Elem, ps *Elem, owner *User) {
	it := ps.Child("items", nsPubsub)
	if el.Attr("type") != "get" || it == nil {
		s.SendElem(stanzaError(el, "auth", "forbidden"))
		return
	}
	n := owner.Pep[it.Attr("node")]
	allowed := false
	if n != nil {
		switch n.Access {
		case "open":
			allowed = true
		case "presence":
			if ri := owner.Roster[s.bare()]; ri != nil && (ri.Sub == "from" || ri.Sub == "both") {
				allowed = true
			}
		}
	}
	if !allowed { // don't reveal private nodes
		s.SendElem(stanzaError(el, "cancel", "item-not-found"))
		return
	}
	var ids map[string]bool
	for _, c := range it.Children {
		if c.Name == "item" {
			if ids == nil {
				ids = map[string]bool{}
			}
			ids[c.Attr("id")] = true
		}
	}
	max, _ := strconv.Atoi(it.Attr("max_items"))
	s.SendElem(iqResult(el, owner.Name+"@"+srv.domain).Add(E("pubsub", nsPubsub).Add(itemsElem(it.Attr("node"), n, ids, max))))
}

// ---------- 1:1 archive (XEP-0313) ----------

func archivable(el *Elem) bool {
	t := el.Attr("type")
	return (t == "chat" || t == "normal" || t == "") && hasContent(el) &&
		el.Child("no-store", nsHints) == nil && el.Child("no-permanent-store", nsHints) == nil
}

const nsReactions = "urn:xmpp:reactions:0"

// hasContent: a message worth keeping (archive, offline storage): a text, or reactions (XEP-0444).
func hasContent(el *Elem) bool {
	return el.Child("body", nsClient) != nil || el.Child("reactions", nsReactions) != nil
}

// archiveChat stores a 1:1 message in the archives of both local parties; returns the archive id.
func (srv *Server) archiveChat(el *Elem, from, to JID) string {
	id := randID()
	stamp := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	raw := el.Copy()
	raw.RemoveChildren("stanza-id", nsSID)
	srv.chatEdits(el, from, to)
	xml := raw.String()
	text := archiveText(raw)
	for _, side := range []struct{ owner, with JID }{{from, to}, {to, from}} {
		if side.owner.Domain != srv.domain {
			continue
		}
		u := srv.store.Users[side.owner.Local]
		if u == nil {
			continue
		}
		u.Archive = appendArchiveList(u.Archive, ArchivedMsg{ID: id, Stamp: stamp, With: side.with.Bare(), From: from.Bare(), MsgID: el.Attr("id"), XML: xml, Text: text}, srv.archiveCap(false))
	}
	srv.save()
	return id
}

func (srv *Server) handleUserMAM(s *Session, el *Elem, q *Elem) {
	u := srv.store.Users[s.user]
	srv.archiveQuery(s, el, q, "user:"+s.user, s.bare(), u.Archive, false, false)
}
