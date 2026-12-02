# Historique des versions

Format inspiré de [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/). Les numéros suivent
`majeure.mineure.correctif`.

## 1.18.1 — 2026-12-02

**Ajouté**
- **Stream Management (XEP-0198)** pour les applications XMPP (TCP 5222/5223) et WebSocket :
  accusés de réception (`<r/>`, `<a/>`) et **reprise de session**. Quand la connexion d'un téléphone
  coupe (changement de réseau, mise en veille), sa session reste en ligne jusqu'à 5 minutes ;
  l'application se reconnecte avec `<resume/>` et retrouve sa ressource, ses salons, sa présence et
  tous les messages qu'elle n'avait pas confirmés. Sans reprise dans le délai, les messages non
  confirmés vont aux autres appareils ou sont gardés pour la prochaine connexion.
- Les notifications (Web Push et XEP-0357) partent aussi quand le seul appareil connecté est une
  session en attente de reprise : le téléphone est réveillé et se reconnecte.
- Administration → Connexions : les sessions « en attente de reprise » sont signalées.

**Modifié**
- Une session fermée volontairement (`</stream:stream>`, `<close/>`) ou par l'administration
  (exclusion, mot de passe changé, adresse bannie, mot de passe d'application révoqué) ne peut pas
  être reprise.

## 1.18 — 2026-12-02

**Ajouté**
- **Liens d'invitation** (`https://serveur/invite/CODE`) : « Inviter des gens » depuis un salon
  (clic droit, bouton de l'en-tête) ou le serveur ; 7 jours et sans limite par défaut, réglables de
  30 minutes à jamais et de 1 à 100 utilisations. Sans compte : inscription avec un encadré « X
  t'invite à rejoindre #salon », même quand les inscriptions sont sur invitation ou avec question
  anti-robots, puis arrivée dans le salon. Avec un compte : le salon s'ouvre (un groupe privé ajoute la
  personne comme membre). Liste de ses liens et suppression ; Administration → Invitations montre
  aussi l'auteur et le salon. Nouveau droit de groupe « Inviter des gens ».
- **Clic droit sur les salons** : marquer comme lu, ouvrir / rejoindre, vocal, inviter, copier
  l'adresse, paramètres, déplacer vers une catégorie, quitter, supprimer — selon les droits.
- **Menu du serveur** : clic droit sur son icône dans la barre de gauche, ou clic sur son nom
  au-dessus des salons (inviter, tout marquer comme lu, créer un salon ou une catégorie, identité du
  serveur, administration).
- **Notifications push des applications XMPP (XEP-0357)** : Conversations, Monal, Siskin… reçoivent
  une notification par leur service quand un message, un appel, une invitation ou une demande de
  contact arrive alors qu'aucun appareil n'est connecté (fédération requise). Contenu réglable par
  l'administration : nombre de messages seulement (par défaut), expéditeur, ou expéditeur et texte.
  Inscription retirée si le service la refuse.
- **Ouverture sur les salons du serveur** : première connexion dans le **salon d'accueil** (réglable
  par l'administration), puis reprise là où on était. Réglage « À l'ouverture de Dissonance » :
  dernier endroit, salons du serveur ou messages privés.

**Modifié**
- **Identité du serveur** devient une page à part de l'administration (nom, description, icône qui
  remplace le #, salon d'accueil), accessible aussi depuis le menu du serveur.
- Les entrées « danger » des menus (Bloquer, Quitter, Supprimer) ne sont plus affichées sur fond
  rouge en permanence.

## 1.17 — 2026-12-01

Les numéros 1.14 à 1.16 n'ont pas été publiés séparément : leurs changements sont regroupés ici.

**Ajouté**
- **Réglages de la caméra** (Paramètres → Voix et vidéo, ou la roue dentée de la barre d'appel) :
  choix de la caméra, qualité (360p, 480p, 720p, 1080p), image de soi en miroir ou non, aperçu en
  direct. Valables pour les appels à deux et les salons vocaux (relais et pair à pair) ; une autre
  caméra ou une autre qualité est prise tout de suite, même en plein appel. Caméra débranchée : celle
  par défaut est utilisée. Le micro choisi sert aussi aux appels à deux.
- **Explorer dans la partie centrale** : les salons d'un serveur (celui-ci ou un autre) en cartes,
  avec description, nombre de personnes présentes, vocal, langue, mot de passe ; recherche par
  nom ou description, tri par fréquentation ou par nom, affichage par pages. Les serveurs déjà
  explorés restent dans la colonne de gauche.
- **Un onglet par serveur** dans la barre de gauche : les salons rejoints sur d'autres serveurs
  sont rangés sous l'icône de leur serveur, avec les non-lus.
- **Identité du serveur** (Administration → Paramètres généraux) : nom, description et icône.
  L'icône remplace le « # » de la barre ; elle est partagée avec les autres serveurs Dissonance
  (formulaire XEP-0128 dans disco#info) et affichée chez eux par leur relais d'images.
- **Création des salons publics réservée** (option) aux administrateurs et aux modérateurs (rôles
  ayant le droit « Salons et groupes » ou « Signalements ») ; tout le monde garde les groupes privés.

- **Fermer une conversation privée** (croix au survol, ou clic droit → « Fermer la conversation ») :
  elle disparaît de la liste, ses messages sont gardés, et elle revient au prochain message.
- **Bloquer quelqu'un** (clic droit → « Bloquer », XEP-0191) : le serveur ne transmet plus ses
  messages, appels, demandes d'ami ni sa présence (ici ou depuis un autre serveur), et ne lui montre
  plus si vous êtes en ligne ; dans les salons, ses messages sont repliés (« Afficher » pour les
  voir). Liste dans Amis → Bloqués ; elle suit le compte sur tous les appareils et fonctionne avec
  les applications XMPP compatibles (Conversations, Gajim, Dino…).

- **Liste des membres des salons publics** : les personnes qui ont participé restent affichées
  quand elles ne sont pas connectées (« Hors ligne », avec « vu hier », « vu le 3 novembre »…),
  jusqu’à ce qu’elles quittent le salon. Les personnes exclues, bannies ou bloquées n’y figurent pas.
  Réglable (Administration → Paramètres généraux) : retirées 1 semaine, 1 mois, 3 mois, 6 mois ou
  1 an après leur dernière visite, ou fonctionnement habituel de XMPP (seules les personnes
  présentes, rien n'est retenu).

- **Tous les salons du serveur dans la liste**, comme les salons d'un serveur de discussion :
  textuels et vocaux, même ceux qu'on n'a jamais ouverts ou qu'on a quittés (en grisé ; un clic
  pour y entrer).
- **Catégories de salons** : les administrateurs et les modérateurs créent des catégories
  (« Nouvelle catégorie »), y rangent les salons par glisser-déposer, les renomment, les
  réordonnent (Monter / Descendre) ou les suppriment (les salons restent). Le « + » d'une catégorie
  crée un salon directement dedans ; les catégories repliées le restent.
- Les administrateurs et les modérateurs peuvent supprimer n'importe quel salon public depuis ses
  paramètres (bouton « Supprimer »), plus seulement depuis l'administration.

- **Groupes et permissions (ACL)** — Administration → Groupes et permissions (remplace « Rôles ») :
  - le groupe **Tout le monde** (tous les comptes, et les personnes des autres serveurs dans vos
    salons) et autant de groupes que voulu (nom, couleur, ordre) ; un compte peut être dans
    plusieurs groupes ;
  - droits de la **communauté** : voir les salons, écrire, envoyer des fichiers, rejoindre les
    vocaux, parler, créer des salons publics, créer des groupes privés ;
  - droits d'**administration** : modérer tous les salons, gérer les salons (catégories,
    permissions, suppression), comptes, connexions, signalements, invitations, annonces,
    fichiers, émojis, journaux ;
  - **permissions par catégorie et par salon** : pour chaque groupe, voir / écrire / fichiers /
    vocal / parler peuvent être autorisés, refusés ou hérités (menu ⋯ d'une catégorie, Paramètres
    du salon → Permissions). Exemples : salon d'annonces où seuls certains écrivent, salon caché
    réservé à un groupe, catégorie sans fichiers ;
  - tout est appliqué **par le serveur** (salon caché de l'annuaire et fermé, message refusé,
    vocal refusé, parole coupée), aussi pour les applications XMPP ; un changement de droits
    s'applique tout de suite (quelqu'un qui perd l'accès quitte le salon).
  L'ancien réglage « Qui peut créer des salons publics ? » devient le droit « Créer des salons
  publics » du groupe Tout le monde ; les rôles existants deviennent des groupes.

**Corrigé**
- Panneau du compte en bas à gauche : un long nom faisait sortir les boutons de la colonne ;
  couleurs restantes alignées sur le thème.
- Les pages plus hautes que l'écran (Administration → Sécurité, Modération automatique…) ne
  défilaient pas : le bas de la page était inaccessible.
- Une personne exclue ou bannie restait affichée « hors ligne » dans la liste des membres jusqu'au
  rechargement suivant de la liste.
- Appel pair à pair (mesh) : si la présence d'un participant dans le salon était renvoyée sans
  l'indication « dans l'appel » (salon rejoint de nouveau…), les autres le retiraient de l'appel ;
  l'application se réannonce désormais aussitôt.
- Explorer : pendant une recherche par description, une mise à jour de la liste des salons (salon créé,
  renommé…) faisait disparaître les cartes trouvées ; elles restent maintenant affichées.
- Écran de connexion : le champ « Serveur (WebSocket) » accepte aussi l'adresse courte
  (`chat.exemple.fr` ou `https://chat.exemple.fr`) ; l'adresse `wss://…/xmpp-websocket` en est déduite.
- Intégration continue : le Prosody système démarré par le paquet occupait le port 5269 et
  empêchait le test de fédération de démarrer.

**Modifié**
- `scripts/installer-linux.sh` : installation sur un serveur Linux en une commande (service
  systemd durci, HTTPS Let's Encrypt ou certificat auto-signé pour un réseau local, pare-feu).
- La page de connexion explique quand la page est ouverte sans HTTPS (au lieu de l'erreur
  « crypto.subtle is undefined »).
- **Application de bureau 1.17** : le nom du serveur (Identité du serveur) apparaît dans l'infobulle
  de la zone de notification et à la vérification de l'adresse ; « À propos » donne aussi la version
  du serveur. Elle reçoit automatiquement toutes les nouveautés de l'interface (Explorer, catégories,
  blocage, groupes et permissions…), chargée depuis le serveur.

## 1.13 — 2026-11-28

**Ajouté**
- **Assistant de premier lancement** : un serveur neuf affiche dans le navigateur un assistant en
  6 étapes (langue, compte administrateur, inscriptions, e-mail SMTP et confirmation des adresses,
  double authentification et règles des mots de passe, résumé), puis connecte l'administrateur.
  Il est protégé par un **code d'installation** affiché dans la console (et le navigateur s'ouvre
  tout seul sous Windows) ; les inscriptions sont fermées tant qu'il n'est pas terminé.
  `setup = non` dans `dissonance.ini` garde l'ancien comportement (premier compte = admin).
- **Politique de mots de passe** (Administration → Sécurité) : longueur minimale (6 à 128),
  2/3/4 sortes de caractères, refus des mots de passe courants (listes française et anglaise) et
  de l'identifiant, refus des mots de passe divulgués (**Have I Been Pwned**, anonymat k : seuls
  5 caractères de l'empreinte SHA-1 partent, désactivé par défaut). Appliquée à l'inscription, au
  changement et à la réinitialisation du mot de passe, aux comptes créés par l'administration ;
  les règles s'affichent sous les champs de mot de passe.
- **Webhooks et bots** : webhooks entrants par salon (Paramètres du salon → Webhooks ; JSON
  `{"text": …}`, formats de Slack et des webhooks de messagerie acceptés, 30 messages/minute) ;
  **commandes** `/meteo` créées par l'administration (Administration → Bots et webhooks) : requête
  POST JSON signée HMAC-SHA256 vers votre programme, réponse affichée dans le salon ; suggestions
  en tapant `/` ; messages de bot marqués « BOT » (impossible à imiter par un compte).
- **Aperçu des liens** : carte (site, titre, description, image) sous les messages contenant un
  lien. Le serveur lit la page (adresses publiques uniquement, 3 redirections, 1 Mo) et sert
  l'image par un relais signé : les lecteurs ne révèlent pas leur adresse au site. Jamais pour
  les messages chiffrés ; `<adresse>` entre chevrons = pas d'aperçu ; désactivable par
  l'administration et par appareil.
- **Modération automatique** (Administration → Modération automatique) : mots et expressions
  interdits (majuscules, accents et chiffres déguisés ignorés, joker `*`), nombre maximal de liens
  et de mentions, pas de liens ni de fichiers pour les comptes de moins de N minutes, message
  répété 3 fois en une minute ; sanction : bloquer, ou bloquer et rendre muet N minutes ;
  modérateurs et équipe de modération exemptés ; tout est noté dans le journal d'audit.
  **Anti-raid** : au-delà de N inscriptions en 10 minutes, inscriptions suspendues 30 minutes
  (seules les invitations fonctionnent), ou suspension manuelle (1 h / jusqu'à nouvel ordre).
- **Salons de conférence** (« Qui peut parler » → conférence) : les auditeurs lèvent la main, les
  modérateurs voient la file des mains levées et donnent ou retirent la parole.
- **Application de bureau Windows et Linux** (`desktop/`, Electron) : fenêtre dédiée, icône dans
  la zone de notification (non-lus, clignotement), démarrage avec le système, **appuyer-pour-parler
  global**, sélecteur d'écran ou de fenêtre (son de l'ordinateur sous Windows), page hors ligne
  avec nouvel essai. Paquets : installateur et portable Windows (construits sur Windows ou par
  GitHub Actions), .zip Windows, AppImage, .deb et .tar.gz Linux.

**Modifié**
- **Les salons textuels n'acceptent plus le vocal** : seuls les salons vocaux et les groupes
  privés ont un appel ; le serveur refuse aussi (relais et appels pair-à-pair).
- Comptes : date de création enregistrée (utilisée par la modération automatique).
- Messages du serveur contenant un nombre désormais traduits (« Mode lent : un message toutes les
  N secondes »…).

## 1.12 — 2026-11-28

**Ajouté**
- **Confirmation de l'adresse e-mail à l'inscription** (Administration → Sécurité et anti-abus) :
  le formulaire demande une adresse, un lien y est envoyé, le compte ne peut se connecter qu'après
  l'avoir ouvert. « Renvoyer le lien de confirmation » sur la page de connexion ; une adresse ne
  sert qu'à un compte ; option **domaines autorisés** (ex. réserver l'inscription aux adresses
  `@exemple.fr`, sous-domaines compris) ; comptes jamais confirmés supprimés après 7 jours ;
  confirmation manuelle par un administrateur (page Comptes, étiquette « e-mail non confirmé »).
- L'adresse confirmée devient l'adresse de récupération du compte (« mot de passe oublié »).
- Les applications XMPP (Conversations, Gajim…) voient le champ e-mail dans le formulaire
  d'inscription (XEP-0077).
- Plus de messages du serveur traduits (inscription, mot de passe oublié, droits…).

## 1.11 — 2026-11-28

**Ajouté**
- **Langues de l'interface** : anglais complet en plus du français. Chacun choisit sa langue
  (Statut et paramètres, ou page de connexion), mémorisée sur l'appareil.
- **Administration → Langues** : langue par défaut du serveur (ou « automatique » = langue du
  navigateur), liste des langues avec leur taux de traduction, téléchargement du modèle,
  **import d'une nouvelle langue** (fichier JSON) ou correction d'une langue intégrée, suppression.
  Les fichiers vont dans `data/lang/` (dépôt manuel possible).
- Pluriels selon la langue (formes CLDR), dates et tailles au format de la langue, langues écrites
  de droite à gauche (`_dir: rtl`), messages d'erreur du serveur traduits.
- `README.en.md` (présentation en anglais) et [guide de traduction](docs/TRADUIRE.md).
- Modèle de traduction généré à chaque construction (`client/public/lang/template.json`) avec le
  nombre de textes manquants par langue ; test `tests/i18n.test.mjs`.

**Modifié**
- Quelques textes corrigés au passage (accords au pluriel : « 1 membre », « 2 réponses »…).

## 1.10.1 — 2026-11-28 (sécurité)

Audit de sécurité ; détail et justification dans [docs/AUDIT-SECURITE.md](docs/AUDIT-SECURITE.md).
**Mise à jour recommandée.**

**Corrigé**
- Un compte ayant un rôle avec le droit « utilisateurs » pouvait créer un administrateur ou changer
  le mot de passe / retirer la double authentification d'un administrateur (élévation de privilèges).
- Un fichier chiffré (OMEMO) envoyé avec un type « page web » pouvait, ouvert dans un nouvel onglet,
  exécuter du code avec les droits de l'application (XSS) ; même protection pour les avatars.
- Une session ouverte avec un mot de passe d'application pouvait modifier la sécurité du compte
  (e-mail de récupération, mots de passe d'application, double authentification) ; le changement
  d'adresse e-mail demande désormais le mot de passe du compte.
- Changer ou réinitialiser le mot de passe ferme désormais les autres sessions ouvertes.
- Fédération : TLS obligatoire entre serveurs (sauf `-federation-insecure`), refus d'un serveur
  distant se présentant sous un de nos domaines, pas de connexion vers des adresses internes
  (SSRF) ; notifications push : contrôle de l'adresse au moment de la connexion, sans redirection.
- Déni de service : délai maximal pour se connecter (3 min), délai d'inactivité des WebSockets avec
  ping automatique, 50 connexions simultanées par adresse IP, délais du serveur HTTP (Slowloris),
  taille et profondeur des stanzas limitées avant lecture complète, 20 envois de fichiers en attente
  par compte.
- Salons privés : les accusés de lecture et résultats de sondages ne sont plus lisibles par les
  non-membres.

**Ajouté**
- En-têtes HTTP de sécurité : Content-Security-Policy stricte, `X-Frame-Options`, `nosniff`,
  `Referrer-Policy`, `Permissions-Policy`, HSTS en HTTPS.
- Option `source-url` et lien « code source » dans les paramètres (licence AGPL-3.0).
- SCRAM : 10 000 itérations pour les nouveaux mots de passe (4096 avant).
- Fichier de configuration créé en `0600`, base SQLite en `0600`.
- Tests de non-régression : `tests/security-audit.test.mjs`, `server/security_audit_test.go`.

## 1.10 — 2026-11

**Nom** : l'application s'appelle désormais **Dissonance** (fichier de configuration `dissonance.ini`,
l'ancien `xmppchat.ini` est encore lu ; binaires `dissonance-…`).

**OMEMO 2** (`urn:xmpp:omemo:2`, la version actuelle de XEP-0384 : Gajim, Dino 0.5, Kaidan…) en plus
d'OMEMO 0.3 — voir « Chiffrement de bout en bout » plus bas.

**Salons et conversations**
- **Messages épinglés** dans les salons (bouton punaise d'un message, réservé aux modérateurs ; punaise
  de l'en-tête pour la liste, visible de tous) ;
- **Fils de discussion** (XEP-0201) : « Répondre dans un fil » ouvre un panneau latéral, le message de
  départ affiche le nombre de réponses ;
- **Sondages** (bouton du champ de saisie) : choix unique ou multiple, résultats en direct, anonymes ou
  non, clôture par l'auteur ou un modérateur ; le serveur compte les votes (un vote par compte) ;
- **« en train d'écrire… »** dans les salons et **« Vu par … »** (petits avatars sous le dernier message
  lu, « Lu » en privé). Chacun peut les désactiver (Statut et paramètres, deux cases à cocher) : qui ne
  partage pas ses accusés de lecture ne voit pas ceux des autres.

**Rôles du serveur** (Administration → Rôles) : rôles personnalisés (nom, couleur) avec des droits
choisis parmi utilisateurs, sessions, signalements, salons, invitations, annonces, fichiers, émojis,
journal. Un « modérateur » peut ainsi traiter les signalements sans être administrateur ; le menu
d'administration n'affiche que ce que le rôle permet, et le serveur le vérifie.

**Fichiers** (Administration → Fichiers) : liste des fichiers envoyés (par compte, taille, date),
suppression, **quota par compte** (valeur par défaut `upload-quota-mb`, ou propre à un compte),
**espace utilisé par compte**, **effacement automatique** des fichiers de plus de N jours, recalcul de
l'espace utilisé.

**Supervision**
- `/metrics` : métriques **Prometheus** (comptes, connexions web/natives/fédération, salons, appels,
  messages, fichiers, mémoire, base de données…). Accessible depuis la machine du serveur, ou ailleurs
  avec le jeton défini dans Administration → Réglages → Supervision
  (`Authorization: Bearer <jeton>` ou `?token=<jeton>`) ;
- `/status` : page d'état publique pour Uptime Kuma, Gatus… : `200 {"status":"ok",…}` ou `503`
  si la base de données ne répond plus.

## 1.9

**Messages**
- **Modifier** (bouton, ou ↑ dans le champ vide), **supprimer** pour tout le monde (XEP-0308,
  XEP-0424 : le texte est effacé de l'archive du serveur), **répondre** avec citation cliquable
  (XEP-0461), **@mentions** avec suggestions, mise en évidence et pastille « @ » ;
- **Recherche dans l'historique** (loupe en haut d'une conversation) : mots (accents ignorés),
  auteur, dates ; les messages chiffrés sont cherchés dans le navigateur, le serveur ne peut pas les lire ;
- Avec SQLite/MariaDB, l'historique n'est plus chargé en mémoire : il est interrogé directement en base.

**Salons**
- Rôles et permissions : rendre muet (5 min à 7 jours, ou jusqu'à nouvel ordre), exclure et bannir
  avec une raison, salon modéré (seuls les membres écrivent), mode lent, **catégories** de salons ;
- Salons vocaux : « qui peut parler » (tout le monde, ou les membres — les autres écoutent),
  appliqué par le serveur ; modération des messages (XEP-0425).

**Vocal** (Paramètres → Voix et micro)
- Appuyer pour parler (touche au choix, ou bouton à maintenir sur mobile), choix du micro,
  suppression du bruit, annulation de l'écho, porte de bruit avec vumètre ;
- Volume de chaque personne (clic droit sur elle) ; son de l'écran partagé.

**Émojis personnalisés, autocollants, GIF** — gérés dans l'administration.

**Sécurité du compte** (Paramètres → Sécurité)
- **Double authentification** par application de codes (FreeOTP, Aegis, Google/Microsoft
  Authenticator…) avec QR code, 10 codes de secours, « faire confiance à cet appareil » ;
- **Mots de passe d'application** pour les applications XMPP (elles ne savent pas demander le code) ;
- Adresse e-mail et **mot de passe oublié** par e-mail ; changement de mot de passe ;
  **téléchargement de ses données**.

**Applications XMPP natives** : Conversations, Monal, Gajim, Dino, Siskin… se connectent sur le
port **5222** (STARTTLS) ou **5223** (TLS direct), comme sur n'importe quel serveur XMPP.

**Let's Encrypt automatique** : `-acme` obtient et renouvelle le certificat (voir plus bas).

**Anti-abus** : limites par adresse IP, invitations, question anti-robots, signalements, bannissements.

## Versions précédentes

- **1.9.1** — fichier de configuration `dissonance.ini` (au lieu des options en ligne de commande).
- **1.8** — SQLite par défaut ; le premier compte créé devient administrateur.
- **1.7** — amis, partage d'écran, émojis et réactions, fédération avec les autres serveurs XMPP,
  administration, tenue de charge 500–1000 utilisateurs.
- **1.6** — tous les salons publics du serveur affichés automatiquement.
- **1.5** — salons vocaux.
- **1.4** — chiffrement OMEMO, MariaDB, binaires Windows.
