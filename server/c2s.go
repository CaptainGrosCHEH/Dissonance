package main

// Native XMPP applications (Conversations, Gajim, Dino, Monal, Siskin…) connect over TCP:
//   port 5222 with STARTTLS (RFC 6120), and port 5223 with TLS from the start (XEP-0368).
// The same sessions as the WebSocket ones, only the framing differs.

import (
	"crypto/tls"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// tcpStream writes to the (possibly upgraded) connection.
type tcpStream struct {
	mu     sync.Mutex
	conn   net.Conn
	secure bool
	once   sync.Once
}

func (t *tcpStream) WriteTexts(msgs []string) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.conn.SetWriteDeadline(time.Now().Add(time.Minute))
	var total int
	for _, m := range msgs {
		total += len(m)
	}
	buf := make([]byte, 0, total)
	for _, m := range msgs {
		buf = append(buf, m...)
	}
	_, err := t.conn.Write(buf)
	return err
}

func (t *tcpStream) Close() {
	t.once.Do(func() {
		t.mu.Lock()
		c := t.conn
		t.mu.Unlock()
		c.SetWriteDeadline(time.Now().Add(2 * time.Second))
		io.WriteString(c, "</stream:stream>")
		c.Close()
	})
}

// clientIP: the address of a web client; behind a reverse proxy on this machine or the local
// network, the address it saw (X-Real-IP, or the last X-Forwarded-For entry).
func clientIP(r *http.Request) string {
	ip := ipOf(r.RemoteAddr)
	if a := net.ParseIP(ip); a != nil && (a.IsLoopback() || a.IsPrivate()) {
		if v := strings.TrimSpace(r.Header.Get("X-Real-IP")); v != "" && net.ParseIP(v) != nil {
			return v
		}
		if v := r.Header.Get("X-Forwarded-For"); v != "" {
			parts := strings.Split(v, ",")
			if last := strings.TrimSpace(parts[len(parts)-1]); net.ParseIP(last) != nil {
				return last
			}
		}
	}
	return ip
}

func (srv *Server) ipBannedLocked(ip string) bool {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	return srv.ipBanned(ip)
}

// ListenC2S accepts native apps: addr with STARTTLS (5222), tlsAddr with direct TLS (5223).
func (srv *Server) ListenC2S(addr, tlsAddr string) error {
	if addr != "" {
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			return err
		}
		log.Printf("applications XMPP : en écoute sur %s (STARTTLS)", addr)
		go srv.acceptC2S(ln, false)
	}
	if tlsAddr != "" {
		ln, err := net.Listen("tcp", tlsAddr)
		if err != nil {
			return err
		}
		log.Printf("applications XMPP : en écoute sur %s (TLS direct)", tlsAddr)
		go srv.acceptC2S(ln, true)
	}
	return nil
}

func (srv *Server) acceptC2S(ln net.Listener, direct bool) {
	for {
		c, err := ln.Accept()
		if err != nil {
			log.Printf("applications XMPP : %v", err)
			return
		}
		go srv.runC2S(c, direct)
	}
}

func (srv *Server) runC2S(c net.Conn, direct bool) {
	ip := ipOf(c.RemoteAddr().String())
	if srv.ipBannedLocked(ip) || !connAcquire(ip) {
		c.Close()
		return
	}
	defer connRelease(ip)
	cfg := srv.tlsConfig()
	if cfg == nil {
		c.Close()
		return
	}
	t := &tcpStream{conn: c}
	if direct {
		tc := tls.Server(c, cfg)
		tc.SetDeadline(time.Now().Add(30 * time.Second))
		if err := tc.Handshake(); err != nil {
			c.Close()
			return
		}
		tc.SetDeadline(time.Time{})
		t.conn, t.secure = tc, true
	}
	s := newSession(srv, t, ip)
	s.tcp = t
	gen := 0
	defer loopEnd(&s, &gen)()
	go s.writer()
	reader := newStreamReader(t.conn, !t.secure)
	for {
		// stream header (again after STARTTLS and after authentication)
		t.conn.SetReadDeadline(time.Now().Add(time.Minute))
		hdr, err := reader.header()
		if err != nil {
			return
		}
		to := strings.ToLower(attrOf(hdr, "to"))
		head := `<?xml version='1.0'?><stream:stream xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' version='1.0' xml:lang='en' id='` + randID() + `' from='` + attrEscape(srv.domain) + `'>`
		if to != srv.domain {
			s.Send(head)
			s.streamError("host-unknown")
			return
		}
		s.Send(head)
		s.sendFeatures()
		restart := false
		for !restart {
			if s.authed && s.bound {
				t.conn.SetReadDeadline(time.Now().Add(10 * time.Minute)) // apps ping (XEP-0199) or send whitespace
			} else {
				t.conn.SetReadDeadline(time.Now().Add(2 * time.Minute))
			}
			el, err := reader.next()
			if err != nil {
				if err == errStreamClosed {
					s.noResume.Store(true) // </stream:stream>: closed on purpose, no hibernation
					s.Send("</stream:stream>")
				}
				return
			}
			switch {
			case el.NS == nsTLS && el.Name == "starttls":
				if t.secure || s.authed {
					s.streamError("policy-violation")
					return
				}
				s.Send(`<proceed xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>`)
				s.drain()
				tc := tls.Server(t.conn, cfg)
				tc.SetDeadline(time.Now().Add(30 * time.Second))
				if err := tc.Handshake(); err != nil {
					return
				}
				tc.SetDeadline(time.Time{})
				t.mu.Lock()
				t.conn, t.secure = tc, true
				t.mu.Unlock()
				reader = newStreamReader(tc, false)
				restart = true
			case !t.secure && el.NS != nsTLS:
				// nothing but STARTTLS on a plain connection
				s.streamError("policy-violation")
				return
			default:
				el.NS = convertClientNS(el.NS)
				if !s.handle(el) {
					return
				}
				if s.resumedInto != nil { // <resume/>: this connection now serves the old session
					next := s.resumedInto
					s.resumedInto = nil
					s = next
					s.qmu.Lock()
					gen = s.gen
					s.qmu.Unlock()
				}
				if s.restart {
					// after authentication, the client opens a new stream; nothing is read ahead
					s.restart = false
					restart = true
				}
			}
		}
	}
}

// convertClientNS: stanzas of a TCP stream carry the stream's default namespace.
func convertClientNS(ns string) string {
	if ns == "" {
		return nsClient
	}
	return ns
}

// drain waits until everything queued is written (before switching to TLS).
func (s *Session) drain() {
	for i := 0; i < 200; i++ {
		s.qmu.Lock()
		empty := len(s.queue) == 0 && !s.writing
		s.qmu.Unlock()
		if empty {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// tlsConfig: certificate for native apps (given with -cert/-key, Let's Encrypt, or self-signed).
func (srv *Server) tlsConfig() *tls.Config {
	srv.tlsOnce.Do(func() {
		if srv.getCert == nil {
			c, err := SelfSignedCert(srv.domain)
			if err != nil {
				log.Printf("applications XMPP : certificat : %v", err)
				return
			}
			log.Printf("applications XMPP : certificat auto-signé (les applications demanderont de l'accepter ; utiliser -acme ou -cert/-key)")
			srv.getCert = func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return c, nil }
		}
		srv.tlsCfg = &tls.Config{GetCertificate: srv.getCert, MinVersion: tls.VersionTLS12}
	})
	return srv.tlsCfg
}
