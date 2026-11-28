// Custom emojis (":nom:"), sticker packs and the GIF search (through the server, with a fake
// Tenor service), managed in the administration.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { deflateSync } from 'node:zlib';
import { startEnv, sleep } from './helpers.mjs';

let env, admin, bob, tenor;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function png(r, g, b, size = 16) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.set([r, g, b], y * (size * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function openApp(user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 800 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
  return page;
}
const box = (p) => p.getByRole('textbox', { name: 'Message' });
const nav = (p, label) => p.locator('.sidebar .side-scroll').getByRole('button', { name: label, exact: true }).click();

before(async () => {
  // fake Tenor: search results pointing to a GIF served here
  let base = '';
  tenor = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/cat.gif') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(png(250, 160, 20, 48));
    }
    assert.equal(u.searchParams.get('key'), 'cle-de-test');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ next: '', results: [{ id: '1', content_description: 'chat qui danse ' + (u.searchParams.get('q') ?? ''), media_formats: {
      gif: { url: base + '/cat.gif', dims: [48, 48], size: 100 }, tinygif: { url: base + '/cat.gif', dims: [48, 48], size: 100 } } }] }));
  });
  await new Promise((r) => tenor.listen(0, 'localhost', r));
  base = `http://localhost:${tenor.address().port}`; // "localhost": never through an HTTP proxy
  env = await startEnv();
  admin = await openApp('admin');
  bob = await openApp('bob');
  await admin.evaluate(() => window.xmppChatStore.addContact('bob', ''));
  await bob.locator('.friends-view').getByRole('tab', { name: /En attente/ }).click();
  await bob.locator('.friends-view').getByRole('button', { name: 'Accepter admin@localhost' }).click();
  for (const [p, peer] of [[admin, 'bob'], [bob, 'admin']]) await p.evaluate((k) => (window.xmppChatStore.encPref['dm:' + k + '@localhost'] = false), peer);
  await admin.getByRole('button', { name: 'Administration du serveur' }).click();
  await nav(admin, 'Émojis, autocollants, GIF');
  // GIF search configured
  await admin.selectOption('select[name=gif-provider]', 'tenor');
  await admin.fill('input[name=gif-key]', 'cle-de-test');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await admin.getByText('Paramètres enregistrés').waitFor();
  await admin.evaluate((u) => window.xmppChatStore.admin.saveSettings({ extra: { gif_url: u } }), base);
});
after(async () => {
  await env?.close();
  tenor?.close();
});

test('émoji personnalisé : ajouté par l’administrateur, utilisé avec :nom: et le sélecteur', async () => {
  await admin.fill('input[name=emoji-name]', 'pouce_vert');
  await admin.setInputFiles('input[name=emoji-file]', { name: 'pouce.png', mimeType: 'image/png', buffer: png(20, 200, 90) });
  await admin.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await admin.locator('.emoji-admin[data-emoji="pouce_vert"] img').waitFor();
  await bob.evaluate(() => window.xmppChatStore.loadEmojis());
  await bob.locator('[data-conv="dm:admin@localhost"]').click();
  await bob.getByRole('button', { name: 'Émojis' }).click();
  await bob.getByRole('button', { name: 'Émojis du serveur' }).click();
  await bob.getByRole('button', { name: ':pouce_vert:' }).click();
  assert.equal(await box(bob).inputValue(), ':pouce_vert:');
  await box(bob).press('Enter');
  await box(bob).fill('bravo :pouce_vert: !');
  await box(bob).press('Enter');
  await admin.evaluate(() => window.xmppChatStore.setSection('home'));
  await admin.locator('[data-conv="dm:bob@localhost"]').click();
  await admin.locator('.msg-text.jumbo img.custom-emoji[alt=":pouce_vert:"]').waitFor();
  await admin.locator('.msg-text', { hasText: 'bravo' }).locator('img.custom-emoji').waitFor();
  await shot(admin, 'emojis-1-custom');
});

test('autocollants : paquet créé par l’administrateur, envoyé depuis le sélecteur', async () => {
  await admin.getByRole('button', { name: 'Administration du serveur' }).click();
  await nav(admin, 'Émojis, autocollants, GIF');
  await admin.fill('input[name=pack-name]', 'Animaux');
  await admin.getByRole('button', { name: 'Créer un paquet' }).click();
  await admin.locator('.sticker-pack[data-pack="Animaux"]').waitFor();
  await admin.locator('.sticker-pack[data-pack="Animaux"] input[type=file]').setInputFiles([
    { name: 'renard.png', mimeType: 'image/png', buffer: png(230, 120, 30, 64) },
    { name: 'grenouille.png', mimeType: 'image/png', buffer: png(40, 200, 60, 64) },
  ]);
  await admin.locator('.sticker-pack[data-pack="Animaux"] .sticker-cell img').nth(1).waitFor();
  await bob.evaluate(() => window.xmppChatStore.loadEmojis());
  await bob.getByRole('button', { name: 'Autocollants' }).click();
  await bob.getByRole('button', { name: 'renard' }).click();
  await admin.evaluate(() => window.xmppChatStore.setSection('home'));
  await admin.locator('[data-conv="dm:bob@localhost"]').click();
  await admin.locator('img.sticker[alt^="renard"]').waitFor();
});

test('GIF : recherche par le serveur (clé secrète), envoi, affichage', async () => {
  await bob.evaluate(() => window.xmppChatStore.loadConfig());
  await bob.getByRole('button', { name: 'GIF', exact: true }).click();
  await bob.getByLabel('Rechercher un GIF').fill('chat');
  await bob.getByRole('button', { name: /chat qui danse chat/ }).click();
  await admin.locator('.att-image img').last().waitFor();
  assert.match(await admin.locator('.att-image img').last().getAttribute('src'), /cat\.gif/);
  // the key never reaches the browser
  const cfg = await fetch(env.base + '/config.json').then((r) => r.text());
  assert.doesNotMatch(cfg, /cle-de-test/);
  await shot(admin, 'emojis-2-gif');
});
