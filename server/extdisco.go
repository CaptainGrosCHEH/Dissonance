package main

// External Service Discovery (XEP-0215): hands STUN/TURN servers to clients for calls.
// TURN credentials use the coturn "REST API" scheme (static-auth-secret), valid for a limited time.

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"net"
	"strconv"
	"strings"
	"time"
)

const nsExtDisco = "urn:xmpp:extdisco:2"

type IceConfig struct {
	STUN       []string // host:port
	TURN       []string // host:port
	TURNSecret string
	TTL        time.Duration
}

func splitHostPort(hp, defPort string) (string, string) {
	h, p, err := net.SplitHostPort(hp)
	if err != nil {
		return hp, defPort
	}
	return h, p
}

func (srv *Server) handleExtDisco(s *Session, el *Elem, q *Elem) {
	res := E("services", nsExtDisco)
	want := q.Attr("type")
	if c := srv.ice; c != nil {
		if want == "" || want == "stun" {
			for _, hp := range c.STUN {
				h, p := splitHostPort(hp, "3478")
				res.Add(E("service", nsExtDisco, "type", "stun", "host", h, "port", p, "transport", "udp"))
			}
		}
		if (want == "" || want == "turn") && c.TURNSecret != "" {
			expires := time.Now().Add(c.TTL)
			user := strconv.FormatInt(expires.Unix(), 10) + ":" + s.user
			m := hmac.New(sha1.New, []byte(c.TURNSecret))
			m.Write([]byte(user))
			pass := base64.StdEncoding.EncodeToString(m.Sum(nil))
			for _, hp := range c.TURN {
				h, p := splitHostPort(hp, "3478")
				for _, tr := range []string{"udp", "tcp"} {
					res.Add(E("service", nsExtDisco, "type", "turn", "host", h, "port", p, "transport", tr,
						"username", user, "password", pass, "restricted", "1", "expires", expires.UTC().Format(time.RFC3339)))
				}
			}
		}
	}
	s.SendElem(iqResult(el, "").DelAttr("from").SetAttr("from", srv.domain).Add(res))
}

func parseList(v string) []string {
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
