// Version 1.18: where the application opens (rooms of the server, welcome room, last place),
// invitation links (/invite/CODE) and the right-click menus of the rooms and of the server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, alice, bob, general, welcome;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
async function newPage() {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 800 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  page.on('dialog', (d) => void d.accept(d.type() === 'prompt' ? 'Nouvelle' : undefined));
  return page;
}
async function register(page, user) {
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
}
const title = (page) => page.locator('main .chat-title').first();

before(async () => {
  env = await startEnv({ realStart: true });
  alice = await newPage();
  await register(alice, 'alice'); // first account: administrator
  [welcome, general] = await alice.evaluate(async () => {
    const s = window.xmppChatStore;
    const a = await s.createChannel('Général', 'On discute de tout');
    const b = await s.createChannel('Bienvenue', 'Lisez-moi');
    await s.admin.saveSettings({ extra: { welcome_room: b } });
    await s.refreshServerConfig();
    return [b, a];
  });
});
after(async () => env?.close());

test('première connexion : les salons du serveur, dans le salon d’accueil', async () => {
  bob = await newPage();
  await register(bob, 'bob');
  await title(bob).filter({ hasText: 'Bienvenue' }).waitFor();
  assert.equal(await bob.evaluate(() => window.xmppChatStore.section), 'channels');
  assert.equal(await bob.evaluate(() => window.xmppChatStore.active), 'room:' + welcome);
});

test('reprendre là où on était, ou suivre le réglage « À l’ouverture »', async () => {
  await bob.locator(`[data-conv="room:${general}"]`).click();
  await title(bob).filter({ hasText: 'Général' }).waitFor();
  await bob.reload();
  await bob.waitForSelector('.app');
  await title(bob).filter({ hasText: 'Général' }).waitFor();
  // private messages chosen in the settings
  await bob.evaluate(() => window.xmppChatStore.setStartPage('home'));
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.waitForFunction(() => window.xmppChatStore.status === 'online');
  await sleep(500);
  assert.equal(await bob.evaluate(() => window.xmppChatStore.section), 'home');
  await bob.evaluate(() => window.xmppChatStore.setStartPage('last'));
});

test('menu du serveur : clic droit sur son icône, puis sur son nom', async () => {
  await alice.locator('.rail').getByRole('button', { name: 'Salons', exact: true }).click({ button: 'right' });
  const menu = alice.locator('.room-menu');
  await menu.waitFor();
  for (const label of ['Inviter des gens', 'Créer un salon', 'Créer une catégorie', 'Identité du serveur (nom, icône, salon d’accueil)']) {
    await menu.getByRole('menuitem', { name: label }).waitFor();
  }
  await shot(alice, 'menu-serveur');
  // "Identité du serveur": the page where the icon replaces the # of the bar
  await menu.getByRole('menuitem', { name: /Identité du serveur/ }).click();
  await alice.locator('input[name=server-icon]').waitFor({ state: 'attached' });
  await alice.locator('select[name=welcome-room]').waitFor();
  assert.equal(await alice.locator('select[name=welcome-room]').inputValue(), welcome);
  // the name above the list of rooms opens the same menu
  await alice.locator('.rail').getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator('.server-head').click();
  await alice.locator('.room-menu').getByRole('menuitem', { name: 'Inviter des gens' }).waitFor();
  await alice.keyboard.press('Escape');
  assert.equal(await alice.locator('.room-menu').count(), 0);
});

test('clic droit sur un salon : marquer comme lu, déplacer, supprimer', async () => {
  // a message in Général while alice is elsewhere: unread
  await alice.locator(`[data-conv="room:${welcome}"]`).click();
  await bob.evaluate((r) => window.xmppChatStore.send('room:' + r, 'coucou'), general);
  await alice.locator(`[data-conv="room:${general}"] .badge`).waitFor();
  await alice.locator(`[data-conv="room:${general}"]`).click({ button: 'right' });
  const menu = alice.locator('.room-menu');
  await menu.getByRole('menuitem', { name: 'Marquer comme lu' }).click();
  await alice.locator(`[data-conv="room:${general}"] .badge`).waitFor({ state: 'detached' });
  // categories: move a room with the menu
  await alice.evaluate(() => window.xmppChatStore.setCategories(['Infos']));
  await alice.locator('[data-category="cat-Infos"]').waitFor();
  await alice.locator(`[data-conv="room:${welcome}"]`).click({ button: 'right' });
  await shot(alice, 'menu-salon');
  await menu.getByRole('menuitem', { name: 'Infos' }).click();
  await alice.locator(`[data-category="cat-Infos"] [data-conv="room:${welcome}"]`).waitFor();
  // a room made for the test, then deleted from the menu
  const tmp = await alice.evaluate(() => window.xmppChatStore.createChannel('Éphémère', ''));
  await alice.locator(`[data-conv="room:${tmp}"]`).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Supprimer le salon' }).click();
  await alice.locator(`[data-conv="room:${tmp}"]`).waitFor({ state: 'detached' });
  // someone without rights sees no management entries
  await bob.locator('.rail').getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${general}"]`).click({ button: 'right' });
  await bob.locator('.room-menu').getByRole('menuitem', { name: 'Copier l’adresse du salon' }).waitFor();
  assert.equal(await bob.locator('.room-menu').getByRole('menuitem', { name: 'Supprimer le salon' }).count(), 0);
  assert.equal(await bob.locator('.room-menu').getByRole('menuitem', { name: 'Paramètres du salon' }).count(), 0);
  await bob.keyboard.press('Escape');
});

test('lien d’invitation vers un salon : inscription même « sur invitation seulement »', async () => {
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ registration: 'invite' }));
  await alice.locator(`[data-conv="room:${general}"]`).click({ button: 'right' });
  await alice.locator('.room-menu').getByRole('menuitem', { name: 'Inviter des gens' }).click();
  const input = alice.locator('input[name=invite-url]');
  await alice.waitForFunction(() => /\/invite\/[A-Za-z0-9]{10}$/.test(document.querySelector('input[name=invite-url]')?.value ?? ''));
  const url = await input.inputValue();
  await shot(alice, 'lien-invitation');
  // settings changed: a new link, one use, one hour
  await alice.getByRole('button', { name: 'Modifier le lien' }).click();
  await alice.selectOption('select[name=invite-minutes]', '60');
  await alice.selectOption('select[name=invite-uses]', '1');
  await alice.getByRole('button', { name: 'Créer un nouveau lien' }).click();
  await alice.waitForFunction((old) => { const v = document.querySelector('input[name=invite-url]')?.value; return v && v !== old; }, url);
  await alice.locator('.invite-link', { hasText: '1 utilisation(s) possible(s)' }).waitFor();
  await alice.locator('.modal').getByRole('button', { name: 'Fermer' }).first().click();

  const carol = await newPage();
  await carol.goto(url.replace(/^https?:\/\/[^/]+/, env.base));
  await carol.locator('.invite-banner', { hasText: '#Général' }).waitFor();
  await carol.locator('.invite-banner', { hasText: 'alice' }).waitFor();
  await shot(carol, 'invitation-connexion');
  await carol.fill('input[name=user]', 'carol');
  await carol.fill('input[name=password]', 'secret-carol');
  await carol.getByRole('button', { name: 'Créer mon compte' }).click();
  await carol.waitForSelector('.app');
  await title(carol).filter({ hasText: 'Général' }).waitFor();
  assert.equal(await carol.evaluate(() => location.search), '');
  // counted, and shown to the administration with its author and room
  const inv = await alice.evaluate(() => window.xmppChatStore.admin.invites());
  const mine = inv.find((i) => i.url === url);
  assert.ok(mine?.unlimited && mine.room === general && mine.used.includes('carol') && mine.by === 'alice', JSON.stringify(mine));
  // without a link: still closed to new accounts
  const dave = await newPage();
  await dave.goto(env.base + '/');
  await dave.getByRole('button', { name: /invitation/ }).click();
  await dave.locator('input[name=invite]').waitFor();
});

test('lien vers un groupe privé suivi avec un compte : membre du groupe', async () => {
  const group = await alice.evaluate(() => window.xmppChatStore.createGroup('Les amis', []));
  const url = await alice.evaluate(async (g) => (await window.xmppChatStore.createInvite(g, 0, 0)).url, group);
  await bob.goto(url.replace(/^https?:\/\/[^/]+/, env.base));
  await bob.waitForSelector('.app');
  await title(bob).filter({ hasText: 'Les amis' }).waitFor();
  assert.equal(await bob.evaluate(() => window.xmppChatStore.section), 'home');
  assert.equal(await bob.evaluate((g) => window.xmppChatStore.rooms.get(g)?.affiliation, group), 'member');
  // an expired or deleted link says so on the login page
  await alice.evaluate(async () => { const s = window.xmppChatStore; for (const i of await s.myInvites()) await s.deleteInvite(i.token); });
  const eve = await newPage();
  await eve.goto(url.replace(/^https?:\/\/[^/]+/, env.base));
  await eve.locator('.login-card .error', { hasText: 'plus valable' }).waitFor();
});
