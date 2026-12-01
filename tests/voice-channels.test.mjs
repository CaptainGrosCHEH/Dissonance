// Voice channels shown and joined: "Salons vocaux" category, one click joins,
// participants listed under the channel for everyone (even those not connected), switching
// channels moves you, mute / deafen from the user panel, text chat beside the voice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, alice, bob, vocal, jeux;
const SHOTS = '/tmp/xmpp-ui-shots';
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => {});

async function openApp() {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 760 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(env.base + '/');
  return page;
}
async function register(page, user) {
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
}
async function createVoice(page, name) {
  await page.getByRole('button', { name: 'Nouveau salon vocal' }).click();
  // the "Vocal" type is preselected when created from the voice category
  assert.equal(await page.locator('.type-choice.on input').getAttribute('value'), 'voice');
  await page.fill('input[name=name]', name);
  await page.getByRole('button', { name: 'Créer', exact: true }).click();
  await page.locator('.voice-view .chat-title', { hasText: name }).waitFor();
  return (await page.evaluate(() => window.xmppChatStore.active)).slice(5);
}
const usersUnder = (page, jid) => page.locator(`[data-voice="${jid}"] .voice-user`);

before(async () => {
  env = await startEnv();
  alice = await openApp();
  bob = await openApp();
  await register(alice, 'alice');
  await register(bob, 'bob');
  for (const p of [alice, bob]) await p.getByRole('button', { name: 'Salons', exact: true }).click();
});
after(async () => {
  await env?.close();
});

test('catégories « Salons textuels » et « Salons vocaux », création d’un salon vocal', async () => {
  await alice.locator('[data-category=text]').getByText('Salons textuels').waitFor();
  await alice.locator('[data-category=voice]').getByText('Salons vocaux').waitFor();
  vocal = await createVoice(alice, 'Vocal');
  // listed under the voice category, not with the text channels
  await alice.locator(`[data-category=voice] [data-voice="${vocal}"]`).waitFor();
  assert.equal(await alice.locator(`[data-category=text] [data-conv="room:${vocal}"]`).count(), 0);
  // creating does not connect: the lobby offers to join
  await alice.getByRole('button', { name: 'Rejoindre le vocal' }).waitFor();
  assert.equal(await alice.locator('.voice-panel').count(), 0);
});

test('un clic sur le salon vocal suffit pour rejoindre ; les autres voient qui est dedans', async () => {
  // every public channel of the server shows up by itself for everyone,
  await bob.locator(`[data-category=voice] [data-voice="${vocal}"]`).waitFor({ timeout: 3000 });

  // one click on the channel: connected at once
  await bob.getByRole('button', { name: 'Salon vocal Vocal' }).click();
  await bob.locator('.voice-panel', { hasText: 'Vocal connecté' }).waitFor();
  await bob.locator('.voice-view .voice-grid.big .tile', { hasText: 'bob (vous)' }).waitFor();
  await usersUnder(bob, vocal).filter({ hasText: 'bob' }).waitFor();

  // alice is not connected but sees bob under the channel
  await usersUnder(alice, vocal).filter({ hasText: 'bob' }).waitFor({ timeout: 8000 });
  await alice.locator('.voice-lobby', { hasText: 'bob est dans le salon' }).waitFor();
  await shot(alice, 'vocal-1-avant-de-rejoindre');

  await alice.getByRole('button', { name: 'Salon vocal Vocal' }).click();
  await alice.locator('.voice-grid.big .tile', { hasText: 'bob' }).waitFor({ timeout: 10000 });
  await bob.locator('.voice-grid.big .tile', { hasText: 'alice' }).waitFor({ timeout: 10000 });
  await usersUnder(bob, vocal).filter({ hasText: 'alice' }).waitFor();
  assert.equal(await usersUnder(alice, vocal).count(), 2);
  // clicking again while connected does not disconnect
  await alice.getByRole('button', { name: 'Salon vocal Vocal' }).click();
  await sleep(300);
  assert.equal(await alice.evaluate(() => window.xmppChatStore.groupCall?.room), vocal);
  await sleep(1000);
  await shot(alice, 'vocal-2-connectes');
});

test('micro coupé et sourdine depuis le panneau utilisateur, visibles chez les autres', async () => {
  await alice.locator('.user-panel').getByRole('button', { name: 'Couper le micro' }).click();
  assert.equal(await alice.evaluate(() => window.xmppChatStore.groupCall.audioOn), false);
  await bob.waitForFunction((v) => document.querySelector(`[data-voice="${v}"] .voice-user[data-nick="alice"] svg`) !== null, vocal, { timeout: 8000 });
  await alice.locator('.user-panel').getByRole('button', { name: 'Rétablir le micro' }).click();
  assert.equal(await alice.evaluate(() => window.xmppChatStore.groupCall.audioOn), true);

  await alice.locator('.user-panel').getByRole('button', { name: 'Mettre en sourdine' }).click();
  assert.deepEqual(await alice.evaluate(() => [window.xmppChatStore.groupCall.deafened, window.xmppChatStore.groupCall.audioOn]), [true, false]);
  await alice.locator('.user-panel').getByRole('button', { name: 'Rétablir le son' }).click();
  assert.deepEqual(await alice.evaluate(() => [window.xmppChatStore.groupCall.deafened, window.xmppChatStore.groupCall.audioOn]), [false, true]);
});

test('discussion textuelle à côté du vocal', async () => {
  await alice.getByRole('button', { name: 'Afficher la discussion' }).click();
  const box = alice.locator('.voice-chat').getByRole('textbox', { name: 'Message' });
  await box.fill('On lance la partie ?');
  await box.press('Enter');
  await bob.getByRole('button', { name: 'Afficher la discussion' }).click();
  await bob.locator('.voice-chat .msg', { hasText: 'On lance la partie ?' }).waitFor();
  await shot(bob, 'vocal-3-discussion');
});

test('changer de salon vocal déplace l’utilisateur, se déconnecter le retire', async () => {
  jeux = await createVoice(alice, 'Jeux');
  await bob.locator(`[data-category=voice] [data-voice="${jeux}"]`).waitFor({ timeout: 3000 });
  // alice was in "Vocal": clicking "Jeux" moves her
  await alice.getByRole('button', { name: 'Salon vocal Jeux' }).click();
  await alice.waitForFunction((j) => window.xmppChatStore.groupCall?.room === j, jeux, { timeout: 10000 });
  await usersUnder(bob, jeux).filter({ hasText: 'alice' }).waitFor({ timeout: 8000 });
  await bob.waitForFunction((v) => ![...document.querySelectorAll(`[data-voice="${v}"] .voice-user`)].some((e) => e.textContent.includes('alice')), vocal, { timeout: 8000 });
  await shot(bob, 'vocal-4-deplacement');
  // disconnect button of the voice panel
  await alice.locator('.voice-panel').getByRole('button', { name: 'Quitter le vocal' }).click();
  await alice.locator('.voice-panel').waitFor({ state: 'detached' });
  await bob.waitForFunction((j) => !document.querySelector(`[data-voice="${j}"] .voice-user`), jeux, { timeout: 8000 });
  await bob.locator('.voice-panel').getByRole('button', { name: 'Quitter le vocal' }).click();
});

test('nouveaux salons visibles automatiquement ; un salon quitté reste dans la liste, en grisé', async () => {
  // a text channel created by alice appears in bob's list without doing anything
  await alice.getByRole('button', { name: 'Nouveau salon textuel' }).click();
  assert.equal(await alice.locator('.type-choice.on input').getAttribute('value'), 'text');
  await alice.fill('input[name=name]', 'Annonces');
  await alice.getByRole('button', { name: 'Créer', exact: true }).click();
  const annonces = bob.locator('[data-category=text] .conv-item', { hasText: 'Annonces' });
  await annonces.waitFor({ timeout: 3000 }); // announced by the server: no waiting for the 15 s refresh
  // new messages show as unread there
  await alice.getByRole('textbox', { name: 'Message' }).fill('Bienvenue à tous');
  await alice.getByRole('textbox', { name: 'Message' }).press('Enter');
  await bob.locator('[data-category=text] .conv-item.unread', { hasText: 'Annonces' }).waitFor({ timeout: 8000 });
  await shot(bob, 'vocal-5-salons-automatiques');

  // bob leaves it: it stays listed but not joined (greyed), even after a refresh and a reload
  await annonces.click();
  const jid = (await bob.evaluate(() => window.xmppChatStore.active)).slice(5);
  await bob.evaluate((j) => window.xmppChatStore.leaveRoom(j), jid);
  await bob.evaluate(() => window.xmppChatStore.syncPublicRooms());
  const greyed = bob.locator('[data-category=text] .not-joined .conv-item', { hasText: 'Annonces' });
  await greyed.waitFor();
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-voice="${vocal}"]`).waitFor({ timeout: 10000 });
  await sleep(500);
  await greyed.waitFor();
  assert.equal(await bob.evaluate((j) => !!window.xmppChatStore.rooms.get(j)?.joined, jid), false);
  // one click to come back
  await greyed.click();
  await bob.waitForFunction((j) => window.xmppChatStore.rooms.get(j)?.joined, jid);
  await bob.locator('[data-category=text] .conv-item', { hasText: 'Annonces' }).first().waitFor();
});

test('le type « vocal » est conservé au redémarrage du serveur', async () => {
  await env.restartServer?.();
  if (!env.restartServer) return;
  await alice.reload();
  await alice.waitForSelector('.app');
  await alice.getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator(`[data-category=voice] [data-voice="${vocal}"]`).waitFor({ timeout: 10000 });
});
