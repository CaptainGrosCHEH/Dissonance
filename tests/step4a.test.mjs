// Step 4a: 1:1 audio/video calls (Jingle + XEP-0353) between real headless browsers with fake camera/mic.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

let env;
before(async () => {
  env = await startEnv({ args: ['-stun', 'stun.exemple.fr:3478', '-turn', 'turn.exemple.fr:3478', '-turn-secret', 'chut'] });
  for (const u of ['alice', 'bob', 'carol']) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
  // alice <-> bob are contacts (presence is used to detect a vanished peer)
  const a = await env.login('alice', 'secret-alice');
  const b = await env.login('bob', 'secret-bob');
  await a.evaluate(() => window.client.addContact('bob@localhost', 'Bob'));
  await waitEvent(b, 'subscriptionRequest');
  await b.evaluate(() => window.client.approveSubscription('alice@localhost'));
  await a.waitForFunction(() => window.client.roster.get('bob@localhost')?.subscription === 'both');
  await env.closeAll();
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});
const login = (u, resource) => env.login(u, `secret-${u}`, resource ? { resource } : {});

/** Turn off ICE servers from the test config: there is no real STUN/TURN in the sandbox. */
async function noIce(...pages) {
  for (const p of pages) await p.evaluate(() => (window.calls.iceServers = async () => []));
}

/** Poll an async condition in the page (waitForFunction does not await promises). */
async function waitAsync(page, fn, arg, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn, arg)) return;
    if (Date.now() > end) throw new Error('condition non remplie : ' + fn.toString());
    await sleep(250);
  }
}

/** Real media must flow: inbound bytes (and decoded frames for video) keep increasing. */
async function waitMedia(page, kind, min = 2000) {
  await waitAsync(page, async ([k, n]) => {
    const c = window.lastCall();
    if (!c || c.state !== 'active') return false;
    const s = await c.stats();
    return k === 'frames' ? s.video.framesDecoded > n : s[k].received > n;
  }, [kind, min]);
}

test('serveurs STUN/TURN fournis au client avec identifiants temporaires (XEP-0215)', async () => {
  const a = await login('alice');
  const servers = await a.evaluate(() => window.calls.iceServers());
  assert.deepEqual(servers[0], { urls: 'stun:stun.exemple.fr:3478' });
  const turn = servers.filter((s) => s.urls.startsWith('turn:'));
  assert.deepEqual(turn.map((s) => s.urls), ['turn:turn.exemple.fr:3478?transport=udp', 'turn:turn.exemple.fr:3478?transport=tcp']);
  const [expiry, user] = turn[0].username.split(':');
  assert.equal(user, 'alice');
  assert.ok(Number(expiry) > Date.now() / 1000 + 3600);
  // coturn REST scheme: password = base64(HMAC-SHA1(secret, username))
  assert.equal(turn[0].credential, createHmac('sha1', 'chut').update(turn[0].username).digest('base64'));
});

test('appel audio : sonnerie, acceptation, son dans les deux sens, raccrocher', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  await noIce(alice, bob);
  await alice.evaluate(() => window.calls.call('bob@localhost'));
  const [inc] = await waitEvent(bob, 'incomingCall');
  assert.match(inc.from, /^alice@localhost\//);
  assert.deepEqual(inc.media, ['audio']);
  await bob.evaluate(() => window.lastCall().accept());
  await waitEvent(alice, 'callState', "p.state === 'active'", 15000);
  await waitEvent(bob, 'callState', "p.state === 'active'", 15000);
  await waitMedia(alice, 'audio');
  await waitMedia(bob, 'audio');
  assert.deepEqual(await bob.evaluate(() => window.lastCall().remoteStream.getTracks().map((t) => t.kind)), ['audio']);

  await alice.evaluate(() => window.lastCall().hangup());
  const [end] = await waitEvent(bob, 'callEnded');
  assert.equal(end.reason, 'success');
  // microphone released on both sides
  assert.deepEqual(await alice.evaluate(() => window.lastCall().localStream.getTracks().map((t) => t.readyState)), ['ended']);
  assert.deepEqual(await bob.evaluate(() => window.lastCall().localStream.getTracks().map((t) => t.readyState)), ['ended']);
});

test('appel vidéo : images décodées des deux côtés, coupure du micro signalée', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  await noIce(alice, bob);
  await alice.evaluate(() => window.calls.call('bob@localhost', { video: true }));
  const [inc] = await waitEvent(bob, 'incomingCall');
  assert.deepEqual(inc.media, ['audio', 'video']);
  await bob.evaluate(() => window.lastCall().accept());
  for (const p of [alice, bob]) await waitMedia(p, 'frames', 10);
  assert.deepEqual((await alice.evaluate(() => window.lastCall().remoteStream.getTracks().map((t) => t.kind))).sort(), ['audio', 'video']);

  await alice.evaluate(() => window.lastCall().setMuted('audio', true));
  const [m] = await waitEvent(bob, 'remoteMute');
  assert.deepEqual([m.kind, m.muted], ['audio', true]);
  assert.equal(await alice.evaluate(() => window.lastCall().isMuted('audio')), true);
  await bob.evaluate(() => window.lastCall().hangup());
  await waitEvent(alice, 'callEnded', "p.reason === 'success'");
});

test('appel refusé', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  await alice.evaluate(() => window.calls.call('bob@localhost'));
  await waitEvent(bob, 'incomingCall');
  await bob.evaluate(() => window.lastCall().reject());
  await waitEvent(alice, 'callEnded', "p.reason === 'decline'");
});

test("appel annulé avant que l'autre décroche", async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  await alice.evaluate(() => window.calls.call('bob@localhost'));
  await waitEvent(bob, 'incomingCall');
  await alice.evaluate(() => window.lastCall().hangup());
  await waitEvent(alice, 'callEnded', "p.reason === 'cancel'");
  await waitEvent(bob, 'callEnded', "p.reason === 'cancel'");
});

test("multi-appareils : tous sonnent, l'un décroche, les autres s'arrêtent", async () => {
  const alice = await login('alice');
  const pc = await login('bob', 'pc');
  const phone = await login('bob', 'phone');
  await noIce(alice, pc, phone);
  await alice.evaluate(() => window.calls.call('bob@localhost'));
  await waitEvent(pc, 'incomingCall');
  await waitEvent(phone, 'incomingCall');
  await phone.evaluate(() => window.lastCall().accept());
  await waitEvent(pc, 'callEnded', "p.reason === 'answered-elsewhere'");
  await waitEvent(alice, 'callState', "p.state === 'active'", 15000);
  assert.equal(await alice.evaluate(() => window.lastCall().peer), 'bob@localhost/phone');
  await waitMedia(phone, 'audio');
  await alice.evaluate(() => window.lastCall().hangup());
});

test('occupé : un second appelant est refusé automatiquement', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const carol = await login('carol');
  await noIce(alice, bob);
  await alice.evaluate(() => window.calls.call('bob@localhost'));
  await waitEvent(bob, 'incomingCall');
  await bob.evaluate(() => window.lastCall().accept());
  await waitEvent(bob, 'callState', "p.state === 'active'", 15000);
  await carol.evaluate(() => window.calls.call('bob@localhost'));
  await waitEvent(carol, 'callEnded', "p.reason === 'busy'");
  assert.equal(await bob.evaluate(() => window.lastCall().state), 'active'); // first call untouched
});

test("le correspondant disparaît (appareil fermé) : l'appel se termine aussitôt", async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  await noIce(alice, bob);
  await alice.evaluate(() => window.calls.call('bob@localhost'));
  await waitEvent(bob, 'incomingCall');
  await bob.evaluate(() => window.lastCall().accept());
  await waitEvent(alice, 'callState', "p.state === 'active'", 15000);
  await bob.context().close();
  await waitEvent(alice, 'callEnded', "p.reason === 'gone'", 5000);
});

test('appel Jingle direct sans sonnerie XEP-0353 (clients plus anciens)', async () => {
  const alice = await login('alice');
  const bob = await login('bob', 'dino');
  await noIce(alice, bob);
  await alice.evaluate(() => {
    window.raw = [];
    window.client.conn.on('rawOut', (t) => window.raw.push(t));
  });
  await alice.evaluate(() => window.calls.call('bob@localhost/dino', { direct: true }));
  const [inc] = await waitEvent(bob, 'incomingCall');
  assert.match(inc.from, /^alice@localhost\//);
  await bob.evaluate(() => window.lastCall().accept());
  await waitEvent(alice, 'callState', "p.state === 'active'", 15000);
  await waitMedia(bob, 'audio');
  assert.equal(await bob.evaluate(() => window.lastCall().usedJmi), false);

  // the wire format is standard Jingle
  const initiate = await alice.evaluate(() => window.raw.find((t) => t.includes('session-initiate')));
  for (const needle of [
    'xmlns="urn:xmpp:jingle:1"',
    'xmlns="urn:xmpp:jingle:apps:rtp:1" media="audio"',
    'name="opus" clockrate="48000"',
    'xmlns="urn:xmpp:jingle:transports:ice-udp:1"',
    'xmlns="urn:xmpp:jingle:apps:dtls:0" hash="sha-256" setup="actpass"',
    'xmlns="urn:xmpp:jingle:apps:grouping:0" semantics="BUNDLE"',
    '<candidate ',
    '<rtcp-mux/>',
  ]) assert.ok(initiate.includes(needle), `session-initiate devrait contenir ${needle}`);
  await alice.evaluate(() => window.lastCall().hangup());
});

test("sans réponse : l'appel s'arrête tout seul", async () => {
  const alice = await login('alice');
  // bob is offline: nobody rings; shorten the timeout for the test
  const reason = await alice.evaluate(async () => {
    const c = await window.calls.call('bob@localhost');
    clearTimeout(c.timer);
    c.timer = setTimeout(() => c.state === 'proposing' && c.hangup('timeout'), 300);
    return new Promise((r) => c.on('ended', (e) => r(e.reason)));
  });
  assert.equal(reason, 'timeout');
  await sleep(50);
});
