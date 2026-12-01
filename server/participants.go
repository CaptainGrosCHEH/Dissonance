// Participants of public rooms: the people who joined a room are remembered (nick, last visit),
// so the member list can show them as "offline" when they are not connected — like private
// groups, whose members are known by their affiliation.
//
//	<participants xmlns='urn:xmppchat:room:0'/> (get, to the room): the list, for its occupants;
//	<forget xmlns='urn:xmppchat:room:0'/> (set): "I leave this room for good" (Quitter le salon).
//
// Kicked and banned people are removed, and so are, if the administration chose it
// ("participants_days": 7, 30, 90, 180 or 365), those not seen for that long; "off" keeps the
// usual XMPP behaviour (only the people present are listed, nothing is remembered). At most 5000 people
// per room (the oldest visits go first).
package main

import (
	"sort"
	"strconv"
	"time"
)

const nsRoomPeople = "urn:xmppchat:room:0"

type SeenEntry struct {
	Nick string `json:"nick"`
	Last string `json:"last,omitempty"` // last time they left (RFC 3339); "" while present
}

// noteSeen: someone joined (left = false) or left the room. srv.mu held.
func (srv *Server) noteSeen(room *Room, bare, nick string, left bool) {
	if room.Config.MembersOnly || bare == "" || !room.Config.Persistent || srv.setting("participants_days") == "off" {
		return
	}
	if room.Seen == nil {
		room.Seen = map[string]*SeenEntry{}
	}
	e := room.Seen[bare]
	if e == nil && left { // forgot the room just before leaving it
		return
	}
	isNew := e == nil
	if isNew {
		e = &SeenEntry{}
		room.Seen[bare] = e
	}
	e.Nick = nick
	if left {
		e.Last = time.Now().UTC().Format(time.RFC3339)
	} else {
		e.Last = ""
	}
	if len(room.Seen) > 5000 {
		type kv struct{ k, last string }
		var all []kv
		for k, v := range room.Seen {
			if v.Last != "" {
				all = append(all, kv{k, v.Last})
			}
		}
		sort.Slice(all, func(i, j int) bool { return all[i].last < all[j].last })
		for i := 0; i < len(all) && len(room.Seen) > 5000; i++ {
			delete(room.Seen, all[i].k)
		}
	}
	if isNew {
		srv.save()
	}
}

func (srv *Server) forgetSeen(room *Room, bare string) {
	if room.Seen[bare] != nil {
		delete(room.Seen, bare)
		srv.save()
	}
}

// participantsIQ (srv.mu held). o: the occupant asking (nil if not in the room).
func (srv *Server) participantsIQ(s *Session, el, q *Elem, room *Room, o *Occupant) {
	roomJ := srv.roomJID(room)
	switch {
	case q.Name == "participants" && el.Attr("type") == "get":
		if o == nil && room.aff(s.bare()) == "" && !room.Config.Public {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		out := E("participants", nsRoomPeople)
		if srv.setting("participants_days") == "off" { // usual XMPP behaviour
			s.SendElem(iqResult(el, roomJ).Add(out))
			return
		}
		limit := srv.seenLimit()
		for bare, e := range room.Seen {
			if room.aff(bare) == "outcast" || (e.Last != "" && !limit.IsZero() && e.Last < limit.Format(time.RFC3339)) {
				continue
			}
			it := E("item", nsRoomPeople, "jid", bare, "nick", e.Nick)
			if e.Last != "" {
				it.SetAttr("last", e.Last)
			}
			out.Add(it)
		}
		s.SendElem(iqResult(el, roomJ).Add(out))
	case q.Name == "forget" && el.Attr("type") == "set":
		srv.forgetSeen(room, s.bare())
		s.SendElem(iqResult(el, roomJ))
	default:
		s.SendElem(mucErr(roomJ, el, "cancel", "feature-not-implemented"))
	}
}

// seenLimit: people last seen before this are no longer listed (zero = kept until they leave).
func (srv *Server) seenLimit() time.Time {
	days, _ := strconv.Atoi(srv.setting("participants_days")) // "off", "" or "0": no limit here
	if days <= 0 {
		return time.Time{}
	}
	return time.Now().UTC().Add(-time.Duration(days) * 24 * time.Hour)
}

// purgeSeen removes the people not seen for too long (hourly, srv.mu held).
func (srv *Server) purgeSeen() {
	off := srv.setting("participants_days") == "off"
	limit := srv.seenLimit()
	if limit.IsZero() && !off {
		return
	}
	cut, changed := limit.Format(time.RFC3339), false
	for _, room := range srv.store.Rooms {
		for bare, e := range room.Seen {
			if off || (e.Last != "" && e.Last < cut) {
				delete(room.Seen, bare)
				changed = true
			}
		}
	}
	if changed {
		srv.save()
	}
}
