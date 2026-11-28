package main

// Languages of the interface. The texts of the application are written in French and used as keys;
// a language is a JSON file {"Envoyer": "Send", …} (see client/src/app/i18n.ts). Built-in files come
// with the application (web/lang/*.json); the administrator can add or override some in
// <data>/lang/<code>.json — by hand or from Administration → Langues. An added file for a built-in
// language only replaces the texts it contains.

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var langCodeRe = regexp.MustCompile(`^[a-z]{2,3}(-[a-z0-9]{2,8})?$`)

const maxLangFile = 2 << 20

type langInfo struct {
	Code     string  `json:"code"`
	Name     string  `json:"name"`
	Dir      string  `json:"dir,omitempty"`
	Coverage float64 `json:"coverage"`
	Custom   bool    `json:"custom,omitempty"`  // added or changed by the administrator
	BuiltIn  bool    `json:"builtIn,omitempty"` // comes with the application
}

func (srv *Server) langDir() string { return filepath.Join(srv.dataDir, "lang") }

// parseLang checks a language file: an object of strings or plural forms {"one": …, "other": …}.
func parseLang(data []byte) (map[string]any, error) {
	if len(data) > maxLangFile {
		return nil, errors.New("fichier trop grand (2 Mo au plus)")
	}
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, errors.New("JSON invalide : " + err.Error())
	}
	if len(m) > 50000 {
		return nil, errors.New("trop de textes")
	}
	for k, v := range m {
		switch x := v.(type) {
		case string:
		case map[string]any:
			if _, ok := x["other"].(string); !ok || strings.HasPrefix(k, "_") {
				return nil, errors.New("forme plurielle sans « other » : " + k)
			}
			for f, s := range x {
				if _, ok := s.(string); !ok || !map[string]bool{"zero": true, "one": true, "two": true, "few": true, "many": true, "other": true}[f] {
					return nil, errors.New("forme plurielle invalide : " + k)
				}
			}
		default:
			return nil, errors.New("valeur invalide pour : " + k)
		}
	}
	return m, nil
}

func (srv *Server) builtinLang(code string) map[string]any {
	if srv.web == nil {
		return nil
	}
	data, err := fs.ReadFile(srv.web, "lang/"+code+".json")
	if err != nil {
		return nil
	}
	m, _ := parseLang(data)
	return m
}

func (srv *Server) customLang(code string) map[string]any {
	data, err := os.ReadFile(filepath.Join(srv.langDir(), code+".json"))
	if err != nil {
		return nil
	}
	m, _ := parseLang(data)
	return m
}

// langMerged: the built-in texts, replaced by the administrator's ones.
func (srv *Server) langMerged(code string) map[string]any {
	b, c := srv.builtinLang(code), srv.customLang(code)
	if b == nil && c == nil {
		return nil
	}
	out := map[string]any{}
	for k, v := range b {
		out[k] = v
	}
	for k, v := range c {
		if s, ok := v.(string); ok && s == "" {
			continue // an empty text does not erase the built-in translation
		}
		out[k] = v
	}
	return out
}

func (srv *Server) langTemplate() map[string]any {
	if srv.web == nil {
		return nil
	}
	data, err := fs.ReadFile(srv.web, "lang/template.json")
	if err != nil {
		return nil
	}
	var m map[string]any
	json.Unmarshal(data, &m)
	return m
}

func langCodes(names []string) []string {
	var out []string
	for _, n := range names {
		code := strings.TrimSuffix(n, ".json")
		if strings.HasSuffix(n, ".json") && langCodeRe.MatchString(code) {
			out = append(out, code)
		}
	}
	return out
}

// languages: French (the language of the code) and every language file found.
func (srv *Server) languages() []langInfo {
	tpl := srv.langTemplate()
	total := 0
	for k := range tpl {
		if !strings.HasPrefix(k, "_") {
			total++
		}
	}
	seen := map[string]*langInfo{"fr": {Code: "fr", Name: "Français", Coverage: 1, BuiltIn: true}}
	if srv.web != nil {
		if ents, err := fs.ReadDir(srv.web, "lang"); err == nil {
			var names []string
			for _, e := range ents {
				names = append(names, e.Name())
			}
			for _, c := range langCodes(names) {
				if _, ok := seen[c]; !ok {
					seen[c] = &langInfo{Code: c, BuiltIn: true}
				}
			}
		}
	}
	if ents, err := os.ReadDir(srv.langDir()); err == nil {
		var names []string
		for _, e := range ents {
			names = append(names, e.Name())
		}
		for _, c := range langCodes(names) {
			if l, ok := seen[c]; ok {
				l.Custom = true
			} else {
				seen[c] = &langInfo{Code: c, Custom: true}
			}
		}
	}
	var out []langInfo
	for code, l := range seen {
		if code != "fr" {
			m := srv.langMerged(code)
			if m == nil {
				continue
			}
			l.Name, _ = m["_name"].(string)
			if l.Name == "" {
				l.Name = code
			}
			if d, _ := m["_dir"].(string); d == "rtl" {
				l.Dir = "rtl"
			}
			if total > 0 {
				done := 0
				for k := range tpl {
					if strings.HasPrefix(k, "_") {
						continue
					}
					if v, ok := m[k]; ok && v != "" {
						done++
					}
				}
				l.Coverage = float64(done) / float64(total)
			}
		}
		out = append(out, *l)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// handleLang serves /lang/index.json, /lang/template.json and /lang/<code>.json.
func (srv *Server) handleLang(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/lang/")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	switch {
	case name == "index.json":
		json.NewEncoder(w).Encode(srv.languages())
	case name == "template.json":
		tpl := srv.langTemplate()
		if tpl == nil {
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Has("download") {
			w.Header().Set("Content-Disposition", `attachment; filename="modele-traduction.json"`)
		}
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		enc.SetEscapeHTML(false)
		enc.Encode(tpl)
	default:
		code := strings.TrimSuffix(name, ".json")
		if !strings.HasSuffix(name, ".json") || !langCodeRe.MatchString(code) {
			http.NotFound(w, r)
			return
		}
		m := srv.langMerged(code)
		if m == nil {
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Has("download") {
			w.Header().Set("Content-Disposition", `attachment; filename="`+code+`.json"`)
		}
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		enc.SetEscapeHTML(false)
		enc.Encode(m)
	}
}

// adminLangIQ: list, add or replace, delete the administrator's language files (administrators only).
func (srv *Server) adminLangIQ(s *Session, el, q *Elem, ok func(...*Elem)) {
	bad := func(text string) { s.SendElem(withErrorText(stanzaError(el, "modify", "not-acceptable"), text)) }
	switch q.Name {
	case "languages":
		var list []*Elem
		for _, l := range srv.languages() {
			e := E("language", nsAdmin, "code", l.Code, "name", l.Name, "coverage", strconv.FormatFloat(l.Coverage, 'f', 3, 64))
			if l.Custom {
				e.SetAttr("custom", "1")
			}
			if l.BuiltIn {
				e.SetAttr("builtin", "1")
			}
			list = append(list, e)
		}
		ok(list...)
	case "language-upload":
		code := strings.ToLower(strings.TrimSpace(q.Attr("code")))
		if !langCodeRe.MatchString(code) || code == "fr" {
			bad("Code de langue invalide (ex. en, es, pt-br ; le français est la langue d’origine).")
			return
		}
		m, err := parseLang([]byte(q.Text))
		if err != nil {
			bad(err.Error())
			return
		}
		if n, _ := m["_name"].(string); strings.TrimSpace(n) == "" && srv.builtinLang(code) == nil {
			bad("Indiquez le nom de la langue dans le champ « _name » du fichier (ex. « Español »).")
			return
		}
		if err := os.MkdirAll(srv.langDir(), 0o755); err != nil {
			bad(err.Error())
			return
		}
		data, _ := json.MarshalIndent(m, "", "  ")
		if err := os.WriteFile(filepath.Join(srv.langDir(), code+".json"), data, 0o644); err != nil {
			bad(err.Error())
			return
		}
		srv.audit(s.user, "langue ajoutée ou modifiée : "+code)
		ok()
	case "language-delete":
		code := strings.ToLower(q.Attr("code"))
		if !langCodeRe.MatchString(code) {
			bad("Code de langue invalide.")
			return
		}
		if err := os.Remove(filepath.Join(srv.langDir(), code+".json")); err != nil {
			bad("Pas de fichier ajouté pour cette langue.")
			return
		}
		srv.audit(s.user, "langue supprimée : "+code)
		ok()
	default:
		s.SendElem(stanzaError(el, "cancel", "feature-not-implemented"))
	}
}
