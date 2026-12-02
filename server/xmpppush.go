package main

// Push notifications of the XMPP applications (XEP-0357): Conversations, Monal, Siskin… register
// their push service ("app server", on another XMPP server) with
//   <iq type='set'><enable xmlns='urn:xmpp:push:0' jid='push.example' node='abc'>[options]</enable></iq>
// and, when a message, a call, a contact request… arrives while none of the account's devices is
// connected, this server publishes a notification to that service, which wakes the application on
// the phone (through Apple or Google). Our own application uses Web Push (webpush.go) instead.
//
// Privacy: by default the notification says only how many messages wait; the administration can
// add the sender, or the sender and the text (Administration → Paramètres généraux).
// The service is reached through the federation (it must be on.)

import (
	"log"
	"strconv"
	"strings"
	"time"
)

const (
	nsPush        = "urn:xmpp:push:0"
	nsPushSummary = "urn:xmpp:push:summary"
	nsPubsubOpts  = "http://jabber.org/protocol/pubsub#publish-options"
	// registrations kept per account (an application registers again at each start: same jid+node)
	maxXmppPushRegs = 10
)

// XmppPushReg: one application registered for push (kept in the account's security data).
type XmppPushReg struct {
	JID     string `json:"jid"`
	Node    string `json:"node"`
	Options string `json:"options,omitempty"` // the publish-options form given at registration (XML)
	Added   string `json:"added"`
}

// xmppPushOn: the service works only with the federation, and the administration can turn it off.
func (srv *Server) xmppPushOn() bool {
	return srv.s2s != nil && srv.setting("xmpp_push") != "0"
}

func (srv *Server) handleXmppPushIQ(s *Session, el *Elem, q *Elem) {
	if el.Attr("type") != "set" || (q.Name != "enable" && q.Name != "disable") {
		s.SendElem(stanzaError(el, "cancel", "bad-request"))
		return
	}
	if !srv.xmppPushOn() {
		s.SendElem(withErrorText(stanzaError(el, "cancel", "feature-not-implemented"), "Les notifications des applications XMPP ne sont pas disponibles sur ce serveur."))
		return
	}
	j := ParseJID(q.Attr("jid"))
	node := q.Attr("node")
	if j.Domain == "" || strings.ContainsAny(q.Attr("jid"), " <>\"'") || len(q.Attr("jid")) > 300 || len(node) > 300 {
		s.SendElem(stanzaError(el, "modify", "bad-request"))
		return
	}
	if srv.isLocalDomain(j.Domain) || srv.domainBlocked(j.Domain) {
		s.SendElem(stanzaError(el, "cancel", "not-allowed"))
		return
	}
	u := srv.store.Users[s.user]
	sec := u.sec()
	keep := sec.XmppPush[:0]
	for _, r := range sec.XmppPush {
		same := r.JID == j.String() && (node == "" && q.Name == "disable" || r.Node == node)
		if !same {
			keep = append(keep, r)
		}
	}
	sec.XmppPush = keep
	if q.Name == "enable" {
		if node == "" {
			s.SendElem(stanzaError(el, "modify", "bad-request"))
			return
		}
		reg := XmppPushReg{JID: j.String(), Node: node, Added: time.Now().UTC().Format(time.RFC3339)}
		if x := q.Child("x", nsData); x != nil {
			if opts := x.String(); len(opts) <= 4096 {
				reg.Options = opts
			}
		}
		sec.XmppPush = append(sec.XmppPush, reg)
		if len(sec.XmppPush) > maxXmppPushRegs {
			sec.XmppPush = sec.XmppPush[len(sec.XmppPush)-maxXmppPushRegs:]
		}
	}
	srv.save()
	s.SendElem(iqResult(el, s.bare()))
}

// xmppPushNotify: something arrived for an account with no device connected. Caller holds srv.mu.
func (srv *Server) xmppPushNotify(username string, p pushPayload) {
	u := srv.store.Users[username]
	if u == nil || u.Security == nil || len(u.Security.XmppPush) == 0 || !srv.xmppPushOn() {
		return
	}
	if len(srv.attachedResources(username+"@"+srv.domain)) > 0 { // hibernating sessions (XEP-0198) do not count

		return
	}
	bare := username + "@" + srv.domain
	now := time.Now()
	for _, reg := range u.Security.XmppPush {
		// a burst of messages: one notification per second and application is enough to wake it
		key := username + "\x00" + reg.JID + "\x00" + reg.Node
		if t, ok := srv.xpushLast[key]; ok && now.Sub(t) < time.Second {
			continue
		}
		srv.xpushLast[key] = now
		form := E("x", nsData, "type", "submit").Add(
			dataField("FORM_TYPE", "hidden", "", nsPushSummary),
			dataField("message-count", "text-single", "", strconv.Itoa(len(u.Offline)+1)))
		content := srv.setting("xmpp_push_content")
		if content == "sender" || content == "body" {
			if from := pushSender(p); from != "" {
				form.Add(dataField("last-message-sender", "jid-single", "", from))
			}
		}
		if content == "body" && p.Body != "" {
			form.Add(dataField("last-message-body", "text-single", "", truncate(p.Body, 140)))
		}
		if p.Type == "call" {
			form.Add(dataField("last-message-priority", "text-single", "", "high"))
		}
		publish := E("publish", nsPubsub, "node", reg.Node).Add(E("item", nsPubsub).Add(E("notification", nsPush).Add(form)))
		ps := E("pubsub", nsPubsub).Add(publish)
		if reg.Options != "" {
			if opts, err := ParseElem([]byte(reg.Options)); err == nil && opts.Name == "x" && opts.NS == nsData {
				ps.Add(E("publish-options", nsPubsub).Add(opts))
			}
		}
		id := "xpush-" + randID()
		srv.xpushPending[id] = xpushWait{user: username, jid: reg.JID, node: reg.Node, at: now}
		srv.s2s.route(E("iq", nsClient, "type", "set", "id", id, "from", bare, "to", reg.JID).Add(ps))
	}
	// forget old answers never received
	for id, w := range srv.xpushPending {
		if now.Sub(w.at) > 5*time.Minute {
			delete(srv.xpushPending, id)
		}
	}
	for k, t := range srv.xpushLast {
		if now.Sub(t) > time.Minute {
			delete(srv.xpushLast, k)
		}
	}
}

type xpushWait struct {
	user, jid, node string
	at              time.Time
}

// xmppPushAnswer: the push service answered. An error that will not change (unknown node, refused)
// removes the registration, as XEP-0357 suggests; a temporary one is kept. Caller holds srv.mu.
func (srv *Server) xmppPushAnswer(el *Elem) bool {
	id := el.Attr("id")
	w, ok := srv.xpushPending[id]
	if !ok {
		return false
	}
	delete(srv.xpushPending, id)
	if el.Attr("type") != "error" || ParseJID(el.Attr("from")).String() != w.jid {
		return true
	}
	er := el.Child("error", "")
	if er == nil || er.Attr("type") == "wait" {
		return true
	}
	u := srv.store.Users[w.user]
	if u == nil || u.Security == nil {
		return true
	}
	keep := u.Security.XmppPush[:0]
	for _, r := range u.Security.XmppPush {
		if r.JID != w.jid || r.Node != w.node {
			keep = append(keep, r)
		}
	}
	if len(keep) != len(u.Security.XmppPush) {
		u.Security.XmppPush = keep
		srv.save()
		log.Printf("notifications XMPP : %s refuse les notifications de %s, inscription retirée", w.jid, w.user)
	}
	return true
}

// pushSender: who the notification is about (a person, or a room).
func pushSender(p pushPayload) string {
	for _, pre := range []string{"dm:", "room:", "contact:", "invite:"} {
		if strings.HasPrefix(p.Tag, pre) {
			return strings.TrimPrefix(p.Tag, pre)
		}
	}
	return strings.TrimPrefix(strings.TrimPrefix(p.URL, "/#dm:"), "/") // a call: /#dm:caller
}
