# Audit de sécurité — Dissonance 1.10 → 1.10.1

*Date : 28 novembre 2026. Périmètre : serveur Go (`server/`), application web (`client/`),
configuration et chaîne de construction. Méthode : relecture du code (authentification, droits,
entrées réseau, HTTP, XMPP, fédération, stockage, rendu côté client), puis correction et tests de
non-régression.*

Cet audit a été fait par relecture de code avec l'aide d'une IA, sans test d'intrusion externe ni
analyse automatique des dépendances (à lancer en CI, voir la fin). Il ne remplace pas un audit
professionnel avant un déploiement sensible.

## Résumé

| # | Gravité | Problème | État |
|---|---|---|---|
| 1 | **Critique** | Élévation de privilèges par un rôle « utilisateurs » (création d'administrateur, prise de contrôle d'un compte administrateur) | Corrigé |
| 2 | **Élevée** | XSS par fichier chiffré déchiffré en `blob:` avec un type choisi par l'expéditeur | Corrigé |
| 3 | **Élevée** | Mot de passe d'application suffisant pour changer la sécurité du compte (e-mail → réinitialisation → prise de compte) | Corrigé |
| 4 | Moyenne | Changer / réinitialiser le mot de passe ne fermait pas les sessions existantes | Corrigé |
| 5 | Moyenne | Fédération : TLS facultatif (rétrogradation), SSRF via enregistrements DNS, domaine local usurpable dans Dialback | Corrigé |
| 6 | Moyenne | Notifications push : SSRF par rebinding DNS et redirections | Corrigé |
| 7 | Moyenne | Déni de service : connexions inactives sans limite, pas de délais HTTP, lecture XML non bornée avant contrôle de taille | Corrigé |
| 8 | Moyenne | Pas d'en-têtes de sécurité HTTP (CSP, anti-encadrement) | Corrigé |
| 9 | Faible | Accusés de lecture et sondages lisibles par des non-membres d'un salon privé | Corrigé |
| 10 | Faible | Emplacements d'envoi de fichiers illimités par compte (mémoire) | Corrigé |
| 11 | Faible | 4096 itérations SCRAM ; fichiers de configuration / base lisibles par tous | Corrigé |
| 12 | Faible | Clic sur une notification pouvant ouvrir une adresse extérieure | Corrigé |
| 13 | Info | Points d'exploitation à connaître (premier compte administrateur, reverse proxy…) | Documenté |

## Détail

### 1. Élévation de privilèges par les rôles du serveur — critique
Les rôles personnalisés (v1.10) donnent des droits partiels. Un compte avec le droit
« utilisateurs » pouvait :
- créer un compte **administrateur** (`create-user admin="1"`) ;
- changer le mot de passe d'un administrateur, lui retirer la double authentification, le suspendre.

Il pouvait donc devenir administrateur. **Correction** (`server/admin.go`) : un compte non
administrateur ne peut agir ni sur un administrateur ni sur un autre détenteur de rôle, et ne peut
pas créer d'administrateur. Les sessions ouvertes avec un mot de passe d'application n'ont plus
accès à l'administration. *Test : `security-audit.test.mjs`, premier test.*

### 2. XSS par fichier chiffré — élevée
Les fichiers OMEMO (`aesgcm://`) sont téléchargés, déchiffrés dans le navigateur puis affichés via
une URL `blob:`. Une telle URL appartient à l'origine de l'application ; son type venait du message
(`media-type`), donc de l'expéditeur. Un fichier annoncé `text/html` ou `image/svg+xml`, ouvert
dans un nouvel onglet (clic du milieu, « ouvrir dans un nouvel onglet »), exécutait son script avec
l'accès au compte et aux **clés OMEMO** stockées dans le navigateur. **Correction**
(`client/src/xmpp/omemo/files.ts`, `profile.ts`) : seuls les types passifs sont conservés (images
PNG/JPEG/GIF/WebP/AVIF, audio, vidéo, texte brut), le reste devient
`application/octet-stream` (téléchargement). Même règle pour les avatars. La nouvelle CSP
(point 8) ajoute une seconde barrière.

### 3. Mot de passe d'application trop puissant — élevée
Un mot de passe d'application (prévu pour Conversations, Gajim…) ouvrait une session pouvant
créer d'autres mots de passe d'application, activer la double authentification (et bloquer le
propriétaire) ou changer l'adresse e-mail de récupération — puis demander un lien « mot de passe
oublié » vers cette adresse : prise de contrôle complète à partir d'un mot de passe d'application
volé. **Correction** (`server/security.go`) : une session ouverte avec un mot de passe
d'application ne peut que lire sa page de sécurité (ni modifier, ni exporter les données) ; changer
l'adresse e-mail demande le mot de passe du compte, aussi dans l'application.

### 4. Sessions conservées après changement de mot de passe — moyenne
Après une réinitialisation (cas typique : compte compromis), les sessions de l'attaquant restaient
ouvertes. **Correction** : `setPassword` ferme toutes les autres sessions du compte (en plus de
révoquer mots de passe d'application et appareils de confiance).

### 5. Fédération — moyenne
- Si le serveur distant n'annonçait pas STARTTLS, la connexion continuait **en clair** : un
  intermédiaire pouvait retirer l'annonce et lire les messages. TLS est maintenant **exigé** dans
  les deux sens ; `-federation-insecure` (tests) l'autorise encore.
- Les adresses des serveurs distants viennent du DNS (enregistrements SRV) de domaines choisis par
  n'importe qui : un domaine pouvait faire se connecter le serveur à `127.0.0.1:6379` ou au réseau
  interne (SSRF aveugle). Les connexions sortantes refusent désormais les adresses non publiques,
  vérifiées **au moment de la connexion** (`server/netsafe.go`), sauf pour les domaines fixés par
  `federation-hosts`.
- Un serveur distant se présentant sous l'un de nos domaines est refusé d'emblée.

### 6. Notifications push — moyenne
L'adresse de notification est fournie par le client. Le contrôle « pas d'adresse interne » se
faisait par une résolution DNS séparée de la connexion (rebinding possible) et le client HTTP
suivait les redirections. **Correction** : client HTTP dédié qui vérifie l'adresse réellement
contactée et ne suit aucune redirection.

### 7. Déni de service — moyenne
- Une connexion WebSocket pouvait rester ouverte indéfiniment sans s'identifier, sans limite de
  nombre : désormais **3 minutes** pour se connecter, **2 minutes** d'inactivité maximale (le
  serveur envoie un ping toutes les 50 s, auquel le navigateur répond seul), **50 connexions
  simultanées par adresse IP** (web et applications).
- Le serveur HTTP n'avait aucun délai (attaque Slowloris) : délai d'en-têtes 15 s, inactivité 2 min,
  en-têtes limités à 64 Kio.
- Flux XMPP TCP (applications, fédération) : le décodeur XML lisait un élément entier en mémoire
  avant le contrôle de taille ; chaque stanza a maintenant un budget d'octets (1 Mio) et une
  profondeur maximale (64 niveaux), aussi pour le WebSocket. Trames de contrôle WebSocket validées
  (RFC 6455 §5.5).
- 20 demandes d'envoi de fichier en attente au plus par compte.

### 8. En-têtes de sécurité — moyenne
Ajoutés à toutes les réponses : `Content-Security-Policy` (scripts de l'application uniquement,
pas d'objets, `frame-ancestors 'none'`, `base-uri 'none'`), `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (caméra,
micro, écran : l'application seulement), `Cross-Origin-Opener-Policy`, et
`Strict-Transport-Security` en HTTPS. Les fichiers envoyés gardent leur politique plus stricte
(`sandbox`, téléchargement forcé hors médias).

### 9. Salons privés — faible
Les requêtes « qui a lu jusqu'où » et « résultats d'un sondage » répondaient à n'importe qui, y
compris pour un groupe privé (identité des lecteurs, votes). Réservées maintenant aux membres et
participants.

### 10 à 12. Durcissements
- SCRAM : 10 000 itérations pour les nouveaux mots de passe (valeur actuelle de Prosody/ejabberd).
- `dissonance.ini` créé en `0600` ; base SQLite (et `-wal`, `-shm`) en `0600` : elle contient les
  empreintes de mots de passe et les secrets de double authentification.
- Le service worker n'ouvre plus que des pages de l'application lors d'un clic sur une notification.

### 13. Points d'exploitation (à connaître)
- **Premier compte = administrateur** : sur un serveur public, créer son compte avant d'ouvrir
  l'accès, ou lancer avec `-admins moncompte`.
- **Reverse proxy** : il doit transmettre `X-Forwarded-For` / `X-Real-IP` et
  `X-Forwarded-Proto`. Sinon toutes les connexions semblent venir de `127.0.0.1`, qui n'est pas
  limité (limites d'inscription et de connexions par IP inopérantes).
- `/metrics` sans jeton n'est accessible que depuis la machine elle-même, sans en-tête de proxy ;
  définir un jeton (Administration → Paramètres → Supervision) pour Prometheus distant.
- Mot de passe minimal : 6 caractères (compatibilité) ; un minimum de 8 à 12 est conseillé —
  réglage possible dans une prochaine version.
- La page de test `harness.html` (bibliothèque cliente pour les tests) est servie par le binaire :
  sans risque particulier (aucun secret), mais retirable des déploiements.
- Les secrets d'exemple (`docker-compose.mariadb.yml` : `change-moi`) sont à remplacer.

## Ce qui a été vérifié sans problème
- Mots de passe : SCRAM-SHA-256/SHA-1 avec sel, comparaisons à temps constant ; compte inconnu
  traité comme un compte existant (pas d'énumération) ; blocage après échecs.
- Double authentification : TOTP (RFC 6238) avec anti-rejeu, codes de secours hachés.
- Adresse `from` des stanzas toujours réécrite par le serveur ; copies (carbons) et résultats
  d'archive vérifiés côté client (pas d'usurpation).
- SQL : requêtes toutes paramétrées ; `LIKE` échappé.
- XML : `encoding/xml` (pas d'entités externes ni d'expansion), directives refusées.
- Envoi de fichiers : identifiants aléatoires, nom nettoyé, taille exacte imposée, quota, fichiers
  servis avec `nosniff`, CSP `sandbox` et téléchargement forcé pour les types actifs (HTML, SVG).
- Émojis personnalisés : type détecté sur le contenu (PNG/GIF/WebP/JPEG seulement).
- Liens : seuls `http(s)://` deviennent cliquables ; pièces jointes limitées à `http(s)`.
- Jetons à usage unique et courte durée (sauvegarde, export, réinitialisation, relais média).
- OMEMO : implémentation testée contre les bibliothèques de référence (python-oldmemo,
  python-twomemo) ; signature des pré-clés vérifiée.

## Fonctions ajoutées en 1.13 à 1.18 (revue de conception)
- **Reprise de session XEP-0198 (1.18.1)** : identifiant de reprise aléatoire de 144 bits, utilisable
  seulement après une nouvelle authentification complète (mot de passe, double authentification)
  du même compte ; jamais après une fermeture volontaire ou une exclusion par l'administration
  (mot de passe changé, adresse bannie, mot de passe d'application révoqué) ; attente bornée à
  5 minutes, 5000 stanzas non confirmées au plus par session ; une connexion encore ouverte est
  remplacée par celle qui reprend (une seule à la fois).
- **Notifications XEP-0357 (1.18)** : par défaut, le service tiers ne reçoit que le nombre de
  messages en attente (ni expéditeur ni texte, comme mod_cloud_notify de Prosody) ; service de ce
  même serveur ou domaine bloqué refusés ; 10 inscriptions par compte, publish-options limitées à
  4 Kio ; erreurs définitives du service : inscription retirée (seules les réponses de la JID
  inscrite et d'identifiant attendu sont prises en compte) ; une notification par seconde et par
  application.
- **Liens d'invitation (1.18)** : codes de 10 caractères tirés de `crypto/rand` (≈ 57 bits),
  durée et nombre d'utilisations bornés côté serveur, 25 liens valables au plus par compte ;
  `/invite-info` limité à 30 demandes par minute et par adresse et muet sur les codes invalides
  (ni auteur ni salon) ; un lien ne crée jamais de compte quand les inscriptions sont fermées ; un
  lien vers un groupe privé n'est créé que par ses responsables, et ne fait pas entrer une personne
  bannie ; une utilisation comptée une seule fois par compte. Droit « Inviter des gens » retirable
  par groupe.
- **Assistant de premier lancement** : code de 12 caractères (≈ 59 bits) comparé à temps
  constant, tentatives limitées par adresse IP, inscriptions fermées tant que le serveur n'a pas
  d'administrateur ; plus aucun effet une fois l'administrateur créé.
- **Aperçu des liens** : pages lues par le serveur avec le même filtre anti-SSRF que la
  fédération (adresse réellement contactée vérifiée : pas de réseau local ni de rebinding DNS),
  3 redirections au plus, tailles limitées ; images relayées par une adresse signée HMAC (pas de
  relais ouvert), types PNG/JPEG/GIF/WebP/AVIF seulement (pas de SVG), CSP `sandbox` ; jamais pour
  les messages chiffrés ; 30 demandes par minute et par compte.
- **Webhooks** : secret de 216 bits dans l'adresse, comparé à temps constant, 30 messages par
  minute, 64 Ko ; marque « bot » posée par le serveur uniquement (retirée des messages des
  comptes). **Commandes** : créées par les administrateurs seulement (leur adresse peut donc être
  locale), requêtes signées HMAC-SHA256 avec horodatage, sans redirection, délai de 6 s, 10
  commandes par minute et par compte.
- **Mots de passe divulgués** : anonymat k (5 caractères hexadécimaux de l'empreinte SHA-1 + en-tête
  `Add-Padding`), appel réseau hors du verrou du serveur, échec = mot de passe accepté.
- **Application de bureau** : `contextIsolation`, `sandbox`, pas de `nodeIntegration` ; la page
  du serveur ne voit qu'une fonction (touche d'appuyer-pour-parler) ; navigation limitée à
  l'origine du serveur, liens externes dans le navigateur ; permissions (micro, caméra, écran,
  notifications) accordées à cette seule origine, USB/HID/série refusés ; messages IPC vérifiés
  selon la page qui les envoie.

## À faire régulièrement
- `govulncheck ./...` (dans `server/`) et `npm audit` (dans `client/`) — ajoutés au workflow
  GitHub ; construire les binaires avec la dernière version corrective de Go.
- Signaler une faille : voir [SECURITY.md](../SECURITY.md).
