package main

// HTTP File Upload (XEP-0363): the client asks for a slot over XMPP, then PUTs the file over HTTP.
// Files are served back with headers that prevent them from running as code on our origin.

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const nsUpload = "urn:xmpp:http:upload:0"

type Uploader struct {
	dir       string
	publicURL string // e.g. https://chat.example.fr (no trailing slash)
	maxSize   int64
	quota     int64 // per user, 0 = unlimited
	// values of the command line (the administration can override them)
	defMaxSize, defQuota int64
	slots                map[string]*uploadSlot
}

type uploadSlot struct {
	id, user, filename, ctype string
	size                      int64
	expires                   time.Time
	inProgress                bool
}

type uploadMeta struct {
	User     string    `json:"user"`
	Filename string    `json:"filename"`
	Type     string    `json:"type"`
	Size     int64     `json:"size"`
	Created  time.Time `json:"created"`
}

var validSlotID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)

func sanitizeFilename(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = filepath.Base("/" + name)
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r == '/' {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." {
		name = "fichier"
	}
	if len(name) > 200 {
		ext := filepath.Ext(name)
		if len(ext) > 20 {
			ext = ""
		}
		name = name[:200-len(ext)] + ext
	}
	return name
}

func (srv *Server) uploadURL(id, filename string) string {
	return srv.upload.publicURL + "/upload/" + id + "/" + url.PathEscape(filename)
}

func (srv *Server) purgeSlots() {
	now := time.Now()
	for id, sl := range srv.upload.slots {
		if now.After(sl.expires) && !sl.inProgress {
			delete(srv.upload.slots, id)
		}
	}
}

func (srv *Server) handleUploadIQ(s *Session, el *Elem) {
	typ := el.Attr("type")
	if typ == "result" || typ == "error" {
		return
	}
	if len(el.Children) == 0 || typ != "get" {
		s.SendElem(stanzaError(el, "modify", "bad-request"))
		return
	}
	q := el.Children[0]
	up := srv.upload
	switch {
	case q.NS == nsDiscoI:
		s.SendElem(iqResult(el, srv.uploadDomain).Add(E("query", nsDiscoI).Add(
			E("identity", nsDiscoI, "category", "store", "type", "file", "name", "Envoi de fichiers"),
			E("feature", nsDiscoI, "var", nsUpload),
			E("feature", nsDiscoI, "var", nsDiscoI),
			E("x", nsData, "type", "result").Add(
				dataField("FORM_TYPE", "hidden", "", nsUpload),
				dataField("max-file-size", "text-single", "", strconv.FormatInt(up.maxSize, 10))))))
	case q.NS == nsDiscoT:
		s.SendElem(iqResult(el, srv.uploadDomain).Add(E("query", nsDiscoT)))
	case q.NS == nsUpload && q.Name == "request":
		size, err := strconv.ParseInt(q.Attr("size"), 10, 64)
		filename := sanitizeFilename(q.Attr("filename"))
		if err != nil || size <= 0 || q.Attr("filename") == "" {
			s.SendElem(stanzaError(el, "modify", "bad-request"))
			return
		}
		if size > up.maxSize {
			e := stanzaError(el, "modify", "not-acceptable")
			e.Child("error", nsClient).Add(E("file-too-large", nsUpload).Add(E("max-file-size", nsUpload).T(strconv.FormatInt(up.maxSize, 10))))
			s.SendElem(e)
			return
		}
		srv.purgeSlots()
		u := srv.store.Users[s.user]
		pending, open := int64(0), 0
		for _, sl := range up.slots {
			if sl.user == s.user {
				pending += sl.size
				open++
			}
		}
		if open >= 20 { // slots wait 5 minutes for their file: no more than 20 at once
			s.SendElem(stanzaError(el, "wait", "resource-constraint"))
			return
		}
		if quota := srv.quotaFor(s.user); quota > 0 && u.UploadBytes+pending+size > quota {
			s.SendElem(stanzaError(el, "wait", "resource-constraint"))
			return
		}
		ctype := strings.TrimSpace(q.Attr("content-type"))
		if _, _, err := mime.ParseMediaType(ctype); err != nil || ctype == "" {
			ctype = "application/octet-stream"
		}
		id := base64.RawURLEncoding.EncodeToString(randBytes(16))
		up.slots[id] = &uploadSlot{id: id, user: s.user, filename: filename, ctype: ctype, size: size, expires: time.Now().Add(5 * time.Minute)}
		link := srv.uploadURL(id, filename)
		s.SendElem(iqResult(el, srv.uploadDomain).Add(E("slot", nsUpload).Add(
			E("put", nsUpload, "url", link),
			E("get", nsUpload, "url", link))))
	default:
		s.SendElem(stanzaError(el, "cancel", "service-unavailable"))
	}
}

// inline display is only allowed for passive media types; everything else is a download.
func inlineSafe(ctype string) bool {
	mt, _, _ := mime.ParseMediaType(ctype)
	switch mt {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "application/pdf", "text/plain":
		return true
	}
	return strings.HasPrefix(mt, "audio/") || strings.HasPrefix(mt, "video/")
}

func (srv *Server) handleUploadHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Methods", "GET, HEAD, PUT, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Content-Type")
	h.Set("Access-Control-Max-Age", "86400")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/upload/")
	i := strings.IndexByte(rest, '/')
	if i < 0 || !validSlotID.MatchString(rest[:i]) {
		http.NotFound(w, r)
		return
	}
	id, name := rest[:i], rest[i+1:]
	dir := filepath.Join(srv.upload.dir, id)
	switch r.Method {
	case http.MethodPut:
		srv.uploadPut(w, r, id, name, dir)
	case http.MethodGet, http.MethodHead:
		data, err := os.ReadFile(filepath.Join(dir, "meta.json"))
		var meta uploadMeta
		if err != nil || json.Unmarshal(data, &meta) != nil || meta.Filename != name {
			http.NotFound(w, r)
			return
		}
		f, err := os.Open(filepath.Join(dir, "data"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		h.Set("Content-Type", meta.Type)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
		disp := "attachment"
		if inlineSafe(meta.Type) {
			disp = "inline"
		}
		h.Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": meta.Filename}))
		http.ServeContent(w, r, "", meta.Created, f) // supports Range (video seeking)
	default:
		http.Error(w, "méthode non autorisée", http.StatusMethodNotAllowed)
	}
}

func (srv *Server) uploadPut(w http.ResponseWriter, r *http.Request, id, name, dir string) {
	srv.mu.Lock()
	srv.purgeSlots()
	sl := srv.upload.slots[id]
	switch {
	case sl == nil:
		srv.mu.Unlock()
		if _, err := os.Stat(dir); err == nil {
			http.Error(w, "fichier déjà envoyé", http.StatusConflict)
		} else {
			http.Error(w, "emplacement inconnu ou expiré", http.StatusForbidden)
		}
		return
	case sl.inProgress:
		srv.mu.Unlock()
		http.Error(w, "envoi déjà en cours", http.StatusConflict)
		return
	case sl.filename != name:
		srv.mu.Unlock()
		http.Error(w, "nom de fichier différent", http.StatusForbidden)
		return
	case r.ContentLength != sl.size:
		srv.mu.Unlock()
		http.Error(w, fmt.Sprintf("taille attendue : %d octets", sl.size), http.StatusBadRequest)
		return
	}
	if ct := r.Header.Get("Content-Type"); ct != "" && sl.ctype != "application/octet-stream" && !strings.EqualFold(ct, sl.ctype) {
		srv.mu.Unlock()
		http.Error(w, "type de contenu différent", http.StatusBadRequest)
		return
	}
	sl.inProgress = true
	srv.mu.Unlock()

	fail := func(code int, msg string) {
		os.RemoveAll(dir)
		srv.mu.Lock()
		sl.inProgress = false
		srv.mu.Unlock()
		http.Error(w, msg, code)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fail(http.StatusInternalServerError, "stockage indisponible")
		return
	}
	tmp, err := os.CreateTemp(dir, "upload-*")
	if err != nil {
		fail(http.StatusInternalServerError, "stockage indisponible")
		return
	}
	n, err := io.Copy(tmp, io.LimitReader(r.Body, sl.size+1))
	tmp.Close()
	if err != nil || n != sl.size {
		fail(http.StatusBadRequest, "envoi incomplet")
		return
	}
	if err := os.Rename(tmp.Name(), filepath.Join(dir, "data")); err != nil {
		fail(http.StatusInternalServerError, "stockage indisponible")
		return
	}
	meta, _ := json.Marshal(uploadMeta{User: sl.user, Filename: sl.filename, Type: sl.ctype, Size: sl.size, Created: time.Now().UTC()})
	if err := os.WriteFile(filepath.Join(dir, "meta.json"), meta, 0o600); err != nil {
		fail(http.StatusInternalServerError, "stockage indisponible")
		return
	}
	srv.mu.Lock()
	delete(srv.upload.slots, id)
	if u := srv.store.Users[sl.user]; u != nil {
		u.UploadBytes += sl.size
		srv.save()
	}
	srv.mu.Unlock()
	log.Printf("upload %s/%s (%d octets) par %s", id, sl.filename, sl.size, sl.user)
	w.WriteHeader(http.StatusCreated)
}
