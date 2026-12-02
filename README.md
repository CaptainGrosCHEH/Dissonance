# Dissonance

*[English version](README.en.md)*

**Messagerie, salons textuels et vocaux, appels audio/vidéo — auto-hébergés, chiffrés de bout en
bout, et compatibles avec tout l'écosystème XMPP.**

[![build](https://github.com/CaptainGrosCHEH/Dissonance/actions/workflows/release.yml/badge.svg)](https://github.com/CaptainGrosCHEH/Dissonance/actions/workflows/release.yml)
[![Licence : AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue.svg)](LICENSE)
![Go](https://img.shields.io/badge/serveur-Go-00ADD8)
![XMPP](https://img.shields.io/badge/protocole-XMPP-1d76db)

Dissonance, c'est **un seul fichier à lancer** (Windows ou Linux) qui contient à la fois un
serveur XMPP et une application web installable (PWA) pour ordinateur et mobile. Pas de base de
données à installer, pas de dépendance : on le lance, on ouvre le navigateur, on crée son compte.

Comme il parle le protocole ouvert **XMPP**, vos utilisateurs peuvent aussi se connecter avec
Conversations, Gajim, Dino, Monal…, discuter avec des personnes d'autres serveurs XMPP (Prosody,
ejabberd, jabber.fr…) et chiffrer leurs messages avec **OMEMO**.

![Un salon textuel](docs/captures/09-salon.png)

| Salon vocal | Fil de discussion et sondage | Administration |
|---|---|---|
| ![Salon vocal](docs/captures/vocal-2-connectes.png) | ![Sondage](docs/captures/community-2-poll.png) | ![Tableau de bord](docs/captures/admin-1-tableau-de-bord.png) |

## Fonctionnalités

**Discussion**
- Messages privés, groupes privés sur invitation, salons publics (tous affichés automatiquement),
  catégories de salons, historique côté serveur, recherche (accents ignorés).
- **Liens d'invitation** (`/invite/CODE`, durée et utilisations réglables), clic droit sur les salons
  et sur le serveur, ouverture sur le salon d'accueil puis reprise là où on était.
- Répondre avec citation, modifier, supprimer pour tous, @mentions, réactions, émojis
  personnalisés, autocollants, GIF, fils de discussion, messages épinglés, sondages.
- « en train d'écrire… », « Vu par » et « Lu » (désactivables par chacun).
- Fichiers, images et vidéos (glisser-déposer, coller), avec quota par compte.
- **Aperçu des liens** (titre, description, image) lu par le serveur : les lecteurs ne révèlent
  pas leur adresse au site ; jamais pour les messages chiffrés ; désactivable.
- **Webhooks** (un programme poste dans un salon) et **bots** à commandes `/meteo` (requête
  signée HMAC vers votre programme, réponse affichée dans le salon).

**Vocal et vidéo**
- Salons vocaux permanents : on clique, on parle ; qui est connecté est visible de tous.
- Relais intégré au serveur (des dizaines de participants) ou pair-à-pair automatique.
- Appels 1-à-1 audio/vidéo, partage d'écran, appuyer-pour-parler, suppression du bruit,
  volume par personne, salons où seuls les membres parlent.
- **Salons de conférence** : on lève la main, un modérateur donne (et retire) la parole.
- Les salons textuels restent textuels : le vocal est réservé aux salons vocaux et aux groupes.

**Sécurité et vie privée**
- Chiffrement de bout en bout **OMEMO 2 et OMEMO 0.3** (messages et fichiers), empreintes à
  vérifier, multi-appareils.
- Double authentification (application de codes), mots de passe d'application, mot de passe
  oublié par e-mail, export de ses données.
- Le serveur ne stocke que du chiffré pour les conversations OMEMO.

**Administration** (dans l'application)
- Tableau de bord, comptes, connexions, signalements, salons, invitations, annonces.
- Rôles personnalisés (ex. modérateur sans être administrateur), quotas et nettoyage des fichiers,
  journal d'audit, sauvegarde.
- **Assistant de premier lancement** dans le navigateur : compte administrateur, inscriptions,
  e-mail, sécurité, protégé par un code affiché dans la console du serveur.
- Anti-abus : inscriptions ouvertes / avec question / sur invitation / fermées, **confirmation de
  l'adresse e-mail** (avec domaines autorisés en option), limites par adresse IP, anti-flood,
  bannissements, serveurs fédérés bloqués.
- **Politique de mots de passe** réglable : longueur, sortes de caractères, mots de passe
  courants, fuites de données (Have I Been Pwned, anonymat k).
- **Modération automatique** : mots interdits (accents et chiffres déguisés ignorés, jokers),
  limites de liens et de mentions, nouveaux comptes sans liens, messages répétés, sanction
  (bloquer ou rendre muet), **anti-raid** (suspension des inscriptions en cas d'afflux).
- Supervision : métriques **Prometheus** (`/metrics`) et page d'état (`/status`).

**Application de bureau** (Windows, Linux) — [desktop/](desktop/README.md)
- Fenêtre dédiée, icône dans la zone de notification avec les non-lus, démarrage avec le système,
  **appuyer-pour-parler global** (fonctionne pendant un jeu), choix de l'écran à partager.

**Langues**
- Interface en **français** et en **anglais** ; chacun choisit la sienne (paramètres ou page de
  connexion), l'administrateur fixe la langue par défaut (ou celle du navigateur).
- **Ajouter une langue** sans programmer : un fichier JSON à remplir, importé depuis
  l'administration ([guide de traduction](docs/TRADUIRE.md)).

**Exploitation**
- SQLite (par défaut), MariaDB/MySQL ou fichier JSON ; migration entre eux.
- Certificat **Let's Encrypt** automatique, notifications push chiffrées, fichier `dissonance.ini`.
- Testé pour 500 à 1000 utilisateurs simultanés sur 2 cœurs (voir [le guide](docs/GUIDE.md#capacité--500-à-1000-utilisateurs)).

## Compatibilité

| | |
|---|---|
| **Serveur** | Windows 10/11 64 bits, Linux x86-64 et ARM64 (Raspberry Pi 4/5) — binaires statiques ; macOS en compilant soi-même |
| **Application de bureau** | Windows 10/11 64 bits, Linux x86-64 (AppImage, .deb, .tar.gz) — Electron |
| **Application web** | navigateurs récents : Chrome, Edge, Firefox, Safari ; installable sur Windows, macOS, Linux, Android, iOS (16.4+ pour les notifications). Testée automatiquement sous Chromium |
| **Applications XMPP** | Conversations, Monal, Gajim, Dino, Siskin, Cheogram… (ports 5222 STARTTLS / 5223 TLS) |
| **Autres serveurs** | fédération avec Prosody, ejabberd, Openfire… (testée avec Prosody 0.12) |
| **Chiffrement** | OMEMO 2 (Gajim, Dino 0.5, Kaidan) et OMEMO 0.3 (Conversations, Monal) ; testé contre python-twomemo et python-oldmemo |
| **Appels** | Jingle (Conversations, Dino, Movim, Monal) ; TURN/STUN (coturn) |
| **Stockage** | SQLite 3, MariaDB 10.11 et 11 (MySQL devrait fonctionner, non testé), JSON |

<details>
<summary>Standards XMPP pris en charge</summary>

RFC 6120/6121/7395 (XMPP, WebSocket), SASL SCRAM-SHA-256/SHA-1, XEP-0030, 0045 (salons), 0066,
0077 (inscription), 0084 (avatars), 0085 (« écrit… »), 0156, 0163 (PEP), 0166/0167/0176/
0320/0338/0339/0353 (appels Jingle), 0184 (accusés de réception), 0198 (reprise de session), 0199, 0201 (fils),
0203, 0215 (STUN/TURN), 0220 (Dialback), 0280 (carbons), 0308 (correction), 0313 (archive), 0333
(lu), 0357 (notifications push des applications XMPP), 0359, 0363 (envoi de fichiers), 0384 (OMEMO 0.3 et 2), 0402 (favoris), 0420 (SCE), 0421,
0424/0425 (suppression, modération), 0444 (réactions), 0454 (fichiers chiffrés), 0461 (réponses).
</details>

## Installation

### Essayer en 1 minute

1. Télécharger le binaire de la [dernière version](../../releases/latest) :
   `dissonance-windows-amd64.exe`, `dissonance-linux-amd64` ou `dissonance-linux-arm64`.
2. Le lancer (double-clic sous Windows ; `chmod +x dissonance-linux-amd64 && ./dissonance-linux-amd64`
   sous Linux).
3. Le navigateur s'ouvre (sous Windows) sur l'**assistant de premier lancement** ; sinon, ouvrir
   l'adresse affichée dans la console (`http://localhost:5280/?setup=CODE`). Le code
   d'installation affiché dans la console protège l'assistant : seule la personne qui a lancé le
   serveur peut créer le compte administrateur. (Avec `setup = non`, le premier compte créé devient
   administrateur, comme avant.)

Au premier lancement, un fichier `dissonance.ini` commenté est créé à côté du programme : toutes
les options y sont expliquées. Les données vont dans `data/`.

### Sur un serveur Linux, en une commande

```sh
# avec un nom de domaine (HTTPS Let's Encrypt automatique ; ports 80 et 443 ouverts)
sudo sh scripts/installer-linux.sh ./dissonance-linux-amd64 --domaine chat.exemple.fr --email vous@exemple.fr
# sans nom de domaine (réseau local) : certificat auto-signé
sudo sh scripts/installer-linux.sh ./dissonance-linux-amd64 --ip 192.168.1.20
```

Le script installe le service systemd, la configuration (`/etc/dissonance/dissonance.ini`), les
données (`/var/lib/dissonance`), ouvre le pare-feu s'il est actif et affiche l'adresse de
l'assistant de premier lancement. **HTTPS est obligatoire** : en `http://` (hors `localhost`), le
navigateur désactive le chiffrement — erreur « crypto.subtle is undefined » à la connexion —, le
micro et les notifications.

### En production (avec un nom de domaine)

Prérequis : un serveur avec un nom de domaine (ex. `chat.exemple.fr`) qui pointe vers lui.

**Option A — Dissonance gère HTTPS lui-même** (ports 80 et 443 ouverts) :

```ini
# dissonance.ini
domain = chat.exemple.fr
listen = :443
acme = oui
acme-email = vous@exemple.fr
```

**Option B — derrière un reverse proxy** (Caddy, nginx) : laisser `listen = 127.0.0.1:5280` et
indiquer `public-url = https://chat.exemple.fr`.

```caddyfile
chat.exemple.fr {
    reverse_proxy 127.0.0.1:5280
}
```

```nginx
server {
    server_name chat.exemple.fr;
    listen 443 ssl http2;          # + vos lignes ssl_certificate
    client_max_body_size 110m;     # au moins max-upload-mb
    location / {
        proxy_pass http://127.0.0.1:5280;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 1h;
    }
}
```

Les en-têtes `X-Real-IP` / `X-Forwarded-For` sont **indispensables** : sans eux, les limites par
adresse IP (inscriptions, connexions, échecs de mot de passe) ne fonctionnent pas.

**Ports** : 443 (ou 5280 derrière le proxy) pour le web ; 5222 et 5223 pour les applications XMPP ;
5269 pour la fédération (option `federation = oui`). Enregistrements DNS conseillés :

```
_xmpp-client._tcp.chat.exemple.fr.  SRV 0 5 5222 chat.exemple.fr.
_xmpps-client._tcp.chat.exemple.fr. SRV 0 5 5223 chat.exemple.fr.
_xmpp-server._tcp.chat.exemple.fr.  SRV 0 5 5269 chat.exemple.fr.
```

**Service systemd** (Linux) :

```ini
# /etc/systemd/system/dissonance.service
[Unit]
Description=Dissonance (XMPP)
After=network-online.target
Wants=network-online.target

[Service]
User=dissonance
WorkingDirectory=/var/lib/dissonance
ExecStart=/usr/local/bin/dissonance -config /etc/dissonance/dissonance.ini
Restart=on-failure
LimitNOFILE=65536
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/dissonance

[Install]
WantedBy=multi-user.target
```

```sh
sudo useradd --system --home /var/lib/dissonance --create-home dissonance
sudo systemctl enable --now dissonance
```

**Premiers réglages** (Administration, bouclier dans la barre de gauche) : inscriptions (ouvertes,
sur invitation…), double authentification obligatoire pour les administrateurs, e-mail (SMTP) pour
« mot de passe oublié », serveur TURN pour les appels derrière des pare-feux stricts.

**Mise à jour** : arrêter le service, remplacer le binaire, relancer (la base est migrée
automatiquement). **Sauvegarde** : le dossier `data/` (ou Administration → Sauvegarde ; avec
MariaDB, `mariadb-dump` en plus).

### Compiler depuis les sources

Go ≥ 1.24, Node.js 22 et [Bun](https://bun.sh) :

```sh
git clone https://github.com/CaptainGrosCHEH/Dissonance.git && cd dissonance
cd client && npm install && node build.mjs && cd ..   # application web → server/web
./scripts/build-release.sh                            # binaires (SQLite et MariaDB inclus) dans build/
```

`scripts/build-release.ps1` fait de même sous Windows. Détails (pilotes SQL, compilation
croisée) dans le [guide](docs/GUIDE.md#compiler).

## Documentation

- [Guide complet](docs/GUIDE.md) : toutes les fonctions, configuration, base de données,
  fédération, OMEMO, capacité, tests.
- [Traduire l'interface](docs/TRADUIRE.md)
- [Historique des versions](CHANGELOG.md)
- [Sécurité](SECURITY.md) et [dernier audit](docs/AUDIT-SECURITE.md)
- [Contribuer](CONTRIBUTING.md)

## Tests

```sh
cd server && go test ./...
npm i -D playwright && npx playwright install chromium
node --test --test-concurrency=1 tests/*.test.mjs
```

Plus de 150 tests de bout en bout pilotent de vrais navigateurs contre un vrai serveur (JSON,
SQLite et MariaDB), dont l'interopérabilité avec Prosody, slixmpp, python-oldmemo / twomemo et
Pebble (Let's Encrypt).

## Licence

[GNU AGPL-3.0](LICENSE). Vous pouvez utiliser, modifier et redistribuer Dissonance ; si vous faites
tourner une **version modifiée** accessible à d'autres, vous devez leur proposer son code source
(option `source-url`, affichée dans les paramètres de l'application).

Dissonance n'est affilié à aucun autre service de messagerie.
