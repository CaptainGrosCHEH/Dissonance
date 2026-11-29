# Dissonance — application de bureau (Windows, Linux)

L’application web de votre serveur Dissonance dans sa propre fenêtre, avec ce qu’un onglet de
navigateur ne sait pas faire :

- **icône dans la zone de notification** (nombre de messages non lus, la fenêtre clignote quand un
  message arrive) ; fermer la fenêtre la range dans la zone de notification (désactivable) ;
- **démarrage avec l’ordinateur** (menu de l’icône, ou à la première connexion), fenêtre cachée ;
- **appuyer-pour-parler global** : la touche choisie dans « Voix et micro » fonctionne même quand
  Dissonance n’est pas au premier plan (pendant un jeu, dans une autre application) ;
- **choix de l’écran ou de la fenêtre** à partager, avec aperçus ; sous Windows, le son de
  l’ordinateur peut accompagner le partage d’un écran entier ;
- une seule instance à la fois ; page « serveur injoignable » avec nouvel essai automatique ;
- correcteur orthographique (français, anglais).

Rien n’est installé côté serveur : l’application affiche simplement la page du serveur, comme le
navigateur. Les mises à jour de Dissonance côté serveur s’appliquent donc aussi à l’application.

## Installation

Sur la page des publications (Releases) du projet :

| Système | Fichier | Remarques |
|---|---|---|
| Windows 10/11 (64 bits) | `Dissonance-<version>-win-x64.exe` | installateur (par utilisateur, sans droits administrateur) |
| Windows | `Dissonance-<version>-portable.exe` | sans installation |
| Windows | `Dissonance-<version>-win-x64.zip` | décompresser, lancer `Dissonance.exe` |
| Linux (x86-64) | `Dissonance-<version>-linux-x86_64.AppImage` | `chmod +x` puis lancer ; aucune installation |
| Debian, Ubuntu, Mint… | `Dissonance-<version>-linux-amd64.deb` | `sudo apt install ./Dissonance-…deb` |
| Linux | `Dissonance-<version>-linux-x64.tar.gz` | décompresser, lancer `dissonance-desktop` |

Au premier lancement, indiquez l’adresse de votre serveur (celle que vous ouvrez dans le
navigateur, par exemple `chat.exemple.fr`). Pour en changer : menu **Fichier → Changer de serveur**
ou l’icône de la zone de notification.

Les fichiers ne sont pas signés : Windows SmartScreen peut afficher « Windows a protégé votre
ordinateur » → **Informations complémentaires → Exécuter quand même**.

### Limites connues

- **Linux / Wayland** : l’appuyer-pour-parler global utilise X11 (il fonctionne avec XWayland
  pour les applications X11, mais pas toujours quand une application Wayland a le focus). Le bouton
  « Maintenir pour parler » et la touche dans la fenêtre fonctionnent partout.
- Le son de l’ordinateur pendant un partage d’écran n’est disponible que sous Windows.
- Pas de mise à jour automatique de l’application elle-même (rarement nécessaire : l’interface
  vient du serveur).

## Sécurité

- La page du serveur n’a **aucun accès** à Node.js ni aux fichiers : `contextIsolation`, `sandbox`,
  pas de `nodeIntegration`. Elle ne voit que `window.dissonanceDesktop` (la touche
  d’appuyer-pour-parler).
- Seule l’adresse du serveur choisi peut utiliser le micro, la caméra, l’écran et les
  notifications ; les autres permissions (USB, HID, port série, géolocalisation…) sont refusées.
- Les liens vers d’autres sites s’ouvrent dans le navigateur habituel, jamais dans la fenêtre.
- La configuration (adresse du serveur) est dans `%APPDATA%\Dissonance\config.json` (Windows) ou
  `~/.config/Dissonance/config.json` (Linux).

## Construire

Node.js 20 ou plus.

```sh
cd desktop
npm install
npm start                 # essai, sans construire
npm run dist:linux        # AppImage, .deb, .tar.gz (sous Linux)
npm run dist:win          # installateur, portable (sous Windows)
npm run dist:win-from-linux   # .zip Windows depuis Linux (sans icône intégrée à l’exe)
```

Les fichiers sont dans `desktop/dist/`. Le flux GitHub Actions `.github/workflows/desktop.yml`
construit les deux systèmes et les joint aux publications.

L’installateur Windows (NSIS) et la version portable demandent Windows (ou Wine sous Linux).
