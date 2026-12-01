// Public rooms: people who took part stay in the member list ("Hors ligne"), until they leave the room.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env, alice, bob, bobCtx, room;
async function openApp(user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 800 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
  return { page, ctx };
}
before(async () => {
  env = await startEnv();
  alice = (await openApp('alice')).page;
  const b = await openApp('bob');
  bob = b.page;
  bobCtx = b.ctx;
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Agora', ''));
  await bob.evaluate((r) => window.xmppChatStore.joinRoom(r), room);
  await alice.locator('.members .member', { hasText: 'bob' }).waitFor();
});
after(async () => env?.close());

test('une personne déconnectée reste dans la liste, « Hors ligne »', async () => {
  await bobCtx.close(); // bob closes the application
  const offline = alice.locator('.members section', { hasText: 'Hors ligne' }).locator('.member.offline', { hasText: 'bob' });
  await alice.evaluate((r) => { const m = window.xmppChatStore.rooms.get(r); m.membersAt = 0; window.xmppChatStore.bump(); }, room);
  await offline.waitFor();
  await offline.getByText(/vu aujourd’hui/).waitFor();
  // after a reload too
  await alice.reload();
  await alice.waitForSelector('.app');
  await alice.evaluate((r) => (window.xmppChatStore.section = 'channels', window.xmppChatStore.open('room:' + r)), room);
  await alice.locator('.members .member.offline', { hasText: 'bob' }).waitFor();
});

test('fonctionnement XMPP habituel : seules les personnes présentes', async () => {
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { participants_days: 'off' } }));
  await alice.evaluate((r) => { const m = window.xmppChatStore.rooms.get(r); m.membersAt = 0; window.xmppChatStore.bump(); }, room);
  await alice.locator('.members .member.offline', { hasText: 'bob' }).waitFor({ state: 'detached' });
  await alice.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { participants_days: '30' } }));
  await alice.evaluate((r) => { const m = window.xmppChatStore.rooms.get(r); m.membersAt = 0; window.xmppChatStore.bump(); }, room);
  await alice.locator('.members .member.offline', { hasText: 'bob' }).waitFor();
});

test('quitter le salon pour de bon le retire de la liste', async () => {
  const { page: bob2 } = await (async () => {
    const ctx = await env.browser.newContext();
    env.contexts.add(ctx);
    const page = await ctx.newPage();
    await page.goto(env.base + '/');
    await page.fill('input[name=user]', 'bob');
    await page.fill('input[name=password]', 'secret-bob');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForSelector('.app');
    return { page };
  })();
  await bob2.waitForFunction((r) => window.xmppChatStore.rooms.get(r)?.joined, room);
  await bob2.evaluate((r) => window.xmppChatStore.leaveRoom(r), room);
  await alice.evaluate((r) => { const m = window.xmppChatStore.rooms.get(r); m.membersAt = 0; window.xmppChatStore.bump(); }, room);
  await alice.waitForFunction((r) => !(window.xmppChatStore.rooms.get(r).members ?? []).some((m) => m.jid === 'bob@localhost'), room);
  assert.equal(await alice.locator('.members .member', { hasText: 'bob' }).count(), 0);
});
