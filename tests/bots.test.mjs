// Webhooks (a room's secret address) and bot commands ("/meteo"), from the interface.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { startEnv } from './helpers.mjs';

let env, alice, bob, room, bot, botURL, secret = '';
const calls = [];
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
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
before(async () => {
  bot = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(req.headers['x-dissonance-timestamp'] + '.' + body).digest('hex');
      calls.push({ ok: sig === req.headers['x-dissonance-signature'], data: JSON.parse(body) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: `Il fait beau à ${JSON.parse(body).args || 'Paris'} ☀️` }));
    });
  });
  await new Promise((r) => bot.listen(0, '127.0.0.1', r));
  botURL = `http://127.0.0.1:${bot.address().port}/meteo`;
  env = await startEnv();
  alice = await openApp('alice');
  bob = await openApp('bob');
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Annonces', ''));
  for (const p of [alice, bob]) await p.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
});
after(async () => {
  await env?.close();
  bot?.close();
});

test('webhook entrant créé dans les paramètres du salon', async () => {
  await alice.getByRole('button', { name: 'Paramètres du salon' }).click();
  await alice.fill('.modal input[name=hook-name]', 'Supervision');
  await alice.locator('.modal').getByRole('button', { name: 'Créer un webhook' }).click();
  const url = await alice.locator('.modal .hook-row[data-hook="Supervision"] code').textContent();
  assert.match(url, /\/hooks\/[^/]+\/[^/]+$/);
  await shot(alice, 'bots-1-webhook');
  await alice.keyboard.press('Escape');
  // bob is not an owner: no webhooks for him
  const refused = await bob.evaluate((r) => window.xmppChatStore.listBots(r).then(() => 'ok', (e) => e.condition), room);
  assert.equal(refused, 'forbidden');

  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Serveur web redémarré', username: 'Zabbix' }) });
  assert.equal(res.status, 204);
  const msg = bob.locator('.msg', { hasText: 'Serveur web redémarré' });
  await msg.waitFor();
  await msg.locator('.msg-author', { hasText: 'Zabbix' }).waitFor();
  await msg.locator('.bot-tag').waitFor();
  assert.equal((await fetch(url.replace(/[^/]+$/, 'faux'), { method: 'POST', body: '{"text":"x"}' })).status, 404);
  // a person cannot pass for a bot
  await bob.evaluate((r) => window.xmppChatStore.client.conn.sendRaw(`<message xmlns="jabber:client" to="${r}" type="groupchat" id="x1"><body>faux bot</body><bot xmlns="urn:xmppchat:bot:0" name="Zabbix"/></message>`), room);
  const fake = alice.locator('.msg', { hasText: 'faux bot' });
  await fake.waitFor();
  assert.equal(await fake.locator('.bot-tag').count(), 0);
});

test('commande /meteo : requête signée, réponse du bot, suggestions en tapant /', async () => {
  await alice.getByRole('button', { name: 'Administration du serveur' }).click();
  await alice.locator('.side-scroll').getByRole('button', { name: 'Bots et webhooks', exact: true }).click();
  await alice.fill('input[name=trigger]', '/meteo');
  await alice.fill('input[name=url]', botURL);
  await alice.fill('input[name=bot-name]', 'Météo');
  await alice.fill('input[name=description]', 'La météo d’une ville');
  await alice.getByRole('button', { name: 'Ajouter la commande' }).click();
  secret = await alice.getByTestId('bot-secret').textContent();
  await alice.locator('tr[data-command="meteo"]').waitFor();
  await shot(alice, 'bots-2-admin');

  const box = bob.getByRole('textbox', { name: 'Message' });
  await box.fill('/me');
  await bob.locator('.mention-list', { hasText: '/meteo' }).waitFor();
  await bob.locator('.mention-list button', { hasText: '/meteo' }).click();
  assert.equal(await box.inputValue(), '/meteo ');
  await box.type('Lyon');
  await box.press('Enter');
  const answer = bob.locator('.msg', { hasText: 'Il fait beau à Lyon' });
  await answer.waitFor();
  await answer.locator('.bot-tag').waitFor();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ok, true);
  assert.equal(calls[0].data.user, 'bob@localhost');
  assert.equal(calls[0].data.args, 'Lyon');
});
