package main

// Stream Management (XEP-0198): acknowledgements and resumption, for the XMPP applications on
// phones (Conversations, Monal, Siskin, Gajim…) and for our own application on WebSocket.
//
//   - the client sends <enable resume='true'/> after binding; both sides count the stanzas they
//     handled, ask (<r/>) and answer (<a h='…'/>);
//   - when the connection drops without a clean </stream:stream>, the session "hibernates" for
//     up to 5 minutes: it stays online, stanzas for it are kept; the application reconnects and
//     sends <resume previd='…' h='…'/> after logging in: it gets back the same resource, its rooms,
//     its presence, and every stanza it had not acknowledged;
//   - when nobody resumes in time, the session ends as usual; the messages it had not acknowledged
//     go to the other devices, or are kept for the next login (offline storage).
//   - messages arriving for a hibernating session trigger the push notifications (Web Push and
//     XEP-0357): the phone wakes up and resumes.

import (
	"log"
	"strconv"
	"strings"
	"time"
)

const (
	nsSM = "urn:xmpp:sm:3"
	// how long a session waits to be resumed (seconds); the client may ask for less
	smMaxResume = 300
	// stanzas kept for a session not acknowledging them (beyond: disconnected, like a full queue)
	smMaxUnacked = 5000
	// ask for an acknowledgement every so many stanzas sent
	smRequestEvery = 5
)

// smState: the counters of a session (guarded by Session.qmu).
type smState struct {
	enabled   bool
	resumable bool
	id        string
	max       int    // seconds of hibernation granted
	hIn       uint32 // stanzas received from the client and handled
	hOut      uint32 // stanzas sent to the client
	acked     uint32 // last count acknowledged by the client
	unacked   []string
	sinceReq  int
}

// isStanza: does this serialized element count for Stream Management?
func isStanza(x string) bool {
	for _, p := range []string{"<message", "<presence", "<iq"} {
		if strings.HasPrefix(x, p) && len(x) > len(p) && (x[len(p)] == ' ' || x[len(p)] == '>' || x[len(p)] == '/') {
			return true
		}
	}
	return false
}

// smOutgoing: called by Send with qmu held. Returns false when the stanza must not be written
// (session hibernating: kept for the resumption only).
func (s *Session) smOutgoing(x string) bool {
	if !s.sm.enabled || !isStanza(x) {
		return !s.detached
	}
	s.sm.hOut++
	s.sm.unacked = append(s.sm.unacked, x)
	if len(s.sm.unacked) > smMaxUnacked {
		// never acknowledged: the client is gone or broken
		s.sm.unacked = nil
		s.sm.resumable = false
		s.noResume.Store(true)
		if !s.detached {
			go s.ws.Close()
		}
		return false
	}
	if s.detached {
		return false
	}
	s.sm.sinceReq++
	if s.sm.sinceReq >= smRequestEvery {
		s.sm.sinceReq = 0
		s.queue = append(s.queue, x, "<r xmlns='"+nsSM+"'/>")
		s.qbytes += len(x) + 30
		s.qcond.Signal()
		return false // already queued, with the request after it
	}
	return true
}

// smAck: the client acknowledged h stanzas.
func (s *Session) smAck(h uint32) {
	s.qmu.Lock()
	defer s.qmu.Unlock()
	n := h - s.sm.acked // counters wrap at 2^32 (XEP-0198 §4)
	if n > uint32(len(s.sm.unacked)) {
		n = uint32(len(s.sm.unacked)) // more than sent: ignored rather than fatal
	}
	s.sm.unacked = append([]string(nil), s.sm.unacked[n:]...)
	s.sm.acked += n
}

// handleSM: <enable/>, <r/>, <a/> after binding. Returns false to end the session.
func (s *Session) handleSM(el *Elem) bool {
	switch el.Name {
	case "enable":
		s.qmu.Lock()
		already := s.sm.enabled
		s.qmu.Unlock()
		if already {
			s.Send("<failed xmlns='" + nsSM + "'><unexpected-request xmlns='" + nsStanzas + "'/></failed>")
			return true
		}
		resume := el.Attr("resume") == "true" || el.Attr("resume") == "1"
		max := smMaxResume
		if m, err := strconv.Atoi(el.Attr("max")); err == nil && m > 0 && m < max {
			max = m
		}
		s.srv.mu.Lock()
		s.qmu.Lock()
		s.sm = smState{enabled: true, resumable: resume, max: max}
		if resume {
			s.sm.id = randID() + randID()
			s.srv.smSessions[s.sm.id] = s
		}
		s.qmu.Unlock()
		s.srv.mu.Unlock()
		if resume {
			s.Send("<enabled xmlns='" + nsSM + "' id='" + s.sm.id + "' resume='true' max='" + strconv.Itoa(max) + "'/>")
		} else {
			s.Send("<enabled xmlns='" + nsSM + "'/>")
		}
	case "r":
		s.qmu.Lock()
		h := s.sm.hIn
		on := s.sm.enabled
		s.qmu.Unlock()
		if on {
			s.Send("<a xmlns='" + nsSM + "' h='" + strconv.FormatUint(uint64(h), 10) + "'/>")
		}
	case "a":
		h, err := strconv.ParseUint(el.Attr("h"), 10, 32)
		if err != nil {
			s.streamError("invalid-xml")
			return false
		}
		s.smAck(uint32(h))
	case "resume":
		s.Send("<failed xmlns='" + nsSM + "'><unexpected-request xmlns='" + nsStanzas + "'/></failed>")
	}
	return true
}

// smCounted: one stanza from the client was handled.
func (s *Session) smCounted() {
	s.qmu.Lock()
	if s.sm.enabled {
		s.sm.hIn++
	}
	s.qmu.Unlock()
}

// resume: <resume previd h/> on a new, authenticated connection (before binding). On success the
// old session takes this connection over; the reading loop continues with it (s.resumedInto).
func (s *Session) resume(el *Elem) {
	srv := s.srv
	fail := func(cond string) {
		s.Send("<failed xmlns='" + nsSM + "'><" + cond + " xmlns='" + nsStanzas + "'/></failed>")
	}
	h, err := strconv.ParseUint(el.Attr("h"), 10, 32)
	if err != nil {
		fail("bad-request")
		return
	}
	srv.mu.Lock()
	old := srv.smSessions[el.Attr("previd")]
	if old == nil || old.user != s.user || old.noResume.Load() {
		srv.mu.Unlock()
		fail("item-not-found")
		return
	}
	// the old connection may not know yet it is dead (phone changed network): it is replaced
	if !old.detached {
		old.detachLocked()
	}
	if old.hibernate != nil {
		old.hibernate.Stop()
		old.hibernate = nil
	}
	s.drain() // what this connection already queued (SASL success) is written first
	s.closeQueue()
	old.qmu.Lock()
	n := uint32(h) - old.sm.acked
	if n > uint32(len(old.sm.unacked)) {
		n = uint32(len(old.sm.unacked))
	}
	old.sm.unacked = old.sm.unacked[n:]
	old.sm.acked += n
	resend := append([]string(nil), old.sm.unacked...)
	old.ws, old.tcp, old.ip = s.ws, s.tcp, s.ip
	old.gen++
	old.detached = false
	old.queue = nil
	old.qbytes = 0
	old.qclosed = false
	old.sm.sinceReq = 0
	hIn := old.sm.hIn
	old.queue = append(old.queue, "<resumed xmlns='"+nsSM+"' h='"+strconv.FormatUint(uint64(hIn), 10)+"' previd='"+old.sm.id+"'/>")
	old.queue = append(old.queue, resend...)
	if len(resend) > 0 {
		old.queue = append(old.queue, "<r xmlns='"+nsSM+"'/>")
	}
	old.qmu.Unlock()
	s.boundFlag.Store(true) // this connection is no longer a login in progress
	s.resumedInto = old
	srv.mu.Unlock()
	go old.writer()
	log.Printf("session reprise : %s (%d stanza(s) renvoyée(s))", old.full(), len(resend))
}

// detachLocked: the connection is gone (or replaced); the session hibernates. Caller holds srv.mu.
func (s *Session) detachLocked() {
	s.qmu.Lock()
	s.detached = true
	s.queue = nil
	s.qbytes = 0
	s.qclosed = true // the writer of the dead connection stops
	s.qcond.Broadcast()
	s.qmu.Unlock()
	go s.ws.Close()
	if s.hibernate != nil {
		s.hibernate.Stop()
	}
	gen := s.gen
	max := s.sm.max
	s.hibernate = time.AfterFunc(time.Duration(max)*time.Second, func() {
		s.srv.mu.Lock()
		defer s.srv.mu.Unlock()
		if s.detached && s.gen == gen {
			s.srv.endSessionLocked(s)
		}
	})
}

// endSessionLocked: the session ends for good. Stanzas the client never acknowledged are not lost:
// messages go to the other devices of the account, or wait for the next login. Caller holds srv.mu.
func (srv *Server) endSessionLocked(s *Session) {
	if s.sm.id != "" && srv.smSessions[s.sm.id] == s {
		delete(srv.smSessions, s.sm.id)
	}
	if s.hibernate != nil {
		s.hibernate.Stop()
		s.hibernate = nil
	}
	s.qmu.Lock()
	unacked := s.sm.unacked
	s.sm.unacked = nil
	s.qmu.Unlock()
	srv.unbind(s)
	if len(unacked) > 0 && s.user != "" {
		srv.rescueUnacked(s, unacked)
	}
}

func (srv *Server) rescueUnacked(s *Session, unacked []string) {
	u := srv.store.Users[s.user]
	if u == nil {
		return
	}
	others := srv.attachedResources(s.bare())
	kept := 0
	for _, x := range unacked {
		el, err := ParseElem([]byte(x))
		if err != nil || el.Name != "message" {
			continue
		}
		typ := el.Attr("type")
		if (typ != "chat" && typ != "normal" && typ != "") || !hasContent(el) || el.Child("no-store", nsHints) != nil {
			continue // room messages are in the room's history; carbons, receipts…: not needed
		}
		if len(others) > 0 {
			for _, r := range others {
				m := el.Copy()
				m.SetAttr("to", r.full())
				r.SendElem(m)
			}
			continue
		}
		if el.Child("delay", nsDelay) == nil {
			el.Add(E("delay", nsDelay, "from", srv.domain, "stamp", time.Now().UTC().Format("2006-01-02T15:04:05.000Z")))
		}
		el.SetAttr("to", s.bare())
		u.Offline = append(u.Offline, el.String())
		kept++
	}
	if len(u.Offline) > 1000 {
		u.Offline = u.Offline[len(u.Offline)-1000:]
	}
	if kept > 0 {
		srv.save()
		log.Printf("session %s terminée sans reprise : %d message(s) gardé(s) pour la prochaine connexion", s.full(), kept)
	}
}

// attachedResources: available sessions with a live connection (not hibernating).
func (srv *Server) attachedResources(bare string) []*Session {
	var out []*Session
	for _, r := range srv.availableResources(bare) {
		if !r.detached {
			out = append(out, r)
		}
	}
	return out
}

// allHibernating: every session that received something is waiting to be resumed.
func allHibernating(list []*Session) bool {
	if len(list) == 0 {
		return false
	}
	for _, r := range list {
		if !r.detached {
			return false
		}
	}
	return true
}

// terminateLocked: close a session for good, even if it could be resumed (account kicked,
// password changed, address banned…). Caller holds srv.mu.
func (s *Session) terminateLocked() {
	s.noResume.Store(true)
	if s.detached {
		s.srv.endSessionLocked(s)
		return
	}
	go s.ws.Close()
}
