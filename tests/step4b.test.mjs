// Step 4b: group voice/video rooms through the Go relay (WebCodecs Opus/VP8 over WebSocket).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

let env;
let room;
const users = ['alice', 'bob', 'carol', 'dave'];
before(async () => {
  env = await startEnv();
  for (const u of users) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
  const a = await env.login('alice', 'secret-alice');
  room = await a.evaluate(async () => (await window.muc.createChannel('Vocal', 'Alice', '', true)).jid);
  await env.closeAll();
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});

/** Log in and enter the room's text chat. */
async function enter(u) {
  const p = await env.login(u, `secret-${u}`);
  await p.evaluate(([r, n]) => window.muc.join(r, n), [room, u[0].toUpperCase() + u.slice(1)]);
  return p;
}

async function until(page, fn, arg, timeout = 15000, what = '') {
  const end = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn, arg)) return;
    if (Date.now() > end) throw new Error('délai dépassé : ' + (what || fn.toString()));
    await sleep(200);
  }
}

test('accès protégé : jeton réservé aux participants du salon et à usage unique', async () => {
  const alice = await enter('alice');
  const dave = await env.login('dave', 'secret-dave'); // not in the room
  assert.equal(await alice.evaluate((r) => window.group.available(r), room), true);
  const denied = await dave.evaluate((r) => window.group.join(r).then(() => 'ok', (e) => e.condition ?? e.message), room);
  assert.equal(denied, 'forbidden');

  const res = await alice.evaluate(async (r) => {
    const iq = await window.client.conn.iq('get', r, window.XMPP.x('token', { xmlns: window.XMPP.GROUPCALL_NS }));
    const t = iq.getElementsByTagNameNS(window.XMPP.GROUPCALL_NS, 'token')[0];
    const open = (u) => new Promise((ok) => {
      const ws = new WebSocket(u, 'xmppchat-media');
      ws.onopen = () => ok('ouvert');
      ws.onerror = () => ok('refusé');
    });
    const url = `${t.getAttribute('url')}?token=${t.textContent}`;
    return [await open(url), await open(url), await open(t.getAttribute('url') + '?token=invente')];
  }, room);
  assert.deepEqual(res, ['ouvert', 'refusé', 'refusé']);
});

test('salon vocal à trois : chacun entend les deux autres, indicateur de parole, liste visible dans le salon', async () => {
  const [alice, bob, carol] = [await enter('alice'), await enter('bob'), await enter('carol')];
  const dave = await enter('dave'); // in the text room, not in the call
  await alice.evaluate((r) => window.joinGroup(r), room);
  await bob.evaluate((r) => window.joinGroup(r), room);
  const c = await carol.evaluate((r) => window.joinGroup(r), room);
  assert.deepEqual(c.peers, ['Alice', 'Bob']);
  await waitEvent(alice, 'gcJoin', "p.nick === 'Carol'");

  // real decoded audio from both other participants (fake microphones beep)
  for (const [page, others] of [[alice, ['Bob', 'Carol']], [bob, ['Alice', 'Carol']], [carol, ['Alice', 'Bob']]]) {
    for (const n of others) await until(page, (nick) => (window.gcPeer(nick)?.audioFrames ?? 0) > 75, n, 15000, `audio de ${n}`);
  }
  const maxLevel = await alice.evaluate(async () => {
    let m = 0;
    for (let i = 0; i < 25; i++) {
      m = Math.max(m, window.gcPeer('Bob').level);
      await new Promise((r) => setTimeout(r, 80));
    }
    return m;
  });
  assert.ok(maxLevel > 0.01, `le son reçu devrait avoir de l'énergie (niveau max ${maxLevel})`);
  await waitEvent(alice, 'gcSpeaking', "p.speaking === true && p.nick === 'Bob'", 10000);

  // dave sees who is in the call without joining it
  await waitEvent(dave, 'participants', `p.room === '${room}' && p.participants.length === 3`);
  const list = await dave.evaluate((r) => window.group.participants(r), room);
  assert.deepEqual(list.map((p) => p.nick).sort(), ['Alice', 'Bob', 'Carol']);
});

test('vidéo : images reçues, nouvel arrivant servi tout de suite grâce à la demande d’image clé', async () => {
  const [alice, bob] = [await enter('alice'), await enter('bob')];
  // a very long keyframe interval: only keyframe requests can let late joiners start decoding
  await alice.evaluate((r) => window.joinGroup(r, { video: true, keyframeInterval: 600000 }), room);
  await bob.evaluate((r) => window.joinGroup(r), room);
  await until(bob, () => (window.gcPeer('Alice')?.videoFrames ?? 0) > 15, null, 15000, 'vidéo chez Bob');
  const dims = await bob.evaluate(() => [window.gcPeer('Alice').canvas.width, window.gcPeer('Alice').canvas.height]);
  assert.equal(dims[0], 640);
  assert.ok(dims[1] >= 360 && dims[1] <= 480);
  assert.equal(await bob.evaluate(() => window.gcPeer('Alice').video), true);

  await sleep(1500); // the initial keyframe is long gone
  const carol = await enter('carol');
  const t0 = Date.now();
  await carol.evaluate((r) => window.joinGroup(r), room);
  await until(carol, () => (window.gcPeer('Alice')?.videoFrames ?? 0) > 5, null, 5000, 'vidéo chez Carol');
  assert.ok(Date.now() - t0 < 5000);

  // camera off -> state propagated
  await alice.evaluate(() => window.gc.setMuted('video', true));
  await waitEvent(bob, 'gcState', "p.nick === 'Alice' && p.video === false");
});

test('micro coupé : plus aucun paquet envoyé, état visible par tous', async () => {
  const [alice, bob] = [await enter('alice'), await enter('bob')];
  const dave = await enter('dave');
  await alice.evaluate((r) => window.joinGroup(r), room);
  await bob.evaluate((r) => window.joinGroup(r), room);
  await until(alice, () => (window.gcPeer('Bob')?.audioFrames ?? 0) > 25, null);
  await bob.evaluate(() => window.gc.setMuted('audio', true));
  await waitEvent(alice, 'gcState', "p.nick === 'Bob' && p.audio === false");
  await waitEvent(dave, 'participants', "p.participants.some((x) => x.nick === 'Bob' && !x.audio)");
  await sleep(300);
  const before = await bob.evaluate(() => window.gc.sent.audio);
  const recvBefore = await alice.evaluate(() => window.gcPeer('Bob').audioFrames);
  await sleep(1000);
  assert.equal(await bob.evaluate(() => window.gc.sent.audio), before);
  assert.ok((await alice.evaluate(() => window.gcPeer('Bob').audioFrames)) - recvBefore <= 3);
  await bob.evaluate(() => window.gc.setMuted('audio', false));
  await waitEvent(alice, 'gcState', "p.nick === 'Bob' && p.audio === true");
});

test('départs : quitter, fermeture brutale, salon vide', async () => {
  const [alice, bob, carol] = [await enter('alice'), await enter('bob'), await enter('carol')];
  const dave = await enter('dave');
  for (const p of [alice, bob, carol]) await p.evaluate((r) => window.joinGroup(r), room);
  await carol.evaluate(() => window.gc.leave());
  await waitEvent(alice, 'gcLeave', "p.nick === 'Carol'");
  await bob.context().close(); // brutal: tab closed
  await waitEvent(alice, 'gcLeave', "p.nick === 'Bob'");
  await alice.evaluate(() => window.gc.leave());
  await waitEvent(dave, 'participants', "p.participants.length === 0");
  assert.deepEqual(await dave.evaluate((r) => window.group.participants(r), room), []);
  // micro released after leaving
  assert.deepEqual(await alice.evaluate(() => window.gc.localStream.getTracks().map((t) => t.readyState)), ['ended']);
});

test("exclu du salon = exclu de l'appel", async () => {
  const [alice, bob] = [await enter('alice'), await enter('bob')];
  await alice.evaluate((r) => window.joinGroup(r), room);
  await bob.evaluate((r) => window.joinGroup(r), room);
  await alice.evaluate((r) => window.muc.kick(r, 'Bob'), room);
  await waitEvent(bob, 'gcEnded');
  await waitEvent(alice, 'gcLeave', "p.nick === 'Bob'");
});

test('changer de salon vocal quitte le précédent', async () => {
  const alice = await enter('alice');
  const bob = await enter('bob');
  const other = await alice.evaluate(async () => (await window.muc.createChannel('Vocal 2', 'Alice', '', true)).jid);
  await alice.evaluate((r) => window.joinGroup(r), room);
  await bob.evaluate((r) => window.joinGroup(r), room);
  await alice.evaluate((r) => window.joinGroup(r), other);
  await waitEvent(bob, 'gcLeave', "p.nick === 'Alice'");
  assert.equal(await alice.evaluate(() => window.group.current.room), other);
});
