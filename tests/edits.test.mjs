// Corrections (XEP-0308), replies (XEP-0461), deletions (XEP-0424) and moderation (XEP-0425),
// @mentions with suggestions and highlighting; kept in the archive (after a reload).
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
const msg = (p, text) => p.locator('.msg', { hasText: text });
before(async () => {
  env = await startEnv();
  alice = await openApp('alice');
  bob = await openApp('bob');
  await alice.evaluate(() => window.xmppChatStore.addContact('bob', ''));
  await bob.locator('.friends-view').getByRole('tab', { name: /En attente/ }).click();
  await bob.locator('.friends-view').getByRole('button', { name: 'Accepter alice@localhost' }).click();
  await alice.locator('.conv-item[data-conv="dm:bob@localhost"] .status-dot.available').waitFor();
  for (const p of [alice, bob]) await p.evaluate(() => (window.xmppChatStore.encPref['dm:bob@localhost'] = false, window.xmppChatStore.encPref['dm:alice@localhost'] = false));
});
after(async () => env?.close());

test('corriger un message (bouton et flèche haut), conservé après rechargement', async () => {
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await box(alice).fill('Rendez-vous à 18 h');
  await box(alice).press('Enter');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await msg(bob, 'Rendez-vous à 18 h').waitFor();
  // ↑ in the empty composer edits the last message
  await box(alice).press('ArrowUp');
  await alice.locator('.compose-bar', { hasText: 'Modification du message' }).waitFor();
  await alice.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.value === 'Rendez-vous à 18 h', null, { timeout: 3000 });
  await box(alice).fill('Rendez-vous à 19 h');
  await box(alice).press('Enter');
  await msg(bob, 'Rendez-vous à 19 h').locator('.edited').waitFor();
  assert.equal(await msg(bob, 'Rendez-vous à 18 h').count(), 0);
  // with the toolbar button
  await msg(alice, 'Rendez-vous à 19 h').hover();
  await msg(alice, 'Rendez-vous à 19 h').getByRole('button', { name: 'Modifier' }).click();
  await box(alice).fill('Rendez-vous à 19 h 30');
  await box(alice).press('Enter');
  await msg(bob, 'Rendez-vous à 19 h 30').waitFor();
  await sleep(700);
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await msg(bob, 'Rendez-vous à 19 h 30').locator('.edited').waitFor();
  assert.equal(await bob.locator('.msg-text', { hasText: /à 1[89] h$/ }).count(), 0);
});

test('répondre à un message (citation, clic pour y aller)', async () => {
  const m = msg(bob, 'Rendez-vous à 19 h 30');
  await m.hover();
  await m.getByRole('button', { name: 'Répondre', exact: true }).click();
  await bob.locator('.compose-bar', { hasText: 'Réponse à' }).waitFor();
  await box(bob).fill('Parfait, à tout à l’heure');
  await box(bob).press('Enter');
  const answer = msg(alice, 'Parfait, à tout à l’heure');
  await answer.locator('.reply-quote', { hasText: 'Rendez-vous à 19 h 30' }).waitFor();
  // the quote fallback is not shown as text
  assert.doesNotMatch(await answer.locator('.msg-text').textContent(), />/);
  await shot(alice, 'edits-1-reply');
  await answer.locator('.reply-quote').click();
  await alice.locator('.msg.flash', { hasText: 'Rendez-vous à 19 h 30' }).waitFor();
});

test('supprimer son message : remplacé chez tout le monde et dans l’archive', async () => {
  await box(alice).fill('Oups, mauvaise conversation');
  await box(alice).press('Enter');
  await msg(bob, 'Oups, mauvaise conversation').waitFor();
  await msg(alice, 'Oups, mauvaise conversation').hover();
  await msg(alice, 'Oups, mauvaise conversation').getByRole('button', { name: 'Supprimer' }).click();
  await alice.locator('.modal').getByRole('button', { name: 'Supprimer' }).click();
  await bob.locator('.msg-text.retracted').waitFor();
  assert.equal(await msg(bob, 'Oups, mauvaise conversation').count(), 0);
  // the other person's messages cannot be deleted in a private conversation
  await msg(bob, 'Rendez-vous à 19 h 30').first().hover();
  assert.equal(await msg(bob, 'Rendez-vous à 19 h 30').first().getByRole('button', { name: 'Supprimer' }).count(), 0);
  await sleep(700);
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await bob.locator('.msg-text.retracted').waitFor();
  assert.equal(await msg(bob, 'Oups, mauvaise conversation').count(), 0);
  assert.doesNotMatch(env.dump(), /Oups, mauvaise conversation/, 'le texte supprimé ne reste pas sur le serveur');
});

test('salon : mention avec suggestions, mise en évidence, modération par le propriétaire', async () => {
  const room = await alice.evaluate(() => window.xmppChatStore.createChannel('Équipe', ''));
  await alice.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await bob.locator('.chat-title', { hasText: 'Équipe' }).waitFor();
  await sleep(500);
  // alice goes elsewhere: the mention shows in the list
  await alice.getByRole('button', { name: 'Messages privés', exact: true }).click().catch(() => {});
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await box(bob).pressSequentially('Tu peux regarder @ali');
  await bob.locator('.mention-list').getByRole('option', { name: /@alice/ }).waitFor();
  await box(bob).press('Enter');
  assert.equal(await box(bob).inputValue(), 'Tu peux regarder @alice ');
  await box(bob).pressSequentially('stp ?');
  await box(bob).press('Enter');
  await alice.getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator(`[data-conv="room:${room}"] .mention-badge`).waitFor();
  await alice.locator(`[data-conv="room:${room}"]`).click();
  const m = alice.locator('.msg.mention', { hasText: 'Tu peux regarder' });
  await m.locator('.mention-tag', { hasText: '@alice' }).waitFor();
  await shot(alice, 'edits-2-mention');
  // moderation: alice (owner) removes bob's message with a reason
  await box(bob).fill('Message hors sujet');
  await box(bob).press('Enter');
  await msg(alice, 'Message hors sujet').hover();
  await msg(alice, 'Message hors sujet').getByRole('button', { name: 'Supprimer' }).click();
  await alice.locator('.modal').getByLabel('Raison').fill('hors sujet');
  await alice.locator('.modal').getByRole('button', { name: 'Supprimer' }).click();
  await bob.locator('.msg-text.retracted', { hasText: 'supprimé par la modération : hors sujet' }).waitFor();
  // bob is not a moderator: no delete button on alice's messages
  await box(alice).fill('Message de la propriétaire');
  await box(alice).press('Enter');
  await msg(bob, 'Message de la propriétaire').hover();
  assert.equal(await msg(bob, 'Message de la propriétaire').getByRole('button', { name: 'Supprimer' }).count(), 0);
  // bob corrects his own message in the room
  await box(bob).fill('Je reviens dans 5 min');
  await box(bob).press('Enter');
  await msg(alice, 'Je reviens dans 5 min').waitFor();
  await box(bob).press('ArrowUp');
  await box(bob).fill('Je reviens dans 10 min');
  await box(bob).press('Enter');
  await msg(alice, 'Je reviens dans 10 min').locator('.edited').waitFor();
  await sleep(700);
  await alice.reload();
  await alice.waitForSelector('.app');
  await alice.getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator(`[data-conv="room:${room}"]`).click();
  await msg(alice, 'Je reviens dans 10 min').locator('.edited').waitFor();
  await alice.locator('.msg-text.retracted', { hasText: 'hors sujet' }).waitFor();
  assert.equal(await msg(alice, 'Message hors sujet').count(), 0);
});
