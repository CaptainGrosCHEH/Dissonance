package main

// Configuration file (dissonance.ini; xmppchat.ini before 1.10): every command-line option can be written there instead,
// one per line, "nom = valeur" (the option name without the dash). Sections [..] are only for
// reading comfort; lines starting with # or ; are comments. An option given on the command
// line wins over the file.
//
// The file is looked for in this order: -config <fichier>, dissonance.ini in the current folder,
// dissonance.ini next to the program (then the same with xmppchat.ini). Launched without any option (double click on Windows) and
// without a file, the server writes a commented example to start from.

import (
	"bufio"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
)

const configName = "dissonance.ini"

// oldConfigName: name used before version 1.10 (still read)
const oldConfigName = "xmppchat.ini"

// configSections: the options, grouped as in the example file.
var configSections = []struct {
	title string
	names []string
}{
	{"Serveur", []string{"domain", "listen", "public-url", "admins", "register", "setup"}},
	{"Données", []string{"db", "data", "upload-dir", "max-upload-mb", "upload-quota-mb"}},
	{"Certificat (HTTPS, applications XMPP, fédération)", []string{"acme", "acme-email", "acme-http", "acme-subdomains", "cert", "key"}},
	{"Applications XMPP natives (Conversations, Gajim, Dino, Monal…)", []string{"c2s", "c2s-tls"}},
	{"Fédération avec les autres serveurs XMPP / Jabber", []string{"federation", "federation-listen", "federation-insecure", "federation-hosts"}},
	{"Appels audio et vidéo", []string{"stun", "turn", "turn-secret"}},
	{"Notifications", []string{"push", "push-contact"}},
	{"Divers", []string{"source-url", "web", "pprof", "acme-directory", "acme-ca", "push-allow-http"}},
}

// loadConfig applies the configuration file to the options not given on the command line.
// Called after flag.Parse.
func loadConfig(explicit string, noArgs bool) {
	path, nextToExe := explicit, false
	if path == "" {
	search:
		for _, name := range []string{configName, oldConfigName} {
			if _, err := os.Stat(name); err == nil {
				path = name
				break
			}
			if exe, err := os.Executable(); err == nil {
				p := filepath.Join(filepath.Dir(exe), name)
				if _, err := os.Stat(p); err == nil {
					path, nextToExe = p, true
					break search
				}
			}
		}
	}
	if path == "" {
		if noArgs {
			if err := os.WriteFile(configName, []byte(exampleConfig()), 0o600); err == nil {
				log.Printf("configuration : exemple écrit dans %s (à modifier, puis relancer)", configName)
			}
		}
		return
	}
	given := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { given[f.Name] = true })
	f, err := os.Open(path)
	if err != nil {
		log.Fatalf("configuration %s : %v", path, err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	n := 0
	for sc.Scan() {
		n++
		line := strings.TrimSpace(strings.TrimPrefix(sc.Text(), "\ufeff"))
		if line == "" || line[0] == '#' || line[0] == ';' || line[0] == '[' {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			log.Fatalf("configuration %s, ligne %d : « nom = valeur » attendu", path, n)
		}
		k = strings.TrimPrefix(strings.TrimSpace(k), "-")
		v = strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' && v[len(v)-1] == '"' || v[0] == '\'' && v[len(v)-1] == '\'') {
			v = v[1 : len(v)-1]
		}
		switch strings.ToLower(v) {
		case "oui", "vrai", "on", "yes":
			v = "true"
		case "non", "faux", "off", "no":
			v = "false"
		}
		if flag.Lookup(k) == nil {
			log.Fatalf("configuration %s, ligne %d : option inconnue « %s »", path, n, k)
		}
		if given[k] {
			continue // the command line wins
		}
		if err := flag.Set(k, v); err != nil {
			log.Fatalf("configuration %s, ligne %d : %s : %v", path, n, k, err)
		}
	}
	if err := sc.Err(); err != nil {
		log.Fatalf("configuration %s : %v", path, err)
	}
	if nextToExe {
		// relative paths (data/…) are next to the program and its configuration
		os.Chdir(filepath.Dir(path))
	}
	log.Printf("configuration : %s", path)
}

// exampleConfig: every option, commented out with its default value and its description.
func exampleConfig() string {
	var b strings.Builder
	b.WriteString(`# Configuration du serveur Dissonance
#
# Une option par ligne : nom = valeur (oui/non pour les options à cocher).
# Enlever le # au début d'une ligne pour l'activer. Une option donnée sur la ligne de commande
# (ex. -domain autre.fr) passe avant ce fichier. Les réglages de la section Administration de
# l'application (inscriptions, double authentification, e-mail, limites…) ne sont pas ici :
# ils sont enregistrés avec les données.
#
# Exemple pour un serveur sur Internet, sans reverse proxy :
#   domain = chat.exemple.fr
#   listen = :443
#   acme = oui
#   acme-email = moi@exemple.fr
#   federation = oui
`)
	seen := map[string]bool{}
	section := func(title string, names []string) {
		fmt.Fprintf(&b, "\n[%s]\n", title)
		for _, n := range names {
			f := flag.Lookup(n)
			if f == nil || n == "config" {
				continue
			}
			seen[n] = true
			fmt.Fprintf(&b, "\n# %s\n", f.Usage)
			def := f.DefValue
			if def == "true" {
				def = "oui"
			} else if def == "false" {
				def = "non"
			}
			fmt.Fprintf(&b, "%s\n", strings.TrimRight(fmt.Sprintf("# %s = %s", n, def), " "))
		}
	}
	for _, s := range configSections {
		section(s.title, s.names)
	}
	var rest []string
	flag.VisitAll(func(f *flag.Flag) {
		if !seen[f.Name] && f.Name != "config" {
			rest = append(rest, f.Name)
		}
	})
	if len(rest) > 0 {
		section("Autres", rest)
	}
	return b.String()
}
