// Link previews: card under a message (title, description, picture through the server's proxy),
// none for encrypted messages, switch in the administration and per device.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startEnv } from './helpers.mjs';

let env, alice, bob, room, site, siteURL;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
async function openApp(user) {
  const ctx = await env.browser.newContext();
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
  return page;
}
before(async () => {
  let hits = 0;
  site = http.createServer((req, res) => {
    hits++;
    if (req.url === '/recette') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><head><title>x</title><meta property="og:title" content="Tarte aux pommes"><meta property="og:description" content="La meilleure recette"><meta property="og:site_name" content="Cuisine"><meta property="og:image" content="/tarte.png"></head></html>`);
    } else if (req.url === '/tarte.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  siteURL = `http://127.0.0.1:${site.address().port}`;
  env = await startEnv({ env: { DISSONANCE_TEST_LOCAL_FETCH: '1' } });
  alice = await openApp('alice');
  bob = await openApp('bob');
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Cuisine', ''));
  for (const p of [alice, bob]) await p.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
});
after(async () => {
  await env?.close();
  site?.close();
});

test('carte d’aperçu sous un message, image servie par le serveur', async () => {
  await alice.evaluate(([r, u]) => window.xmppChatStore.muc.send(r, `regarde ${u}/recette !`), [room, siteURL]);
  const card = bob.locator('.link-card');
  await card.locator('.link-title', { hasText: 'Tarte aux pommes' }).waitFor();
  await card.getByText('La meilleure recette').waitFor();
  await card.getByText('Cuisine').first().waitFor();
  const src = await card.locator('img.link-img').getAttribute('src');
  assert.ok(src.startsWith(env.base + '/preview/img?'), src);
  await bob.waitForFunction(() => document.querySelector('img.link-img')?.naturalWidth === 1);
  // the proxy refuses an address it did not sign
  const forged = await fetch(env.base + '/preview/img?u=' + encodeURIComponent(siteURL + '/tarte.png') + '&s=0000');
  assert.equal(forged.status, 403);
  // <url> between angle brackets: no card
  await alice.evaluate(([r, u]) => window.xmppChatStore.muc.send(r, `sans aperçu <${u}/recette>`), [room, siteURL]);
  await bob.locator('.msg', { hasText: 'sans aperçu' }).waitFor();
  assert.equal(await bob.locator('.msg', { hasText: 'sans aperçu' }).locator('.link-card').count(), 0);
});

test('désactivable par appareil et par l’administration', async () => {
  await bob.evaluate(() => window.xmppChatStore.setShowPreviews(false));
  await bob.locator('.link-card').waitFor({ state: 'detached' });
  await bob.evaluate(() => window.xmppChatStore.setShowPreviews(true));
  await bob.locator('.link-card').first().waitFor();
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { link_previews: '0' } }));
  const cfg = await (await fetch(env.base + '/config.json')).json();
  assert.equal(cfg.linkPreviews, false);
});
