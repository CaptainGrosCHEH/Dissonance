package main

// Federation (RFC 6120 server-to-server, port 5269): users of this server talk with people and join
// rooms on any other XMPP server (Prosody, ejabberd, Openfire, jabber.fr, conversations.im…), and
// the reverse for private messages and contacts.
//
//   - outgoing streams: SRV lookup (_xmpp-server._tcp), STARTTLS, Server Dialback (XEP-0220)
//   - incoming streams: STARTTLS (certificate of -cert/-key, or a self-signed one), Dialback,
//     verification by connecting back to the claimed domain
//   - routing: stanzas for other domains go out; stanzas coming in are delivered to the sessions
//     (rooms on other servers address the user's full JID), private messages are archived and kept
//     offline, subscriptions update the roster, PEP nodes (avatars, OMEMO keys) can be read.
//
// Rooms of this server are for its own users (remote people get a polite refusal).

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	nsServer      = "jabber:server"
	nsDialback    = "jabber:server:dialback"
	nsDialbackF   = "urn:xmpp:features:dialback"
	nsTLS         = "urn:ietf:params:xml:ns:xmpp-tls"
	s2sTimeout    = 30 * time.Second
	s2sIdle       = 10 * time.Minute
	maxS2SStanza  = 1 << 20
	maxS2SQueue   = 2000
	dialbackRetry = 5 * time.Minute
)

type S2S struct {
	srv      *Server
	secret   []byte
	cert     *tls.Certificate // offered to servers connecting to us (STARTTLS)
	insecure bool             // accept remote certificates that do not validate (Dialback still authenticates)
	port     int              // port of other servers when there is no SRV record (5269; tests use others)
	resolve  func(domain string) []string
	// pinned: domains whose address is given in the configuration (federation-hosts), which may
	// be on the local network; any other domain is only reached on public addresses (SSRF)
	pinned func(domain string) bool

	mu     sync.Mutex
	out    map[string]*s2sOut // remote domain -> outgoing stream
	failed map[string]time.Time
}

func NewS2S(srv *Server, cert *tls.Certificate, insecure bool) *S2S {
	secret := make([]byte, 32)
	rand.Read(secret)
	s := &S2S{srv: srv, secret: secret, cert: cert, insecure: insecure, port: 5269, out: map[string]*s2sOut{}, failed: map[string]time.Time{}}
	s.resolve = s.lookup
	return s
}

// SelfSignedCert: a certificate for the federation when none is configured. Remote servers accept
// it with Dialback (Prosody, ejabberd by default); a real certificate (Let's Encrypt) is better.
func SelfSignedCert(domain string) (*tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: domain},
		DNSNames:     []string{domain, "*." + domain},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().AddDate(5, 0, 0),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	return &tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, nil
}

func (s *S2S) lookup(domain string) []string {
	var out []string
	if _, addrs, err := net.LookupSRV("xmpp-server", "tcp", domain); err == nil {
		sort.Slice(addrs, func(i, j int) bool { return addrs[i].Priority < addrs[j].Priority })
		for _, a := range addrs {
			if a.Target != "." {
				out = append(out, net.JoinHostPort(strings.TrimSuffix(a.Target, "."), strconv.Itoa(int(a.Port))))
			}
		}
	}
	return append(out, net.JoinHostPort(domain, strconv.Itoa(s.port)))
}

// dialback key (XEP-0220 §2.4)
func (s *S2S) key(receiving, originating, streamID string) string {
	h := sha256.Sum256(s.secret)
	m := hmac.New(sha256.New, []byte(hex.EncodeToString(h[:])))
	m.Write([]byte(receiving + " " + originating + " " + streamID))
	return hex.EncodeToString(m.Sum(nil))
}

func (srv *Server) isLocalDomain(d string) bool {
	return d == srv.domain || d == srv.mucDomain || d == srv.uploadDomain
}

// convertNS rewrites the stanza namespace between jabber:client and jabber:server (deep copy).
func convertNS(e *Elem, from, to string) *Elem {
	c := &Elem{Name: e.Name, NS: e.NS, Text: e.Text, Attrs: append([]Attr(nil), e.Attrs...)}
	if c.NS == from {
		c.NS = to
	}
	for _, ch := range e.Children {
		c.Children = append(c.Children, convertNS(ch, from, to))
	}
	return c
}

// ---------- XML stream reading ----------

type streamReader struct {
	d   *xml.Decoder
	hdr xml.StartElement
	b   *budgetReader
}

// budgetReader stops the XML decoder once a stanza has used its share of bytes: the decoder
// buffers a whole token (text, attribute) before the size of the stanza can be checked.
type budgetReader struct {
	r    io.Reader
	left int
}

var errStanzaTooBig = errors.New("stanza trop grande")

func (b *budgetReader) Read(p []byte) (int, error) {
	if b.left <= 0 {
		return 0, errStanzaTooBig
	}
	if len(p) > b.left {
		p = p[:b.left]
	}
	n, err := b.r.Read(p)
	b.left -= n
	return n, err
}

// byteReader reads one byte at a time: before STARTTLS nothing may be read ahead.
type byteReader struct{ r io.Reader }

func (b byteReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	return b.r.Read(p[:1])
}
func (b byteReader) ReadByte() (byte, error) {
	var x [1]byte
	_, err := io.ReadFull(b.r, x[:])
	return x[0], err
}

func newStreamReader(r io.Reader, plain bool) *streamReader {
	b := &budgetReader{r: r, left: 64 << 10}
	var d *xml.Decoder
	if plain {
		d = xml.NewDecoder(byteReader{b})
	} else {
		d = xml.NewDecoder(bufio.NewReader(b))
	}
	d.Strict = true
	return &streamReader{d: d, b: b}
}

// header waits for <stream:stream>.
func (sr *streamReader) header() (xml.StartElement, error) {
	for {
		tok, err := sr.d.Token()
		if err != nil {
			return xml.StartElement{}, err
		}
		if st, ok := tok.(xml.StartElement); ok {
			if st.Name.Local != "stream" || st.Name.Space != nsStreams {
				return st, errors.New("en-tête de flux attendu")
			}
			sr.hdr = st
			return st, nil
		}
	}
}

func attrOf(st xml.StartElement, name string) string {
	for _, a := range st.Attr {
		if a.Name.Local == name && (a.Name.Space == "" || a.Name.Space == nsStreams) {
			return a.Value
		}
	}
	return ""
}

// errStreamClosed: the other side ended the stream on purpose (</stream:stream>).
var errStreamClosed = errors.New("flux fermé")

// next reads the next top-level element of the stream.
func (sr *streamReader) next() (*Elem, error) {
	var stack []*Elem
	size := 0
	sr.b.left = maxS2SStanza + 64<<10 // the read-ahead of the previous stanza included
	for {
		tok, err := sr.d.Token()
		if err != nil {
			return nil, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			el := &Elem{Name: t.Name.Local, NS: t.Name.Space}
			size += len(t.Name.Local) + 2
			for _, a := range t.Attr {
				if a.Name.Space == "xmlns" || (a.Name.Space == "" && a.Name.Local == "xmlns") {
					continue
				}
				k := a.Name.Local
				if a.Name.Space == xmlNSURL || a.Name.Space == "xml" {
					k = "xml:" + k
				}
				el.Attrs = append(el.Attrs, Attr{k, a.Value})
				size += len(k) + len(a.Value)
			}
			if len(stack) > maxDepth {
				return nil, errors.New("éléments trop imbriqués")
			}
			if len(stack) > 0 {
				p := stack[len(stack)-1]
				p.Children = append(p.Children, el)
			}
			stack = append(stack, el)
		case xml.EndElement:
			if len(stack) == 0 {
				return nil, errStreamClosed // </stream:stream>
			}
			el := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if len(stack) == 0 {
				return el, nil
			}
		case xml.CharData:
			if len(stack) > 0 {
				stack[len(stack)-1].Text += string(t)
				size += len(t)
			}
		}
		if size > maxS2SStanza {
			return nil, errors.New("stanza trop grande")
		}
	}
}

func streamHeader(from, to, id string) string {
	h := `<?xml version='1.0'?><stream:stream xmlns='jabber:server' xmlns:stream='http://etherx.jabber.org/streams' xmlns:db='jabber:server:dialback' version='1.0'`
	if from != "" {
		h += ` from='` + attrEscape(from) + `'`
	}
	if to != "" {
		h += ` to='` + attrEscape(to) + `'`
	}
	if id != "" {
		h += ` id='` + id + `'`
	}
	return h + `>`
}

// s2sStanza serializes a stanza for a server-to-server stream.
func s2sStanza(el *Elem) string { return convertNS(el, nsClient, nsServer).String() }

// ---------- outgoing streams ----------

type s2sOut struct {
	s2s    *S2S
	from   string // our domain used on this stream
	domain string // remote domain
	conn   net.Conn
	wmu    sync.Mutex
	id     string // stream id given by the remote server

	mu      sync.Mutex
	ready   bool    // Dialback accepted: stanzas can be sent
	open    bool    // stream established (db:verify can be sent)
	queue   []*Elem // stanzas waiting for the stream
	reader  *streamReader
	verify  map[string]chan bool // pending db:verify, by stream id
	opened  chan struct{}
	closed  bool
	lastUse time.Time
}

var s2sDebug = os.Getenv("XMPP_DEBUG_S2S") != ""

func (o *s2sOut) write(s string) error {
	if s2sDebug {
		log.Printf("s2s %s→%s >> %.300s", o.from, o.domain, s)
	}
	o.wmu.Lock()
	defer o.wmu.Unlock()
	if o.conn == nil {
		return errors.New("non connecté")
	}
	o.conn.SetWriteDeadline(time.Now().Add(s2sTimeout))
	_, err := io.WriteString(o.conn, s)
	return err
}

// route sends a stanza to another server (queued until the stream is ready). Caller holds srv.mu.
func (s *S2S) route(el *Elem) {
	to := ParseJID(el.Attr("to"))
	from := ParseJID(el.Attr("from"))
	o := s.stream(to.Domain, from.Domain)
	if o == nil {
		s.srv.bounce(el, "remote-server-not-found")
		return
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.lastUse = time.Now()
	if o.ready {
		if err := o.write(s2sStanza(el)); err != nil {
			o.queue = append(o.queue, el)
		}
		return
	}
	if len(o.queue) >= maxS2SQueue {
		go func() { s.srv.mu.Lock(); s.srv.bounce(el, "resource-constraint"); s.srv.mu.Unlock() }()
		return
	}
	o.queue = append(o.queue, el)
}

// routeRaw sends an already serialized stanza (from our rooms to people of other servers).
func (s *S2S) routeRaw(domain, raw string) {
	el, err := ParseElem([]byte(raw))
	if err != nil {
		return
	}
	s.route(el)
}

// remoteSession: a person of another server in our rooms (one per full JID).
func (srv *Server) remoteSession(full string) *Session {
	if srv.remoteSessions == nil {
		srv.remoteSessions = map[string]*Session{}
	}
	s := srv.remoteSessions[full]
	if s == nil {
		s = &Session{srv: srv, remote: full, authed: true, bound: true, id: randID()}
		srv.remoteSessions[full] = s
	}
	return s
}

// forgetRemoteSession once the person is in none of our rooms.
func (srv *Server) forgetRemoteSession(full string) {
	for _, r := range srv.store.Rooms {
		for _, o := range r.occupants {
			if o.Sessions[full] != nil {
				return
			}
		}
	}
	delete(srv.remoteSessions, full)
}

// stream returns (creating if needed) the outgoing stream to a domain.
func (s *S2S) stream(domain, from string) *s2sOut {
	if !s.srv.isLocalDomain(from) {
		from = s.srv.domain
	}
	key := from + ">" + domain
	s.mu.Lock()
	defer s.mu.Unlock()
	if o := s.out[key]; o != nil && !o.isClosed() {
		return o
	}
	if t, ok := s.failed[key]; ok && time.Since(t) < 30*time.Second {
		return nil // failed very recently: answer at once instead of waiting again
	}
	o := &s2sOut{s2s: s, from: from, domain: domain, verify: map[string]chan bool{}, opened: make(chan struct{}), lastUse: time.Now()}
	s.out[key] = o
	go o.run()
	return o
}

func (o *s2sOut) isClosed() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.closed
}

func (o *s2sOut) fail(err error) {
	o.mu.Lock()
	if o.closed {
		o.mu.Unlock()
		return
	}
	o.closed = true
	q := o.queue
	o.queue = nil
	for _, ch := range o.verify {
		close(ch)
	}
	o.verify = map[string]chan bool{}
	if o.conn != nil {
		o.conn.Close()
	}
	select {
	case <-o.opened:
	default:
		close(o.opened)
	}
	o.mu.Unlock()
	if err != nil {
		log.Printf("fédération : %s → %s : %v", o.from, o.domain, err)
		o.s2s.mu.Lock()
		o.s2s.failed[o.from+">"+o.domain] = time.Now()
		o.s2s.mu.Unlock()
	}
	if len(q) > 0 {
		o.s2s.srv.mu.Lock()
		for _, el := range q {
			o.s2s.srv.bounce(el, "remote-server-timeout")
		}
		o.s2s.srv.mu.Unlock()
	}
}

func (o *s2sOut) run() {
	err := o.connect()
	if err != nil {
		o.fail(err)
		return
	}
	// read until the stream ends
	go o.idleWatch()
	for {
		el, err := o.reader.next()
		if err != nil {
			o.fail(nil)
			return
		}
		o.handle(el)
	}
}

func (o *s2sOut) idleWatch() {
	for {
		time.Sleep(time.Minute)
		o.mu.Lock()
		idle := time.Since(o.lastUse) > s2sIdle && len(o.verify) == 0
		closed := o.closed
		o.mu.Unlock()
		if closed {
			return
		}
		if idle {
			o.write("</stream:stream>")
			o.fail(nil)
			return
		}
	}
}

func (o *s2sOut) connect() error {
	var conn net.Conn
	var lastErr error
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	if !o.s2s.insecure && (o.s2s.pinned == nil || !o.s2s.pinned(o.domain)) {
		dialer = publicDialer(10 * time.Second)
	}
	for _, addr := range o.s2s.resolve(o.domain) {
		c, err := dialer.Dial("tcp", addr)
		if err == nil {
			conn = c
			break
		}
		lastErr = err
	}
	if conn == nil {
		return fmt.Errorf("connexion impossible : %v", lastErr)
	}
	o.wmu.Lock()
	o.conn = conn
	o.wmu.Unlock()
	conn.SetReadDeadline(time.Now().Add(s2sTimeout))
	feats, err := o.openStream(true)
	if err != nil {
		return err
	}
	if feats.Child("starttls", nsTLS) == nil && !o.s2s.insecure {
		// without TLS, someone on the path could read or change the messages: refused
		// (-federation-insecure accepts it, for tests)
		return errors.New("le serveur distant ne propose pas TLS")
	}
	if feats.Child("starttls", nsTLS) != nil {
		if err := o.write(`<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>`); err != nil {
			return err
		}
		el, err := o.reader.next()
		if err != nil || el.Name != "proceed" {
			return errors.New("STARTTLS refusé")
		}
		tc := tls.Client(conn, &tls.Config{ServerName: o.domain, InsecureSkipVerify: o.s2s.insecure, MinVersion: tls.VersionTLS12})
		if err := tc.Handshake(); err != nil {
			return fmt.Errorf("TLS : %v", err)
		}
		o.wmu.Lock()
		o.conn = tc
		o.wmu.Unlock()
		if _, err = o.openStream(false); err != nil {
			return err
		}
	}
	o.mu.Lock()
	o.open = true
	close(o.opened)
	o.mu.Unlock()
	// Dialback: prove we are o.from; the remote server verifies by connecting to us
	if err := o.write(fmt.Sprintf(`<db:result from='%s' to='%s'>%s</db:result>`, attrEscape(o.from), attrEscape(o.domain), o.s2s.key(o.domain, o.from, o.id))); err != nil {
		return err
	}
	o.o2read()
	return nil
}

func (o *s2sOut) o2read() { o.conn.SetReadDeadline(time.Time{}) }

func (o *s2sOut) openStream(plain bool) (*Elem, error) {
	if err := o.write(streamHeader(o.from, o.domain, "")); err != nil {
		return nil, err
	}
	o.reader = newStreamReader(o.conn, plain)
	hdr, err := o.reader.header()
	if err != nil {
		return nil, fmt.Errorf("en-tête : %v", err)
	}
	o.id = attrOf(hdr, "id")
	if attrOf(hdr, "version") == "" {
		return &Elem{}, nil // pre-1.0 server: no features, Dialback directly
	}
	feats, err := o.reader.next()
	if err != nil {
		return nil, fmt.Errorf("fonctionnalités : %v", err)
	}
	return feats, nil
}

func (o *s2sOut) handle(el *Elem) {
	switch {
	case el.NS == nsDialback && el.Name == "result":
		if el.Attr("type") == "valid" {
			o.mu.Lock()
			o.ready = true
			q := o.queue
			o.queue = nil
			o.mu.Unlock()
			log.Printf("fédération : connecté à %s (depuis %s)", o.domain, o.from)
			for _, st := range q {
				o.write(s2sStanza(st))
			}
		} else {
			o.fail(errors.New("Dialback refusé par " + o.domain))
		}
	case el.NS == nsDialback && el.Name == "verify":
		o.mu.Lock()
		ch := o.verify[el.Attr("id")]
		delete(o.verify, el.Attr("id"))
		o.mu.Unlock()
		if ch != nil {
			ch <- el.Attr("type") == "valid"
			close(ch)
		}
	case el.NS == nsStreams && el.Name == "error":
		o.fail(fmt.Errorf("erreur de flux : %s", firstChildName(el)))
	}
}

func firstChildName(e *Elem) string {
	if len(e.Children) > 0 {
		return e.Children[0].Name
	}
	return ""
}

// verifyKey asks the authoritative server of `domain` whether a Dialback key is genuine.
func (s *S2S) verifyKey(local, domain, streamID, key string) bool {
	o := s.stream(domain, local)
	if o == nil {
		return false
	}
	select {
	case <-o.opened:
	case <-time.After(s2sTimeout):
		return false
	}
	ch := make(chan bool, 1)
	o.mu.Lock()
	if o.closed || !o.open {
		o.mu.Unlock()
		return false
	}
	o.verify[streamID] = ch
	o.lastUse = time.Now()
	o.mu.Unlock()
	if o.write(fmt.Sprintf(`<db:verify from='%s' to='%s' id='%s'>%s</db:verify>`, attrEscape(local), attrEscape(domain), attrEscape(streamID), key)) != nil {
		return false
	}
	select {
	case ok := <-ch:
		return ok
	case <-time.After(s2sTimeout):
		return false
	}
}

// ---------- incoming streams ----------

type s2sIn struct {
	s2s    *S2S
	conn   net.Conn
	wmu    sync.Mutex
	id     string
	local  string
	authed map[string]bool // remote domains authenticated on this stream
	mu     sync.Mutex
	tls    bool
}

func (s *S2S) Listen(addr string) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	log.Printf("fédération : en écoute sur %s", addr)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				log.Printf("fédération : %v", err)
				return
			}
			in := &s2sIn{s2s: s, conn: c, authed: map[string]bool{}}
			go in.run()
		}
	}()
	return nil
}

func (in *s2sIn) write(s string) error {
	in.wmu.Lock()
	defer in.wmu.Unlock()
	in.conn.SetWriteDeadline(time.Now().Add(s2sTimeout))
	_, err := io.WriteString(in.conn, s)
	return err
}

func (in *s2sIn) run() {
	defer in.conn.Close()
	in.conn.SetReadDeadline(time.Now().Add(s2sTimeout))
	reader := newStreamReader(in.conn, true)
	for restart := true; restart; {
		restart = false
		hdr, err := reader.header()
		if err != nil {
			return
		}
		in.local = strings.ToLower(attrOf(hdr, "to"))
		in.id = randID() + randID()
		if in.local != "" && !in.s2s.srv.isLocalDomain(in.local) {
			in.write(streamHeader(in.local, "", in.id) + `<stream:error><host-unknown xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error></stream:stream>`)
			return
		}
		from := in.local
		if from == "" {
			from = in.s2s.srv.domain
		}
		in.write(streamHeader(from, attrOf(hdr, "from"), in.id))
		if attrOf(hdr, "version") != "" {
			f := `<stream:features>`
			if !in.tls && in.s2s.cert != nil {
				f += `<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>`
			}
			f += `<dialback xmlns='urn:xmpp:features:dialback'><errors/></dialback></stream:features>`
			in.write(f)
		}
		for {
			el, err := reader.next()
			if err != nil {
				return
			}
			if el.NS == nsTLS && el.Name == "starttls" && !in.tls && in.s2s.cert != nil {
				in.write(`<proceed xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>`)
				tc := tls.Server(in.conn, &tls.Config{Certificates: []tls.Certificate{*in.s2s.cert}, MinVersion: tls.VersionTLS12})
				if err := tc.Handshake(); err != nil {
					return
				}
				in.wmu.Lock()
				in.conn = tc
				in.wmu.Unlock()
				in.tls = true
				reader = newStreamReader(tc, false)
				restart = true
				break
			}
			in.conn.SetReadDeadline(time.Now().Add(s2sIdle))
			in.handle(el)
		}
	}
}

func (in *s2sIn) handle(el *Elem) {
	s := in.s2s
	switch {
	case el.NS == nsDialback && el.Name == "result" && el.Attr("type") == "":
		// a server wants to send us stanzas as `from`: check its key with its authoritative server
		from, to, key := strings.ToLower(el.Attr("from")), strings.ToLower(el.Attr("to")), strings.TrimSpace(el.Text)
		// TLS first (unless -federation-insecure), and never a remote server claiming one of our domains
		if !in.tls && in.s2s.cert != nil && !s.insecure {
			in.write(`<stream:error><policy-violation xmlns='urn:ietf:params:xml:ns:xmpp-streams'/><text xmlns='urn:ietf:params:xml:ns:xmpp-streams'>TLS requis</text></stream:error></stream:stream>`)
			in.conn.Close()
			return
		}
		if !s.srv.isLocalDomain(to) || from == "" || s.srv.isLocalDomain(from) {
			in.write(fmt.Sprintf(`<db:result from='%s' to='%s' type='invalid'/>`, attrEscape(to), attrEscape(from)))
			return
		}
		go func() {
			ok := s.verifyKey(to, from, in.id, key)
			typ := "invalid"
			if ok {
				typ = "valid"
				in.mu.Lock()
				in.authed[from] = true
				in.mu.Unlock()
				log.Printf("fédération : %s authentifié (Dialback)", from)
			}
			in.write(fmt.Sprintf(`<db:result from='%s' to='%s' type='%s'/>`, attrEscape(to), attrEscape(from), typ))
		}()
	case el.NS == nsDialback && el.Name == "verify":
		// another server checks a key we gave on our outgoing stream to it
		from, to, id := strings.ToLower(el.Attr("from")), strings.ToLower(el.Attr("to")), el.Attr("id")
		typ := "invalid"
		if hmac.Equal([]byte(strings.TrimSpace(el.Text)), []byte(s.key(from, to, id))) {
			typ = "valid"
		}
		in.write(fmt.Sprintf(`<db:verify from='%s' to='%s' id='%s' type='%s'/>`, attrEscape(to), attrEscape(from), attrEscape(id), typ))
	case el.Name == "message" || el.Name == "presence" || el.Name == "iq":
		from := ParseJID(el.Attr("from"))
		if s2sDebug {
			log.Printf("s2s << %.300s", el.String())
		}
		in.mu.Lock()
		ok := in.authed[from.Domain]
		in.mu.Unlock()
		if !ok {
			in.write(`<stream:error><not-authorized xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error></stream:stream>`)
			in.conn.Close()
			return
		}
		st := convertNS(el, nsServer, nsClient)
		s.srv.mu.Lock()
		s.srv.routeInbound(st)
		s.srv.mu.Unlock()
	}
}

// ---------- delivery of stanzas coming from other servers (caller holds srv.mu) ----------

// bounce answers a stanza that could not be delivered (to the local sender).
func (srv *Server) bounce(el *Elem, cond string) {
	typ := el.Attr("type")
	if typ == "error" || typ == "result" || (el.Name == "presence" && typ != "" && typ != "subscribe") {
		return
	}
	e := stanzaError(el, "cancel", cond)
	srv.deliverLocalFull(e)
}

func (srv *Server) deliverLocalFull(el *Elem) {
	to := ParseJID(el.Attr("to"))
	if to.Domain != srv.domain {
		return
	}
	if t := srv.sessions[to.Bare()][to.Resource]; t != nil {
		t.SendElem(el)
	}
}

func (srv *Server) routeInbound(el *Elem) {
	to := ParseJID(el.Attr("to"))
	from := ParseJID(el.Attr("from"))
	if srv.domainBlocked(from.Domain) {
		return // federation refused with this domain (administration)
	}
	typ := el.Attr("type")
	reply := func(e *Elem) {
		if srv.s2s != nil {
			srv.s2s.route(e)
		}
	}
	if to.Domain == srv.mucDomain {
		// people of other servers in our rooms (public channels, or private groups they are members of)
		if from.Resource == "" {
			return
		}
		rs := srv.remoteSession(from.String())
		srv.handleMUC(rs, el)
		if el.Name == "presence" && typ == "unavailable" {
			srv.forgetRemoteSession(from.String())
		}
		return
	}
	if to.Domain == srv.uploadDomain {
		if el.Name == "iq" && (typ == "get" || typ == "set") {
			reply(stanzaError(el, "cancel", "not-allowed"))
		}
		return
	}
	if to.Domain != srv.domain {
		return
	}
	user := srv.store.Users[to.Local]
	if to.Local == "" {
		// to the server itself: disco and ping
		if el.Name == "iq" && (typ == "get" || typ == "set") {
			q := firstChild(el)
			switch {
			case q != nil && q.NS == nsPing:
				reply(iqResult(el, srv.domain))
			case q != nil && q.NS == nsDiscoI && typ == "get":
				reply(iqResult(el, srv.domain).Add(E("query", nsDiscoI).Add(
					E("identity", nsDiscoI, "category", "server", "type", "im"), E("feature", nsDiscoI, "var", nsDiscoI), E("feature", nsDiscoI, "var", nsDiscoT), srv.serverInfoForm())))
			case q != nil && q.NS == nsDiscoT && typ == "get":
				reply(iqResult(el, srv.domain).Add(E("query", nsDiscoT).Add(E("item", nsDiscoT, "jid", srv.mucDomain, "name", "Salons et groupes"))))
			default:
				reply(stanzaError(el, "cancel", "service-unavailable"))
			}
		}
		return
	}
	if user == nil {
		if (el.Name == "iq" && (typ == "get" || typ == "set")) || (el.Name == "message" && typ != "error" && typ != "groupchat") {
			reply(stanzaError(el, "cancel", "service-unavailable"))
		}
		return
	}
	bare := to.Bare()
	// answer of a push service to a notification (xmpppush.go)
	if el.Name == "iq" && (typ == "result" || typ == "error") && to.Resource == "" && strings.HasPrefix(el.Attr("id"), "xpush-") && srv.xmppPushAnswer(el) {
		return
	}
	if blocks(user, from) { // blocked by this account (XEP-0191)
		if (el.Name == "iq" && (typ == "get" || typ == "set")) || (el.Name == "message" && typ != "error" && typ != "groupchat") {
			reply(stanzaError(el, "cancel", "service-unavailable"))
		}
		return
	}
	switch el.Name {
	case "iq":
		if to.Resource != "" {
			if t := srv.sessions[bare][to.Resource]; t != nil {
				t.SendElem(el)
			} else if typ == "get" || typ == "set" {
				reply(stanzaError(el, "cancel", "service-unavailable"))
			}
			return
		}
		if typ != "get" && typ != "set" {
			return
		}
		q := firstChild(el)
		switch {
		case q != nil && q.NS == nsPubsub && q.Name == "pubsub":
			srv.pepForRemote(el, q, user, from.Bare(), reply)
		case q != nil && q.NS == nsDiscoI && typ == "get":
			reply(iqResult(el, bare).Add(E("query", nsDiscoI).Add(
				E("identity", nsDiscoI, "category", "account", "type", "registered"),
				E("identity", nsDiscoI, "category", "pubsub", "type", "pep"))))
		case q != nil && q.NS == nsPing:
			reply(iqResult(el, bare))
		default:
			reply(stanzaError(el, "cancel", "service-unavailable"))
		}

	case "message":
		if to.Resource != "" {
			if t := srv.sessions[bare][to.Resource]; t != nil {
				t.SendElem(el) // includes everything from rooms on other servers
				return
			}
		}
		if typ == "groupchat" || typ == "error" {
			return
		}
		if archivable(el) {
			id := srv.archiveChat(el, from, ParseJID(bare))
			el.RemoveChildren("stanza-id", nsSID)
			el.Add(E("stanza-id", nsSID, "id", id, "by", bare))
		}
		var targets []*Session
		for _, r := range srv.availableResources(bare) {
			if r.priority >= 0 {
				targets = append(targets, r)
			}
		}
		for _, r := range targets {
			m := el.Copy()
			m.SetAttr("to", r.full())
			r.SendElem(m)
		}
		if len(targets) == 0 || allHibernating(targets) {
			if body := pushBody(el); body != "" && (typ == "chat" || typ == "normal" || typ == "") {
				srv.pushTo(to.Local, pushPayload{Type: "message", Title: from.Bare(), Body: truncate(body, 140), Tag: "dm:" + from.Bare(), URL: "/#dm:" + from.Bare()}, "high")
			}
		}
		if len(targets) == 0 {
			if (typ == "chat" || typ == "normal" || typ == "") && hasContent(el) && el.Child("no-store", nsHints) == nil {
				off := el.Copy()
				off.Add(E("delay", nsDelay, "from", srv.domain, "stamp", time.Now().UTC().Format("2006-01-02T15:04:05.000Z")))
				user.Offline = append(user.Offline, off.String())
				if len(user.Offline) > 1000 {
					user.Offline = user.Offline[len(user.Offline)-1000:]
				}
				srv.save()
			}
		}

	case "presence":
		contact := from.Bare()
		switch typ {
		case "subscribe", "subscribed", "unsubscribe", "unsubscribed":
			srv.inboundSubscription(user, contact, typ)
		case "probe":
			it := user.Roster[contact]
			if it == nil || (it.Sub != "from" && it.Sub != "both") {
				return
			}
			sent := false
			for _, r := range srv.availableResources(bare) {
				if r.presence != nil {
					p := r.presence.Copy()
					p.SetAttr("from", r.full()).SetAttr("to", el.Attr("from"))
					reply(p)
					sent = true
				}
			}
			if !sent {
				reply(E("presence", nsClient, "type", "unavailable", "from", bare, "to", el.Attr("from")))
			}
		case "", "unavailable", "error":
			if to.Resource != "" {
				if t := srv.sessions[bare][to.Resource]; t != nil {
					t.SendElem(el) // presences of rooms on other servers
				}
				return
			}
			if user.Roster[contact] == nil {
				return
			}
			for _, r := range srv.availableResources(bare) {
				p := el.Copy()
				p.SetAttr("to", r.full())
				r.SendElem(p)
			}
		}
	}
}

func firstChild(el *Elem) *Elem {
	if len(el.Children) > 0 {
		return el.Children[0]
	}
	return nil
}

// pepForRemote: a remote account reads a PEP node (avatar, OMEMO device list and bundles…).
func (srv *Server) pepForRemote(el, ps *Elem, owner *User, requester string, reply func(*Elem)) {
	it := ps.Child("items", nsPubsub)
	if el.Attr("type") != "get" || it == nil {
		reply(stanzaError(el, "auth", "forbidden"))
		return
	}
	n := owner.Pep[it.Attr("node")]
	allowed := n != nil && (n.Access == "open" || (n.Access == "presence" && owner.Roster[requester] != nil &&
		(owner.Roster[requester].Sub == "from" || owner.Roster[requester].Sub == "both")))
	if !allowed {
		reply(stanzaError(el, "cancel", "item-not-found"))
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
	reply(iqResult(el, owner.Name+"@"+srv.domain).Add(E("pubsub", nsPubsub).Add(itemsElem(it.Attr("node"), n, ids, max))))
}

// inboundSubscription: a contact on another server changes our user's subscription (RFC 6121 §3).
func (srv *Server) inboundSubscription(user *User, contact, typ string) {
	bare := user.Name + "@" + srv.domain
	it := user.Roster[contact]
	deliver := func() {
		for _, r := range srv.availableResources(bare) {
			r.SendElem(E("presence", nsClient, "type", typ, "from", contact, "to", r.full()))
		}
	}
	switch typ {
	case "subscribe":
		if it != nil && (it.Sub == "from" || it.Sub == "both") {
			srv.s2s.route(E("presence", nsClient, "type", "subscribed", "from", bare, "to", contact))
			return
		}
		if !contains(user.PendingIn, contact) {
			user.PendingIn = append(user.PendingIn, contact)
			srv.save()
		}
		deliver()
		srv.pushTo(user.Name, pushPayload{Type: "contact", Title: "Demande de contact", Body: contact + " veut vous ajouter", Tag: "contact:" + contact, URL: "/"}, "normal")
	case "subscribed":
		if it == nil || (it.Ask != "subscribe" && it.Sub != "none" && it.Sub != "from") {
			return
		}
		srv.applySubscribed(user, it, contact) // roster push and notification
		srv.s2s.route(E("presence", nsClient, "type", "probe", "from", bare, "to", contact))
		srv.save()
	case "unsubscribe":
		user.PendingIn = remove(user.PendingIn, contact)
		if it != nil && (it.Sub == "from" || it.Sub == "both") {
			if it.Sub == "from" {
				it.Sub = "none"
			} else {
				it.Sub = "to"
			}
			srv.rosterPush(user, it)
		}
		srv.save()
		deliver()
	case "unsubscribed":
		if it != nil && (it.Sub == "to" || it.Sub == "both" || it.Ask != "") {
			it.Ask = ""
			if it.Sub == "to" {
				it.Sub = "none"
			} else if it.Sub == "both" {
				it.Sub = "from"
			}
			srv.rosterPush(user, it)
			srv.save()
		}
		deliver()
	}
}

// remoteSubscription: our user changes a subscription with a contact on another server.
func (srv *Server) remoteSubscription(s *Session, contact, typ string) {
	me := srv.store.Users[s.user]
	mine := me.Roster[contact]
	if mine == nil && (typ == "subscribe" || typ == "subscribed") {
		mine = &RosterItem{JID: contact, Sub: "none"}
		me.Roster[contact] = mine
	}
	switch typ {
	case "subscribe":
		if mine.Sub != "to" && mine.Sub != "both" {
			mine.Ask = "subscribe"
			srv.rosterPush(me, mine)
		}
	case "subscribed":
		me.PendingIn = remove(me.PendingIn, contact)
		if mine.Sub == "none" {
			mine.Sub = "from"
		} else if mine.Sub == "to" {
			mine.Sub = "both"
		}
		srv.rosterPush(me, mine)
	case "unsubscribe":
		if mine != nil {
			mine.Ask = ""
			if mine.Sub == "to" {
				mine.Sub = "none"
			} else if mine.Sub == "both" {
				mine.Sub = "from"
			}
			srv.rosterPush(me, mine)
		}
	case "unsubscribed":
		me.PendingIn = remove(me.PendingIn, contact)
		if mine != nil {
			if mine.Sub == "from" {
				mine.Sub = "none"
			} else if mine.Sub == "both" {
				mine.Sub = "to"
			}
			srv.rosterPush(me, mine)
		}
	}
	srv.save()
	srv.s2s.route(E("presence", nsClient, "type", typ, "from", s.bare(), "to", contact))
	if typ == "subscribed" {
		// the new contact gets our current presence
		for _, r := range srv.availableResources(s.bare()) {
			if r.presence != nil {
				p := r.presence.Copy()
				p.SetAttr("from", r.full()).SetAttr("to", contact)
				srv.s2s.route(p)
			}
		}
	}
}

// connections: outgoing streams open (supervision).
func (s *S2S) connections() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.out)
}
