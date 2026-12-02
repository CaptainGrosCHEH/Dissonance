package main

// Invitation links for members (like the invitations of the administration, abuse.go, but made by
// anyone with the right "invite" of the community, from a room): https://server/invite/CODE
//   - someone without an account: registration opens with the code, which also works when the
//     server only accepts invitations, or asks the question against robots;
//   - someone with an account: the room opens (a private group adds them as member).
// The code says which room, for how long and how many times (or without limit).

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const nsInvite = "urn:xmppchat:invite:0"

// at most so many links still valid per account (the administration has no limit)
const maxInvitesPerUser = 25

// inviteCode: 10 characters without look-alikes, easy to type from a screen.
func inviteCode() string {
	const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789"
	b := make([]byte, 10)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	for i := range b {
		b[i] = abc[int(b[i])%len(abc)]
	}
	return string(b)
}

func (srv *Server) inviteURL(token string) string { return srv.publicURL + "/invite/" + token }

func (inv *Invite) expired() bool {
	if inv.Expires == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339, inv.Expires)
	return err == nil && time.Now().After(t)
}

// valid: still usable by someone new (expired links and used-up ones are not).
func (inv *Invite) valid() bool { return !inv.expired() && (inv.Unlimited || inv.Uses > 0) }

func (srv *Server) findInvite(token string) (*Invite, []Invite) {
	list := srv.invites()
	for i := range list {
		if token != "" && list[i].Token == token {
			return &list[i], list
		}
	}
	return nil, list
}

// redeemInvite: an account with an account follows a link: one use counted (once per account),
// membership of a private group. Returns the room to open ("" = the server only).
func (srv *Server) redeemInvite(token, user string) (*Room, error) {
	inv, list := srv.findInvite(token)
	if inv == nil {
		return nil, userErr("Invitation introuvable : le lien a peut-être été supprimé.")
	}
	known := contains(inv.Used, user)
	if !known && !inv.valid() {
		return nil, userErr("Cette invitation a expiré ou a déjà servi.")
	}
	var room *Room
	if inv.Room != "" {
		room = srv.store.Rooms[inv.Room]
		if room == nil {
			return nil, userErr("Le salon de cette invitation n’existe plus.")
		}
		bare := user + "@" + srv.domain
		if room.aff(bare) == "outcast" {
			return nil, userErr("Vous êtes banni de ce salon.")
		}
		if room.Config.MembersOnly && room.aff(bare) == "none" {
			room.Affiliations[bare] = "member"
		}
	}
	if !known {
		if !inv.Unlimited {
			inv.Uses--
		}
		inv.Used = append(inv.Used, user)
		srv.saveInvites(list)
	}
	srv.save()
	return room, nil
}

func (srv *Server) inviteElem(inv Invite) *Elem {
	e := E("invite", nsInvite, "token", inv.Token, "url", srv.inviteURL(inv.Token), "by", inv.By, "created", inv.Created,
		"expires", inv.Expires, "uses", strconv.Itoa(inv.Uses), "used", strconv.Itoa(len(inv.Used)))
	if inv.Unlimited {
		e.SetAttr("unlimited", "1")
	}
	if inv.Room != "" {
		e.SetAttr("room", inv.Room+"@"+srv.mucDomain)
		if r := srv.store.Rooms[inv.Room]; r != nil {
			e.SetAttr("room-name", r.Config.Name)
		}
	}
	return e
}

func (srv *Server) mayInvite(user string) bool {
	return srv.userCan(user, "invite") || srv.can(user, "invites")
}

func (srv *Server) handleInviteIQ(s *Session, el *Elem, q *Elem) {
	typ := el.Attr("type")
	manager := srv.can(s.user, "invites") // sees and removes every link
	switch {
	case q.Name == "create" && typ == "set":
		if !srv.mayInvite(s.user) {
			s.SendElem(withErrorText(stanzaError(el, "auth", "forbidden"), "Vous n’avez pas la permission d’inviter des personnes."))
			return
		}
		if !srv.registrationOpen() {
			s.SendElem(withErrorText(stanzaError(el, "cancel", "not-allowed"), "Les inscriptions sont fermées sur ce serveur : les invitations ne permettent pas de créer un compte."))
			return
		}
		inv := Invite{Token: inviteCode(), Created: time.Now().UTC().Format(time.RFC3339), By: s.user}
		if r := ParseJID(q.Attr("room")); r.Local != "" {
			room := srv.store.Rooms[strings.ToLower(r.Local)]
			if room == nil || r.Domain != srv.mucDomain {
				s.SendElem(stanzaError(el, "cancel", "item-not-found"))
				return
			}
			a := room.aff(s.bare())
			if room.Config.MembersOnly && a != "owner" && a != "admin" && !room.Config.AllowInvites {
				s.SendElem(withErrorText(stanzaError(el, "auth", "forbidden"), "Seuls les responsables de ce groupe peuvent inviter."))
				return
			}
			if !room.Config.MembersOnly && !srv.roomCan(room, s.bare(), "view") {
				s.SendElem(withErrorText(stanzaError(el, "auth", "forbidden"), "Vous n’avez pas accès à ce salon."))
				return
			}
			if room.Config.MembersOnly && a == "none" {
				s.SendElem(withErrorText(stanzaError(el, "auth", "forbidden"), "Vous n’avez pas accès à ce salon."))
				return
			}
			inv.Room = room.Name
		}
		uses, _ := strconv.Atoi(q.Attr("uses"))
		switch {
		case uses <= 0:
			inv.Unlimited = true
		case uses > 1000:
			inv.Uses = 1000
		default:
			inv.Uses = uses
		}
		minutes, _ := strconv.Atoi(q.Attr("minutes"))
		if minutes > 0 {
			if minutes > 60*24*365 {
				minutes = 60 * 24 * 365
			}
			inv.Expires = time.Now().UTC().Add(time.Duration(minutes) * time.Minute).Format(time.RFC3339)
		}
		list := srv.invites()
		mine := 0
		kept := list[:0]
		for _, i := range list {
			if !i.valid() && i.By != "" && len(i.Used) == 0 && i.expired() {
				continue // expired links nobody used: tidied away
			}
			kept = append(kept, i)
			if i.By == s.user && i.valid() {
				mine++
			}
		}
		if mine >= maxInvitesPerUser && !manager {
			s.SendElem(withErrorText(stanzaError(el, "wait", "resource-constraint"), "Trop d’invitations encore valables : supprimez-en d’anciennes."))
			return
		}
		srv.saveInvites(append(kept, inv))
		srv.audit(s.user, "lien d’invitation créé"+map[bool]string{true: " pour #" + inv.Room, false: ""}[inv.Room != ""])
		s.SendElem(iqResult(el, srv.domain).Add(srv.inviteElem(inv)))

	case q.Name == "list" && typ == "get":
		out := E("invites", nsInvite)
		for _, inv := range srv.invites() {
			if inv.By == s.user || manager {
				out.Add(srv.inviteElem(inv))
			}
		}
		s.SendElem(iqResult(el, srv.domain).Add(out))

	case q.Name == "delete" && typ == "set":
		list := srv.invites()
		for i, inv := range list {
			if inv.Token == q.Attr("token") && (inv.By == s.user || manager) {
				srv.saveInvites(append(list[:i:i], list[i+1:]...))
				s.SendElem(iqResult(el, srv.domain))
				return
			}
		}
		s.SendElem(stanzaError(el, "cancel", "item-not-found"))

	case q.Name == "redeem" && typ == "set":
		room, err := srv.redeemInvite(q.Attr("token"), s.user)
		if err != nil {
			notFound := stanzaError(el, "cancel", "item-not-found")
			s.SendElem(withErrorText(notFound, err.Error()))
			return
		}
		res := E("redeemed", nsInvite)
		if room != nil {
			res.SetAttr("room", srv.roomJID(room)).SetAttr("name", room.Config.Name)
			if room.Config.MembersOnly {
				res.SetAttr("group", "1")
			}
		}
		s.SendElem(iqResult(el, srv.domain).Add(res))

	default:
		s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
	}
}

// GET /invite-info?code=…: what the login page shows before an account exists ("X invites you to
// #room on Server"). Only for valid codes; nothing about who already used them.
func (srv *Server) handleInviteInfo(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if srv.limits.count("invite-info:"+ip, time.Minute) >= 30 {
		http.Error(w, "Trop de demandes : réessayez dans une minute.", http.StatusTooManyRequests)
		return
	}
	srv.limits.record("invite-info:" + ip)
	code := r.URL.Query().Get("code")
	srv.mu.Lock()
	inv, _ := srv.findInvite(code)
	out := map[string]any{"valid": false}
	if inv != nil && inv.valid() {
		out = map[string]any{"valid": true, "server": srv.serverName(), "serverIcon": srv.serverIconURL(), "by": inv.By, "expires": inv.Expires, "registration": srv.registrationOpen()}
		if room := srv.store.Rooms[inv.Room]; inv.Room != "" && room != nil {
			out["room"] = srv.roomJID(room)
			out["roomName"] = room.Config.Name
			out["group"] = room.Config.MembersOnly
			if !room.Config.MembersOnly {
				out["roomDescription"] = room.Config.Desc
			}
		}
	}
	srv.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(out)
}

// /invite/CODE: the application, which then shows the invitation.
func (srv *Server) handleInviteLink(w http.ResponseWriter, r *http.Request) {
	code := strings.Trim(strings.TrimPrefix(r.URL.Path, "/invite/"), "/")
	if code == "" || len(code) > 64 || strings.ContainsAny(code, "?#&/ ") {
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}
	http.Redirect(w, r, "/?invite="+code, http.StatusFound)
}
