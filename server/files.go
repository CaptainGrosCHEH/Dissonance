package main

// Shared files in the administration: space used per account, quota per account, list and
// deletion, automatic deletion of old files (setting upload_days), recount of the space used.
//
//   get <files user=""/>              files (newest first, 1000 at most) and usage per account
//   set <file-delete id/>  <set-quota name mb/> (mb -1: server default)  <files-recount/>

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"time"
)

type storedFile struct {
	ID string
	uploadMeta
}

// listUploads reads the metadata of every stored file.
func (srv *Server) listUploads() []storedFile {
	if srv.upload == nil {
		return nil
	}
	entries, _ := os.ReadDir(srv.upload.dir)
	var out []storedFile
	for _, e := range entries {
		if !e.IsDir() || !validSlotID.MatchString(e.Name()) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(srv.upload.dir, e.Name(), "meta.json"))
		if err != nil {
			continue
		}
		var m uploadMeta
		if json.Unmarshal(data, &m) == nil {
			out = append(out, storedFile{e.Name(), m})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Created.After(out[j].Created) })
	return out
}

// removeUpload deletes a file and gives its space back to its owner. Caller holds srv.mu.
func (srv *Server) removeUpload(id string) bool {
	if srv.upload == nil || !validSlotID.MatchString(id) {
		return false
	}
	dir := filepath.Join(srv.upload.dir, id)
	var m uploadMeta
	data, err := os.ReadFile(filepath.Join(dir, "meta.json"))
	if err != nil {
		return false
	}
	json.Unmarshal(data, &m)
	if err := os.RemoveAll(dir); err != nil {
		return false
	}
	if u := srv.store.Users[m.User]; u != nil {
		u.UploadBytes -= m.Size
		if u.UploadBytes < 0 {
			u.UploadBytes = 0
		}
		srv.save()
	}
	return true
}

// quotaFor: space allowed for an account (bytes, 0 = unlimited): its own quota, else the server's.
func (srv *Server) quotaFor(user string) int64 {
	var q map[string]int64
	if json.Unmarshal([]byte(srv.setting("quotas")), &q) == nil {
		if mb, ok := q[user]; ok {
			return mb << 20
		}
	}
	if srv.upload == nil {
		return 0
	}
	return srv.upload.quota
}

func (srv *Server) setQuota(user string, mb int64) {
	q := map[string]int64{}
	json.Unmarshal([]byte(srv.setting("quotas")), &q)
	if mb < 0 {
		delete(q, user)
	} else {
		q[user] = mb
	}
	if len(q) == 0 {
		srv.setSetting("quotas", "")
		return
	}
	srv.saveJSONSetting("quotas", q)
}

// recountUploads sets the space used by each account from the files really stored.
func (srv *Server) recountUploads() {
	used := map[string]int64{}
	for _, f := range srv.listUploads() {
		used[f.User] += f.Size
	}
	for name, u := range srv.store.Users {
		u.UploadBytes = used[name]
	}
	srv.save()
}

// purgeUploads deletes the files older than upload_days (maintenance, every hour).
func (srv *Server) purgeUploads() {
	days := srv.intSetting("upload_days", 0)
	if days <= 0 || srv.upload == nil {
		return
	}
	cut := time.Now().AddDate(0, 0, -days)
	n := 0
	for _, f := range srv.listUploads() {
		if f.Created.Before(cut) && srv.removeUpload(f.ID) {
			n++
		}
	}
	if n > 0 {
		log.Printf("fichiers : %d fichier(s) de plus de %d jours supprimé(s)", n, days)
	}
}

func (srv *Server) adminFiles(s *Session, el, q *Elem, act func(string)) {
	typ := el.Attr("type")
	ok := func(children ...*Elem) { s.SendElem(iqResult(el, srv.domain).Add(E(q.Name, nsAdmin).Add(children...))) }
	switch {
	case q.Name == "files" && typ == "get":
		files := srv.listUploads()
		usage := map[string]int64{}
		counts := map[string]int{}
		for _, f := range files {
			usage[f.User] += f.Size
			counts[f.User]++
		}
		var res []*Elem
		names := make([]string, 0, len(usage))
		for n := range usage {
			names = append(names, n)
		}
		sort.Slice(names, func(i, j int) bool { return usage[names[i]] > usage[names[j]] })
		for _, n := range names {
			res = append(res, E("usage", nsAdmin, "user", n, "bytes", strconv.FormatInt(usage[n], 10), "files", strconv.Itoa(counts[n]),
				"quota", strconv.FormatInt(srv.quotaFor(n), 10)))
		}
		only := q.Attr("user")
		shown := 0
		for _, f := range files {
			if only != "" && f.User != only {
				continue
			}
			if shown++; shown > 1000 {
				break
			}
			res = append(res, E("file", nsAdmin, "id", f.ID, "user", f.User, "name", f.Filename, "type", f.Type,
				"size", strconv.FormatInt(f.Size, 10), "created", f.Created.UTC().Format(time.RFC3339), "url", srv.uploadURL(f.ID, f.Filename)))
		}
		ok(res...)
	case q.Name == "file-delete" && typ == "set":
		if srv.removeUpload(q.Attr("id")) {
			act("fichier supprimé " + q.Attr("id"))
		}
		ok()
	case q.Name == "set-quota" && typ == "set":
		mb, err := strconv.ParseInt(q.Attr("mb"), 10, 64)
		if err != nil || srv.store.Users[q.Attr("name")] == nil {
			s.SendElem(withErrorText(stanzaError(el, "modify", "bad-request"), "compte ou quota invalide"))
			return
		}
		srv.setQuota(q.Attr("name"), mb)
		act("quota de " + q.Attr("name") + " : " + map[bool]string{true: "par défaut", false: q.Attr("mb") + " Mo"}[mb < 0])
		ok()
	case q.Name == "files-recount" && typ == "set":
		srv.recountUploads()
		act("espace des fichiers recalculé")
		ok()
	}
}
