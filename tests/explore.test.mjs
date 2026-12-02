// Explore in the main area (cards with description and people), the server's identity (name, icon),
// and public rooms created only by administrators and moderators.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, alice, bob;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
async function openApp(user, viewport = { width: 1280, height: 800 }) {
  const ctx = await env.browser.newContext({ viewport });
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
  env = await startEnv();
  alice = await openApp('alice'); // administrator
  bob = await openApp('un-nom-de-compte-vraiment-tres-long');
  await alice.evaluate(async () => {
    const s = window.xmppChatStore;
    await s.createChannel('Jardinage', 'Potagers, semis et récoltes');
    await s.createChannel('Cinéma', 'Les films de la semaine');
    await s.createChannel('Vocal du soir', '', true);
  });
});
after(async () => env?.close());

test('Explorer : cartes dans la partie centrale, description, personnes, recherche', async () => {
  await bob.getByRole('button', { name: 'Explorer les salons publics' }).click();
  const cards = bob.locator('main .room-cards .room-card');
  await cards.filter({ hasText: 'Potagers, semis et récoltes' }).waitFor();
  await cards.filter({ hasText: 'Les films de la semaine' }).waitFor();
  await cards.filter({ hasText: 'Vocal du soir' }).locator('.tag', { hasText: 'vocal' }).waitFor();
  // people present (alice is in her rooms)
  await cards.filter({ hasText: 'Jardinage' }).locator('.tag', { hasText: '1' }).waitFor();
  await shot(bob, 'explorer-cartes');
  await bob.fill('input[name=explore-search]', 'semis');
  await bob.waitForFunction(() => document.querySelectorAll('.room-card').length === 1);
  // the list of rooms changes meanwhile (a new room): the card found by its description stays
  await alice.evaluate(() => window.xmppChatStore.createChannel('Bricolage', ''));
  await sleep(800);
  await bob.waitForFunction(() => document.querySelectorAll('.room-card').length === 1);
  await cards.first().getByRole('button', { name: /^(Rejoindre|Ouvrir)$/ }).click();
  await bob.locator('.chat-title', { hasText: 'Jardinage' }).waitFor();
});

test('panneau du compte : un long nom ne déborde pas', async () => {
  const m = await bob.evaluate(() => {
    const side = document.querySelector('.sidebar').getBoundingClientRect();
    const btns = [...document.querySelectorAll('.user-panel button')].map((b) => b.getBoundingClientRect().right);
    return { side: side.right, max: Math.max(...btns) };
  });
  assert.ok(m.max <= m.side + 0.5, JSON.stringify(m));
});

test('identité du serveur : nom et icône dans la barre et dans Explorer', async () => {
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { server_name: 'La Cave', server_description: 'Le serveur des amis' } }));
  await alice.getByRole('button', { name: 'Administration du serveur' }).click();
  await alice.locator('.side-scroll').getByRole('button', { name: 'Identité du serveur', exact: true }).click();
  await alice.locator('input[name=server-icon]').setInputFiles({ name: 'icone.png', mimeType: 'image/png', buffer: PNG });
  await alice.locator('.rail img.server-icon').waitFor();
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.locator('.rail img.server-icon').waitFor();
  await bob.getByRole('button', { name: 'Explorer les salons publics' }).click();
  await bob.locator('.explore-hero h1', { hasText: 'La Cave' }).waitFor();
  await bob.locator('.explore-hero', { hasText: 'Le serveur des amis' }).waitFor();
  // shared with other servers: the disco#info of the rooms service carries it
  const info = await bob.evaluate(async () => {
    const s = window.xmppChatStore;
    s.servers.delete(s.muc.service);
    s.serverInfo(s.muc.service);
    await new Promise((r) => setTimeout(r, 800));
    return s.servers.get(s.muc.service);
  });
  assert.equal(info.name, 'La Cave');
  assert.equal(info.dissonance, true);
  assert.match(info.icon, /\/emojis\/.+\.png$/);
});

test('salons publics réservés aux administrateurs et modérateurs', async () => {
  // the group "Tout le monde" no longer gives the right to create public rooms
  await alice.evaluate(async () => {
    const { roles } = await window.xmppChatStore.admin.roles();
    const ev = roles.find((r) => r.id === 'everyone');
    await window.xmppChatStore.admin.saveRole({ ...ev, perms: ev.perms.filter((p) => p !== 'create_rooms') });
  });
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.getByRole('button', { name: 'Salons', exact: true }).first().click().catch(() => {});
  await bob.locator('[data-category=text]').waitFor();
  assert.equal(await bob.getByRole('button', { name: 'Nouveau salon textuel' }).count(), 0);
  await bob.getByRole('button', { name: 'Créer ou rejoindre' }).click();
  await bob.getByText('Vos groupes ne permettent pas de créer des salons publics.').waitFor();
  assert.equal(await bob.getByRole('button', { name: /Nouveau salon vocal/ }).count(), 0);
  await bob.keyboard.press('Escape');
  // the server refuses too, and leaves nothing behind
  const err = await bob.evaluate(() => window.xmppChatStore.createChannel('Pirate', '').then(() => 'ok', (e) => e.text || e.condition));
  assert.match(err, /permission de créer des salons publics/);
  const dir = await bob.evaluate(() => window.xmppChatStore.muc.listPublicRooms());
  assert.ok(!dir.some((r) => r.name === 'Pirate'));
  // private groups stay possible
  assert.match(await bob.evaluate(() => window.xmppChatStore.createGroup('Entre amis', [])), /@conference\./);
  // the administrator still creates rooms
  assert.match(await alice.evaluate(() => window.xmppChatStore.createChannel('Officiel', '')), /@conference\./);
});
