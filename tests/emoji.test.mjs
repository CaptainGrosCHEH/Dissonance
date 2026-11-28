// Emojis: picker in the composer, emoticons converted (":)" → 🙂), reactions (XEP-0444) in
// private messages and rooms, kept in the archive.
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
const box = (p) => p.getByRole('textbox', { name: 'Message' });
before(async () => {
  env = await startEnv();
  alice = await openApp('alice');
  bob = await openApp('bob');
  await alice.evaluate(() => window.xmppChatStore.addContact('bob', ''));
  await bob.locator('.friends-view').getByRole('tab', { name: /En attente/ }).click();
  await bob.locator('.friends-view').getByRole('button', { name: 'Accepter alice@localhost' }).click();
  await alice.locator('.conv-item[data-conv="dm:bob@localhost"] .status-dot.available').waitFor();
});
after(async () => env?.close());

test('émoticônes converties et sélecteur d’émojis', async () => {
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await box(alice).fill('Salut :) <3 :fire:');
  await box(alice).press('Enter');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await bob.locator('.msg-text', { hasText: 'Salut 🙂 ❤️ 🔥' }).waitFor();
  // picker: category, search, insertion at the cursor
  await alice.getByRole('button', { name: 'Émojis' }).click();
  await alice.locator('.emoji-picker').waitFor();
  await alice.fill('.emoji-search', 'pizza');
  await alice.locator('.emoji-cell', { hasText: '🍕' }).click();
  assert.equal(await box(alice).inputValue(), '🍕');
  await alice.keyboard.press('Escape');
  await box(alice).press('Enter');
  // an emoji alone is shown big
  await bob.locator('.msg-text.jumbo', { hasText: '🍕' }).waitFor();
});

test('réactions en message privé : ajout, compteur, retrait, conservées', async () => {
  const msg = bob.locator('.msg', { hasText: 'Salut 🙂' });
  await msg.hover();
  await msg.getByRole('button', { name: 'Réagir avec 👍' }).click();
  const chip = alice.locator('.msg', { hasText: 'Salut 🙂' }).locator('.reaction', { hasText: '👍' });
  await chip.waitFor();
  assert.equal(await chip.locator('.reaction-count').textContent(), '1');
  // alice adds the same reaction from the full picker
  const amsg = alice.locator('.msg', { hasText: 'Salut 🙂' });
  await amsg.hover();
  await amsg.getByRole('button', { name: 'Ajouter une réaction' }).click();
  await alice.fill('.for-reaction .emoji-search', 'pouce');
  await alice.locator('.for-reaction .emoji-cell', { hasText: '👍' }).first().click();
  await alice.locator('.msg', { hasText: 'Salut 🙂' }).locator('.reaction.mine .reaction-count', { hasText: '2' }).waitFor();
  await bob.locator('.msg', { hasText: 'Salut 🙂' }).locator('.reaction .reaction-count', { hasText: '2' }).waitFor();
  await shot(bob, 'emoji-1-reactions');
  // bob removes his by clicking the chip
  await bob.locator('.msg', { hasText: 'Salut 🙂' }).locator('.reaction.mine').click();
  await alice.locator('.msg', { hasText: 'Salut 🙂' }).locator('.reaction .reaction-count', { hasText: '1' }).waitFor();
  // after reload, from the archive
  await alice.reload();
  await alice.waitForSelector('.app');
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await alice.locator('.msg', { hasText: 'Salut 🙂' }).locator('.reaction.mine .reaction-count', { hasText: '1' }).waitFor();
});

test('réactions dans un salon, y compris dans l’historique', async () => {
  const room = await alice.evaluate(() => window.xmppChatStore.createChannel('Général', ''));
  await box(alice).fill('Qui vient ce soir ?');
  await box(alice).press('Enter');
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  const msg = bob.locator('.msg', { hasText: 'Qui vient ce soir ?' });
  await msg.waitFor();
  await msg.hover();
  await msg.getByRole('button', { name: 'Réagir avec 😂' }).click();
  await alice.locator('.msg', { hasText: 'Qui vient ce soir ?' }).locator('.reaction', { hasText: '😂' }).waitFor();
  await bob.locator('.msg', { hasText: 'Qui vient ce soir ?' }).locator('.reaction.mine', { hasText: '😂' }).waitFor();
  await sleep(300);
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await bob.locator('.msg', { hasText: 'Qui vient ce soir ?' }).locator('.reaction.mine', { hasText: '😂' }).waitFor({ timeout: 10000 });
});
