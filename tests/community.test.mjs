// Version 1.10: typing indicator and read markers (1:1 and rooms), pinned messages, threads,
// polls, server roles with part of the rights, file quotas and cleanup, supervision.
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
const box = (p) => p.getByRole('textbox', { name: 'Message' }).first();
const msg = (p, t) => p.locator('.messages .msg', { hasText: t });
const nav = (p, label) => p.locator('.sidebar .side-scroll').getByRole('button', { name: label, exact: true }).click();

before(async () => {
  env = await startEnv();
  alice = await openApp('alice'); // first account: administrator
  bob = await openApp('bob');
  await alice.evaluate(() => window.xmppChatStore.addContact('bob', ''));
  await bob.locator('.friends-view').getByRole('tab', { name: /En attente/ }).click();
  await bob.locator('.friends-view').getByRole('button', { name: 'Accepter alice@localhost' }).click();
  await alice.locator('.conv-item[data-conv="dm:bob@localhost"] .status-dot.available').waitFor();
  for (const [p, k] of [[alice, 'bob'], [bob, 'alice']]) await p.evaluate((k) => (window.xmppChatStore.encPref['dm:' + k + '@localhost'] = false), k);
});
after(async () => env?.close());

test('privé : « en train d’écrire » puis « Lu »', async () => {
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await box(alice).pressSequentially('Salut, tu es là');
  await bob.locator('.typing-line', { hasText: 'alice écrit…' }).waitFor();
  await box(alice).press('Enter');
  await msg(bob, 'Salut, tu es là').waitFor();
  await bob.locator('.typing-line', { hasText: 'écrit' }).waitFor({ state: 'detached' }).catch(() => {});
  assert.equal(await bob.locator('.typing-line', { hasText: 'écrit' }).count(), 0);
  // bob has the conversation open: alice sees "Lu"
  await msg(alice, 'Salut, tu es là').locator('.read-mark', { hasText: 'Lu' }).waitFor();
});

test('salon : vu par, épinglé, fil de discussion, sondage', async () => {
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Club', ''));
  for (const p of [alice, bob]) await p.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await alice.locator('.members').getByText('bob').waitFor();
  await box(alice).fill('Réunion jeudi à 18 h');
  await box(alice).press('Enter');
  await msg(bob, 'Réunion jeudi à 18 h').waitFor();
  // bob read it: alice sees his avatar under the message
  await msg(alice, 'Réunion jeudi à 18 h').locator('.seen-by').waitFor();
  // pinned by the owner, seen by bob
  await msg(alice, 'Réunion jeudi à 18 h').hover();
  await msg(alice, 'Réunion jeudi à 18 h').getByRole('button', { name: 'Épingler' }).click();
  await msg(bob, 'Réunion jeudi à 18 h').locator('.pin-mark').waitFor();
  await bob.getByRole('button', { name: 'Messages épinglés' }).click();
  await bob.locator('.search-panel .pinned', { hasText: 'Réunion jeudi' }).waitFor();
  assert.equal(await bob.locator('.search-panel').getByRole('button', { name: 'Désépingler' }).count(), 0, 'bob ne modère pas');
  await bob.getByRole('button', { name: 'Messages épinglés' }).click();
  // thread
  await msg(bob, 'Réunion jeudi à 18 h').hover();
  await msg(bob, 'Réunion jeudi à 18 h').getByRole('button', { name: 'Répondre dans un fil' }).click();
  const panel = bob.locator('.thread-panel');
  await panel.getByRole('textbox', { name: 'Message' }).fill('Je serai un peu en retard');
  await panel.getByRole('textbox', { name: 'Message' }).press('Enter');
  await panel.locator('.msg', { hasText: 'un peu en retard' }).waitFor();
  await msg(alice, 'Réunion jeudi à 18 h').locator('.thread-summary', { hasText: '1 réponse' }).waitFor();
  assert.equal(await alice.locator('.messages').first().locator('.msg', { hasText: 'un peu en retard' }).count(), 0, 'la réponse reste dans le fil');
  await msg(alice, 'Réunion jeudi à 18 h').locator('.thread-summary').click();
  await alice.locator('.thread-panel .msg', { hasText: 'un peu en retard' }).waitFor();
  await shot(alice, 'community-1-thread');
  await alice.locator('.thread-panel').getByRole('button', { name: 'Fermer le fil' }).click();
  // poll
  await alice.getByRole('button', { name: 'Créer un sondage' }).click();
  await alice.fill('input[name=poll-question]', 'Quel jour ?');
  await alice.fill('input[name=poll-option-1]', 'Jeudi');
  await alice.fill('input[name=poll-option-2]', 'Vendredi');
  await alice.getByRole('button', { name: 'Publier' }).click();
  const poll = bob.locator('.poll', { hasText: 'Quel jour ?' });
  await poll.waitFor();
  await poll.getByRole('button', { name: /Vendredi/ }).click();
  await alice.locator('.poll .poll-opt', { hasText: 'Vendredi' }).locator('.poll-count', { hasText: '1 · 100 %' }).waitFor();
  await poll.getByRole('button', { name: /Jeudi/ }).click(); // one choice: the vote moves
  await alice.locator('.poll .poll-opt', { hasText: 'Jeudi' }).locator('.poll-count', { hasText: '1 · 100 %' }).waitFor();
  await alice.locator('.poll').getByRole('button', { name: 'Clore le sondage' }).click();
  await poll.locator('.poll-sub', { hasText: 'sondage clos' }).waitFor();
  assert.equal(await poll.getByRole('button', { name: /Vendredi/ }).isDisabled(), true);
  await shot(bob, 'community-2-poll');
  // after a reload, results come back
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await bob.locator('.poll .poll-opt', { hasText: 'Jeudi' }).locator('.poll-count', { hasText: '1 ·' }).waitFor();
  await bob.locator('[data-conv]').first().waitFor();
});

test('rôle serveur : modérateur avec une partie des droits', async () => {
  await alice.getByRole('button', { name: 'Administration du serveur' }).click();
  await nav(alice, 'Groupes et permissions');
  await alice.getByRole('button', { name: 'Nouveau groupe' }).click();
  await alice.fill('input[name=role-name]', 'Modération');
  await alice.locator('input[name=perm-reports]').check();
  await alice.locator('input[name=perm-rooms]').check();
  await alice.getByRole('button', { name: 'Enregistrer' }).click();
  await alice.locator('.role-card[data-role="Modération"]').waitFor();
  await alice.getByLabel('Ajouter au groupe Modération').fill('bob');
  await alice.locator('.role-card[data-role="Modération"]').getByRole('button', { name: 'Ajouter' }).click();
  await alice.locator('.role-card .tag', { hasText: 'bob' }).waitFor();
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.getByRole('button', { name: 'Administration du serveur' }).click();
  await bob.locator('[data-admin-page="reports"]').waitFor();
  assert.equal(await bob.locator('[data-admin-page="settings"]').count(), 0);
  assert.equal(await bob.locator('[data-admin-page="users"]').count(), 0);
  // the server refuses what the role does not allow
  const err = await bob.evaluate(() => window.xmppChatStore.admin.users().then(() => '', (e) => e.condition));
  assert.equal(err, 'forbidden');
  // "rooms" right: moderator in every public room
  await bob.evaluate(() => window.xmppChatStore.setSection('channels'));
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await bob.waitForFunction((r) => window.xmppChatStore.isModerator(r), room);
});

test('fichiers : espace par compte, quota, suppression ; supervision', async () => {
  await bob.evaluate(() => window.xmppChatStore.setSection('home'));
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await bob.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.alloc(3000, 'a') });
  await msg(alice, 'notes.txt').waitFor().catch(() => {});
  await nav(alice, 'Fichiers');
  await alice.locator('tr[data-usage="bob"]').waitFor();
  await alice.locator('tr[data-file="notes.txt"]').waitFor();
  await alice.evaluate(() => window.xmppChatStore.admin.setQuota('bob', 0));
  alice.once('dialog', (d) => d.accept());
  await alice.locator('tr[data-file="notes.txt"]').getByRole('button', { name: 'Supprimer' }).click();
  await alice.locator('tr[data-file="notes.txt"]').waitFor({ state: 'detached' });
  // supervision: status public, metrics with the token
  const st = await fetch(env.base + '/status').then((r) => r.json());
  assert.equal(st.status, 'ok');
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { metrics_token: 'jeton-test' } }));
  const m = await fetch(env.base + '/metrics?token=jeton-test').then((r) => r.text());
  assert.match(m, /xmppchat_accounts 2/);
  assert.match(m, /xmppchat_online_accounts 2/);
  assert.match(m, /xmppchat_events_total\{event="messages"\} \d+/);
});
