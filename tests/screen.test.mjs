// Screen sharing: voice channel (server relay and peer-to-peer mesh) and 1:1 video call.
// The browser's screen picker is replaced by a 1280×720 green test pattern.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, alice, bob, room;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
async function openApp(user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 760 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const c = document.createElement('canvas');
      c.width = 1280;
      c.height = 720;
      const g = c.getContext('2d');
      let n = 0;
      setInterval(() => {
        g.fillStyle = '#00c800';
        g.fillRect(0, 0, 1280, 720);
        g.fillStyle = '#fff';
        g.font = 'bold 64px sans-serif';
        g.fillText('Écran partagé ' + n++, 80, 360);
      }, 50);
      window.screenShares = (window.screenShares ?? 0) + 1;
      return c.captureStream(15);
    };
  });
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

test('salon vocal (relais du serveur) : partage d’écran visible par les autres', async () => {
  room = await alice.evaluate(() => window.xmppChatStore.createChannel('Vocal', '', true));
  for (const p of [alice, bob]) await p.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.getByRole('button', { name: 'Salon vocal Vocal' }).click();
  await alice.getByRole('button', { name: 'Salon vocal Vocal' }).click();
  await alice.locator('.voice-grid.big .tile', { hasText: 'bob' }).waitFor({ timeout: 10000 });
  await alice.locator('.voice-stage').getByRole('button', { name: 'Partager l’écran' }).click();
  await alice.locator('.tile.screen', { hasText: 'partage d’écran' }).waitFor();
  // bob receives the screen: wide picture, green
  const tile = bob.locator('.tile.screen[data-nick="alice"]');
  await tile.waitFor({ timeout: 10000 });
  await bob.waitForFunction(() => {
    const c = document.querySelector('.tile.screen canvas');
    if (!c || c.width < 1000) return false;
    const [r, g, b] = c.getContext('2d').getImageData(10, 10, 1, 1).data;
    return g > 150 && r < 80 && b < 80;
  }, null, { timeout: 15000 });
  await bob.locator(`[data-voice="${room}"] .voice-user[data-nick="alice"] .live-tag`, { hasText: 'EN DIRECT' }).waitFor();
  await sleep(800);
  await shot(bob, 'ecran-1-salon-vocal');
  // stop: the tile goes back to the avatar
  await alice.locator('.voice-stage').getByRole('button', { name: 'Arrêter le partage d’écran' }).click();
  await bob.locator('.tile.screen').waitFor({ state: 'detached', timeout: 8000 });
  await alice.locator('.voice-panel').getByRole('button', { name: 'Quitter le vocal' }).click();
  await bob.locator('.voice-panel').getByRole('button', { name: 'Quitter le vocal' }).click();
});

test('salon vocal en pair à pair (mesh) : partage d’écran', async () => {
  const join = (p) => p.evaluate(async (r) => {
    const s = window.xmppChatStore;
    s.groupCall = await s.group.join(r, { mode: 'mesh' });
    for (const ev of ['peerJoined', 'peerLeft', 'peerState', 'speaking']) s.groupCall.on(ev, () => s.bump());
    s.bump();
  }, room);
  await join(alice);
  await join(bob);
  await bob.waitForFunction(() => window.xmppChatStore.groupCall.peers.size === 1, null, { timeout: 15000 });
  await alice.evaluate(() => window.xmppChatStore.toggleScreen());
  await bob.waitForFunction(() => {
    const p = [...window.xmppChatStore.groupCall.peers.values()][0];
    const v = p?.stream?.getVideoTracks()[0];
    return p?.screen && v && v.getSettings().width >= 1000;
  }, null, { timeout: 20000 });
  const info = await bob.evaluate(() => {
    const gc = window.xmppChatStore.groupCall;
    const p = [...gc.peers.values()][0];
    return { mode: gc.mode, screen: p.screen, w: p.stream.getVideoTracks()[0].getSettings().width };
  });
  assert.equal(info.mode, 'mesh');
  assert.ok(info.screen && info.w >= 1000, JSON.stringify(info));
  for (const p of [alice, bob]) await p.evaluate(() => window.xmppChatStore.leaveVoice());
});

test('appel vidéo 1-à-1 : partage d’écran à la place de la caméra', async () => {
  await alice.evaluate(() => window.xmppChatStore.addContact('bob', ''));
  await bob.evaluate(() => window.xmppChatStore.approve('alice@localhost'));
  await alice.getByRole('button', { name: 'Messages privés et groupes' }).click();
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await alice.getByRole('button', { name: 'Appel vidéo' }).click();
  await bob.locator('.incoming-call').waitFor();
  await bob.getByRole('button', { name: 'Répondre', exact: true }).click();
  await bob.waitForFunction(() => document.querySelector('.remote-video')?.videoWidth > 0, null, { timeout: 15000 });
  const camWidth = await bob.evaluate(() => document.querySelector('.remote-video').videoWidth);
  await alice.locator('.call-view').getByRole('button', { name: 'Partager l’écran' }).click();
  await bob.waitForFunction((w) => document.querySelector('.remote-video')?.videoWidth > w, camWidth, { timeout: 15000 });
  await sleep(800);
  await shot(bob, 'ecran-2-appel');
  await alice.locator('.call-view').getByRole('button', { name: 'Arrêter le partage d’écran' }).click();
  // the camera again (its size varies with the bandwidth estimate, but stays below the 1280 px screen)
  await bob.waitForFunction(() => { const w = document.querySelector('.remote-video')?.videoWidth; return w > 0 && w < 1280; }, null, { timeout: 15000 });
  await alice.getByRole('button', { name: 'Raccrocher' }).click();
});
