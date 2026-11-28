// History search: words (accents ignored), author, dates, in private messages and rooms; a
// result opens the message in the conversation even when it is old (archive in the database).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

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
  // alice (first account, administrator) lifts the flood limit: 70 messages in a few seconds
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { messages_per_minute: '0' } }));
  bob = await openApp('bob');
  await alice.evaluate(() => window.xmppChatStore.addContact('bob', ''));
  await bob.locator('.friends-view').getByRole('tab', { name: /En attente/ }).click();
  await bob.locator('.friends-view').getByRole('button', { name: 'Accepter alice@localhost' }).click();
  await alice.locator('.conv-item[data-conv="dm:bob@localhost"] .status-dot.available').waitFor();
});
after(async () => env?.close());

test('recherche dans les messages privés (mots sans accents, résultats plus anciens, saut au message)', async () => {
  await alice.evaluate(async () => {
    const s = window.xmppChatStore;
    s.encPref['dm:bob@localhost'] = false; // in clear: the server can search
    s.send('dm:bob@localhost', 'Le Café de la gare, demain à 9 h ?');
    for (let i = 0; i < 70; i++) {
      s.send('dm:bob@localhost', i % 10 === 3 ? `rappel réunion numéro ${i}` : `bavardage ${i}`);
      await new Promise((r) => setTimeout(r, 15));
    }
    // an encrypted one: searched in the browser among the decrypted messages
    for (let i = 0; i < 100 && !s.encPossible('dm:bob@localhost'); i++) await new Promise((r) => setTimeout(r, 100));
    s.encPref['dm:bob@localhost'] = true;
    s.send('dm:bob@localhost', 'secret : le café est offert');
  });
  await sleep(1500); // archive written (database)
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await bob.locator('.msg-text', { hasText: 'le café est offert' }).waitFor();
  await bob.getByRole('button', { name: 'Rechercher dans l’historique' }).click();
  const panel = bob.locator('.search-panel');
  await panel.getByRole('searchbox', { name: 'Mots à chercher' }).fill('REUNION');
  await panel.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await panel.locator('.search-count', { hasText: '7 résultats' }).waitFor();
  assert.equal(await panel.locator('.search-result').count(), 7);
  assert.match(await panel.locator('.search-result mark').first().textContent(), /réunion/);
  // several words, accents ignored, beyond the loaded history
  await panel.getByRole('searchbox', { name: 'Mots à chercher' }).fill('café');
  await panel.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await panel.locator('.search-count', { hasText: '2 résultats' }).waitFor();
  assert.equal(await panel.locator('.search-result').first().locator('svg').count(), 1, 'le message chiffré est marqué');
  await panel.getByRole('searchbox', { name: 'Mots à chercher' }).fill('cafe gare');
  await panel.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await panel.locator('.search-count', { hasText: '1 résultat' }).waitFor();
  await shot(bob, 'search-1-dm');
  await panel.locator('.search-result').first().click();
  await bob.locator('.msg.flash', { hasText: 'Le Café de la gare' }).waitFor({ timeout: 15000 });
  // dates: nothing tomorrow
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await panel.locator('input[type=date]').first().fill(tomorrow);
  await panel.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await panel.locator('.search-count', { hasText: 'Aucun résultat' }).waitFor();
});

test('recherche dans un salon par auteur, pagination', async () => {
  const room = await alice.evaluate(() => window.xmppChatStore.createChannel('Projet', ''));
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await bob.locator('.chat-title', { hasText: 'Projet' }).waitFor();
  await sleep(500);
  await alice.evaluate(async (r) => {
    window.xmppChatStore.encPref['room:' + r] = false;
    for (let i = 0; i < 40; i++) {
      window.xmppChatStore.send('room:' + r, `alice parle du budget ${i}`);
      await new Promise((res) => setTimeout(res, 10));
    }
  }, room);
  await bob.evaluate(async (r) => {
    window.xmppChatStore.encPref['room:' + r] = false;
    for (let i = 0; i < 5; i++) window.xmppChatStore.send('room:' + r, `bob parle du budget ${i}`);
  }, room);
  await sleep(1500);
  await bob.getByRole('button', { name: 'Rechercher dans l’historique' }).click();
  const panel = bob.locator('.search-panel');
  await panel.getByRole('searchbox', { name: 'Mots à chercher' }).fill('budget');
  await panel.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await panel.locator('.search-count', { hasText: '45 résultats' }).waitFor();
  assert.equal(await panel.locator('.search-result').count(), 30);
  await panel.getByRole('button', { name: 'Résultats plus anciens' }).click();
  await bob.waitForFunction(() => document.querySelectorAll('.search-result').length === 45);
  await panel.getByLabel('Auteur').fill('bob');
  await panel.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await panel.locator('.search-count', { hasText: '5 résultats' }).waitFor();
  await shot(bob, 'search-2-room');
});
