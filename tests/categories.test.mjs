// Channel list: every public room of the server, joined or not; categories (groups of rooms)
// managed by administrators and moderators — create, drag a room in, rename, order, delete.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env, alice, bob, MC, VOC;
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
  await page.getByRole('button', { name: 'Salons', exact: true }).click();
  return page;
}
const cat = (p, name) => p.locator(`.category[data-category="${name}"]`);
before(async () => {
  env = await startEnv();
  alice = await openApp('alice'); // administrator
  [MC, VOC] = await alice.evaluate(async () => {
    const s = window.xmppChatStore;
    await s.createChannel('Générale', '');
    return [await s.createChannel('Minecraft', ''), await s.createChannel('Salon vocal jeux', '', true)];
  });
  bob = await openApp('bob');
});
after(async () => env?.close());

test('tous les salons du serveur sont dans la liste, même ceux qu’on a quittés', async () => {
  await bob.locator(`[data-conv="room:${MC}"]`).waitFor();
  await bob.locator(`[data-voice="${VOC}"]`).waitFor().catch(async () => {
    const v = await bob.evaluate(() => window.xmppChatStore.channelEntries().map((r) => r.jid));
    throw new Error('vocal absent : ' + v.join(', '));
  });
  await bob.evaluate((r) => window.xmppChatStore.leaveRoom(r), MC);
  const item = bob.locator(`.not-joined [data-conv="room:${MC}"]`);
  await item.waitFor();
  await item.click();
  await bob.locator('.chat-title', { hasText: 'Minecraft' }).waitFor();
  await bob.waitForFunction((r) => window.xmppChatStore.rooms.get(r)?.joined, MC);
});

test('catégories : créer, y glisser un salon, renommer, supprimer', async () => {
  // bob is not staff: no management
  assert.equal(await bob.getByRole('button', { name: 'Nouvelle catégorie' }).count(), 0);
  alice.once('dialog', (d) => d.accept('Jeux'));
  await alice.getByRole('button', { name: 'Nouvelle catégorie' }).click();
  await cat(alice, 'cat-Jeux').waitFor();
  await cat(bob, 'cat-Jeux').waitFor();
  // drag and drop a room into it
  await alice.locator(`[data-conv="room:${MC}"]`).dragTo(cat(alice, 'cat-Jeux').locator('h3'));
  await cat(bob, 'cat-Jeux').locator(`[data-conv="room:${MC}"]`).waitFor();
  await alice.locator(`[data-voice="${VOC}"]`).dragTo(cat(alice, 'cat-Jeux').locator('h3'));
  await cat(bob, 'cat-Jeux').locator(`[data-voice="${VOC}"]`).waitFor();
  // a new room created from the category's +
  await cat(alice, 'cat-Jeux').getByRole('button', { name: 'Nouveau salon dans Jeux' }).click();
  await alice.fill('.modal input[name=name]', 'Échecs');
  assert.equal(await alice.inputValue('.modal select[name=category]'), 'Jeux');
  await alice.locator('.modal').getByRole('button', { name: 'Créer' }).click();
  await cat(bob, 'cat-Jeux').getByText('Échecs').waitFor();
  await shot(alice, 'categories-1');
  // rename
  alice.once('dialog', (d) => d.accept('Jeux vidéo'));
  await cat(alice, 'cat-Jeux').locator('h3').hover();
  await cat(alice, 'cat-Jeux').getByRole('button', { name: 'Gérer la catégorie Jeux' }).click();
  await alice.getByRole('menuitem', { name: 'Renommer' }).click();
  await cat(bob, 'cat-Jeux vidéo').locator(`[data-conv="room:${MC}"]`).waitFor();
  // a second category, moved above
  alice.once('dialog', (d) => d.accept('Annonces'));
  await alice.getByRole('button', { name: 'Nouvelle catégorie' }).click();
  await cat(alice, 'cat-Annonces').waitFor();
  await cat(alice, 'cat-Annonces').getByRole('button', { name: 'Gérer la catégorie Annonces' }).click();
  await alice.getByRole('menuitem', { name: 'Monter' }).click();
  await bob.waitForFunction(() => [...document.querySelectorAll('.category')].map((e) => e.dataset.category).join() .startsWith('cat-Annonces,cat-Jeux vidéo'));
  // delete: its rooms stay, without category
  alice.once('dialog', (d) => d.accept());
  await cat(alice, 'cat-Jeux vidéo').getByRole('button', { name: 'Gérer la catégorie Jeux vidéo' }).click();
  await alice.getByRole('menuitem', { name: 'Supprimer la catégorie' }).click();
  await cat(bob, 'cat-Jeux vidéo').waitFor({ state: 'detached' });
  await cat(bob, 'text').locator(`[data-conv="room:${MC}"]`).waitFor();
  // only staff may change them (the server checks)
  await bob.evaluate(() => window.xmppChatStore.setCategories(['Pirate']));
  await bob.waitForTimeout(500);
  assert.ok(!(await alice.evaluate(() => window.xmppChatStore.categories)).includes('Pirate'));
});

test('un modérateur ou un administrateur supprime un salon depuis ses paramètres', async () => {
  // bob creates a room; alice (administrator, not its owner) deletes it
  const jid = await bob.evaluate(() => window.xmppChatStore.createChannel('À supprimer', ''));
  await alice.locator(`[data-conv="room:${jid}"]`).click();
  await alice.getByRole('button', { name: 'Paramètres du salon' }).first().click();
  alice.once('dialog', (d) => d.accept());
  await alice.locator('.modal').getByRole('button', { name: 'Supprimer', exact: true }).click();
  await alice.locator(`[data-conv="room:${jid}"]`).waitFor({ state: 'detached' });
  await bob.locator(`[data-conv="room:${jid}"]`).waitFor({ state: 'detached' });
});
