// Closing a private conversation, and blocking someone (XEP-0191).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, alice, bob, room;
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
const box = (p) => p.getByRole('textbox', { name: 'Message' });
async function say(page, text) {
  await box(page).fill(text);
  await box(page).press('Enter');
}
before(async () => {
  env = await startEnv();
  alice = await openApp('alice');
  bob = await openApp('bob');
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Place', ''));
  for (const p of [alice, bob]) await p.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false, window.xmppChatStore.encPref['dm:alice@localhost'] = false, window.xmppChatStore.encPref['dm:bob@localhost'] = false), room);
});
after(async () => env?.close());

test('fermer une conversation privée : elle revient au message suivant', async () => {
  await bob.evaluate(() => window.xmppChatStore.messageUser('alice@localhost'));
  await say(bob, 'Coucou Alice');
  const row = alice.locator('.dm-row', { has: alice.locator('[data-conv="dm:bob@localhost"]') });
  await row.waitFor();
  await alice.getByRole('button', { name: 'Messages privés et groupes' }).click();
  await row.hover();
  await row.getByRole('button', { name: /Fermer la conversation/ }).click();
  await row.waitFor({ state: 'detached' });
  // still closed after a reload
  await alice.reload();
  await alice.waitForSelector('.app');
  await sleep(800);
  assert.equal(await alice.locator('[data-conv="dm:bob@localhost"]').count(), 0);
  // a new message brings it back
  await say(bob, 'Tu es là ?');
  await alice.locator('[data-conv="dm:bob@localhost"]').waitFor();
  // also from the menu of the person
  await alice.locator('[data-conv="dm:bob@localhost"]').click({ button: 'right' });
  await alice.getByRole('menuitem', { name: 'Fermer la conversation' }).click();
  await alice.locator('[data-conv="dm:bob@localhost"]').waitFor({ state: 'detached' });
});

test('bloquer : plus de messages privés, salons masqués, puis débloquer', async () => {
  await alice.evaluate(() => window.xmppChatStore.messageUser('bob@localhost'));
  await alice.locator('.chat-title', { hasText: 'bob' }).waitFor();
  alice.once('dialog', (d) => d.accept());
  await alice.locator('.msg-avatar').first().click({ button: 'right' });
  await alice.getByRole('menuitem', { name: 'Bloquer' }).click();
  await alice.locator('.blocked-bar').waitFor();
  await shot(alice, 'bloquer-1-conversation');
  // bob's messages do not arrive any more
  await say(bob, 'Message après blocage');
  await sleep(1000);
  assert.equal(await alice.locator('.msg', { hasText: 'Message après blocage' }).count(), 0);
  // what alice would send is refused by her server (bob never gets it)
  await alice.evaluate(() => window.xmppChatStore.client.conn.sendRaw('<message xmlns="jabber:client" to="bob@localhost" type="chat" id="b1"><body>Message interdit</body></message>'));
  await sleep(800);
  assert.equal(await bob.locator('.msg', { hasText: 'Message interdit' }).count(), 0);
  // bob appears offline to alice
  assert.equal(await alice.evaluate(() => window.xmppChatStore.presence('bob@localhost')), null);
  // in a room, bob's messages are folded
  await alice.evaluate((r) => (window.xmppChatStore.section = 'channels', window.xmppChatStore.open('room:' + r)), room);
  await bob.evaluate((r) => window.xmppChatStore.muc.send(r, 'Bonjour la place'), room);
  const folded = alice.locator('.blocked-msg').last();
  await folded.waitFor();
  assert.equal(await alice.locator('.msg', { hasText: 'Bonjour la place' }).count(), 0);
  await folded.getByRole('button', { name: 'Afficher' }).click();
  await alice.locator('.msg', { hasText: 'Bonjour la place' }).waitFor();
  // the list is kept by the server
  await alice.reload();
  await alice.waitForSelector('.app');
  await alice.waitForFunction(() => window.xmppChatStore.client.blocked.has('bob@localhost'));
  // Friends → Bloqués → unblock
  await alice.getByRole('button', { name: 'Messages privés et groupes' }).click();
  await alice.getByRole('button', { name: 'Amis', exact: true }).click();
  await alice.getByRole('tab', { name: 'Bloqués' }).click();
  await alice.getByRole('button', { name: 'Débloquer bob@localhost' }).click();
  await alice.waitForFunction(() => !window.xmppChatStore.client.blocked.size);
  await say(bob, 'De nouveau là');
  await alice.locator('[data-conv="dm:bob@localhost"]').waitFor();
  await alice.evaluate(() => window.xmppChatStore.messageUser('bob@localhost'));
  await alice.locator('.msg', { hasText: 'De nouveau là' }).waitFor();
});
