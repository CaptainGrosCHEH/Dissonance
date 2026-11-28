# Contribuer à Dissonance

Merci de votre intérêt ! Les contributions sont bienvenues : corrections, traductions, tests,
documentation, nouvelles fonctions.

## Avant de commencer
- Pour une fonction importante, ouvrez d'abord un ticket (*issue*) pour en discuter.
- Les failles de sécurité se signalent en privé : voir [SECURITY.md](SECURITY.md).

## Environnement
- Go ≥ 1.24, Node.js 22, [Bun](https://bun.sh) (construction de l'application), Python 3 (tests
  d'interopérabilité, facultatifs).

```sh
cd client && npm install && node build.mjs     # application web → server/web
cd server && go build -o ../build/dissonance . # serveur (JSON intégré ; voir docs/GUIDE.md pour SQLite/MariaDB)
./build/dissonance                             # http://localhost:5280
```

## Tests
```sh
cd server && go vet ./... && go test ./...
npm i -D playwright && npx playwright install chromium
node --test --test-concurrency=1 tests/*.test.mjs
```
Chaque correction ou fonction vient avec un test (Go dans `server/*_test.go`, navigateur dans
`tests/*.test.mjs`). Les tests navigateur lancent un vrai serveur et plusieurs Chrome sans
interface. Les tests d'interopérabilité (OMEMO, Prosody, applications natives, Let's Encrypt) sont
ignorés si leurs outils sont absents.

## Règles de code
- **Serveur** : bibliothèque standard de Go uniquement (les pilotes SQL sont optionnels, derrière
  des *build tags*) ; `gofmt` ; pas de nouvelle dépendance sans discussion.
- **Client** : TypeScript strict (`npx tsc -p client`), React ; pas de dépendance lourde.
- Textes de l'interface écrits en français **dans `t("…")`** (ou `tn`, `tj`, `N_` : voir
  [docs/TRADUIRE.md](docs/TRADUIRE.md)) et ajoutés à `client/public/lang/en.json` ;
  commentaires de code en anglais. Traductions bienvenues (un fichier JSON par langue).
- Sécurité : tout ce qui vient du réseau est hostile (taille, type, droits, adresse d'origine).
  Pas de `innerHTML`, pas de lien sans vérifier `http(s)://`.

## Pull requests
1. Une branche par sujet, des commits clairs.
2. Tests et `go vet` verts ; capture d'écran si l'interface change.
3. Mettre à jour `CHANGELOG.md` (section en tête) et la documentation si besoin.

En contribuant, vous acceptez que votre code soit publié sous la licence du projet (AGPL-3.0).
