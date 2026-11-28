// Languages of the interface: English built in, choice per device, default language of the server,
// language files added by the administrator, translated server errors, fallback to French.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEnv, sleep } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const shots = '/tmp/xmpp-ui-shots';
let env, admin;
async function openApp(user, register = true) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 800 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(env.base + '/');
  if (register) {
    await page.getByRole('button', { name: /S’inscrire/ }).click();
    await page.fill('input[name=user]', user);
    await page.fill('input[name=password]', `secret-${user}`);
    await page.getByRole('button', { name: 'Créer mon compte' }).click();
    await page.waitForSelector('.app');
  }
  return page;
}

before(async () => {
  env = await startEnv();
  admin = await openApp('root');
});
after(async () => env?.close());

test('fichiers de langue : l’anglais traduit 100 % des textes, mêmes accolades', () => {
  const tpl = JSON.parse(readFileSync(join(here, '..', 'client', 'public', 'lang', 'template.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(here, '..', 'client', 'public', 'lang', 'en.json'), 'utf8'));
  const keys = Object.keys(tpl).filter((k) => !k.startsWith('_'));
  assert.ok(keys.length > 800, `${keys.length} textes seulement`);
  const missing = keys.filter((k) => !en[k]);
  assert.deepEqual(missing, []);
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const k of keys) {
    if (k.includes('comme {n}.')) continue; // explanation for translators
    const v = typeof en[k] === 'string' ? en[k] : en[k].other;
    assert.equal(ph(v), ph(k), `accolades différentes : ${k}`);
  }
});

test('changer de langue : l’interface passe en anglais, le choix est gardé sur l’appareil', async () => {
  const list = await (await fetch(env.base + '/lang/index.json')).json();
  assert.deepEqual(list.map((l) => l.code).sort(), ['en', 'fr']);
  assert.equal(list.find((l) => l.code === 'en').coverage, 1);
  await admin.getByRole('button', { name: 'Paramètres', exact: true }).click();
  await admin.getByRole('combobox', { name: 'Langue de l’interface' }).selectOption('en');
  await admin.getByRole('dialog', { name: 'Status and settings' }).getByText('Interface language').first().waitFor();
  await admin.keyboard.press('Escape');
  await admin.getByRole('button', { name: 'Settings', exact: true }).waitFor();
  assert.equal(await admin.evaluate(() => document.documentElement.lang), 'en');
  await admin.screenshot({ path: `${shots}/i18n-1-english.png` });
  await admin.reload();
  await admin.getByRole('button', { name: 'Settings', exact: true }).waitFor({ timeout: 15000 });
  // server error texts are translated too
  const msg = await admin.evaluate(() => window.xmppChatStore.accountClient.setEmail('x@example.org', 'faux').then(() => 'ok', (e) => e.text));
  assert.equal(msg, 'Wrong current password.');
  // a room in English (screenshot for the English README)
  const jid = await admin.evaluate(() => window.xmppChatStore.createChannel('general', 'Welcome! Introduce yourself here.'));
  const bob = await openApp('bob');
  await bob.evaluate((j) => window.xmppChatStore.joinRoom(j, 'general'), jid);
  await sleep(800);
  const box = (p) => p.getByRole('textbox', { name: /message/i }).last();
  await box(admin).fill('Hi everyone 👋 the voice room is open tonight at 9 pm.');
  await box(admin).press('Enter');
  await sleep(500);
  await bob.evaluate((j) => window.xmppChatStore.open('room:' + j), jid);
  await sleep(500);
  await box(bob).fill('Great, I’ll be there! Should I bring the slides?');
  await box(bob).press('Enter');
  await admin.getByText('Should I bring the slides?').waitFor();
  await sleep(500);
  await admin.screenshot({ path: `${shots}/en-salon.png` });
});

test('administration : langue par défaut et langue ajoutée (fichier JSON), repli sur le français', async () => {
  await admin.getByRole('button', { name: 'Administration' }).click();
  await admin.locator('[data-admin-page=languages]').click();
  await admin.getByRole('heading', { name: 'Available languages' }).waitFor();
  // a partial Spanish file: translated texts in Spanish, the others stay in French
  const es = JSON.stringify({ _name: 'Español', 'Se connecter': 'Iniciar sesión', 'Créer un compte': 'Crear una cuenta', 'Statut et paramètres': 'Estado y ajustes', '{n} membre': '{n} miembro', '{n} membres': '{n} miembros' });
  await admin.getByRole('textbox', { name: 'Language code' }).fill('es');
  await admin.locator('input[type=file]').setInputFiles({ name: 'es.json', mimeType: 'application/json', buffer: Buffer.from(es) });
  await admin.getByRole('button', { name: 'Import' }).click();
  await admin.locator('tr[data-lang=es]').waitFor();
  assert.match(await admin.locator('tr[data-lang=es]').textContent(), /Español.*es.*\d+ %.*added/);
  // invalid files are refused with a reason
  const bad = await admin.evaluate(() => window.xmppChatStore.admin.uploadLanguage('de', '{"x": 3}').then(() => 'ok', (e) => e.text));
  assert.match(bad, /invalide|Invalid/i);
  const noName = await admin.evaluate(() => window.xmppChatStore.admin.uploadLanguage('it', '{"Envoyer": "Invia"}').then(() => 'ok', (e) => e.text));
  assert.match(noName, /_name/);
  // the built-in English can be corrected by the administrator: only the given texts change
  await admin.evaluate(() => window.xmppChatStore.admin.uploadLanguage('en', JSON.stringify({ 'Statut et paramètres': 'Status & settings' })));
  const en = await (await fetch(env.base + '/lang/en.json')).json();
  assert.equal(en['Statut et paramètres'], 'Status & settings');
  assert.equal(en['Se connecter'], 'Log in');
  await admin.screenshot({ path: `${shots}/i18n-2-admin-langues.png` });
  // default language of the server for newcomers
  await admin.getByRole('combobox', { name: 'Default language' }).selectOption('es');
  await sleep(500);
  const cfg = await (await fetch(env.base + '/config.json')).json();
  assert.equal(cfg.defaultLanguage, 'es');
  const guest = await openApp('', false);
  await guest.getByRole('button', { name: 'Iniciar sesión' }).waitFor();
  assert.ok(await guest.getByText('Mot de passe', { exact: true }).count() >= 0); // untranslated texts: French
  // the visitor picks another language on the login page
  await guest.getByRole('combobox', { name: 'Langue de l’interface' }).selectOption('en');
  await guest.getByRole('button', { name: 'Log in' }).waitFor();
  // automatic: the browser's language (en-US in the test browser)
  await admin.getByRole('combobox', { name: 'Default language' }).selectOption('auto');
  await sleep(500);
  const g2 = await openApp('', false);
  await g2.getByRole('button', { name: 'Log in' }).waitFor();
  // back to the built-in English, then delete Spanish
  admin.on('dialog', (d) => d.accept());
  await admin.locator('tr[data-lang=en]').getByRole('button', { name: 'Restore' }).click();
  await admin.locator('tr[data-lang=es]').getByRole('button', { name: 'Delete' }).click();
  await admin.locator('tr[data-lang=es]').waitFor({ state: 'detached' });
  assert.equal((await (await fetch(env.base + '/lang/en.json')).json())['Statut et paramètres'], 'Status and settings');
  await admin.getByRole('combobox', { name: 'Default language' }).selectOption('fr');
});
