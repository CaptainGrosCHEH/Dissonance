// Link previews: the server reads the page of a link posted in a conversation (title, description,
// picture from its Open Graph / meta tags) and gives a small card to the applications.
//   - asked over XMPP (<preview xmlns='urn:xmppchat:preview:0' url='…'/> to the server), so only
//     connected accounts can use it, 30 requests a minute each;
//   - pages and pictures are fetched by the server with the SSRF-safe dialer (public addresses only,
//     3 redirects at most, 1 MB of HTML, 5 MB per picture, no SVG), so the people reading do not
//     reveal their address to the site;
//   - pictures go through /preview/img?u=…&s=… signed by the server (nobody can use it as an open proxy);
//   - results are kept an hour in memory; the administration can turn previews off ("link_previews").
//
// The applications do not ask for previews of end-to-end encrypted messages.
package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"html"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const nsPreview = "urn:xmppchat:preview:0"

type linkPreview struct {
	URL, Site, Title, Desc, Image string
	at                            time.Time
	failed                        bool
}

var previewCache = struct {
	sync.Mutex
	m map[string]*linkPreview
}{m: map[string]*linkPreview{}}

// previewClient: public addresses only, at most 3 redirects (each one checked by the dialer).
var previewClient = func() *http.Client {
	c := publicHTTPClient(8 * time.Second)
	if os.Getenv("DISSONANCE_TEST_LOCAL_FETCH") == "1" { // automated tests only: pages served on this machine
		c = &http.Client{Timeout: 8 * time.Second}
	}
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return errors.New("trop de redirections")
		}
		if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
			return errors.New("adresse refusée")
		}
		return nil
	}
	return c
}()

func (srv *Server) previewsOn() bool { return srv.setting("link_previews") != "0" }

// previewKey: signs picture addresses (created once, kept in the settings). srv.mu held.
func (srv *Server) previewKey() []byte {
	k := srv.setting("preview_key")
	if len(k) < 32 {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		k = hex.EncodeToString(b)
		srv.setSetting("preview_key", k)
	}
	return []byte(k)
}

func signPreview(key []byte, u string) string {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(u))
	return hex.EncodeToString(m.Sum(nil))[:32]
}

// previewURLOK: a link the server may open (http/https, a host name, no credentials).
func previewURLOK(raw string) (*url.URL, bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || len(raw) > 2000 {
		return nil, false
	}
	u.Fragment = ""
	return u, true
}

// handlePreviewIQ: called with srv.mu held; the page is fetched in a goroutine.
func (srv *Server) handlePreviewIQ(s *Session, el *Elem, q *Elem) {
	if !srv.previewsOn() {
		s.SendElem(stanzaError(el, "cancel", "not-allowed"))
		return
	}
	u, ok := previewURLOK(q.Attr("url"))
	if !ok {
		s.SendElem(stanzaError(el, "modify", "bad-request"))
		return
	}
	if !srv.limits.allow("preview:"+s.bare(), 30, time.Minute) {
		s.SendElem(stanzaError(el, "wait", "resource-constraint"))
		return
	}
	key := srv.previewKey()
	base := srv.publicURL
	go func() {
		p := fetchPreview(u.String())
		res := iqResult(el, srv.domain)
		if p.failed {
			s.SendElem(res.Add(E("preview", nsPreview, "url", u.String())))
			return
		}
		pe := E("preview", nsPreview, "url", p.URL)
		for k, v := range map[string]string{"site": p.Site, "title": p.Title, "description": p.Desc} {
			if v != "" {
				pe.SetAttr(k, v)
			}
		}
		if p.Image != "" {
			pe.SetAttr("image", base+"/preview/img?u="+url.QueryEscape(p.Image)+"&s="+signPreview(key, p.Image))
		}
		s.SendElem(res.Add(pe))
	}()
}

// fetchPreview reads (or takes from the cache) the card of a page. Never called with srv.mu held.
func fetchPreview(u string) *linkPreview {
	previewCache.Lock()
	if p := previewCache.m[u]; p != nil && time.Since(p.at) < time.Hour {
		previewCache.Unlock()
		return p
	}
	previewCache.Unlock()
	p := readPreview(u)
	p.at = time.Now()
	previewCache.Lock()
	if len(previewCache.m) >= 2000 {
		for k, v := range previewCache.m {
			if time.Since(v.at) > time.Hour || len(previewCache.m) >= 2000 {
				delete(previewCache.m, k)
			}
		}
	}
	previewCache.m[u] = p
	previewCache.Unlock()
	return p
}

var (
	metaTagRe  = regexp.MustCompile(`(?is)<meta\s[^>]*>`)
	attrRe     = regexp.MustCompile(`(?is)([a-z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))`)
	titleTagRe = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	charsetRe  = regexp.MustCompile(`(?i)charset=["']?([a-z0-9_-]+)`)
)

func readPreview(u string) *linkPreview {
	p := &linkPreview{URL: u}
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		p.failed = true
		return p
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; DissonanceBot/"+appVersion+"; +link preview)")
	req.Header.Set("Accept", "text/html,application/xhtml+xml;q=0.9,image/*;q=0.8")
	req.Header.Set("Accept-Language", "fr,en;q=0.8")
	res, err := previewClient.Do(req)
	if err != nil {
		p.failed = true
		return p
	}
	defer res.Body.Close()
	final := res.Request.URL
	ct, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if res.StatusCode != 200 {
		p.failed = true
		return p
	}
	p.Site = final.Hostname()
	if strings.HasPrefix(ct, "image/") && ct != "image/svg+xml" {
		p.Image = final.String() // a link straight to a picture
		return p
	}
	if ct != "text/html" && ct != "application/xhtml+xml" {
		p.failed = true
		return p
	}
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	page := string(body)
	if i := strings.Index(strings.ToLower(page), "</head>"); i > 0 {
		page = page[:i]
	}
	latin1 := false
	if m := charsetRe.FindStringSubmatch(res.Header.Get("Content-Type")); m != nil {
		latin1 = isLatin1(m[1])
	} else if m := charsetRe.FindStringSubmatch(page); m != nil {
		latin1 = isLatin1(m[1])
	}
	if latin1 || !utf8.ValidString(page) {
		page = latin1ToUTF8(page)
	}
	meta := map[string]string{}
	for _, tag := range metaTagRe.FindAllString(page, 200) {
		var name, content string
		for _, a := range attrRe.FindAllStringSubmatch(tag, -1) {
			v := a[3] + a[4] + a[5]
			switch strings.ToLower(a[1]) {
			case "property", "name":
				name = strings.ToLower(v)
			case "content":
				content = v
			}
		}
		if name != "" && content != "" {
			if _, seen := meta[name]; !seen {
				meta[name] = content
			}
		}
	}
	pick := func(keys ...string) string {
		for _, k := range keys {
			if v := clean(meta[k]); v != "" {
				return v
			}
		}
		return ""
	}
	p.Title = pick("og:title", "twitter:title")
	if p.Title == "" {
		if m := titleTagRe.FindStringSubmatch(page); m != nil {
			p.Title = clean(m[1])
		}
	}
	p.Desc = pick("og:description", "twitter:description", "description")
	if s := pick("og:site_name"); s != "" {
		p.Site = s
	}
	if img := pick("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"); img != "" {
		if iu, err := final.Parse(img); err == nil && (iu.Scheme == "http" || iu.Scheme == "https") {
			p.Image = iu.String()
		}
	}
	p.Title, p.Desc, p.Site = cut(p.Title, 200), cut(p.Desc, 300), cut(p.Site, 80)
	if p.Title == "" && p.Desc == "" && p.Image == "" {
		p.failed = true
	}
	return p
}

func isLatin1(cs string) bool {
	cs = strings.ToLower(cs)
	return cs == "iso-8859-1" || cs == "iso-8859-15" || cs == "latin1" || cs == "windows-1252"
}

func latin1ToUTF8(s string) string {
	r := make([]rune, len(s))
	for i := 0; i < len(s); i++ {
		r[i] = rune(s[i])
	}
	return string(r)
}

func clean(s string) string { return strings.Join(strings.Fields(html.UnescapeString(s)), " ") }

func cut(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}

// handlePreviewImage: /preview/img?u=…&s=… (pictures of the cards, signed by the server).
func (srv *Server) handlePreviewImage(w http.ResponseWriter, r *http.Request) {
	u := r.URL.Query().Get("u")
	srv.mu.Lock()
	key, on := srv.previewKey(), srv.previewsOn()
	srv.mu.Unlock()
	if !on || !hmac.Equal([]byte(r.URL.Query().Get("s")), []byte(signPreview(key, u))) {
		http.Error(w, "lien invalide", http.StatusForbidden)
		return
	}
	pu, ok := previewURLOK(u)
	if !ok {
		http.Error(w, "lien invalide", http.StatusForbidden)
		return
	}
	req, _ := http.NewRequest("GET", pu.String(), nil)
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; DissonanceBot/"+appVersion+")")
	req.Header.Set("Accept", "image/avif,image/webp,image/png,image/jpeg,image/gif")
	res, err := previewClient.Do(req)
	if err != nil {
		http.Error(w, "image inaccessible", http.StatusBadGateway)
		return
	}
	defer res.Body.Close()
	ct, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	allowed := map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/avif": true}
	if res.StatusCode != 200 || !allowed[ct] {
		http.Error(w, "image inaccessible", http.StatusBadGateway)
		return
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 5<<20+1))
	if err != nil || len(data) > 5<<20 {
		http.Error(w, "image trop grande", http.StatusBadGateway)
		return
	}
	h := w.Header()
	h.Set("Content-Type", ct)
	h.Set("Cache-Control", "public, max-age=86400")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("X-Content-Type-Options", "nosniff")
	w.Write(data)
}
