package main

// xmppd migrate <source> <destination>
// Copies all data between backends: json:…, sqlite:…, mysql:… (MariaDB).

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func migrateCmd(args []string) int {
	force := false
	var pos []string
	for _, a := range args {
		if a == "-force" || a == "--force" {
			force = true
		} else {
			pos = append(pos, a)
		}
	}
	if len(pos) != 2 {
		fmt.Fprintln(os.Stderr, `utilisation : xmppd migrate [-force] <source> <destination>
exemples :
  xmppd migrate json:data/store.json sqlite:data/xmppchat.db
  xmppd migrate sqlite:data/xmppchat.db "mysql:xmpp:motdepasse@tcp(127.0.0.1:3306)/xmppchat"
  xmppd migrate "mysql:xmpp:motdepasse@tcp(127.0.0.1:3306)/xmppchat" json:sauvegarde.json`)
		return 2
	}
	src, err := OpenStoreFull(pos[0])
	if err != nil {
		fmt.Fprintln(os.Stderr, "source :", err)
		return 1
	}
	defer src.Close()
	if !strings.Contains(pos[0], ":") || strings.HasPrefix(pos[0], "json:") {
		path := strings.TrimPrefix(pos[0], "json:")
		if _, err := os.Stat(path); err != nil {
			fmt.Fprintln(os.Stderr, "source introuvable :", path)
			return 1
		}
	}
	dst, err := OpenStoreFull(pos[1])
	if err != nil {
		fmt.Fprintln(os.Stderr, "destination :", err)
		return 1
	}
	defer dst.Close()
	if (len(dst.Users) > 0 || len(dst.Rooms) > 0) && !force {
		fmt.Fprintf(os.Stderr, "la destination contient déjà des données (%d comptes, %d salons) : ajouter -force pour la remplacer\n", len(dst.Users), len(dst.Rooms))
		return 1
	}
	if force && dst.sql != nil {
		for _, t := range []string{"users", "credentials", "roster", "pending_subscriptions", "offline_messages", "private_storage", "pep_nodes", "pep_items", "archive", "rooms", "room_affiliations", "push_subscriptions", "room_kinds", "settings", "user_security", "room_extra"} {
			if _, err := dst.sql.db.Exec("DELETE FROM " + t); err != nil {
				fmt.Fprintln(os.Stderr, "vidage :", err)
				return 1
			}
		}
		dst.sql.prints = map[string]string{}
		dst.sql.lastArc = map[string]string{}
	}
	dst.Users, dst.Rooms, dst.Settings = src.Users, src.Rooms, src.Settings
	if dst.sql == nil {
		os.MkdirAll(filepath.Dir(dst.path), 0o755)
	}
	if err := dst.Save(); err != nil {
		fmt.Fprintln(os.Stderr, "écriture :", err)
		return 1
	}
	msgs := 0
	for _, u := range src.Users {
		msgs += len(u.Archive)
	}
	for _, r := range src.Rooms {
		msgs += len(r.History)
	}
	fmt.Printf("migration terminée : %d comptes, %d salons, %d messages archivés\n", len(src.Users), len(src.Rooms), msgs)
	fmt.Println("les fichiers envoyés (dossier uploads) ne sont pas dans la base : copiez-les si le dossier change")
	return 0
}
