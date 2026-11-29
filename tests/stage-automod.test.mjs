// Stage rooms (raise a hand, a moderator gives the floor), automatic moderation of rooms,
// anti-raid, and no voice in text rooms.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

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
before(async () => {
  env = await startEnv();
  alice = await openApp('alice'); // first account: administrator
  bob = await openApp('bob');
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Agora', ''));
  for (const p of [alice, bob]) await p.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await alice.locator('.members').getByText('bob').waitFor();
});
after(async () => env?.close());

test('pas de vocal dans un salon textuel', async () => {
  assert.equal(await bob.locator('.chat-head').getByRole('button', { name: /vocal/i }).count(), 0);
  const err = await bob.evaluate((r) => window.xmppChatStore.group.join(r, { mode: 'relay' }).then(() => 'ok', (e) => e.text || e.condition || e.message), room);
  assert.match(err, /salon textuel/);
});

test('salon de conférence : main levée, parole donnée puis retirée', async () => {
  const stage = await alice.evaluate(async () => {
    const s = window.xmppChatStore;
    const r = await s.createChannel('Scène', '', true);
    await s.muc.setConfig(r, { voiceSpeak: 'stage' });
    return r;
  });
  await alice.evaluate((r) => window.xmppChatStore.joinVoice(r), stage);
  await alice.waitForFunction(() => window.xmppChatStore.groupCall?.canSpeak === true);
  await bob.locator(`[data-voice="${stage}"]`).click();
  await bob.waitForFunction(() => window.xmppChatStore.groupCall);
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.canSpeak === false);
  await bob.getByRole('button', { name: /Lever la main/ }).click();
  await bob.getByRole('button', { name: /Baisser la main/ }).waitFor();
  // alice (owner, moderator) sees the hand and gives the floor
  await alice.locator('.stage-queue .stage-row[data-jid="bob@localhost"]', { hasText: 'bob' }).waitFor();
  await shot(alice, 'stage-1-main-levee');
  await alice.locator('.stage-row[data-jid="bob@localhost"]').getByRole('button', { name: 'Donner la parole' }).click();
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.canSpeak === true);
  await bob.locator('.listener-note').waitFor({ state: 'detached' });
  await alice.locator('.stage-queue', { hasText: 'Ont la parole' }).waitFor();
  // a non-moderator cannot give the floor
  const forbidden = await bob.evaluate((r) => window.xmppChatStore.group.setSpeaker(r, 'bob@localhost', true).then(() => 'ok', (e) => e.condition), stage);
  assert.equal(forbidden, 'forbidden');
  await alice.locator('.stage-row[data-jid="bob@localhost"]').getByRole('button', { name: 'Retirer la parole' }).click();
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.canSpeak === false);
  await bob.evaluate(() => window.xmppChatStore.leaveVoice());
  await alice.evaluate(() => window.xmppChatStore.leaveVoice());
});

test('modération automatique : mot interdit, liens, sanction et journal', async () => {
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { automod: '1', automod_words: 'patate\nmot interdit', automod_max_links: '1', automod_action: 'block' } }));
  for (const p of [alice, bob]) await p.evaluate((r) => (window.xmppChatStore.section = "channels", window.xmppChatStore.open("room:" + r)), room);
  await bob.evaluate((r) => window.xmppChatStore.muc.send(r, 'Une PÂTATE !'), room);
  await bob.getByText('il contient un mot interdit').first().waitFor();
  await bob.evaluate((r) => window.xmppChatStore.muc.send(r, 'https://a.fr https://b.fr'), room);
  await bob.getByText('trop de liens').first().waitFor();
  await bob.evaluate((r) => window.xmppChatStore.muc.send(r, 'bonjour tout le monde'), room);
  await alice.locator('.msg', { hasText: 'bonjour tout le monde' }).waitFor();
  assert.equal(await alice.locator('.msg', { hasText: /PÂTATE|a\.fr/ }).count(), 0);
  // the moderators are exempt
  await alice.evaluate((r) => window.xmppChatStore.muc.send(r, 'patate (modo)'), room);
  await bob.locator('.msg', { hasText: 'patate (modo)' }).waitFor();
  // audit log
  const audit = await alice.evaluate(() => window.xmppChatStore.admin.audit());
  assert.ok(audit.some((a) => a.admin === 'automod' && /bob@localhost.*mot interdit/.test(a.what)));
  // admin page
  await alice.getByRole('button', { name: 'Administration du serveur' }).click();
  await alice.locator('.side-scroll').getByRole('button', { name: 'Modération automatique', exact: true }).click();
  assert.deepEqual((await alice.inputValue('textarea[name=automod-words]')).split('\n').sort(), ['mot interdit', 'patate']);
  await shot(alice, 'automod-1-admin');
});

test('anti-raid : suspension des inscriptions, puis réouverture', async () => {
  await alice.evaluate(() => window.xmppChatStore.admin.lockdown(-1));
  const ctx = await env.browser.newContext();
  env.contexts.add(ctx);
  const p = await ctx.newPage();
  await p.goto(env.base + '/');
  await p.getByRole('button', { name: /S’inscrire/ }).click();
  await p.fill('input[name=user]', 'raideur');
  await p.fill('input[name=password]', 'secret-raideur');
  await p.getByRole('button', { name: 'Créer mon compte' }).click();
  await p.getByText(/Inscriptions suspendues/).first().waitFor();
  await alice.evaluate(() => window.xmppChatStore.admin.lockdown(0));
  await p.getByRole('button', { name: 'Créer mon compte' }).click();
  await p.waitForSelector('.app');
});
