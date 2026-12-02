# Dissonance — guide complet

Ce guide détaille toutes les fonctions, l'installation et l'exploitation. Présentation rapide : [README](../README.md).

## Fonctionnalités

**Application** (`client/`, React) : connexion et inscription, messages privés avec historique,
groupes privés sur invitation, salons publics (annuaire), envoi d'images/vidéos/fichiers
(glisser-déposer, coller, barre de progression), salons vocaux/vidéo (participants
visibles dans la liste des salons, indicateur de parole, grille vidéo), appels audio/vidéo 1-à-1
(fenêtre d'appel entrant), membres et modération, statut (en ligne/absent/ne pas déranger),
notifications, badges de non-lus, reconnexion automatique, affichage mobile, thème sombre.

**Tous les salons publics du serveur s'affichent automatiquement** : à la connexion, l'application rejoint chaque salon public, textuel ou vocal ; un salon
créé, renommé ou supprimé par quelqu'un apparaît ou disparaît aussitôt chez tous les connectés (le
serveur prévient les clients, et une vérification a lieu toutes les 15 s). Les nouveaux messages
apparaissent en non-lus, et on voit qui est dans chaque salon vocal. Quitter un salon (Paramètres
du salon → Quitter) le masque pour ce compte ; Explorer permet de le rejoindre à nouveau. Les
groupes privés restent sur invitation.

**Salons vocaux** (section Salons) : deux catégories repliables, « Salons
textuels » (#) et « Salons vocaux » (🔊), chacune avec son bouton +. Un **clic sur un salon vocal le
rejoint** directement (micro ouvert, caméra coupée) ; cliquer sur un autre salon vocal vous y déplace.
Les personnes connectées s'affichent **sous le salon, pour tout le monde**, même sans y être : avatar
entouré de vert quand elles parlent, micro coupé, sourdine, caméra. La zone centrale montre les
participants (grille vidéo) avec micro, caméra, sourdine et déconnexion ; avant de rejoindre, elle
indique qui est là. Bouton bulle : discussion texte du salon à côté du vocal. En bas à gauche :
« Vocal connecté » avec le nom du salon, puis **micro** et **sourdine** (casque) toujours accessibles,
qui s'appliquent aussi au prochain salon rejoint. Création : « + » de la catégorie, ou Créer → Nouveau
salon vocal. Le type « vocal » est une option du salon côté serveur (`x-xmppchat#roomconfig_voice`,
conservée en JSON, SQLite et MariaDB) ; les autres clients XMPP y voient un salon normal. Les salons
textuels et les groupes privés gardent leur bouton « Rejoindre le vocal » dans l'en-tête.

**Voix et vidéo** (Paramètres → Voix et vidéo → Régler, ou la roue dentée de la barre d'appel) :
micro, mode de transmission (micro ouvert ou appuyer pour parler), traitement du micro, porte de
bruit, son de l'écran partagé, et la **caméra** : appareil, qualité (Économe 360p, Normale 480p par
défaut, Haute 720p, Très haute 1080p pour les appels à deux), image de soi en miroir, bouton « Tester
la caméra » pour un aperçu. Changer de caméra ou de qualité en plein appel la remplace aussitôt ;
une caméra débranchée laisse place à celle par défaut. Dans les salons vocaux passant par le relais du
serveur, l'image envoyée fait 640 px de large (1280 px en Haute et Très haute).

**Installable (PWA)** sur Windows, Linux, macOS, Android et iOS : manifest, icônes, service
worker (l'application s'ouvre même hors ligne et se met à jour toute seule).
- Windows / Linux / macOS : Chrome ou Edge → icône « Installer » dans la barre d'adresse
  (ou Paramètres → « Installer » dans l'application).
- Android : Chrome → menu ⋮ → « Installer l'application ».
- iPhone / iPad : Safari → Partager → « Sur l'écran d'accueil ».
L'installation exige HTTPS (sauf sur `localhost`).

**Serveur** (`server/`, Go, aucune dépendance) :
- WebSocket (RFC 6455), XMPP sur WebSocket (RFC 7395), SASL SCRAM-SHA-256 / SCRAM-SHA-1 / PLAIN,
  inscription (XEP-0077), contacts et abonnements (RFC 6121), présence, messages, hors ligne
  (XEP-0203), multi-appareils (XEP-0280), ping, découverte (XEP-0030, XEP-0156).
- Archive des messages privés et des salons (XEP-0313, XEP-0359), PEP (XEP-0163) pour les favoris
  XEP-0402 (format partagé avec Conversations, Gajim, Dino ; migration automatique depuis XEP-0048).
- Salons et groupes (XEP-0045, XEP-0421), envoi de fichiers (XEP-0363, en-têtes de sécurité,
  quota), STUN/TURN pour les appels (XEP-0215, identifiants coturn temporaires).
- Relais des salons vocaux/vidéo (`/media`, WebCodecs Opus/VP8, jeton à usage unique).
- Données en JSON (par défaut), SQLite ou MariaDB/MySQL, écrites au plus toutes les 500 ms et à l'arrêt.

**Appels** :
- 1-à-1 : Jingle (XEP-0166/0167/0176/0320/0338/0339) + XEP-0353 (sonne sur tous les appareils),
  compatibles avec Conversations, Dino, Movim, Monal.
- Groupe : relais du serveur intégré (dizaines de participants) si le navigateur gère WebCodecs ;
  sinon, ou sur un autre serveur XMPP, mesh WebRTC (jusqu'à 6 personnes) signalé par la présence
  du salon et ses messages privés — fonctionne avec Prosody, ejabberd, etc.

**Notifications push** (Web Push, RFC 8030/8291/8292) : quand aucun de vos appareils n'est connecté,
le serveur envoie une notification chiffrée de bout en bout jusqu'au navigateur pour les messages
privés, les appels, les messages des groupes privés, les invitations et les demandes de contact.
À activer dans Paramètres → Notifications, sur chaque appareil. Option pour masquer le contenu.
Exige HTTPS ; sur iPhone/iPad (iOS 16.4+), l'application doit d'abord être ajoutée à l'écran
d'accueil. La clé du serveur (`vapid.pem`) est créée à côté des données : la conserver, sinon les
abonnements devront être refaits. Options : `-push=false`, `-push-contact mailto:vous@exemple.fr`.

**Notifications des applications XMPP (XEP-0357)** : Conversations, Monal, Siskin… s'inscrivent
d'elles-mêmes (le compte annonce `urn:xmpp:push:0`). Quand quelque chose arrive alors qu'aucun
appareil n'est connecté (message privé, appel, message de groupe privé, invitation, demande de
contact), le serveur publie une notification à leur service (par exemple `p2.siacs.eu` pour
Conversations), qui réveille le téléphone par Apple ou Google. Ce service est sur un autre serveur :
**la fédération doit être activée** (`-federation`). Par défaut la notification ne contient que le
nombre de messages en attente ; Administration → Paramètres généraux permet d'y ajouter l'expéditeur,
ou l'expéditeur et le début du message (ils passent alors par ce service tiers), ou de désactiver la
fonction. Une inscription refusée par le service (nœud inconnu, accès refusé) est retirée
automatiquement ; 10 inscriptions au plus par compte ; une notification par seconde au plus par
application lors d'une rafale. Les publish-options (secret de l'application) sont transmises telles
quelles.

**Reprise de session (XEP-0198, Stream Management)** : les applications qui la gèrent (Conversations,
Monal, Siskin, Gajim, Dino…) l'activent toutes seules. Quand la connexion d'un téléphone coupe sans
fermeture propre (changement de réseau, veille), la session reste « en ligne » jusqu'à 5 minutes
(moins si l'application le demande) : les messages qui arrivent sont gardés, et les notifications
(Web Push, XEP-0357) réveillent le téléphone. En se reconnectant, l'application reprend la même
session (même ressource, mêmes salons) et reçoit tout ce qu'elle n'avait pas confirmé. Si elle ne
revient pas à temps, la session se termine normalement et ses messages non confirmés sont remis aux
autres appareils, ou gardés pour la prochaine connexion. Une session fermée volontairement ou par
l'administration n'est jamais reprise. Administration → Connexions marque les sessions « en attente
de reprise ». Au-delà de 5000 messages jamais confirmés, la session est coupée.

**Chiffrement de bout en bout (OMEMO)**, **amis**, **émojis et réactions**, **partage d'écran**,
**fédération** avec les autres serveurs XMPP, **administration** et **capacité** : voir les sections
dédiées plus bas.

Limites connues : sur iPhone, une PWA ne peut pas faire sonner un appel quand elle est fermée
(une notification s'affiche).

## Amis, émojis, partage d'écran

- **Amis** : page d'accueil (bouton « Amis » en haut de la colonne) avec les onglets
  *En ligne*, *Tous*, *En attente* (demandes reçues, envoyées, invitations dans des groupes) et
  *Ajouter un ami* (nom d'utilisateur, ou adresse complète sur n'importe quel serveur XMPP).
- **Émojis** : sélecteur dans la zone de saisie (catégories, recherche en français, récents) ;
  émoticônes converties à l'envoi (`:)` → 🙂, `<3` → ❤️, `:fire:` → 🔥…) ; un message fait seulement
  d'émojis s'affiche en grand. **Réactions** sur chaque message (survol → 👍 ❤️ 😂 😮 ou sélecteur
  complet ; clic sur une réaction pour l'ajouter ou la retirer), en messages privés comme dans les
  salons, conservées dans l'historique (XEP-0444, compatibles Conversations, Dino, Gajim).
- **Partage d'écran** : bouton écran dans un salon vocal (barre du bas et panneau « Vocal connecté ») ;
  les autres voient l'écran en grand avec la mention EN DIRECT, aussi dans la liste des salons.
  Fonctionne avec le relais du serveur (jusqu'à 1280 px de large) comme en pair à pair. Pendant un
  appel vidéo 1-à-1, l'écran remplace la caméra (aussi visible depuis Conversations ou Dino).

## Premier lancement

Un serveur neuf (aucun compte, aucun administrateur) écrit dans sa console :

```
NOUVEAU SERVEUR : terminez la configuration dans le navigateur
  http://localhost:5280/?setup=K7QM-2HXP-W9TA
  Code d'installation : K7QM-2HXP-W9TA
```

et ouvre le navigateur tout seul sous Windows. L'assistant demande la langue, le compte
administrateur (avec son e-mail de récupération), qui peut s'inscrire, l'envoi d'e-mails (SMTP,
facultatif) et la confirmation des adresses, la double authentification et les règles des mots de
passe, puis connecte l'administrateur directement sur l'administration.

- Le **code d'installation** (12 caractères, sans caractères ambigus) empêche quelqu'un d'autre de
  prendre le serveur s'il est déjà visible sur Internet ; les inscriptions sont fermées tant que
  l'assistant n'est pas terminé. Un nouveau code est tiré à chaque démarrage.
- Pour l'ancien comportement (le premier compte inscrit devient administrateur) :
  `setup = non` dans `dissonance.ini` (ou `-setup=false`). `admins = …` désactive aussi l'assistant.

## Mots de passe

Administration → Sécurité et anti-abus → Mots de passe : longueur minimale (8 par défaut, 6 au
moins), nombre de sortes de caractères (minuscules, majuscules, chiffres, symboles), refus des mots
de passe courants (`123456`, `azerty`, `motdepasse`… et l'identifiant lui-même, actif par défaut)
et des mots de passe divulgués dans des fuites de données (**Have I Been Pwned**, désactivé par
défaut). Pour ce dernier, seuls les 5 premiers caractères de l'empreinte SHA-1 sont envoyés
(anonymat k) ; si le service ne répond pas, le mot de passe est accepté. Les règles valent pour
les nouveaux mots de passe (inscription, changement, réinitialisation, comptes créés par
l'administration), pas pour ceux qui existent.

## Modération automatique

Administration → Modération automatique (salons uniquement ; les conversations privées ne sont
jamais lues) :

- **Mots interdits**, un par ligne : `patate`, `gros mot`, `spam*` (le joker `*` remplace des
  lettres). Majuscules, accents et chiffres déguisés (`p4t4te`, `PÂTATE`) sont ignorés ; le mot
  doit être entier (`patate` ne bloque pas `patates`, `patate*` oui).
- **Limites** : liens et mentions par message ; comptes de moins de N minutes sans liens ni
  fichiers ; même message 3 fois en une minute.
- **Sanction** : bloquer (l'auteur voit pourquoi), ou bloquer et rendre muet N minutes dans le
  salon. Chaque blocage est noté dans le journal d'audit (auteur « automod »).
- Exemptés : modérateurs, propriétaires et administrateurs du salon, administrateurs du serveur,
  rôles ayant le droit « Signalements ».
- Messages chiffrés (OMEMO) : illisibles par le serveur, seule la répétition est détectée.
- **Anti-raid** : au-delà de N comptes créés en 10 minutes, les inscriptions sont suspendues
  30 minutes (les invitations fonctionnent toujours). Boutons « Suspendre 1 heure », « jusqu'à
  nouvel ordre », « Rouvrir les inscriptions ».

## Groupes et permissions

Administration → **Groupes et permissions**. Chaque compte est dans le groupe **Tout le monde**, et
dans les groupes que vous lui donnez (plusieurs possibles) ; il a les droits de tous ses groupes.

| Droit | Effet |
|---|---|
| Voir les salons | le salon apparaît dans la liste et l'annuaire, on peut y entrer |
| Écrire dans les salons | envoyer des messages |
| Envoyer des fichiers | joindre des fichiers et des images |
| Rejoindre les vocaux / Parler | entrer dans un vocal / y parler (sinon : écouter) |
| Créer des salons publics / des groupes privés | boutons de création |
| Modérer tous les salons | supprimer des messages, exclure, rendre muet partout (sauf groupes privés) |
| Gérer les salons | créer, modifier, supprimer, catégories, permissions |
| Comptes, Connexions, Signalements… | pages correspondantes de l'administration |

**Par catégorie et par salon**, les cinq premiers droits peuvent être *autorisés*, *refusés* ou
*hérités* pour chaque groupe (menu ⋯ d'une catégorie → Permissions ; Paramètres du salon →
Permissions). Ordre : droits des groupes → règles de la catégorie → règles du salon. À chaque
niveau, la règle de « Tout le monde » s'applique d'abord, puis celles des autres groupes de la
personne (un « autorisé » l'emporte sur un « refusé »). Les propriétaires et administrateurs du
salon, et les administrateurs du serveur, gardent tous les droits. Les groupes privés ne suivent
que les droits des groupes.

Exemples :
- *Annonces* : Tout le monde → Écrire : refusé ; Équipe → Écrire : autorisé.
- *Salon caché* : Tout le monde → Voir : refusé ; Membres → Voir : autorisé.
- *Catégorie sans fichiers* : Tout le monde → Envoyer des fichiers : refusé.
- *Nouveaux venus en lecture seule* : retirez « Écrire » à Tout le monde, créez un groupe
  « Membres » qui l'a, et ajoutez-y les gens.

## Identité du serveur et création des salons

Administration → Configuration → **Identité du serveur** (aussi par un clic droit sur l'icône du
serveur dans la barre de gauche, ou sur son nom au-dessus des salons) : nom (40 caractères),
description, icône (recadrée en 256 × 256) et **salon d'accueil**. L'icône remplace le # de la barre
de gauche. Elles s'affichent dans la barre de gauche, dans Explorer, et sur
les **autres serveurs Dissonance** : leurs utilisateurs voient ce nom et cette icône à côté de vos
salons (champ `FORM_TYPE = urn:xmppchat:server-info:0` du disco#info du domaine et du service de
salons ; l'image passe par le relais de leur propre serveur). Les autres logiciels XMPP affichent
les initiales du domaine.

La création des salons publics et des groupes privés se règle par les droits « Créer des salons
publics » et « Créer des groupes privés » des groupes (voir Groupes et permissions).

## À l'ouverture de l'application

À la première connexion sur un appareil, Dissonance s'ouvre sur **les salons du serveur**, dans le
**salon d'accueil** choisi par l'administration (sinon le premier salon textuel de la liste). Ensuite,
il **reprend là où on était** (dernier salon ou dernière conversation privée). Réglage par personne :
Paramètres → « À l'ouverture de Dissonance » : reprendre là où j'étais, les salons du serveur, ou les
messages privés. Les messages privés non lus restent signalés par le badge de l'icône d'accueil.

## Liens d'invitation

« **Inviter des gens** » : clic droit sur un salon, bouton 👤+ de l'en-tête d'un salon, ou menu du
serveur (clic droit sur son icône, ou clic sur son nom au-dessus des salons). Un lien
`https://serveur/invite/CODE` est créé aussitôt (7 jours, utilisations illimitées) ; « Modifier le
lien » en crée un autre : de 30 minutes à jamais, de 1 à 100 utilisations ou sans limite.

- **Sans compte**, le lien ouvre l'inscription avec le code déjà rempli et un encadré « alice t'invite
  à rejoindre #général sur La Cave ». Il fonctionne même quand les inscriptions sont **sur invitation
  seulement** ou demandent la question anti-robots ; il ne crée pas de compte quand elles sont
  **fermées**. Le nouveau compte arrive directement dans le salon.
- **Avec un compte**, le lien ouvre le salon ; pour un **groupe privé**, il fait aussi de la personne
  un membre (seuls les responsables du groupe peuvent créer ces liens). Une personne bannie du salon
  n'y entre pas.
- Chacun retrouve **ses liens** en bas de la fenêtre (avec leurs utilisations) et peut les supprimer ;
  l'administration (droit « Invitations ») les voit tous dans Administration → Invitations, avec leur
  auteur et leur salon.
- Le droit **« Inviter des gens »** (Groupes et permissions) est donné à « Tout le monde » sur les
  nouveaux serveurs ; sur un serveur existant, cochez-le dans le groupe « Tout le monde » (ou un autre)
  pour que les membres puissent inviter. Les administrateurs peuvent toujours.
- Les codes font 10 caractères (≈ 57 bits) ; 25 liens encore valables au plus par personne ; la page
  qui présente un lien (`/invite-info`) est limitée à 30 demandes par minute et par adresse.

## Menus du clic droit

- **Sur un salon** : marquer comme lu, ouvrir ou rejoindre, rejoindre / quitter le vocal, inviter
  des gens, copier l'adresse du salon ; pour son responsable ou l'équipe : paramètres du salon,
  déplacer vers une catégorie (ou l'en retirer) ; quitter le salon ; supprimer le salon.
- **Sur le serveur** (son icône dans la barre de gauche, ou son nom au-dessus des salons) : inviter
  des gens, tout marquer comme lu, créer un salon ou une catégorie, explorer, identité du serveur,
  administration.
- Les menus s'utilisent aussi au clavier (flèches, Entrée, Échap).

## Salons de conférence

Dans un salon vocal, Paramètres du salon → « Qui peut parler » → *conférence*. Seuls les
modérateurs (propriétaires et administrateurs du salon compris) parlent ; les autres écoutent et
peuvent **lever la main**. Les modérateurs voient la file des mains levées sous la grille et
cliquent sur « Donner la parole » ou « Refuser » ; « Retirer la parole » rend auditeur. La parole
donnée dure jusqu'à ce que la personne quitte le vocal.

Les **salons textuels** n'ont pas de vocal (ni bouton, ni appel accepté par le serveur) : créez un
salon vocal. Les groupes privés gardent leurs appels.

## Aperçu des liens

Le premier lien d'un message affiche une carte (site, titre, description, image). C'est le
serveur qui lit la page (adresses publiques uniquement : pas d'accès au réseau local, 3
redirections, 1 Mo de HTML, images de 5 Mo au plus, pas de SVG) et qui relaie l'image par une
adresse signée : les lecteurs ne révèlent pas leur adresse IP au site. Résultats gardés une heure.
Pas d'aperçu pour les messages chiffrés, ni pour un lien écrit entre chevrons `<https://…>`.
Désactivable pour tout le serveur (Paramètres généraux) ou par appareil (Statut et paramètres).

## Webhooks et bots

**Webhook entrant** — Paramètres du salon → Webhooks → « Créer un webhook » (propriétaires et
administrateurs du salon). L'adresse secrète reçoit un POST :

```sh
curl -X POST https://chat.exemple.fr/hooks/ID/SECRET \
     -H 'Content-Type: application/json' \
     -d '{"text": "Déploiement terminé ✅", "username": "CI"}'
```

`text` ou `content`, `username` facultatif (sinon le nom du webhook) ; les formats de Slack
(`payload=…`) et `text/plain` sont acceptés. Réponse `204`. 30 messages par minute et par webhook,
4000 caractères par message. Le message porte l'étiquette **BOT** (un compte ne peut pas l'imiter).

**Commande** — Administration → Bots et webhooks : `/meteo` + adresse de votre programme (+ salon,
ou tous). Quand quelqu'un écrit `/meteo Lyon`, le serveur envoie :

```http
POST /meteo
Content-Type: application/json
X-Dissonance-Timestamp: 1764370000
X-Dissonance-Signature: sha256=<HMAC-SHA256(secret, horodatage + "." + corps), en hexadécimal>

{"command":"meteo","args":"Lyon","text":"/meteo Lyon","room":"general@conference.chat.exemple.fr",
 "roomName":"Général","user":"bob@chat.exemple.fr","nick":"bob","messageId":"…","timestamp":"…"}
```

La réponse `{"text": "…", "username": "…"}` (ou du texte brut) est affichée dans le salon ; `204`
= rien à afficher. Délai : 6 s. Vérifiez la signature avec le secret affiché à la création (et
refusez un horodatage trop ancien). Exemple minimal en Python :

```python
import hmac, hashlib, json
from http.server import BaseHTTPRequestHandler, HTTPServer
SECRET = b"le-secret-affiché"
class Bot(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        sig = "sha256=" + hmac.new(SECRET, self.headers["X-Dissonance-Timestamp"].encode() + b"." + body, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, self.headers["X-Dissonance-Signature"]):
            return self.send_error(403)
        cmd = json.loads(body)
        out = json.dumps({"text": f"Il fait beau à {cmd['args'] or 'Paris'} ☀️"}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(out)
HTTPServer(("127.0.0.1", 8081), Bot).serve_forever()
```

Les commandes étant créées par un administrateur, leur adresse peut être sur la même machine
(`http://127.0.0.1:8081/`). Les messages chiffrés ne déclenchent pas de commande.

## Application de bureau

Voir [desktop/README.md](../desktop/README.md) : Windows (installateur, portable, .zip) et Linux
(AppImage, .deb, .tar.gz), icône dans la zone de notification, démarrage avec le système,
appuyer-pour-parler global, choix de l'écran partagé.

## Confirmation de l'adresse e-mail à l'inscription

Administration → Sécurité et anti-abus → « Confirmation de l'adresse e-mail à l'inscription »
(nécessite l'envoi d'e-mails, page E-mail). Le formulaire d'inscription demande alors une adresse ;
le compte est créé mais ne peut pas se connecter avant que son propriétaire ait ouvert le lien
reçu (`https://votre-serveur/?verify=…`).

- Une adresse ne sert qu'à un compte ; elle devient l'adresse de récupération du mot de passe.
- « Domaines e-mail autorisés » : par exemple `exemple.fr` pour réserver l'inscription au
  personnel d'une organisation (les sous-domaines sont acceptés).
- La page de connexion propose « Renvoyer le lien de confirmation » ; les comptes jamais confirmés
  sont supprimés au bout de 7 jours (le nom redevient libre).
- Page Comptes : étiquette « e-mail non confirmé » et bouton « Confirmer l'adresse » (personne qui
  ne reçoit pas le message). Les comptes créés par un administrateur ne sont pas concernés.
- Les applications XMPP qui s'inscrivent elles-mêmes voient le champ « e-mail » (XEP-0077) ;
  à la connexion avant confirmation, elles reçoivent un refus avec le message explicatif.

## Langues de l'interface

Français et anglais sont intégrés. Chacun choisit sa langue dans « Statut et paramètres » ou en bas
de la page de connexion (choix gardé sur l'appareil). L'administrateur règle la langue par défaut
dans Administration → Langues (« automatique » = langue du navigateur), et peut y importer une
nouvelle langue ou corriger une langue existante avec un fichier JSON — voir
[TRADUIRE.md](TRADUIRE.md). Les fichiers ajoutés sont dans `data/lang/<code>.json`.

## Fédération : autres serveurs XMPP

Avec `-federation`, le serveur échange avec les autres serveurs XMPP (Prosody, ejabberd, Openfire,
jabber.fr, conversations.im, movim.eu…) :
- ajouter des amis `nom@autre-serveur.fr`, leur écrire (chiffré OMEMO compris), voir leur présence ;
- **rejoindre les salons des autres serveurs** : Explorer → « Autres serveurs XMPP » (taper le nom
  du serveur pour voir ses salons publics) ou Créer → Rejoindre par adresse. Ces salons apparaissent
  dans une catégorie « Autres serveurs » ;
- les personnes des autres serveurs peuvent rejoindre vos salons publics.

Mise en place :
1. ouvrir le port **5269** (TCP) vers le serveur ;
2. enregistrement DNS conseillé : `_xmpp-server._tcp.chat.exemple.fr. SRV 0 5 5269 chat.exemple.fr.`
   (sans lui, les autres serveurs essaient `chat.exemple.fr:5269`) ; idem pour `conference.chat.exemple.fr` ;
3. un vrai certificat (Let's Encrypt, couvrant `chat.exemple.fr` et `conference.chat.exemple.fr`)
   donné par `-cert`/`-key`. Sans certificat, un certificat auto-signé est utilisé : la plupart des
   serveurs l'acceptent grâce à Dialback, certains (configuration stricte) le refusent.

Le chiffrement TLS est **obligatoire** entre serveurs, et le serveur ne se connecte jamais à une
adresse interne (réseau local, 127.0.0.1) annoncée par le DNS d'un autre domaine.

Options : `-federation-listen :5269`, `-federation-insecure` (tests uniquement : accepter les
certificats non vérifiables et les serveurs sans TLS ; Dialback les authentifie quand même), `-federation-hosts domaine=hôte:port`
(adresse imposée, sans DNS). Protocole : flux serveur-à-serveur RFC 6120 avec STARTTLS et Server
Dialback (XEP-0220). Testé entre deux serveurs Dissonance et avec Prosody 0.12
(`tests/federation.test.mjs`, `tests/federation-prosody.test.mjs`).

## Administration

**Un serveur neuf se configure avec l'assistant de premier lancement** (voir plus haut), qui crée
le compte administrateur. Avec `setup = non`, le tout premier compte créé devient administrateur
automatiquement. Autre possibilité : lancer le serveur avec `-admins alice,bob`.
Les administrateurs ont une section **Administration** (bouclier dans la barre de gauche) :

*Vue d'ensemble*
- **Tableau de bord** : comptes, personnes en ligne, salons, appels, messages, fichiers, mémoire,
  stockage, fédération, signalements en attente, et graphique de l'activité sur 30 jours
  (messages, connexions, inscriptions).

*Communauté*
- **Comptes** : recherche, création, mot de passe, suspension, déconnexion, droits d'administration,
  suppression ; dernière connexion et adresse IP, double authentification (et « Retirer 2FA » pour
  une personne qui a perdu son téléphone) ;
- **Connexions** : qui est connecté, depuis quel appareil (navigateur ou application XMPP) et quelle
  adresse IP ; déconnecter, bannir l'adresse ;
- **Signalements** : messages signalés par les utilisateurs (drapeau sur un message) ; supprimer le
  message pour tout le monde, suspendre l'auteur, ou classer ;
- **Salons et groupes**, **Invitations** (liens d'inscription à usage limité et date d'expiration),
  **Annonce**.

*Configuration*
- **Sécurité et anti-abus** : inscriptions (ouvertes, avec question anti-robots, sur invitation,
  fermées), comptes créés par adresse IP et par heure, double authentification (au choix,
  obligatoire pour les administrateurs, obligatoire pour tous), échecs de connexion tolérés,
  messages par minute (anti-flood), adresses IP bannies (réseaux acceptés), serveurs fédérés bloqués ;
- **Paramètres généraux** : fichiers, espace par compte, message du jour, conservation de
  l'historique (en jours et en nombre de messages, purge automatique) ;
- **E-mail** : serveur SMTP pour « mot de passe oublié », avec envoi d'essai ;
- **Émojis, autocollants, GIF** : émojis personnalisés `:nom:`, paquets d'autocollants, recherche
  de GIF (Tenor, clé d'API gardée par le serveur).

*Maintenance*
- **Fichiers**, **Journal du serveur**, **Journal d'audit** (toutes les actions des administrateurs),
  **Sauvegarde** (toutes les données en JSON, historique SQL compris).

## Capacité : 500 à 1000 utilisateurs

Mesures avec l'outil fourni (`server/cmd/loadtest`), 1000 utilisateurs connectés en même temps,
chacun dans 5 salons publics (comme l'application, qui rejoint tous les salons publics), un message
de salon et un message privé toutes les 20 s par personne — soit environ 47 000 messages distribués
par seconde —, sur une machine de 2 cœurs qui faisait aussi tourner le générateur de charge :

| | SQLite | MariaDB | JSON |
|---|---|---|---|
| reconnexion des 1000 en 15 s (après redémarrage) | p95 0,2 s | p95 0,2 s | — |
| délai de livraison des messages (p99) | 72 ms | 74 ms | 67 ms |
| processeur pendant les échanges | 24 % d'un cœur | 23 % | 24 % |
| mémoire du serveur | ≈ 350 Mo | ≈ 300 Mo | ≈ 350 Mo |

Optimisations faites pour cela : file d'envoi par connexion limitée en octets (et non plus 1024
stanzas : un salon de 1000 personnes en envoie autant à chaque arrivée), écriture groupée des trames
WebSocket, présence des participants mise en cache et messages de salon sérialisés une seule fois,
échappement XML rapide, ramasse-miettes moins fréquent.

Recommandations pour 500 à 1000 comptes :
- **SQLite ou MariaDB** (pas JSON : le fichier entier est réécrit à chaque modification, ce qui devient
  lent quand l'historique grossit) ;
- 2 cœurs et 2 Go de mémoire suffisent ; disque SSD ;
- limite de fichiers ouverts du système ≥ 8192 (`LimitNOFILE=65536` dans le service systemd) ;
- derrière nginx/Caddy : `proxy_read_timeout 1h` pour les WebSockets ;
- appels : un serveur TURN (coturn) pour les personnes derrière des pare-feux stricts ; l'audio des
  salons vocaux est en Opus à 32 kbit/s : le relais envoie environ 32 kbit/s × (participants − 1) à
  chaque participant (≈ 0,3 Mbit/s chacun pour 10 personnes qui parlent), plus la vidéo si elle est allumée.

Mesurer sur votre machine :
```sh
cd server && go build -o loadtest ./cmd/loadtest
./loadtest -url wss://chat.exemple.fr/xmpp-websocket -domain chat.exemple.fr -users 1000 -rooms 5
```
(inscriptions ouvertes nécessaires ; comptes `load0000`… créés au premier lancement.)

## Chiffrement de bout en bout (OMEMO)

Les messages privés et les groupes privés peuvent être chiffrés avec **OMEMO 2** (`urn:xmpp:omemo:2`,
Gajim, Dino 0.5, Kaidan…) et **OMEMO 0.3** (`eu.siacs.conversations.axolotl`, la version de
**Conversations**, Monal, Cheogram, Movim…) : on peut discuter en chiffré entre cette application et ces
clients, sur ce serveur ou sur n'importe quel serveur XMPP avec PEP (Prosody, ejabberd…).

- **Les deux versions à la fois** : chaque appareil publie ses clés dans les deux formats (même numéro
  d'appareil, même clé d'identité, donc même empreinte). Un message part en OMEMO 2 pour les appareils
  qui le publient, en 0.3 pour les autres — les deux dans le même message si le correspondant a des
  appareils des deux sortes. À la réception, OMEMO 2 est préféré.

- **Automatique** : dès que le correspondant (ou chaque membre d'un groupe privé) a un client OMEMO,
  les messages partent chiffrés. Cadenas dans l'en-tête de la conversation pour activer/désactiver ;
  petit cadenas sur chaque message chiffré.
- **Plusieurs appareils** : chaque navigateur/appareil a ses propres clés ; les messages sont chiffrés
  pour tous les appareils du correspondant et pour vos autres appareils.
- **Fichiers** : en conversation chiffrée, le fichier est chiffré avant l'envoi (AES-256-GCM, liens
  `aesgcm://`, XEP-0454, comme Conversations et Dino) ; le serveur ne stocke que du contenu chiffré.
- **Empreintes** : bouton bouclier de la conversation (et Paramètres → Chiffrement OMEMO → Mes appareils).
  Comparez-les avec celles affichées par l'autre appareil puis marquez-les « Vérifié ». Confiance
  « aveugle avant vérification » (comme Conversations) : tant qu'aucun appareil d'un contact n'est vérifié,
  ses nouveaux appareils sont acceptés ; ensuite ils attendent votre décision.
- **Historique** : le texte déchiffré est conservé dans le navigateur (IndexedDB), l'archive du serveur
  ne contient que des messages chiffrés. Un appareil ajouté plus tard ne peut pas lire les anciens
  messages (confidentialité persistante) : ils s'affichent « illisible sur cet appareil ».
- Les notifications push d'un message chiffré affichent seulement « 🔒 Message chiffré ».
- Les clients sans OMEMO reçoivent un texte d'explication à la place du message.

Implémentation sans dépendance (`client/src/xmpp/omemo/`) : X25519, Ed25519 et signatures XEdDSA
(BigInt), X3DH, Double Ratchet, format Signal v3 pour OMEMO 0.3 (`signal.ts`) et format OMEMO 2
(`v2.ts` : clés d'identité Ed25519, enveloppe SCE XEP-0420, AES-256-CBC + HMAC), AES-GCM et HKDF via
WebCrypto. L'interopérabilité est testée contre **python-oldmemo** et **python-twomemo**
(bibliothèques OMEMO de Gajim/Slixmpp, indépendantes de la nôtre) : sessions ouvertes dans les deux
sens, échanges, messages d'accusé de session, message pour un contact ayant un appareil de chaque
version, fichiers chiffrés (`tests/omemo-interop.test.mjs`).
Pas pris en charge : chiffrement des salons publics (impossible par principe : OMEMO exige des membres
connus).

## Fichier de configuration (dissonance.ini)

Plutôt que des options sur la ligne de commande, toutes peuvent être écrites dans **`dissonance.ini`**,
une par ligne, `nom = valeur` (le nom de l'option sans le tiret, `oui`/`non` pour les cases à cocher) :

```ini
[Serveur]
domain = chat.exemple.fr
listen = :443
admins = alice

[Certificat]
acme = oui
acme-email = moi@exemple.fr

[Fédération]
federation = oui
```

- Au **premier lancement sans option** (double-clic sur Windows), le serveur écrit un `dissonance.ini`
  avec toutes les options en commentaire, leur explication et leur valeur par défaut : il suffit
  d'enlever le `#` devant celles à changer, puis de relancer. Le même modèle est fourni dans
  `dissonance.exemple.ini`, et `dissonance exemple-config` l'affiche.
- Le fichier est cherché dans le dossier courant, puis à côté du programme (l’ancien nom `xmppchat.ini` est encore lu) (les chemins relatifs,
  comme `data/`, sont alors pris à côté du programme) ; `-config autre.ini` en indique un autre.
- Une option donnée sur la ligne de commande passe avant le fichier. Une option inconnue ou une
  valeur invalide arrête le serveur avec le numéro de la ligne.
- Les réglages faits dans l'**Administration** de l'application (inscriptions, double authentification,
  e-mail, limites…) ne sont pas dans ce fichier : ils sont enregistrés avec les données.

## Lancer le serveur

L'application web est intégrée au binaire : il suffit de le lancer, depuis n'importe quel dossier.

```sh
# Windows : double-cliquer sur build\dissonance-windows-amd64.exe, ou dans un terminal :
build\dissonance-windows-amd64.exe
# Linux :
./build/dissonance-linux-amd64
```

Puis ouvrir http://localhost:5280 (ou http://127.0.0.1:5280) et créer un compte.
Les données sont rangées dans `data/` à côté de l'endroit où le serveur est lancé.

En production, avec un nom de domaine :

```sh
./build/dissonance-linux-amd64 -domain chat.exemple.fr -listen :5280 -data /var/lib/xmppchat/store.json \
    -public-url https://chat.exemple.fr
```

Puis ouvrir https://chat.exemple.fr.

Sans reverse proxy, avec un certificat Let's Encrypt obtenu et renouvelé automatiquement
(ports 80 et 443 ouverts, le nom de domaine pointant vers la machine) :

```sh
./build/dissonance-linux-amd64 -domain chat.exemple.fr -listen :443 -acme -acme-email moi@exemple.fr
```

Le certificat (dossier `letsencrypt/` à côté des données) sert aussi aux applications XMPP et à
la fédération. Sur le port 80, le serveur répond aux vérifications et redirige le reste en HTTPS.

**Applications XMPP natives** : ports 5222 (STARTTLS) et 5223 (TLS direct) ouverts par défaut
(`-c2s` et `-c2s-tls` pour les changer, vide pour désactiver). Pour que les applications trouvent
le serveur, ajouter si besoin les enregistrements DNS :

```
_xmpp-client._tcp.chat.exemple.fr.  SRV 0 5 5222 chat.exemple.fr.
_xmpps-client._tcp.chat.exemple.fr. SRV 0 5 5223 chat.exemple.fr.
```

Sans `-acme` ni `-cert/-key`, un certificat auto-signé est utilisé pour ces ports (les
applications demandent alors de l'accepter). Avec la double authentification, se connecter
depuis une application avec un **mot de passe d'application** (Paramètres → Sécurité).

Exemple de reverse proxy Caddy (HTTPS automatique) :

```
chat.exemple.fr {
    reverse_proxy 127.0.0.1:5280
}
```

## Base de données

| Option | Stockage |
|---|---|
| (aucune), nouvelle installation | **SQLite** dans `data/xmppchat.db` (binaires fournis) |
| (aucune), installation existante | le fichier `data/store.json` déjà présent continue d'être utilisé |
| `-db sqlite:data/xmppchat.db` | SQLite, un seul fichier, recommandé |
| `-data data/store.json` | fichier JSON, pour essayer ou un petit groupe |
| `-db "mysql:xmpp:motdepasse@tcp(127.0.0.1:3306)/xmppchat"` | MariaDB ou MySQL |

Le schéma est créé automatiquement au premier lancement. Les fichiers envoyés restent dans le
dossier `uploads` (à côté de la base pour JSON/SQLite, `data/uploads` pour MariaDB, ou `-upload-dir`).

**Migration** (le serveur doit être arrêté) :

```sh
dissonance migrate json:data/store.json sqlite:data/xmppchat.db
dissonance migrate sqlite:data/xmppchat.db "mysql:xmpp:motdepasse@tcp(127.0.0.1:3306)/xmppchat"
dissonance migrate "mysql:…" json:sauvegarde.json          # export / sauvegarde
```

La destination doit être vide (sinon ajouter `-force` pour la remplacer).

**Binaires fournis** (dossier `build/`), tous complets — JSON, SQLite **et** MariaDB/MySQL :
- `dissonance-windows-amd64.exe` : Windows 10/11 64 bits, aucune DLL à installer.
- `dissonance-linux-amd64` : statique, fonctionne sur toute distribution.
- `dissonance-linux-arm64` : statique (Raspberry Pi 4/5 en 64 bits, serveurs ARM).

Ils sont produits par `scripts/build-cgo.sh` (SQLite en C via cgo, compilation croisée depuis Linux
avec MinGW et gcc-aarch64). Autre méthode, en Go pur, pour toutes les plateformes y compris macOS :
`scripts/build-release.sh` (Linux/macOS) ou `scripts/build-release.ps1` (Windows), qui téléchargent
les pilotes Go (`modernc.org/sqlite`, `go-sql-driver/mysql`). Le workflow
`.github/workflows/release.yml` fait la même chose sur GitHub et teste contre un vrai MariaDB.

**MariaDB avec Docker** :

```sh
docker compose -f docker-compose.mariadb.yml up -d
dissonance -db "mysql:xmpp:change-moi@tcp(127.0.0.1:3306)/xmppchat"
# tests de la couche SQL contre MariaDB :
cd server && TEST_MYSQL_DSN='xmpp:change-moi@tcp(127.0.0.1:3306)/xmppchat_test' go test -tags extdrivers ./...
# toute la suite navigateur avec le serveur sur MariaDB (base de test vidée au début) :
TEST_DB=mysql TEST_MYSQL_DSN='xmpp:change-moi@tcp(127.0.0.1:3306)/xmppchat_test' \
  node --test --test-concurrency=1 tests/*.test.mjs
```
Testé avec MariaDB 10.11 (LTS) et MariaDB 11 (image Docker). Avec le pilote SQLite en C plutôt que
modernc : `-tags cgosqlite,mysqldriver` (et `TEST_GO_TAGS=cgosqlite,mysqldriver` pour les tests navigateur).

## Compiler

```sh
cd client && npm install && node build.mjs    # application → client/www et server/web (nécessite Bun)
cd server && go build -o ../build/dissonance .     # recompiler pour intégrer la nouvelle version
```

Les types de React sont simplifiés (`client/src/app/react-shim.d.ts`) ; pour une vérification
complète : `npm i -D @types/react @types/react-dom` puis supprimer ce fichier.

## Tester la compatibilité avec un autre serveur (Prosody, ejabberd…)

```sh
XMPP_SERVICE=wss://chat.exemple.fr/xmpp-websocket XMPP_DOMAIN=exemple.fr \
XMPP_ACCOUNTS="test1:motdepasse1,test2:motdepasse2" \
node --test --test-concurrency=1 tests/interop.test.mjs
```

Utilise deux comptes de test existants (ou, sans `XMPP_ACCOUNTS`, en crée deux si le serveur
autorise l'inscription) et affiche un rapport : connexion, contacts, messages, salons, archive,
favoris, envoi de fichiers, STUN/TURN, appels. Nécessite Node.js 22 et Playwright avec Chrome
(`npm i -D playwright && npx playwright install chromium`).

## Tests

```sh
node --test --test-concurrency=1 tests/*.test.mjs
```

Les tests lancent le serveur, puis plusieurs navigateurs Chrome sans interface (un par « appareil »)
qui s'inscrivent, s'ajoutent en contact, discutent, s'appellent, etc. `tests/ui.test.mjs` pilote
la vraie interface (clics, saisie) et enregistre des captures dans `/tmp/xmpp-ui-shots`.
`cd server && go test -tags cgosqlite ./...` lance les tests unitaires du serveur (dont SQLite).
`TEST_DB=sqlite node --test …` lance les tests navigateur avec le serveur sur SQLite, `TEST_DB=mysql`
sur MariaDB (voir plus haut). `TEST_SERVER_BIN=build/dissonance-linux-amd64` teste un binaire déjà construit.
`tests/omemo.test.mjs` teste le chiffrement dans l'application (deux comptes, deux appareils, fichiers,
groupe privé, vérification que le serveur ne stocke rien en clair) ; `tests/omemo-interop.test.mjs`
l'interopérabilité avec python-oldmemo et python-twomemo (`pip install 'oldmemo[xml]' 'twomemo[xml]'`,
ou `OMEMO_PYTHON=…/bin/python`) ; il est ignoré si les bibliothèques sont absentes.
Nouveaux en 1.10 : `community` (épingles, fils, sondages, « en train d'écrire », « vu par », rôles du
serveur, fichiers et quotas, `/metrics` et `/status`) et `config` (fichier `dissonance.ini`).
Nouveaux en 1.9 : `search`, `edits`, `roles`, `security` (question anti-robots, invitations,
signalements, double authentification, mots de passe d'application, mot de passe oublié avec un
serveur SMTP de test), `emojis-custom` (avec un faux service Tenor), `native-apps` (connexion TCP
d'un vrai client XMPP, slixmpp : `pip install slixmpp`, ou `PYTHON=…/bin/python`) et `acme`
(certificat obtenu auprès de Pebble, le serveur ACME de test de Let's Encrypt ; ignoré s'il est absent).
