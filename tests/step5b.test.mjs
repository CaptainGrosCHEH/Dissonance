// Group-call fallback without the relay: WebRTC mesh signalled through MUC presence + MUC private messages.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

let env;
let room;
before(async () => {
  env = await startEnv();
  for (const u of ['alice', 'bob', 'carol', 'dave']) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
  const a = await env.login('alice', 'secret-alice');
  room = await a.evaluate(async () => (await window.muc.createChannel('Mesh', 'Alice', '', true)).jid);
  await env.closeAll();
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});

async function enter(u) {
  const p = await env.login(u, `secret-${u}`);
  await p.evaluate(([r, n]) => window.muc.join(r, n), [room, u[0].toUpperCase() + u.slice(1)]);
  await p.evaluate(() => (window.calls.iceServers = async () => [])); // no STUN in the sandbox
  return p;
}

async function until(page, fn, arg, timeout = 20000, what = '') {
  const end = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn, arg)) return;
    if (Date.now() > end) throw new Error('délai dépassé : ' + what);
    await sleep(250);
  }
}

test('choix automatique : relais si disponible, sinon mesh', async () => {
  const alice = await enter('alice');
  assert.equal(await alice.evaluate((r) => window.group.modeFor(r), room), 'relay');
  await alice.evaluate(() => (window.group.available = async () => false)); // like Prosody/ejabberd
  assert.equal(await alice.evaluate((r) => window.group.modeFor(r), room), 'mesh');
  const c = await alice.evaluate(async (r) => {
    await window.joinGroup(r);
    return window.gc.mode;
  }, room);
  assert.equal(c, 'mesh');
});

test('mesh à trois : chacun reçoit le son des deux autres, liste visible depuis le salon', async () => {
  const [alice, bob, carol] = [await enter('alice'), await enter('bob'), await enter('carol')];
  const dave = await enter('dave');
  await alice.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  await bob.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  await carol.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  for (const [page, others] of [[alice, ['Bob', 'Carol']], [bob, ['Alice', 'Carol']], [carol, ['Alice', 'Bob']]]) {
    for (const n of others) await until(page, (nick) => (window.gcPeer(nick)?.audioFrames ?? 0) > 50, n, 30000, `audio de ${n}`);
  }
  await waitEvent(dave, 'participants', `p.room === '${room}' && p.participants.length === 3`);
  assert.equal(await dave.evaluate((r) => window.group.roomCalls.get(r).length, room), 3);
});

test('mesh : caméra activée en cours d’appel (renégociation), micro coupé, départ', async () => {
  const [alice, bob] = [await enter('alice'), await enter('bob')];
  await alice.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  await bob.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  await until(bob, () => (window.gcPeer('Alice')?.audioFrames ?? 0) > 25, null, 20000, 'audio');
  await alice.evaluate(() => window.gc.setMuted('video', false));
  await until(bob, () => (window.gcPeer('Alice')?.videoFrames ?? 0) > 10, null, 20000, 'vidéo après renégociation');
  await waitEvent(bob, 'gcState', "p.nick === 'Alice' && p.video === true");
  assert.deepEqual((await bob.evaluate(() => window.gcPeer('Alice').stream.getTracks().map((t) => t.kind))).sort(), ['audio', 'video']);

  await bob.evaluate(() => window.gc.setMuted('audio', true));
  await waitEvent(alice, 'gcState', "p.nick === 'Bob' && p.audio === false");

  await bob.evaluate(() => window.gc.leave());
  await waitEvent(alice, 'gcLeave', "p.nick === 'Bob'");
  assert.deepEqual(await bob.evaluate(() => window.gc.localStream.getTracks().map((t) => t.readyState)), ['ended']);
});

test('mesh : quitter le salon quitte l’appel, onglet fermé détecté par les autres', async () => {
  const [alice, bob, carol] = [await enter('alice'), await enter('bob'), await enter('carol')];
  for (const p of [alice, bob, carol]) await p.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  await waitEvent(alice, 'gcJoin', "p.nick === 'Carol'");
  await carol.evaluate((r) => window.muc.leave(r), room);
  await waitEvent(carol, 'gcEnded');
  await waitEvent(alice, 'gcLeave', "p.nick === 'Carol'");
  await bob.context().close();
  await waitEvent(alice, 'gcLeave', "p.nick === 'Bob'");
});

test('mesh : le participant « poli » peut aussi activer sa caméra en cours d’appel', async () => {
  const [alice, bob] = [await enter('alice'), await enter('bob')];
  await alice.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  await bob.evaluate((r) => window.joinGroup(r, { mode: 'mesh' }), room);
  await until(alice, () => (window.gcPeer('Bob')?.audioFrames ?? 0) > 25, null, 20000, 'audio');
  assert.equal(await bob.evaluate(() => window.gc.byNick.get('Alice').polite), true);
  await bob.evaluate(() => window.gc.setMuted('video', false));
  await until(alice, () => (window.gcPeer('Bob')?.videoFrames ?? 0) > 10, null, 20000, 'vidéo de Bob');
});
