// Federation: two independent servers (localhost and b.localhost) talk over server-to-server
// streams (STARTTLS + Dialback): friends across servers, presence, private messages (end-to-end
// encrypted with OMEMO, keys fetched across servers), rooms of the other server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let A, B, alice, bob;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
const PA = 15270 + Math.floor(Math.random() * 500), PB = PA + 1;

async function openApp(env, user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 760 } });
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
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

before(async () => {
  process.env.XMPP_DEBUG_S2S = process.env.DEBUG_FED ?? '';
  A = await startEnv({ env: { DISSONANCE_TEST_LOCAL_FETCH: '1' }, args: ['-federation', '-federation-listen', `127.0.0.1:${PA}`, '-federation-insecure', '-federation-hosts', `b.localhost=127.0.0.1:${PB}`] });
  B = await startEnv({ args: ['-domain', 'b.localhost', '-federation', '-federation-listen', `127.0.0.1:${PB}`, '-federation-insecure', '-federation-hosts', `localhost=127.0.0.1:${PA}`] });
  alice = await openApp(A, 'alice');
  bob = await openApp(B, 'bob');
});
after(async () => {
  await A?.close();
  await B?.close();
});

test('ami sur un autre serveur : demande, acceptation, présence', async () => {
  await alice.getByRole('tab', { name: 'Ajouter un ami' }).click();
  await alice.fill('input[name=friend]', 'bob@b.localhost');
  await alice.getByRole('button', { name: 'Envoyer une demande d’ami' }).click();
  await bob.locator('.friends-nav .badge').waitFor({ timeout: 15000 });
  await bob.getByRole('tab', { name: /En attente/ }).click();
  await bob.locator('.friends-view').getByRole('button', { name: 'Accepter alice@localhost' }).click();
  // bob adds alice back (mutual), both see each other online
  await bob.evaluate(() => window.xmppChatStore.client.addContact('alice@localhost', ''));
  // alice already asked bob: his request is approved automatically (mutual friends)
  await alice.waitForFunction(() => window.xmppChatStore.client.roster.get('bob@b.localhost')?.subscription === 'both', null, { timeout: 15000 });
  await alice.getByRole('tab', { name: 'En ligne' }).click();
  await alice.locator('[data-friend="bob@b.localhost"]').waitFor({ timeout: 15000 });
  await bob.getByRole('tab', { name: 'En ligne' }).click();
  await bob.locator('[data-friend="alice@localhost"]').waitFor({ timeout: 15000 });
});

test('messages privés entre les deux serveurs, chiffrés de bout en bout (OMEMO)', async () => {
  await alice.locator('[data-conv="dm:bob@b.localhost"]').click();
  // OMEMO keys of bob are fetched from his server, through the federation
  await alice.locator('[data-testid=enc-toggle][aria-pressed=true]').waitFor({ timeout: 15000 });
  await box(alice).fill('Bonjour de l’autre serveur 👋');
  await box(alice).press('Enter');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await bob.locator('.msg[data-encrypted="1"]', { hasText: 'Bonjour de l’autre serveur 👋' }).waitFor({ timeout: 15000 });
  await box(bob).fill('Bien reçu sur b.localhost');
  await box(bob).press('Enter');
  await alice.locator('.msg[data-encrypted="1"]', { hasText: 'Bien reçu sur b.localhost' }).waitFor({ timeout: 15000 });
  await sleep(700);
  assert.ok(!A.dump().includes('Bonjour de l’autre serveur') && !B.dump().includes('Bien reçu sur b.localhost'), 'texte en clair sur un serveur');
  await shot(alice, 'federation-1-message-prive');
});

test('salon d’un autre serveur : découverte, participation, messages dans les deux sens', async () => {
  // B has a name and an icon, shared with the other Dissonance servers
  await bob.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { server_name: 'Le serveur B', server_description: 'Chez Bob' } }));
  await bob.getByRole('button', { name: 'Administration du serveur' }).click();
  await bob.locator('.side-scroll').getByRole('button', { name: 'Identité du serveur', exact: true }).click();
  await bob.locator('input[name=server-icon]').setInputFiles({ name: 'icone.png', mimeType: 'image/png', buffer: PNG });
  await bob.waitForFunction(() => window.xmppChatStore.serverIcon !== '');
  await bob.locator('.rail img.server-icon').waitFor();
  const room = await bob.evaluate(() => window.xmppChatStore.createChannel('Salon de B', 'hébergé sur b.localhost'));
  assert.match(room, /@conference\.b\.localhost$/);
  await alice.getByRole('button', { name: 'Explorer les salons publics' }).click();
  await alice.fill('input[name=server]', 'b.localhost');
  await alice.getByRole('button', { name: 'Voir', exact: true }).click();
  // the directory of B in the main area: its name, description and icon (through A's relay), the room with its description
  await alice.locator('.explore-hero h1', { hasText: 'Le serveur B' }).waitFor({ timeout: 15000 });
  await alice.locator('.explore-hero', { hasText: 'Chez Bob' }).waitFor();
  await alice.locator('.room-card', { hasText: 'hébergé sur b.localhost' }).waitFor({ timeout: 15000 });
  const icon = await alice.locator('.explore-hero img.server-icon').getAttribute('src');
  assert.ok(icon.startsWith(A.base + '/preview/img?'), icon);
  await shot(alice, 'federation-1-explorer');
  const item = alice.locator(`.room-card[data-room="${room}"]`);
  await item.waitFor({ timeout: 15000 });
  await item.getByRole('button', { name: 'Rejoindre' }).click();
  await alice.locator('.chat-title', { hasText: 'Salon de B' }).waitFor({ timeout: 15000 }).catch(async (e) => {
    console.log('DEBUG', await alice.evaluate(() => [document.querySelector('.toasts')?.innerText, window.xmppChatStore.active, JSON.stringify([...window.xmppChatStore.rooms.values()].map((r) => [r.jid, r.joined, r.name]))]), process.env.DEBUG_FED ? A.serverLog() + '\n=====B=====\n' + B.serverLog() : '');
    throw e;
  });
  // the other server gets its own icon in the rail, with its rooms
  const srvBtn = alice.locator('.rail [data-server="conference.b.localhost"]');
  await srvBtn.waitFor();
  await alice.waitForFunction(() => document.querySelector('.rail [data-server="conference.b.localhost"]')?.getAttribute('title') === 'Le serveur B');
  await srvBtn.locator('img.server-icon').waitFor();
  await alice.locator('.sidebar .conv-item', { hasText: 'Salon de B' }).waitFor();
  await box(alice).fill('Je viens de localhost');
  await box(alice).press('Enter');
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await bob.locator('.msg', { hasText: 'Je viens de localhost' }).waitFor({ timeout: 15000 });
  await box(bob).fill('Bienvenue sur b.localhost');
  await box(bob).press('Enter');
  await alice.locator('.msg', { hasText: 'Bienvenue sur b.localhost' }).waitFor({ timeout: 15000 });
  await alice.locator('.members .member', { hasText: 'bob' }).waitFor().catch(() => {});
  await shot(alice, 'federation-2-salon-distant');
  // alice disconnects: the remote room sees her leave
  await alice.close();
  await bob.waitForFunction((r) => ![...window.xmppChatStore.muc.rooms.get(r).occupants.values()].some((o) => o.nick === 'alice'), room, { timeout: 15000 });
});
