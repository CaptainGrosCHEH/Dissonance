package main

// Group voice/video relay ("salons vocaux").
//
// Browsers encode audio (Opus) and video (VP8) themselves with WebCodecs and send the encoded
// frames over a WebSocket; the relay forwards each frame to the other participants (SFU-like,
// no decoding). Access is granted by a one-time token obtained over XMPP from the MUC room,
// so only room occupants can join. Room occupants are told who is in the call through
// non-archived headline messages.
//
// Binary frame (both directions), 12-byte header then payload:
//   [0] kind 1=audio 2=video   [1] flags bit0=keyframe   [2:4] sender id (set by server)
//   [4:12] timestamp µs (int64, big endian)
// Control messages are JSON text frames.

import (
	"encoding/binary"
	"encoding/json"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	nsGroupCall      = "urn:xmppchat:groupcall:0"
	mediaHeaderSize  = 12
	mediaMaxFrame    = 512 << 10
	peerQueueSize    = 256
	keyRequestPeriod = 500 * time.Millisecond
	maxCallPeers     = 50
)

type callToken struct {
	room, user, nick string
	canSpeak         bool
	expires          time.Time
}

type CallPeer struct {
	ID     uint16 `json:"id"`
	Nick   string `json:"nick"`
	JID    string `json:"jid"`
	Audio  bool   `json:"audio"`
	Video  bool   `json:"video"`
	Screen bool   `json:"screen,omitempty"` // the video is a shared screen
	// may send audio and video (voice channel permissions, mutes); the relay drops the rest
	CanSpeak bool `json:"canSpeak"`
	room     *CallRoom
	ws       *WSConn
	out      chan peerOut
	needKey  map[uint16]bool // senders whose next keyframe we wait for (decoder resync)
	lastKey  time.Time       // last keyframe request sent to this peer as a sender
	closed   bool
}

type peerOut struct {
	text   string
	binary []byte
}

type CallRoom struct {
	jid    string
	peers  map[uint16]*CallPeer
	nextID uint16
}

type Relay struct {
	mu     sync.Mutex
	rooms  map[string]*CallRoom
	tokens map[string]*callToken
	srv    *Server
	// stage rooms: raised hands (in order) and people given the floor, by room JID
	stage map[string]*stageState
}

type stageState struct {
	hands    []stageHand
	speakers map[string]bool
}

type stageHand struct{ JID, Nick string }

// stageOf: the stage state of a room (created when needed; r.mu held).
func (r *Relay) stageOf(roomJ string) *stageState {
	st := r.stage[roomJ]
	if st == nil {
		st = &stageState{speakers: map[string]bool{}}
		r.stage[roomJ] = st
	}
	return st
}

func (r *Relay) isSpeaker(roomJ, bare string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	st := r.stage[roomJ]
	return st != nil && st.speakers[bare]
}

// setHand raises or lowers a hand; false when nothing changed.
func (r *Relay) setHand(roomJ, bare, nick string, up bool) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	st := r.stageOf(roomJ)
	for i, h := range st.hands {
		if h.JID == bare {
			if up {
				return false
			}
			st.hands = append(st.hands[:i:i], st.hands[i+1:]...)
			return true
		}
	}
	if !up || len(st.hands) >= 200 {
		return false
	}
	st.hands = append(st.hands, stageHand{bare, nick})
	return true
}

// setSpeaker gives or takes the floor (the hand goes down either way).
func (r *Relay) setSpeaker(roomJ, bare string, allow bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	st := r.stageOf(roomJ)
	if allow {
		st.speakers[bare] = true
	} else {
		delete(st.speakers, bare)
	}
	for i, h := range st.hands {
		if h.JID == bare {
			st.hands = append(st.hands[:i:i], st.hands[i+1:]...)
			break
		}
	}
}

// forgetStage: someone left the call (no connection of theirs remains): hand and floor are gone (r.mu held).
func (r *Relay) forgetStage(roomJ, bare string, cr *CallRoom) {
	for _, p := range cr.peers {
		if p.JID == bare {
			return
		}
	}
	if st := r.stage[roomJ]; st != nil {
		delete(st.speakers, bare)
		for i, h := range st.hands {
			if h.JID == bare {
				st.hands = append(st.hands[:i:i], st.hands[i+1:]...)
				break
			}
		}
		if len(st.speakers) == 0 && len(st.hands) == 0 {
			delete(r.stage, roomJ)
		}
	}
}

// counts: calls in progress and people in them (administration).
func (r *Relay) counts() (calls, people int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, cr := range r.rooms {
		if len(cr.peers) > 0 {
			calls++
			people += len(cr.peers)
		}
	}
	return
}

func newRelay(srv *Server) *Relay {
	return &Relay{rooms: map[string]*CallRoom{}, tokens: map[string]*callToken{}, srv: srv, stage: map[string]*stageState{}}
}

// ---------- XMPP side (called with srv.mu held) ----------

func (srv *Server) mediaURL() string {
	u := srv.upload.publicURL
	if strings.HasPrefix(u, "https://") {
		return "wss://" + strings.TrimPrefix(u, "https://") + "/media"
	}
	return "ws://" + strings.TrimPrefix(u, "http://") + "/media"
}

func (srv *Server) groupCallIQ(s *Session, el *Elem, room *Room, occ *Occupant, q *Elem) {
	roomJ := srv.roomJID(room)
	switch q.Name {
	case "token":
		if occ == nil {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		if !room.voiceAllowed() {
			s.SendElem(withErrorText(mucErr(roomJ, el, "cancel", "not-allowed"), "Pas de vocal dans un salon textuel : utilisez un salon vocal."))
			return
		}
		if !srv.roomCan(room, s.bare(), "voice") { // permissions (acl.go)
			s.SendElem(withErrorText(mucErr(roomJ, el, "auth", "forbidden"), "Vous n’avez pas la permission de rejoindre ce vocal."))
			return
		}
		tok := randID() + randID() + randID()
		r := srv.relay
		can := srv.canSpeakIn(room, s.bare()) // before r.mu (it takes it)
		r.mu.Lock()
		now := time.Now()
		for k, t := range r.tokens {
			if now.After(t.expires) {
				delete(r.tokens, k)
			}
		}
		r.tokens[tok] = &callToken{room: roomJ, user: s.bare(), nick: occ.Nick, canSpeak: can, expires: now.Add(60 * time.Second)}
		r.mu.Unlock()
		s.SendElem(iqResult(el, roomJ).Add(E("token", nsGroupCall, "url", srv.mediaURL()).T(tok)))
	case "call":
		s.SendElem(iqResult(el, roomJ).Add(srv.relay.callElem(roomJ)))
	case "hand": // stage rooms: ask for the floor (or stop asking)
		if el.Attr("type") != "set" || occ == nil || room.Config.VoiceSpeak != "stage" || occ.Role == "visitor" {
			s.SendElem(mucErr(roomJ, el, "cancel", "not-allowed"))
			return
		}
		up := q.Attr("raised") != "0"
		if up && srv.canSpeakIn(room, s.bare()) {
			s.SendElem(iqResult(el, roomJ))
			return
		}
		if srv.relay.setHand(roomJ, s.bare(), occ.Nick, up) {
			go srv.relay.notifyRoom(roomJ)
		}
		s.SendElem(iqResult(el, roomJ))
	case "speaker": // stage rooms: a moderator gives or takes the floor
		if el.Attr("type") != "set" || occ == nil || room.Config.VoiceSpeak != "stage" || (occ.Role != "moderator" && affRank[room.aff(s.bare())] < affRank["admin"]) {
			s.SendElem(mucErr(roomJ, el, "auth", "forbidden"))
			return
		}
		who := ParseJID(q.Attr("jid")).Bare()
		if who == "" {
			s.SendElem(mucErr(roomJ, el, "modify", "bad-request"))
			return
		}
		srv.relay.setSpeaker(roomJ, who, q.Attr("allow") != "0")
		go func() {
			srv.relay.updateSpeak(roomJ, func(bare string) bool {
				srv.mu.Lock()
				defer srv.mu.Unlock()
				return srv.canSpeakIn(room, bare)
			})
			srv.relay.notifyRoom(roomJ)
		}()
		s.SendElem(iqResult(el, roomJ))
	default:
		s.SendElem(mucErr(roomJ, el, "cancel", "feature-not-implemented"))
	}
}

func (r *Relay) callElem(roomJ string) *Elem {
	r.mu.Lock()
	defer r.mu.Unlock()
	c := E("call", nsGroupCall)
	if cr := r.rooms[roomJ]; cr != nil {
		for _, p := range cr.sortedPeers() {
			pe := E("participant", nsGroupCall, "nick", p.Nick, "jid", p.JID, "audio", boolStr(p.Audio), "video", boolStr(p.Video))
			if p.Screen {
				pe.SetAttr("screen", "1")
			}
			pe.SetAttr("speak", boolStr(p.CanSpeak))
			c.Add(pe)
		}
	}
	if st := r.stage[roomJ]; st != nil {
		for _, h := range st.hands {
			c.Add(E("hand", nsGroupCall, "jid", h.JID, "nick", h.Nick))
		}
	}
	return c
}

// notifyRoom tells every room occupant who is in the call (must NOT be called with r.mu held).
func (r *Relay) notifyRoom(roomJ string) {
	call := r.callElem(roomJ)
	srv := r.srv
	srv.mu.Lock()
	defer srv.mu.Unlock()
	room := srv.store.Rooms[ParseJID(roomJ).Local]
	if room == nil {
		return
	}
	for _, o := range room.sortedOccupants() {
		for _, sess := range o.Sessions {
			sess.SendElem(E("message", nsClient, "type", "headline", "from", roomJ, "to", sess.full(), "id", randID()).Add(
				call.Copy(), E("no-store", nsHints)))
		}
	}
}

// eject removes a user from a room's call (kicked/banned from the room). Safe to call in a goroutine.
func (r *Relay) eject(roomJ, bare string) {
	r.mu.Lock()
	var victims []*CallPeer
	if cr := r.rooms[roomJ]; cr != nil {
		for _, p := range cr.peers {
			if p.JID == bare {
				victims = append(victims, p)
			}
		}
	}
	r.mu.Unlock()
	for _, p := range victims {
		p.ws.Close()
	}
}

func (cr *CallRoom) sortedPeers() []*CallPeer {
	out := make([]*CallPeer, 0, len(cr.peers))
	for _, p := range cr.peers {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// ---------- media side ----------

func jsonMsg(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func (p *CallPeer) sendText(s string) {
	select {
	case p.out <- peerOut{text: s}:
	default:
	}
}

// requestKey asks a sender for a keyframe (rate limited). Caller holds r.mu.
func (p *CallPeer) requestKey() {
	if time.Since(p.lastKey) < keyRequestPeriod {
		return
	}
	p.lastKey = time.Now()
	p.sendText(`{"t":"keyframe"}`)
}

func (r *Relay) handleMedia(w http.ResponseWriter, req *http.Request) {
	tok := req.URL.Query().Get("token")
	r.mu.Lock()
	t := r.tokens[tok]
	delete(r.tokens, tok) // single use
	r.mu.Unlock()
	if t == nil || time.Now().After(t.expires) {
		http.Error(w, "jeton invalide ou expiré", http.StatusForbidden)
		return
	}
	ws, err := upgradeWS(w, req, "xmppchat-media")
	if err != nil {
		return
	}
	ws.MaxMessage = mediaMaxFrame + mediaHeaderSize

	r.mu.Lock()
	cr := r.rooms[t.room]
	if cr == nil {
		cr = &CallRoom{jid: t.room, peers: map[uint16]*CallPeer{}}
		r.rooms[t.room] = cr
	}
	if len(cr.peers) >= maxCallPeers {
		r.mu.Unlock()
		ws.WriteText(jsonMsg(map[string]any{"t": "error", "reason": "full"}))
		ws.Close()
		return
	}
	// the same nick joining again (reconnect, other device) replaces the old connection
	for _, old := range cr.peers {
		if old.JID == t.user && old.Nick == t.nick {
			go old.ws.Close()
		}
	}
	cr.nextID++
	if cr.nextID == 0 {
		cr.nextID = 1
	}
	p := &CallPeer{ID: cr.nextID, Nick: t.nick, JID: t.user, CanSpeak: t.canSpeak, room: cr, ws: ws, out: make(chan peerOut, peerQueueSize), needKey: map[uint16]bool{}}
	others := []*CallPeer{}
	for _, o := range cr.sortedPeers() {
		if o.ws != nil {
			others = append(others, o)
		}
	}
	cr.peers[p.ID] = p
	go p.writer()
	p.sendText(jsonMsg(map[string]any{"t": "welcome", "id": p.ID, "peers": others, "canSpeak": p.CanSpeak}))
	for _, o := range others {
		o.sendText(jsonMsg(map[string]any{"t": "join", "peer": p}))
		if o.Video {
			p.needKey[o.ID] = true
			o.requestKey()
		}
	}
	r.mu.Unlock()
	log.Printf("appel %s : %s rejoint (%d participants)", t.room, t.nick, len(others)+1)
	r.notifyRoom(t.room)

	defer func() {
		r.mu.Lock()
		p.closed = true
		delete(cr.peers, p.ID)
		for _, o := range cr.peers {
			o.sendText(jsonMsg(map[string]any{"t": "leave", "id": p.ID}))
			delete(o.needKey, p.ID)
		}
		r.forgetStage(t.room, p.JID, cr)
		if len(cr.peers) == 0 && r.rooms[t.room] == cr {
			delete(r.rooms, t.room)
		}
		close(p.out)
		r.mu.Unlock()
		ws.Close()
		r.notifyRoom(t.room)
	}()

	ws.ReadTimeout = 2 * time.Minute
	stopPing := make(chan struct{})
	defer close(stopPing)
	go ws.KeepAlive(50*time.Second, stopPing)
	for {
		data, err := ws.ReadMessage()
		if err != nil {
			return
		}
		if ws.LastOpcode == 0x1 {
			r.control(p, data)
			continue
		}
		if len(data) < mediaHeaderSize || (data[0] != 1 && data[0] != 2) {
			continue
		}
		binary.BigEndian.PutUint16(data[2:4], p.ID)
		r.forward(p, data)
	}
}

func (r *Relay) control(p *CallPeer, data []byte) {
	var m struct {
		T      string `json:"t"`
		Audio  *bool  `json:"audio"`
		Video  *bool  `json:"video"`
		Screen *bool  `json:"screen"`
		From   uint16 `json:"from"`
	}
	if json.Unmarshal(data, &m) != nil {
		return
	}
	r.mu.Lock()
	changed := false
	switch m.T {
	case "state":
		if m.Audio != nil && *m.Audio != p.Audio {
			p.Audio, changed = *m.Audio, true
		}
		if m.Screen != nil && *m.Screen != p.Screen {
			p.Screen, changed = *m.Screen, true
			for _, o := range p.room.peers { // new picture size: decoders resync on a keyframe
				if o != p {
					o.needKey[p.ID] = true
				}
			}
			p.requestKey()
		}
		if m.Video != nil && *m.Video != p.Video {
			p.Video, changed = *m.Video, true
			if p.Video { // everybody needs a keyframe from the new video sender
				for _, o := range p.room.peers {
					if o != p {
						o.needKey[p.ID] = true
					}
				}
				p.requestKey()
			}
		}
		if changed {
			for _, o := range p.room.peers {
				if o != p {
					o.sendText(jsonMsg(map[string]any{"t": "state", "id": p.ID, "audio": p.Audio, "video": p.Video, "screen": p.Screen}))
				}
			}
		}
	case "keyframe":
		if s := p.room.peers[m.From]; s != nil {
			p.needKey[s.ID] = true
			s.requestKey()
		}
	}
	room := p.room.jid
	r.mu.Unlock()
	if changed {
		r.notifyRoom(room)
	}
}

func (r *Relay) forward(sender *CallPeer, frame []byte) {
	video := frame[0] == 2
	key := frame[1]&1 == 1
	r.mu.Lock()
	defer r.mu.Unlock()
	if !sender.CanSpeak {
		return // listener only
	}
	for _, o := range sender.room.peers {
		if o == sender || o.closed {
			continue
		}
		if video {
			if o.needKey[sender.ID] {
				if !key {
					sender.requestKey()
					continue
				}
				delete(o.needKey, sender.ID)
			}
		}
		select {
		case o.out <- peerOut{binary: frame}:
		default:
			// receiver too slow: drop. For video, its decoder must resync on a keyframe.
			if video {
				o.needKey[sender.ID] = true
				sender.requestKey()
			}
		}
	}
}

func (p *CallPeer) writer() {
	for m := range p.out {
		var err error
		if m.binary != nil {
			err = p.ws.WriteBinary(m.binary)
		} else {
			err = p.ws.WriteText(m.text)
		}
		if err != nil {
			p.ws.Close()
			for range p.out {
			}
			return
		}
	}
}

// updateSpeak applies the voice permissions (mutes, "members only") to the people in a call.
// can is called without the relay lock (it takes the server lock).
func (r *Relay) updateSpeak(roomJ string, can func(bare string) bool) {
	r.mu.Lock()
	cr := r.rooms[roomJ]
	var jids []string
	if cr != nil {
		for _, p := range cr.peers {
			jids = append(jids, p.JID)
		}
	}
	r.mu.Unlock()
	if len(jids) == 0 {
		return
	}
	allowed := map[string]bool{}
	for _, j := range jids {
		allowed[j] = can(j)
	}
	r.mu.Lock()
	changed := false
	if cr = r.rooms[roomJ]; cr != nil {
		for _, p := range cr.peers {
			if v, ok := allowed[p.JID]; ok && v != p.CanSpeak {
				p.CanSpeak = v
				changed = true
				p.sendText(jsonMsg(map[string]any{"t": "speak", "can": v}))
				for _, o := range cr.peers {
					if o != p {
						o.sendText(jsonMsg(map[string]any{"t": "state", "id": p.ID, "audio": p.Audio, "video": p.Video, "screen": p.Screen, "canSpeak": v}))
					}
				}
			}
		}
	}
	r.mu.Unlock()
	if changed {
		r.notifyRoom(roomJ)
	}
}
