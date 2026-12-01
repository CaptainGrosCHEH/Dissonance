package main

// Message archives (XEP-0313): filters (with, start, end, full-text search) and RSM paging.
//
// JSON storage keeps the archives in memory. SQL storage keeps only the messages not yet
// written plus, for rooms, a short tail for the join history: queries run in the database.

import (
	"log"
	"strconv"
	"strings"
	"time"
)

const (
	nsFulltext = "urn:xmpp:fulltext:0"
	// SQL: room messages kept in memory for the history sent on join
	roomTail = 200
)

type mamFilter struct {
	Room       bool
	With, Nick string // user archive: peer bare JID; room: author bare JID and/or nick
	Terms      []string
	Start, End string // stamps, inclusive
	IDs        []string
}

type mamPaging struct {
	Max           int
	Before, After *string
}

type mamPage struct {
	Items    []ArchivedMsg
	Count    int
	First    int
	Complete bool
}

// foldText: lower case without accents, for searching.
var foldReplacer = strings.NewReplacer(
	"à", "a", "á", "a", "â", "a", "ä", "a", "ã", "a", "å", "a",
	"é", "e", "è", "e", "ê", "e", "ë", "e",
	"í", "i", "ì", "i", "î", "i", "ï", "i",
	"ó", "o", "ò", "o", "ô", "o", "ö", "o", "õ", "o",
	"ú", "u", "ù", "u", "û", "u", "ü", "u",
	"ý", "y", "ÿ", "y", "ç", "c", "ñ", "n", "œ", "oe", "æ", "ae", "ß", "ss",
	"’", "'",
)

func foldText(s string) string { return foldReplacer.Replace(strings.ToLower(s)) }

// archiveText: what is searchable in a message (its text; nothing for encrypted messages,
// whose body is only a fallback notice).
func archiveText(el *Elem) string {
	for _, c := range el.Children {
		if c.Name == "encrypted" || (c.Name == "retract" && c.NS == nsRetract) || (c.Name == "retracted" && c.NS == nsRetract) {
			return ""
		}
	}
	return foldText(stripFallback(el, el.ChildText("body", nsClient), nsReply, nsRetract))
}

// backfillArchived fills the fields added in version 1.9 (search text, stanza id, 1:1 author).
func backfillArchived(m *ArchivedMsg, user bool) {
	if m.Text != "" && m.MsgID != "" && (m.From != "" || !user) {
		return
	}
	el, err := ParseElem([]byte(m.XML))
	if err != nil {
		return
	}
	if m.Text == "" {
		m.Text = archiveText(el)
	}
	if m.MsgID == "" {
		m.MsgID = el.Attr("id")
	}
	if m.From == "" && user {
		m.From = ParseJID(el.Attr("from")).Bare()
	}
}

func archiveTextXML(x string) string {
	el, err := ParseElem([]byte(x))
	if err != nil {
		return ""
	}
	return archiveText(el)
}

// parseMAMQuery reads the data form and RSM set of a MAM query.
func parseMAMQuery(q *Elem, room bool) (mamFilter, mamPaging) {
	f := mamFilter{Room: room}
	stamp := func(v string, end bool) string {
		t, err := time.Parse(time.RFC3339, strings.TrimSpace(v))
		if err != nil {
			return ""
		}
		if end && t.Nanosecond() == 0 {
			t = t.Add(999 * time.Millisecond)
		}
		return t.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	if x := q.Child("x", nsData); x != nil {
		for _, fld := range x.Children {
			v := fld.ChildText("value", nsData)
			switch fld.Attr("var") {
			case "with":
				j := ParseJID(v)
				if room {
					f.Nick = j.Resource
					if j.Resource == "" {
						f.With = j.Bare()
					}
				} else {
					f.With = j.Bare()
				}
			case "start":
				f.Start = stamp(v, false)
			case "end":
				f.End = stamp(v, true)
			case "{" + nsFulltext + "}fulltext", "fulltext":
				for _, t := range strings.Fields(foldText(v)) {
					if len(f.Terms) < 8 {
						f.Terms = append(f.Terms, t)
					}
				}
			case "ids":
				for _, vv := range fld.Children {
					if vv.Name == "value" && len(f.IDs) < 200 {
						f.IDs = append(f.IDs, strings.TrimSpace(vv.Text))
					}
				}
			}
		}
	}
	p := mamPaging{Max: 50}
	if set := q.Child("set", nsRSM); set != nil {
		if v := set.ChildText("max", nsRSM); v != "" {
			p.Max, _ = strconv.Atoi(v)
		}
		if b := set.Child("before", nsRSM); b != nil {
			t := strings.TrimSpace(b.Text)
			p.Before = &t
		}
		if a := set.Child("after", nsRSM); a != nil {
			t := strings.TrimSpace(a.Text)
			p.After = &t
		}
	}
	if p.Max < 0 || p.Max > 200 {
		p.Max = 200
	}
	return f, p
}

func (f *mamFilter) match(m *ArchivedMsg) bool {
	if f.Room {
		if f.With != "" && m.From != f.With {
			return false
		}
		if f.Nick != "" && m.Nick != f.Nick {
			return false
		}
	} else if f.With != "" && m.With != f.With {
		return false
	}
	if f.Start != "" && m.Stamp < f.Start {
		return false
	}
	if f.End != "" && m.Stamp > f.End {
		return false
	}
	if len(f.IDs) > 0 {
		ok := false
		for _, id := range f.IDs {
			if id == m.ID {
				ok = true
				break
			}
		}
		if !ok {
			return false
		}
	}
	for _, t := range f.Terms {
		if !strings.Contains(m.Text, t) {
			return false
		}
	}
	return true
}

// queryMemory pages through an in-memory archive. ok=false: the RSM id is unknown.
func queryMemory(list []ArchivedMsg, f mamFilter, p mamPaging) (page mamPage, ok bool) {
	pos := func(id string) int {
		for i := range list {
			if list[i].ID == id {
				return i
			}
		}
		return -1
	}
	var idx []int // positions of matching messages
	for i := range list {
		if f.match(&list[i]) {
			idx = append(idx, i)
		}
	}
	page.Count = len(idx)
	start, end := 0, len(idx)
	switch {
	case p.After != nil && *p.After != "":
		a := pos(*p.After)
		if a < 0 {
			return page, false
		}
		start = len(idx)
		for k, i := range idx {
			if i > a {
				start = k
				break
			}
		}
		if start+p.Max < end {
			end = start + p.Max
		}
		page.Complete = end == len(idx)
	case p.Before != nil:
		if *p.Before != "" {
			b := pos(*p.Before)
			if b < 0 {
				return page, false
			}
			end = 0
			for k, i := range idx {
				if i < b {
					end = k + 1
				}
			}
		}
		if end-p.Max > 0 {
			start = end - p.Max
		}
		page.Complete = start == 0
	default:
		if start+p.Max < end {
			end = start + p.Max
		}
		page.Complete = end == len(idx)
	}
	for _, i := range idx[start:end] {
		page.Items = append(page.Items, list[i])
	}
	page.First = start
	return page, true
}

// flushStore writes pending changes now (before a database query). Caller holds srv.mu.
func (srv *Server) flushStore() {
	if srv.saveTimer != nil {
		srv.saveTimer.Stop()
		srv.saveTimer = nil
		if err := srv.store.Save(); err != nil {
			log.Printf("store save: %v", err)
		}
	}
}

// archiveQuery answers a MAM query on an archive (owner "user:NAME" or "room:NAME"; mem is
// its in-memory list). With SQL storage the query runs outside the server lock. Caller holds srv.mu.
func (srv *Server) archiveQuery(s *Session, el, q *Elem, owner, archiveJID string, mem []ArchivedMsg, room, inMemory bool) {
	f, p := parseMAMQuery(q, room)
	queryID := q.Attr("queryid")
	if srv.store.sql == nil || inMemory {
		page, ok := queryMemory(mem, f, p)
		srv.sendMAMPage(s, el, queryID, archiveJID, page, ok)
		return
	}
	srv.flushStore()
	db := srv.store.sql
	go func() {
		page, ok, err := db.QueryArchive(owner, f, p)
		if err != nil {
			log.Printf("archive query: %v", err)
			s.SendElem(mucErr(archiveJID, el, "wait", "internal-server-error"))
			return
		}
		srv.sendMAMPage(s, el, queryID, archiveJID, page, ok)
	}()
}

func (srv *Server) sendMAMPage(s *Session, el *Elem, queryID, archiveJID string, page mamPage, ok bool) {
	if !ok {
		s.SendElem(mucErr(archiveJID, el, "cancel", "item-not-found"))
		return
	}
	to := s.full()
	for _, m := range page.Items {
		inner, err := ParseElem([]byte(m.XML))
		if err != nil {
			continue
		}
		s.SendElem(E("message", nsClient, "from", archiveJID, "to", to, "id", randID()).Add(
			E("result", nsMAM, "queryid", queryID, "id", m.ID).Add(
				E("forwarded", nsForward).Add(E("delay", nsDelay, "stamp", m.Stamp), inner))))
	}
	set := E("set", nsRSM).Add(E("count", nsRSM).T(strconv.Itoa(page.Count)))
	if len(page.Items) > 0 {
		set.Add(E("first", nsRSM, "index", strconv.Itoa(page.First)).T(page.Items[0].ID), E("last", nsRSM).T(page.Items[len(page.Items)-1].ID))
	}
	fin := E("fin", nsMAM, "queryid", queryID)
	if page.Complete {
		fin.SetAttr("complete", "true")
	}
	s.SendElem(iqResult(el, archiveJID).Add(fin.Add(set)))
}

// mamForm: the fields a client may use (XEP-0313 §6.1, with full-text search).
func mamForm() *Elem {
	return E("x", nsData, "type", "form").Add(
		dataField("FORM_TYPE", "hidden", "", nsMAM),
		dataField("with", "jid-single", "Avec"),
		dataField("start", "text-single", "Depuis"),
		dataField("end", "text-single", "Jusqu'à"),
		dataField("{"+nsFulltext+"}fulltext", "text-single", "Texte"),
	)
}

// archiveCounts: number of archived messages per owner ("user:x", "room:y").
func (srv *Server) archiveCounts() map[string]int {
	out := map[string]int{}
	if srv.store.sql != nil {
		srv.flushStore()
		if m, err := srv.store.sql.ArchiveCounts(); err == nil {
			return m
		} else {
			log.Printf("archive counts: %v", err)
		}
	}
	for n, u := range srv.store.Users {
		out["user:"+n] = len(u.Archive)
	}
	for n, r := range srv.store.Rooms {
		out["room:"+n] = len(r.History)
	}
	return out
}

// appendRoomHistory adds a message to a room archive (bounded in memory).
func appendArchiveList(list []ArchivedMsg, m ArchivedMsg, capacity int) []ArchivedMsg {
	list = append(list, m)
	if len(list) > capacity {
		list = append(list[:0:0], list[len(list)-capacity:]...)
	}
	return list
}

func (srv *Server) intSetting(name string, def int) int {
	if v, err := strconv.Atoi(srv.setting(name)); err == nil && v >= 0 {
		return v
	}
	return def
}

// archiveCap: messages kept per archive (administration: archive_user_max / archive_room_max).
func (srv *Server) archiveCap(room bool) int {
	if room {
		if n := srv.intSetting("archive_room_max", maxRoomHistory); n > 0 {
			return n
		}
		return maxRoomHistory
	}
	if n := srv.intSetting("archive_user_max", maxUserArchive); n > 0 {
		return n
	}
	return maxUserArchive
}

// purgeArchives applies the retention (administration: archive_days, 0 = forever). Caller holds srv.mu.
func (srv *Server) purgeArchives() {
	days := srv.intSetting("archive_days", 0)
	if days <= 0 {
		return
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -days).Format("2006-01-02T15:04:05.000Z")
	drop := func(list []ArchivedMsg) []ArchivedMsg {
		i := 0
		for i < len(list) && list[i].Stamp < cutoff {
			i++
		}
		if i == 0 {
			return list
		}
		return append(list[:0:0], list[i:]...)
	}
	for _, u := range srv.store.Users {
		u.Archive = drop(u.Archive)
	}
	for _, r := range srv.store.Rooms {
		r.History = drop(r.History)
	}
	if srv.store.sql != nil {
		srv.flushStore()
		db := srv.store.sql
		go func() {
			if n, err := db.PurgeArchive(cutoff); err != nil {
				log.Printf("rétention des archives : %v", err)
			} else if n > 0 {
				log.Printf("rétention des archives : %d messages de plus de %d jours supprimés", n, days)
			}
		}()
	} else {
		srv.save()
	}
}

// maintenance runs periodic tasks (archive retention…).
func (srv *Server) maintenance() {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for i := 0; ; i++ {
		srv.mu.Lock()
		if i%60 == 0 {
			srv.purgeArchives()
			srv.purgeUploads()
			srv.purgeUnverified()
			srv.purgeSeen()
		}
		srv.flushStats()
		srv.expireMutes()
		srv.mu.Unlock()
		if i%10 == 0 {
			srv.limits.cleanup(2 * time.Hour)
		}
		<-t.C
	}
}
