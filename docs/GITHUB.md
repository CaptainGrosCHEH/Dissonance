# Publier Dissonance sur GitHub — ce qu'il faut remplir

## 1. Avant le premier `git push`

- [ ] Remplacer **`VOTRE-COMPTE`** par votre nom d'utilisateur ou d'organisation GitHub :
  `README.md` (badge, liens), `server/main.go` (`defaultSourceURL`, lien « code source » exigé par
  l'AGPL), `docs/GITHUB.md`.
  ```sh
  grep -rl VOTRE-COMPTE --exclude-dir=node_modules . | xargs sed -i 's/VOTRE-COMPTE/monpseudo/g'
  ```
- [ ] Vérifier qu'aucune donnée réelle n'est dans le dossier : `data/`, `*.db`, `vapid.pem`,
  `dissonance.ini`, `letsencrypt/` sont exclus par `.gitignore` — `git status` ne doit pas les montrer.
- [ ] Premier dépôt :
  ```sh
  git init -b main && git add . && git status   # relire la liste !
  git commit -m "Dissonance 1.13"
  git remote add origin https://github.com/VOTRE-COMPTE/dissonance.git && git push -u origin main
  ```

## 2. Page du dépôt (bouton ⚙ à côté de « About »)

**Description** (350 caractères max) :
> Messagerie auto-hébergée : salons textuels et vocaux, appels audio/vidéo, partage d'écran,
> chiffrement OMEMO. Un seul binaire (Windows/Linux) = serveur XMPP + application web installable.
> Compatible Conversations, Gajim, Dino et la fédération XMPP.

En anglais, si vous visez un public international :
> Self-hosted chat with text & voice channels, audio/video calls, screen sharing and OMEMO
> end-to-end encryption. One binary (Windows/Linux) = XMPP server + installable web app.
> Works with Conversations, Gajim, Dino and the XMPP federation.

**Topics** :
`xmpp` `jabber` `chat` `self-hosted` `voice-chat` `webrtc` `omemo` `end-to-end-encryption`
`pwa` `golang` `react` `typescript` `messaging` `video-calls` `federation` `electron` `french`

**Website** : l'adresse d'une instance de démonstration si vous en avez une.

## 3. Réglages conseillés (Settings)

- **Security → Private vulnerability reporting : Enable** (utilisé par `SECURITY.md`).
- **Security → Dependabot alerts / security updates : Enable** (`.github/dependabot.yml` est fourni).
- **Branches → Add rule** sur `main` : *Require a pull request* et *Require status checks* (`build`).
- **General → Features** : activer *Discussions* pour les questions (les *Issues* restant pour les
  bugs) ; *Social preview* : utiliser `docs/captures/09-salon.png`.
- **Actions → General** : *Workflow permissions* « Read and write » (le workflow joint les binaires
  aux releases).

## 4. Première release

**Releases → Draft a new release** → tag `v1.13` → titre « Dissonance 1.13 ». Le workflow
construit et joint les binaires automatiquement. Texte proposé :

> Première version publique.
>
> **Télécharger** : `dissonance-windows-amd64.exe` (Windows 10/11), `dissonance-linux-amd64`,
> `dissonance-linux-arm64` (Raspberry Pi 4/5). Lancer : l'assistant de premier lancement s'ouvre
> dans le navigateur (code d'installation affiché dans la console).
>
> **Application de bureau** : `Dissonance-1.13.0-win-x64.exe` / `…-portable.exe` / `…-win-x64.zip`
> (Windows), `…-linux-x86_64.AppImage`, `…-linux-amd64.deb`, `…-linux-x64.tar.gz` (Linux).
>
> Interface en français et en anglais (autres langues ajoutables), audit de sécurité
> (`docs/AUDIT-SECURITE.md`), OMEMO 2.
> Détail des changements : `CHANGELOG.md`.

## 5. Nom et marque

« Dissonance » est proche, par le sens, du nom d'un service de messagerie connu. Avant une
diffusion large, vérifiez les marques déposées (INPI, EUIPO, USPTO) dans la classe des logiciels
(classe 9) et des services de télécommunication (classe 38) ; en cas de doute, demandez l'avis d'un
juriste. Le README précise que le projet n'est affilié à aucun autre service.
