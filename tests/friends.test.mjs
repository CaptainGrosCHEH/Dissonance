// Friends page, shown on the home section, tabs online / all / pending / add.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env, alice, bob;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
async function openApp(user) {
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
before(async () => {
  env = await startEnv();
  alice = await openApp('alice');
  bob = await openApp('bob');
});
after(async () => env?.close());

test('page Amis : ajout, demande en attente, acceptation, en ligne, message', async () => {
  // the friends page is the home screen
  await alice.locator('.friends-view').waitFor();
  await alice.getByText('Bienvenue, alice !').waitFor();
  await alice.getByRole('tab', { name: 'Ajouter un ami' }).click();
  await alice.fill('input[name=friend]', 'bob');
  await alice.getByRole('button', { name: 'Envoyer une demande d’ami' }).click();
  await alice.getByText('Demande d’ami envoyée à bob@localhost.').waitFor();
  await alice.getByRole('tab', { name: /En attente/ }).click();
  await alice.locator('[data-friend="bob@localhost"]', { hasText: 'Demande d’ami envoyée' }).waitFor();

  // bob: badge on "Amis", request in "En attente"
  await bob.locator('.friends-nav .badge').waitFor();
  await bob.getByRole('tab', { name: /En attente/ }).click();
  await bob.locator('.friends-view').getByRole('button', { name: 'Accepter alice@localhost' }).click();
  await bob.getByRole('tab', { name: 'En ligne' }).click();
  await bob.locator('[data-friend="alice@localhost"]').waitFor();

  await alice.getByRole('tab', { name: 'En ligne' }).click();
  await alice.locator('[data-friend="bob@localhost"]').waitFor();
  await alice.getByRole('tab', { name: 'Tous' }).click();
  assert.equal(await alice.locator('.friends-count').textContent(), 'Tous les amis — 1');
  await shot(alice, 'amis-1');
  // message button opens the conversation; "Amis" brings the page back
  await alice.getByRole('button', { name: 'Envoyer un message à bob' }).click();
  await alice.locator('.chat-title', { hasText: 'bob' }).waitFor();
  await alice.getByRole('button', { name: 'Amis', exact: true }).click();
  await alice.locator('.friends-view').waitFor();
});
