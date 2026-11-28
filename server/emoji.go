package main

// Custom emojis (":nom:"), sticker packs, and the GIF search (Tenor), managed in the
// administration. Images are first sent with the normal file upload, then added by URL:
//
//   get  <emojis/>                               (anyone: urn:xmppchat:emoji:0)
//   set  <emoji-add name url/>  <emoji-delete name/>
//   set  <pack-add name/>  <pack-delete id/>  <sticker-add pack name url/>  <sticker-delete pack id/>
//
// HTTP: /emojis.json (list), /emojis/<file> (images), /gif/search?q= (proxy, keeps the key secret).

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const nsEmoji = "urn:xmppchat:emoji:0"

type CustomEmoji struct {
	Name    string `json:"name"`
	File    string `json:"file"`
	By      string `json:"by,omitempty"`
	Created string `json:"created,omitempty"`
}

type StickerPack struct {
	ID    string    `json:"id"`
	Name  string    `json:"name"`
	Items []Sticker `json:"items"`
}

type Sticker struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	File string `json:"file"`
}

var validEmojiName = regexp.MustCompile(`^[a-z0-9_]{2,32}$`)

func (srv *Server) emojiDir() string { return filepath.Join(srv.dataDir, "emojis") }

func (srv *Server) customEmojis() []CustomEmoji {
	var out []CustomEmoji
	_ = json.Unmarshal([]byte(srv.setting("emojis")), &out)
	return out
}

func (srv *Server) stickerPacks() []StickerPack {
	var out []StickerPack
	_ = json.Unmarshal([]byte(srv.setting("stickers")), &out)
	return out
}

func (srv *Server) saveJSONSetting(name string, v any) {
	b, _ := json.Marshal(v)
	if string(b) == "null" || string(b) == "[]" {
		srv.setSetting(name, "")
		return
	}
	srv.setSetting(name, string(b))
}

// importUpload copies an uploaded image (link of this server) into the emojis folder.
func (srv *Server) importUpload(link string, max int64) (string, error) {
	if srv.upload == nil {
		return "", fmt.Errorf("envoi de fichiers désactivé")
	}
	i := strings.Index(link, "/upload/")
	if i < 0 {
		return "", fmt.Errorf("lien d'un fichier envoyé sur ce serveur attendu")
	}
	id := strings.SplitN(link[i+len("/upload/"):], "/", 2)[0]
	if !validSlotID.MatchString(id) {
		return "", fmt.Errorf("lien invalide")
	}
	data, err := os.ReadFile(filepath.Join(srv.upload.dir, id, "data"))
	if err != nil {
		return "", fmt.Errorf("fichier introuvable")
	}
	if int64(len(data)) > max {
		return "", fmt.Errorf("image trop lourde (%d Ko au maximum)", max>>10)
	}
	ext := map[string]string{"image/png": ".png", "image/gif": ".gif", "image/webp": ".webp", "image/jpeg": ".jpg"}[http.DetectContentType(data)]
	if ext == "" {
		return "", fmt.Errorf("image PNG, GIF, WebP ou JPEG attendue")
	}
	os.MkdirAll(srv.emojiDir(), 0o755)
	name := randID() + ext
	if err := os.WriteFile(filepath.Join(srv.emojiDir(), name), data, 0o644); err != nil {
		return "", err
	}
	return name, nil
}

func (srv *Server) handleEmojiIQ(s *Session, el *Elem, q *Elem) {
	typ := el.Attr("type")
	ok := func(children ...*Elem) { s.SendElem(iqResult(el, srv.domain).Add(E(q.Name, nsEmoji).Add(children...))) }
	bad := func(cond, text string) { s.SendElem(withErrorText(stanzaError(el, "modify", cond), text)) }
	admin := srv.can(s.user, "emojis")
	if typ == "set" && !admin && !(q.Name == "emoji-add" && srv.setting("user_emoji") == "1") {
		s.SendElem(stanzaError(el, "auth", "forbidden"))
		return
	}
	switch {
	case q.Name == "emojis" && typ == "get":
		res := []*Elem{}
		for _, e := range srv.customEmojis() {
			res = append(res, E("emoji", nsEmoji, "name", e.Name, "url", "/emojis/"+e.File, "by", e.By))
		}
		for _, p := range srv.stickerPacks() {
			pe := E("pack", nsEmoji, "id", p.ID, "name", p.Name)
			for _, st := range p.Items {
				pe.Add(E("sticker", nsEmoji, "id", st.ID, "name", st.Name, "url", "/emojis/"+st.File))
			}
			res = append(res, pe)
		}
		ok(res...)

	case q.Name == "emoji-add":
		name := strings.Trim(strings.ToLower(q.Attr("name")), ": ")
		if !validEmojiName.MatchString(name) {
			bad("not-acceptable", "Nom : 2 à 32 lettres minuscules, chiffres ou _")
			return
		}
		list := srv.customEmojis()
		for _, e := range list {
			if e.Name == name {
				bad("conflict", "Ce nom existe déjà.")
				return
			}
		}
		if len(list) >= 500 {
			bad("resource-constraint", "500 émojis au maximum.")
			return
		}
		file, err := srv.importUpload(q.Attr("url"), 256<<10)
		if err != nil {
			bad("not-acceptable", err.Error())
			return
		}
		srv.saveJSONSetting("emojis", append(list, CustomEmoji{Name: name, File: file, By: s.user, Created: time.Now().UTC().Format(time.RFC3339)}))
		srv.audit(s.user, "émoji ajouté :"+name+":")
		ok()

	case q.Name == "emoji-delete":
		list := srv.customEmojis()
		for i, e := range list {
			if e.Name == q.Attr("name") {
				os.Remove(filepath.Join(srv.emojiDir(), e.File))
				srv.saveJSONSetting("emojis", append(list[:i:i], list[i+1:]...))
				srv.audit(s.user, "émoji supprimé :"+e.Name+":")
				break
			}
		}
		ok()

	case q.Name == "pack-add":
		name := trimLen(q.Attr("name"), 40)
		if name == "" {
			bad("not-acceptable", "Nom du paquet attendu.")
			return
		}
		p := StickerPack{ID: randID(), Name: name}
		srv.saveJSONSetting("stickers", append(srv.stickerPacks(), p))
		srv.audit(s.user, "paquet d'autocollants créé : "+name)
		ok(E("pack", nsEmoji, "id", p.ID))

	case q.Name == "pack-delete":
		packs := srv.stickerPacks()
		for i, p := range packs {
			if p.ID == q.Attr("id") {
				for _, st := range p.Items {
					os.Remove(filepath.Join(srv.emojiDir(), st.File))
				}
				srv.saveJSONSetting("stickers", append(packs[:i:i], packs[i+1:]...))
				srv.audit(s.user, "paquet d'autocollants supprimé : "+p.Name)
				break
			}
		}
		ok()

	case q.Name == "sticker-add":
		packs := srv.stickerPacks()
		for i := range packs {
			if packs[i].ID != q.Attr("pack") {
				continue
			}
			if len(packs[i].Items) >= 120 {
				bad("resource-constraint", "120 autocollants par paquet au maximum.")
				return
			}
			file, err := srv.importUpload(q.Attr("url"), 512<<10)
			if err != nil {
				bad("not-acceptable", err.Error())
				return
			}
			packs[i].Items = append(packs[i].Items, Sticker{ID: randID(), Name: trimLen(q.Attr("name"), 40), File: file})
			srv.saveJSONSetting("stickers", packs)
			ok()
			return
		}
		bad("item-not-found", "Paquet inconnu.")

	case q.Name == "sticker-delete":
		packs := srv.stickerPacks()
		for i := range packs {
			if packs[i].ID != q.Attr("pack") {
				continue
			}
			for j, st := range packs[i].Items {
				if st.ID == q.Attr("id") {
					os.Remove(filepath.Join(srv.emojiDir(), st.File))
					packs[i].Items = append(packs[i].Items[:j:j], packs[i].Items[j+1:]...)
					srv.saveJSONSetting("stickers", packs)
					break
				}
			}
		}
		ok()

	default:
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
	}
}

// ---------- HTTP ----------

var validEmojiFile = regexp.MustCompile(`^[A-Za-z0-9_-]+\.(png|gif|webp|jpg)$`)

func (srv *Server) handleEmojiFile(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/emojis/")
	if !validEmojiFile.MatchString(name) || srv.upload == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeFile(w, r, filepath.Join(srv.emojiDir(), name))
}

// /emojis.json: custom emojis and stickers (for clients that do not use the IQ).
func (srv *Server) handleEmojiList(w http.ResponseWriter, r *http.Request) {
	srv.mu.Lock()
	emojis, packs := srv.customEmojis(), srv.stickerPacks()
	srv.mu.Unlock()
	type item struct {
		Name string `json:"name"`
		URL  string `json:"url"`
	}
	out := struct {
		Emojis   []item `json:"emojis"`
		Stickers []any  `json:"stickers"`
	}{Emojis: []item{}, Stickers: []any{}}
	for _, e := range emojis {
		out.Emojis = append(out.Emojis, item{e.Name, "/emojis/" + e.File})
	}
	for _, p := range packs {
		var items []item
		for _, s := range p.Items {
			items = append(items, item{s.Name, "/emojis/" + s.File})
		}
		out.Stickers = append(out.Stickers, map[string]any{"id": p.ID, "name": p.Name, "items": items})
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-cache")
	json.NewEncoder(w).Encode(out)
}

// /gif/search?q=…&pos=…: search through Tenor with the key of the administration.
func (srv *Server) handleGifSearch(w http.ResponseWriter, r *http.Request) {
	srv.mu.Lock()
	provider, key, base := srv.setting("gif_provider"), srv.setting("gif_key"), srv.setting("gif_url")
	srv.mu.Unlock()
	if provider != "tenor" || key == "" {
		http.Error(w, "recherche de GIF non configurée", http.StatusNotFound)
		return
	}
	if !srv.limits.allow("gif:"+clientIP(r), 60, time.Minute) {
		http.Error(w, "trop de recherches", http.StatusTooManyRequests)
		return
	}
	if base == "" {
		base = "https://tenor.googleapis.com/v2"
	}
	qv := url.Values{"key": {key}, "client_key": {"xmppchat"}, "limit": {"24"}, "media_filter": {"tinygif,gif"}, "locale": {"fr_FR"}, "contentfilter": {"medium"}}
	endpoint := "/featured"
	if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" {
		qv.Set("q", trimLen(q, 100))
		endpoint = "/search"
	}
	if p := r.URL.Query().Get("pos"); p != "" {
		qv.Set("pos", trimLen(p, 100))
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Get(strings.TrimRight(base, "/") + endpoint + "?" + qv.Encode())
	if err != nil {
		log.Printf("GIF : %v", err)
		http.Error(w, "service de GIF injoignable", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	var tr struct {
		Results []struct {
			ID                 string `json:"id"`
			ContentDescription string `json:"content_description"`
			MediaFormats       map[string]struct {
				URL  string `json:"url"`
				Dims []int  `json:"dims"`
				Size int    `json:"size"`
			} `json:"media_formats"`
		} `json:"results"`
		Next string `json:"next"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&tr); err != nil || resp.StatusCode != 200 {
		http.Error(w, "réponse du service de GIF illisible", http.StatusBadGateway)
		return
	}
	type gif struct {
		ID      string `json:"id"`
		Title   string `json:"title"`
		Preview string `json:"preview"`
		URL     string `json:"url"`
		Width   int    `json:"width"`
		Height  int    `json:"height"`
		Size    int    `json:"size"`
	}
	out := struct {
		Results []gif  `json:"results"`
		Next    string `json:"next"`
	}{Results: []gif{}, Next: tr.Next}
	for _, g := range tr.Results {
		full, small := g.MediaFormats["gif"], g.MediaFormats["tinygif"]
		if full.URL == "" {
			continue
		}
		it := gif{ID: g.ID, Title: g.ContentDescription, Preview: small.URL, URL: full.URL, Size: full.Size}
		if it.Preview == "" {
			it.Preview = full.URL
		}
		if len(full.Dims) == 2 {
			it.Width, it.Height = full.Dims[0], full.Dims[1]
		}
		out.Results = append(out.Results, it)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}
