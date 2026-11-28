// Room roles and permissions: temporary mute, moderated room (members write), slow mode,
// categories, kick and ban with a reason; voice channels where only members talk; voice
// comfort: push-to-talk, volume of each person.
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
const member = (p, name) => p.locator('.members').getByText(name, { exact: true }).first();
async function menu(p, name, action) {
  await member(p, name).click({ button: 'right' });
  await p.getByRole('menuitem', { name: action }).click();
}
before(async () => {
  env = await startEnv();
  alice = await openApp('alice');
  bob = await openApp('bob');
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Agora', ''));
  for (const p of [alice, bob]) await p.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await alice.locator('.members').getByText('bob').waitFor();
});
after(async () => env?.close());

test('rendre muet pour une durée, puis rendre la parole', async () => {
  await menu(alice, 'bob', 'Rendre muet…');
  await alice.locator('.modal select[name=duration]').selectOption('300');
  await alice.locator('.modal').getByLabel('Raison').fill('calme-toi');
  await alice.locator('.modal').getByRole('button', { name: 'Confirmer' }).click();
  await bob.locator('.composer.readonly').waitFor();
  assert.equal(await box(bob).count(), 0);
  // the server refuses too (another client could try)
  await bob.evaluate((r) => window.xmppChatStore.muc.send(r, 'je parle quand même'), room);
  await bob.getByText('pas la parole').first().waitFor();
  await sleep(300);
  assert.equal(await alice.locator('.msg', { hasText: 'je parle quand même' }).count(), 0);
  await shot(bob, 'roles-1-muted');
  await menu(alice, 'bob', 'Rendre la parole');
  await box(bob).waitFor();
});

test('salon modéré : seuls les membres écrivent ; catégorie ; mode lent', async () => {
  await alice.getByRole('button', { name: 'Paramètres du salon' }).click();
  await alice.locator('.modal input[name=moderated]').check();
  await alice.locator('.modal input[name=category]').fill('Projets');
  await alice.locator('.modal select[name=slow-mode]').selectOption('10');
  await alice.locator('.modal').getByRole('button', { name: 'Enregistrer' }).click();
  await bob.locator('.composer.readonly', { hasText: 'Seuls les membres' }).waitFor();
  await bob.locator('[data-category="cat-Projets"]').getByText('Agora').waitFor();
  await menu(alice, 'bob', 'Autoriser à écrire (membre)');
  await box(bob).waitFor();
  await box(bob).fill('premier message');
  await box(bob).press('Enter');
  await alice.locator('.msg', { hasText: 'premier message' }).waitFor();
  await box(bob).fill('deuxième trop vite');
  await box(bob).press('Enter');
  await bob.getByText('Mode lent').waitFor();
  await bob.locator('.msg.failed', { hasText: 'deuxième trop vite' }).waitFor();
  // the owner is not limited
  await box(alice).fill('a');
  await box(alice).press('Enter');
  await box(alice).fill('b');
  await box(alice).press('Enter');
  await bob.locator('.msg-text', { hasText: /^b$/ }).waitFor();
});

test('exclure puis bannir avec une raison', async () => {
  await menu(alice, 'bob', 'Exclure du salon…');
  await alice.locator('.modal').getByLabel('Raison').fill('pause');
  await alice.locator('.modal').getByRole('button', { name: 'Confirmer' }).click();
  await alice.locator('.members').getByText('bob').waitFor({ state: 'detached' });
  await bob.evaluate((r) => window.xmppChatStore.joinRoom(r), room);
  await alice.locator('.members').getByText('bob').waitFor();
  await menu(alice, 'bob', 'Bannir…');
  await alice.locator('.modal').getByRole('button', { name: 'Confirmer' }).click();
  await alice.locator('.members').getByText('bob').waitFor({ state: 'detached' });
  const err = await bob.evaluate((r) => window.xmppChatStore.muc.join(r, 'bob').then(() => '', (e) => e.condition), room);
  assert.equal(err, 'forbidden');
});

test('salon vocal réservé aux membres : auditeur, puis parole donnée ; volume et appuyer pour parler', async () => {
  const vroom = await alice.evaluate(async () => {
    const s = window.xmppChatStore;
    const r = await s.createChannel('Conférence', '', true);
    await s.muc.setConfig(r, { voiceSpeak: 'members' });
    return r;
  });
  await alice.evaluate((r) => window.xmppChatStore.joinVoice(r), vroom);
  await bob.locator(`[data-voice="${vroom}"]`).click().catch(async () => {
    await bob.getByRole('button', { name: 'Salons', exact: true }).click();
    await bob.locator(`[data-voice="${vroom}"]`).click();
  });
  await bob.waitForFunction(() => window.xmppChatStore.groupCall);
  await bob.locator('.listener-note').waitFor();
  assert.equal(await bob.evaluate(() => window.xmppChatStore.groupCall.canSpeak), false);
  await bob.waitForFunction(() => [...window.xmppChatStore.groupCall.peers.values()].length === 1);
  await shot(bob, 'roles-2-listener');
  // alice makes bob a member: he may talk (he unmutes himself)
  await alice.evaluate((r) => window.xmppChatStore.muc.setAffiliation(r, 'bob@localhost', 'member'), vroom);
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.canSpeak === true);
  await bob.locator('.listener-note').waitFor({ state: 'detached' });

  // volume of alice for bob
  await bob.locator('.voice-grid .tile[data-nick="alice"]').click({ button: 'right' });
  await bob.getByLabel('Volume de alice').fill('50');
  await bob.keyboard.press('Escape');
  await bob.locator('.voice-grid .tile[data-nick="alice"] .tile-name', { hasText: '50 %' }).waitFor();
  assert.equal(await bob.evaluate(() => window.xmppChatStore.volumes['alice@localhost']), 0.5);

  // push-to-talk
  await bob.evaluate(() => window.xmppChatStore.saveVoicePrefs({ mode: 'ptt', pttKey: 'KeyV' }));
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.audioOn === false);
  await bob.locator('.voice-stage').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await bob.keyboard.down('v');
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.audioOn === true);
  await bob.locator('.ptt-btn.on').waitFor();
  await bob.keyboard.up('v');
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.audioOn === false);
  await shot(bob, 'roles-3-ptt');
  await bob.evaluate(() => window.xmppChatStore.saveVoicePrefs({ mode: 'voice' }));
});
