package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestLinkPreview(t *testing.T) {
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/article":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write([]byte(`<html><head><title>Titre de secours</title>
<meta property="og:title" content="Un  &eacute;t&eacute; &amp; des tomates">
<meta content='Le résumé de la page' name="description">
<meta property="og:site_name" content="Le Potager"><meta property="og:image" content="/img/une.png">
</head><body><meta property="og:title" content="pas celui-ci"></body></html>`))
		case "/vieux":
			w.Header().Set("Content-Type", "text/html; charset=iso-8859-1")
			w.Write([]byte("<title>Caf\xe9 cr\xe8me</title>"))
		case "/redir":
			http.Redirect(w, r, "/article", http.StatusFound)
		case "/img/une.png":
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte("\x89PNG\r\n\x1a\n"))
		case "/evil.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			w.Write([]byte("<svg onload=alert(1)>"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer fake.Close()
	old := previewClient
	previewClient = fake.Client()
	defer func() { previewClient = old }()

	p := readPreview(fake.URL + "/redir")
	if p.failed || p.Title != "Un été & des tomates" || p.Desc != "Le résumé de la page" || p.Site != "Le Potager" || p.Image != fake.URL+"/img/une.png" {
		t.Fatalf("%+v", p)
	}
	if p := readPreview(fake.URL + "/vieux"); p.Title != "Café crème" {
		t.Errorf("latin-1 : %q", p.Title)
	}
	if p := readPreview(fake.URL + "/evil.svg"); !p.failed {
		t.Error("SVG refusé")
	}
	if p := readPreview(fake.URL + "/nope"); !p.failed {
		t.Error("404")
	}
	for _, bad := range []string{"javascript:alert(1)", "file:///etc/passwd", "http://user:pw@exemple.fr/", "ftp://x"} {
		if _, ok := previewURLOK(bad); ok {
			t.Errorf("%s accepté", bad)
		}
	}

	// picture proxy: signed addresses only, pictures only
	srv := NewServer("x", &Store{Users: map[string]*User{}, Rooms: map[string]*Room{}}, true)
	key := srv.previewKey()
	get := func(u, sig string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		srv.handlePreviewImage(w, httptest.NewRequest("GET", "/preview/img?u="+url.QueryEscape(u)+"&s="+sig, nil))
		return w
	}
	img := fake.URL + "/img/une.png"
	if w := get(img, signPreview(key, img)); w.Code != 200 || w.Header().Get("Content-Type") != "image/png" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Errorf("image : %d", w.Code)
	}
	if w := get(img, "00"); w.Code != 403 {
		t.Errorf("signature fausse : %d", w.Code)
	}
	svg := fake.URL + "/evil.svg"
	if w := get(svg, signPreview(key, svg)); w.Code == 200 {
		t.Error("SVG servi")
	}
	// the real client refuses this machine
	previewClient = old
	if p := readPreview(fake.URL + "/article"); !p.failed {
		t.Error("adresse locale atteinte")
	}
}
