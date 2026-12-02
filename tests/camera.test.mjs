// Camera settings ("Voix et vidéo"): choice of the camera, quality, mirror, preview, used by calls
// and changed during a call. Chromium's fake camera stands in for a real one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env, alice, bob;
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
  alice = await openApp('alice');
  bob = await openApp('bob');
  await alice.evaluate(() => window.xmppChatStore.addContact('bob', ''));
  await bob.evaluate(() => window.xmppChatStore.approve('alice@localhost'));
});
after(async () => env?.close());

const openSettings = async (page) => {
  await page.getByRole('button', { name: 'Paramètres', exact: true }).click();
  await page.getByRole('button', { name: 'Régler' }).click();
  await page.locator('.voice-settings').waitFor();
};

test('réglages : choix de la caméra, qualité, miroir, aperçu', async () => {
  await openSettings(alice);
  await alice.getByRole('button', { name: 'Tester la caméra' }).click();
  await alice.waitForFunction(() => document.querySelector('.camera-preview-video')?.videoWidth > 0);
  // once allowed, the cameras are listed by name
  await alice.waitForFunction(() => document.querySelectorAll('select[name=camera] option').length >= 2);
  await alice.selectOption('select[name=camera]', { index: 1 });
  await alice.selectOption('select[name=camera-quality]', 'low');
  await alice.waitForFunction(() => document.querySelector('.camera-preview-video')?.videoWidth === 640);
  assert.ok(await alice.locator('.camera-preview-video.mirror').count(), 'aperçu en miroir par défaut');
  await alice.locator('input[name=mirror]').uncheck();
  assert.equal(await alice.locator('.camera-preview-video.mirror').count(), 0);
  await shot(alice, 'reglages-camera');
  await alice.getByRole('button', { name: 'Arrêter l’aperçu' }).click();
  const prefs = await alice.evaluate(() => JSON.parse(localStorage.getItem('xmppchat.voice')));
  assert.equal(prefs.cameraQuality, 'low');
  assert.ok(prefs.cameraId);
  assert.equal(prefs.mirror, false);
  await alice.locator('.voice-settings .modal-foot button').click();
});

test('appel vidéo : caméra et qualité choisies, autre caméra en plein appel', async () => {
  await alice.getByRole('button', { name: 'Messages privés et groupes' }).click();
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await alice.getByRole('button', { name: 'Appel vidéo' }).click();
  await bob.locator('.incoming-call').waitFor();
  // bob answers without his camera: in this test both share the same fake camera of the browser
  await bob.evaluate(() => window.xmppChatStore.acceptCall(false));
  await bob.waitForFunction(() => document.querySelector('.remote-video')?.videoWidth > 0, null, { timeout: 15000 });
  const sent = await alice.evaluate(() => {
    const tr = window.xmppChatStore.call.localStream.getVideoTracks()[0];
    return { width: tr.getSettings().width, id: tr.id, device: tr.getSettings().deviceId };
  });
  assert.equal(sent.width, 640);
  assert.equal(sent.device, await alice.evaluate(() => window.xmppChatStore.voicePrefs.cameraId));
  // the self view follows the "mirror" choice
  assert.equal(await alice.locator('.local-video.mirror').count(), 0);
  // the settings are reachable from the call bar; a new quality restarts the camera at once
  await alice.locator('.call-view').getByRole('button', { name: 'Voix et vidéo' }).click();
  await alice.selectOption('select[name=camera-quality]', 'high');
  await alice.waitForFunction((old) => {
    const tr = window.xmppChatStore.call?.localStream?.getVideoTracks()[0];
    return tr && tr.id !== old && tr.readyState === 'live' && tr.getSettings().width === 1280;
  }, sent.id);
  await alice.locator('.voice-settings .modal-foot button').click();
  // the other side still receives a picture
  const frames = () => bob.evaluate(() => document.querySelector('.remote-video')?.getVideoPlaybackQuality().totalVideoFrames ?? 0);
  const before = await frames();
  await bob.waitForFunction((n) => (document.querySelector('.remote-video')?.getVideoPlaybackQuality().totalVideoFrames ?? 0) > n + 10, before, { timeout: 15000 });
  await alice.getByRole('button', { name: 'Raccrocher' }).click();
});

test('caméra débranchée : la caméra par défaut est utilisée', async () => {
  await alice.evaluate(() => window.xmppChatStore.saveVoicePrefs({ cameraId: 'camera-qui-n-existe-plus', cameraQuality: 'low' }));
  await openSettings(alice);
  await alice.getByRole('button', { name: 'Tester la caméra' }).click();
  await alice.waitForFunction(() => document.querySelector('.camera-preview-video')?.videoWidth === 640);
  assert.equal(await alice.locator('.camera-preview .error').count(), 0);
  await alice.locator('.voice-settings .modal-foot button').click();
});

test('salon vocal (relais et pair à pair) : autre qualité en plein appel', async () => {
  for (const mode of ['relay', 'mesh']) {
    const room = await alice.evaluate(async (mode) => {
      const s = window.xmppChatStore;
      s.saveVoicePrefs({ cameraId: '', cameraQuality: 'low' });
      const jid = await s.createChannel('Vocal ' + mode, '', true);
      if (mode === 'mesh') {
        s.groupCall = await s.group.join(jid, { mode: 'mesh', video: true });
      } else {
        await s.joinVoice(jid, true);
      }
      return jid;
    }, mode);
    await alice.waitForFunction(() => window.xmppChatStore.groupCall?.localStream?.getVideoTracks()[0]?.getSettings().width === 640);
    const old = await alice.evaluate(() => window.xmppChatStore.groupCall.localStream.getVideoTracks()[0].id);
    await alice.evaluate(() => window.xmppChatStore.saveVoicePrefs({ cameraQuality: 'high' }));
    await alice.waitForFunction((old) => {
      const tr = window.xmppChatStore.groupCall.localStream.getVideoTracks()[0];
      return tr.id !== old && tr.readyState === 'live' && tr.getSettings().width === 1280;
    }, old);
    await alice.evaluate(() => {
      const s = window.xmppChatStore;
      s.groupCall.leave();
      s.groupCall = null;
    });
    assert.ok(room);
  }
});
