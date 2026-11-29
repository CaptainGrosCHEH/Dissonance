// Builds the web app into client/www (served by the Go server with -web client/www).
//   node build.mjs          (needs Bun for bundling: https://bun.sh)
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'www');

// ---------- translations ----------
// Every text given to t(), tj() or N_() in the sources (and the error texts of the server) is a key:
// public/lang/template.json lists them for translators; each language file is checked against it.
const keys = new Set();
const callRe = /\b(?:t|tj|N_)\(\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g;
const unq = (lit) => (lit[0] === '"' ? JSON.parse(lit) : JSON.parse('"' + lit.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"'));
const walk = (dir, ext, fn) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, fn);
    else if (ext.some((x) => e.name.endsWith(x)) && !e.name.endsWith('_test.go')) fn(readFileSync(p, 'utf8'));
  }
};
const lit = `("(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*')`;
const pluralRe = new RegExp(`\\btn\\(\\s*${lit}\\s*,\\s*${lit}`, 'g');
walk(join(here, 'src', 'app'), ['.ts', '.tsx'], (src) => {
  for (const m of src.matchAll(callRe)) keys.add(unq(m[1]));
  for (const m of src.matchAll(pluralRe)) (keys.add(unq(m[1])), keys.add(unq(m[2])));
});
// texts the server sends with an error (shown by the application, translated with the same files)
const goCall = /(?:withErrorText\([^\n]*,\s*|withText\([^\n]*,\s*|bad\("[a-z-]+",\s*|bad\(|userErr\(|fail\(http\.Status\w+,\s*|automodHit\([^\n]*,\s*)("(?:[^"\\\n]|\\.)*")\)/g;
// sentences with one number (fmt.Errorf / Sprintf "… %d …"): key with {n}, see tr() in i18n.ts
const goNum = /fmt\.(?:Errorf|Sprintf)\(("(?:[^"\\\n]|\\.)*")/g;
// texts of HTTP answers read by the application (sentences only, not technical messages)
const goText = /(?:http\.Error\(w,\s*|"message":\s*|textUnverified = )("(?:[^"\\\n]|\\.)*")/g;
walk(join(here, '..', 'server'), ['.go'], (src) => {
  for (const m of src.matchAll(goCall)) keys.add(JSON.parse(m[1]));
  for (const m of src.matchAll(goNum)) {
    const k = JSON.parse(m[1]);
    if (/^[A-ZÀ-Ý]/.test(k) && /\s/.test(k) && (k.match(/%d/g) ?? []).length === 1 && !/%[^d]/.test(k)) keys.add(k.replace('%d', '{n}'));
  }
  for (const m of src.matchAll(goText)) {
    const k = JSON.parse(m[1]);
    if (/^[A-ZÀ-Ý]/.test(k) && /\s/.test(k)) keys.add(k);
  }
});
keys.delete('');
const sorted = [...keys].sort((a, b) => a.localeCompare(b, 'fr'));
const langDir = join(here, 'public', 'lang');
mkdirSync(langDir, { recursive: true });
writeFileSync(join(langDir, 'template.json'), JSON.stringify(Object.fromEntries([['_name', ''], ['_dir', 'ltr'], ...sorted.map((k) => [k, ''])]), null, 2) + '\n');
for (const f of readdirSync(langDir)) {
  if (!f.endsWith('.json') || f === 'template.json') continue;
  const lang = JSON.parse(readFileSync(join(langDir, f), 'utf8'));
  const missing = sorted.filter((k) => !lang[k]);
  const unused = Object.keys(lang).filter((k) => !k.startsWith('_') && !keys.has(k));
  console.log(`langue ${f} : ${sorted.length - missing.length}/${sorted.length} textes traduits` + (unused.length ? `, ${unused.length} inutilisés` : ''));
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(here, 'public'), out, { recursive: true });
cpSync(join(here, 'index.html'), join(out, 'index.html'));
cpSync(join(here, 'harness.html'), join(out, 'harness.html'));

const bun = (args) => execFileSync('bun', ['build', ...args], { cwd: here, stdio: ['ignore', 'ignore', 'inherit'] });
bun(['src/app/main.tsx', '--outdir', join(out, 'app'), '--target', 'browser', '--minify', '--sourcemap=linked', '--define', 'process.env.NODE_ENV="production"']);
bun(['src/harness.ts', '--outdir', join(out, 'dist'), '--target', 'browser']);

// cache version for the service worker = build time
const sw = join(out, 'sw.js');
writeFileSync(sw, readFileSync(sw, 'utf8').replace('__BUILD__', Date.now().toString(36)));
// copy into the server so the app is embedded in the binary (go:embed)
const embed = join(here, '..', 'server', 'web');
rmSync(embed, { recursive: true, force: true });
cpSync(out, embed, { recursive: true, filter: (src) => !src.endsWith('.map') && !src.includes('harness') && !src.endsWith('/dist') });
console.log('client construit dans', out, 'et copié dans', embed);
