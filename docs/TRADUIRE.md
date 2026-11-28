# Traduire Dissonance

*English below.*

L'interface est écrite en français ; chaque autre langue est un fichier JSON qui associe chaque
texte français à sa traduction :

```json
{
  "_name": "Español",
  "_dir": "ltr",
  "Se connecter": "Iniciar sesión",
  "Envoyer un message à {where}": "Enviar un mensaje a {where}",
  "{n} membre": "{n} miembro",
  "{n} membres": "{n} miembros"
}
```

- `_name` : nom de la langue, écrit dans cette langue (obligatoire pour une nouvelle langue).
- `_dir` : `rtl` pour les langues écrites de droite à gauche (arabe, hébreu…).
- Les mots entre accolades (`{n}`, `{name}`, `{where}`…) sont remplacés par l'application :
  gardez-les tels quels, à la place qui convient dans votre phrase.
- Un texte laissé vide (`""`) ou absent s'affiche en français.
- **Pluriels** : les textes qui dépendent d'un nombre existent en deux clés (`"{n} membre"` et
  `"{n} membres"`). Pour une langue à plusieurs formes de pluriel (polonais, russe, arabe…),
  donnez à la clé plurielle un objet avec les formes de
  [CLDR](https://cldr.unicode.org/index/cldr-spec/plural-rules) :
  `"{n} membres": {"one": "{n} członek", "few": "{n} członków", "many": "{n} członków", "other": "{n} członka"}`.

## Sans programmer (administrateur d'un serveur)

1. **Administration → Langues → Télécharger le modèle** : `modele-traduction.json` contient tous
   les textes, avec des traductions vides.
2. Remplissez-le avec un éditeur de texte (en UTF-8), ou une plateforme de traduction
   collaborative qui lit le JSON « clé-valeur » (par exemple [Weblate](https://weblate.org/)).
3. **Importer** avec un code de langue (`es`, `de`, `pt-br`…). La langue apparaît aussitôt dans
   le menu de tout le monde, avec son pourcentage de textes traduits.

Pour **corriger** une langue intégrée (l'anglais par exemple), téléchargez-la depuis la même page,
modifiez les textes voulus et importez-la avec le même code : seuls les textes du fichier
remplacent ceux d'origine (« Rétablir » revient à la version intégrée).

Les fichiers importés sont rangés dans `data/lang/` sur le serveur ; on peut aussi les y déposer à
la main (`data/lang/es.json`), sans redémarrer.

## Dans le projet (pour que la langue soit livrée à tous)

1. `cd client && node build.mjs` régénère `client/public/lang/template.json` et affiche, pour
   chaque langue, le nombre de textes traduits.
2. Copiez le modèle en `client/public/lang/<code>.json`, traduisez, relancez `node build.mjs`.
3. `node --test tests/i18n.test.mjs` vérifie les accolades (pour l'anglais : 100 % exigés).
4. Ouvrez une *pull request*.

Quand le code change, de nouveaux textes apparaissent dans le modèle : la construction indique
combien manquent dans chaque langue ; ils s'affichent en français en attendant.

### Pour les développeurs

Dans le code (`client/src/app`), tout texte affiché passe par :
- `t("Texte en français", { variable })` ;
- `tn("{n} réponse", "{n} réponses", { n })` pour un nombre ;
- `tj("Tapez {code} pour…", { code: <code>:nom:</code> })` quand la phrase contient des éléments ;
- `N_("…")` pour une constante de module (traduite là où elle s'affiche, avec `t(label)`).

Les textes d'erreur du serveur (`withErrorText(…, "…")` en Go) sont extraits aussi et traduits à
l'affichage.

---

# Translating Dissonance (English)

The interface is written in French; every other language is a JSON file mapping each French text
to its translation (see the example above). `_name` is the language's own name, `_dir` is `rtl`
for right-to-left scripts, words in braces (`{n}`, `{name}`) must be kept, empty or missing texts
fall back to French, and plural keys may hold CLDR plural forms (`one`, `few`, `many`, `other`).

- **Server administrators**: Administration → Languages → download the template, fill it in,
  import it with a language code. Files are stored in `data/lang/` (you can also drop them there).
  Importing a file for a built-in language only overrides the texts it contains.
- **Contributors**: run `node build.mjs` in `client/` to regenerate
  `client/public/lang/template.json`, add `client/public/lang/<code>.json`, check with
  `node --test tests/i18n.test.mjs`, and open a pull request.
