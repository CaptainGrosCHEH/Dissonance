// Step 2: public channels ("salons") and private groups (MUC), archive, invitations, moderation, bookmarks.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

let env;
const users = ['alice', 'bob', 'carol', 'dave'];
before(async () => {
  env = await startEnv();
  for (const u of users) {
    const p = await env.login(u, `secret-${u}`, { register: true });
    await p.context().close();
  }
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});

const login = (u, resource) => env.login(u, `secret-${u}`, resource ? { resource } : {});
const close = async (...pages) => {
  for (const p of pages) await p.context().close();
};

test('découverte du service de salons', async () => {
  const a = await login('alice');
  assert.equal(await a.evaluate(() => window.muc.discoverService()), 'conference.localhost');
  await close(a);
});

let channel; // jid of the public channel created below

test('salon public : création, annuaire, arrivée, messages, sujet, historique', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  channel = await alice.evaluate(async () => (await window.muc.createChannel('Général', 'Alice', 'Discussion générale')).jid);
  assert.match(channel, /^general-[a-z0-9]{4}@conference\.localhost$/);
  assert.equal(await alice.evaluate((j) => window.muc.rooms.get(j).affiliation, channel), 'owner');

  const listed = await bob.evaluate(() => window.muc.listPublicRooms());
  assert.deepEqual(listed, [{ jid: channel, name: 'Général' }]);
  const info = await bob.evaluate((j) => window.muc.roomInfo(j), channel);
  assert.equal(info.desc, 'Discussion générale');
  assert.equal(info.persistent, true);
  assert.equal(info.membersOnly, false);

  await bob.evaluate((j) => window.muc.join(j, 'Bob'), channel);
  await waitEvent(alice, 'occupant', `p.change === 'join' && p.occupant.nick === 'Bob' && p.occupant.jid === 'bob@localhost'`);
  const occs = await bob.evaluate((j) => [...window.muc.rooms.get(j).occupants.keys()].sort(), channel);
  assert.deepEqual(occs, ['Alice', 'Bob']);

  await alice.evaluate((j) => window.muc.setSubject(j, 'Bienvenue !'), channel);
  await waitEvent(bob, 'subject', `p.subject === 'Bienvenue !' && p.nick === 'Alice'`);

  for (let i = 1; i <= 3; i++) await bob.evaluate(([j, i]) => window.muc.send(j, `msg ${i}`, { id: `m${i}` }), [channel, i]);
  const [m] = await waitEvent(alice, 'groupMessage', `p.id === 'm3'`);
  assert.equal(m.nick, 'Bob');
  assert.equal(m.jid, 'bob@localhost');
  assert.ok(m.stanzaId);
  // the sender receives its own message back (reflection) marked outgoing
  const [echo] = await waitEvent(bob, 'groupMessage', `p.id === 'm3'`);
  assert.equal(echo.outgoing, true);

  // a late joiner gets recent history and the subject
  const carol = await login('carol');
  await carol.evaluate((j) => window.muc.join(j, 'Carol', { history: 2 }), channel);
  const hist = await carol.evaluate(() => window.events.filter((e) => e.ev === 'groupMessage').map((e) => [e.p.body, e.p.delayed]));
  assert.deepEqual(hist, [['msg 2', true], ['msg 3', true]]);
  assert.equal(await carol.evaluate((j) => window.muc.rooms.get(j).subject, channel), 'Bienvenue !');

  // archive paging (MAM): latest 2, then older
  const page1 = await carol.evaluate((j) => window.muc.history(j, { max: 2 }), channel);
  assert.deepEqual(page1.messages.map((m) => m.body), ['msg 2', 'msg 3']);
  assert.equal(page1.complete, false);
  const page2 = await carol.evaluate(([j, b]) => window.muc.history(j, { max: 2, before: b }), [channel, page1.first]);
  assert.deepEqual(page2.messages.map((m) => [m.body, m.jid]), [['msg 1', 'bob@localhost']]);
  assert.equal(page2.complete, true);

  // leaving is seen by others
  await bob.evaluate((j) => window.muc.leave(j), channel);
  await waitEvent(bob, 'roomLeft', `p.room === '${channel}'`);
  await waitEvent(alice, 'occupant', `p.change === 'leave' && p.occupant.nick === 'Bob'`);
  await close(alice, bob, carol);
});

test('salon : pseudo déjà pris, changement de pseudo, messages privés', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  await alice.evaluate((j) => window.muc.join(j, 'Alice'), channel);
  const err = await bob.evaluate((j) => window.muc.join(j, 'Alice').then(() => 'ok', (e) => e.condition), channel);
  assert.equal(err, 'conflict');
  await bob.evaluate((j) => window.muc.join(j, 'Bob'), channel);
  await bob.evaluate((j) => window.muc.changeNick(j, 'Bobby'), channel);
  await waitEvent(alice, 'occupant', `p.change === 'nick' && p.oldNick === 'Bob' && p.occupant.nick === 'Bobby'`);
  await bob.waitForFunction((j) => window.muc.rooms.get(j).nick === 'Bobby', channel);

  await alice.evaluate((j) => window.muc.sendPrivate(j, 'Bobby', 'psst'), channel);
  const [pm] = await waitEvent(bob, 'privateMessage', `p.body === 'psst'`);
  assert.equal(pm.nick, 'Alice');
  // private MUC messages must not leak into 1:1 chat
  assert.equal(await bob.evaluate(() => window.events.filter((e) => e.ev === 'message').length), 0);
  await close(alice, bob);
});

let group;

test('discussion de groupe privée : invitations, accès réservé, membres', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  group = await alice.evaluate(async () => (await window.muc.createGroup('Projet secret', 'Alice', ['bob@localhost'])).jid);

  // hidden from the directory
  const listed = await bob.evaluate(() => window.muc.listPublicRooms());
  assert.ok(!listed.some((r) => r.jid === group));

  // bob receives the invitation and can join
  const [inv] = await waitEvent(bob, 'invitation', `p.room === '${group}'`);
  assert.equal(inv.from, 'alice@localhost');
  await bob.evaluate((j) => window.muc.join(j, 'Bob'), group);

  // carol (not invited) is refused
  const carol = await login('carol');
  const err = await carol.evaluate((j) => window.muc.join(j, 'Carol').then(() => 'ok', (e) => e.condition), group);
  assert.equal(err, 'registration-required');

  // dave is offline: the invitation waits for him
  await bob.evaluate((j) => window.muc.invite(j, 'dave@localhost', 'Viens !'), group);
  await sleep(300);
  const dave = await login('dave');
  const [dinv] = await waitEvent(dave, 'invitation', `p.room === '${group}'`);
  assert.equal(dinv.from, 'bob@localhost');
  assert.equal(dinv.reason, 'Viens !');
  // invitations do not appear as 1:1 chat messages
  assert.equal(await dave.evaluate(() => window.events.filter((e) => e.ev === 'message').length), 0);
  await dave.evaluate((j) => window.muc.join(j, 'Dave'), group);

  const members = await alice.evaluate((j) => window.muc.getMembers(j), group);
  assert.deepEqual(members.map((m) => `${m.jid}:${m.affiliation}`).sort(),
    ['alice@localhost:owner', 'bob@localhost:member', 'dave@localhost:member']);

  // messages reach every member
  await dave.evaluate((j) => window.muc.send(j, 'Salut le groupe', { id: 'g1' }), group);
  await waitEvent(alice, 'groupMessage', `p.id === 'g1' && p.jid === 'dave@localhost'`);
  await waitEvent(bob, 'groupMessage', `p.id === 'g1'`);

  // non-members cannot read the archive
  const mam = await carol.evaluate((j) => window.muc.history(j).then(() => 'ok', (e) => e.condition), group);
  assert.equal(mam, 'forbidden');
  await close(alice, bob, carol, dave);
});

test('modération : exclusion, retrait de membre, bannissement, droits', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const dave = await login('dave');
  await alice.evaluate((j) => window.muc.join(j, 'Alice'), group);
  await bob.evaluate((j) => window.muc.join(j, 'Bob'), group);
  await dave.evaluate((j) => window.muc.join(j, 'Dave'), group);

  // a plain member cannot moderate
  const denied = await bob.evaluate((j) => window.muc.kick(j, 'Dave').then(() => 'ok', (e) => e.condition), group);
  assert.equal(denied, 'forbidden');

  // kick (307): dave leaves but stays a member
  await alice.evaluate((j) => window.muc.kick(j, 'Dave', 'calme-toi'), group);
  const [left] = await waitEvent(dave, 'roomLeft', `p.room === '${group}'`);
  assert.ok(left.codes.includes('307'));
  assert.equal(left.reason, 'calme-toi');
  await dave.evaluate((j) => window.muc.join(j, 'Dave'), group);

  // removing membership in a members-only group removes them (321)
  await alice.evaluate((j) => window.muc.setAffiliation(j, 'dave@localhost', 'none'), group);
  const [left2] = await waitEvent(dave, 'roomLeft', `p.codes.includes('321')`);
  assert.ok(left2);
  const err = await dave.evaluate((j) => window.muc.join(j, 'Dave').then(() => 'ok', (e) => e.condition), group);
  assert.equal(err, 'registration-required');

  // ban (301) from the public channel
  await dave.evaluate((j) => window.muc.join(j, 'Dave'), channel);
  await alice.evaluate((j) => window.muc.join(j, 'Alice'), channel);
  await alice.evaluate((j) => window.muc.ban(j, 'dave@localhost'), channel);
  await waitEvent(dave, 'roomLeft', `p.codes.includes('301')`);
  const err2 = await dave.evaluate((j) => window.muc.join(j, 'Dave').then(() => 'ok', (e) => e.condition), channel);
  assert.equal(err2, 'forbidden');

  // the last owner cannot be removed; promoting an admin works
  const c = await alice.evaluate((j) => window.muc.setAffiliation(j, 'alice@localhost', 'member').then(() => 'ok', (e) => e.condition), group);
  assert.equal(c, 'conflict');
  await alice.evaluate((j) => window.muc.setAffiliation(j, 'bob@localhost', 'admin'), group);
  await waitEvent(bob, 'occupant', `p.occupant.nick === 'Bob' && p.occupant.affiliation === 'admin' && p.occupant.role === 'moderator'`);
  // an admin cannot touch the owner
  const c2 = await bob.evaluate((j) => window.muc.setAffiliation(j, 'alice@localhost', 'outcast').then(() => 'ok', (e) => e.condition), group);
  assert.equal(c2, 'not-allowed');
  await close(alice, bob, dave);
});

test('configuration, salons temporaires, suppression', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const cfg = await alice.evaluate((j) => window.muc.getConfig(j), group);
  assert.equal(cfg.membersOnly, true);
  assert.equal(cfg.name, 'Projet secret');
  await bob.evaluate((j) => window.muc.join(j, 'Bob'), group);
  await alice.evaluate((j) => window.muc.join(j, 'Alice'), group);
  await alice.evaluate((j) => window.muc.setConfig(j, { name: 'Projet public', desc: 'plus secret' }), group);
  await waitEvent(bob, 'configChanged', `p.room === '${group}'`);
  assert.equal((await bob.evaluate((j) => window.muc.roomInfo(j), group)).name, 'Projet public');
  // non-owner cannot read the config
  assert.equal(await bob.evaluate((j) => window.muc.getConfig(j).then(() => 'ok', (e) => e.condition), group), 'forbidden');

  // temporary room disappears when empty
  const tmp = await alice.evaluate(async () => (await window.muc.createRoom('Éphémère', 'Alice', { persistent: false })).jid);
  await alice.evaluate((j) => window.muc.leave(j), tmp);
  await waitEvent(alice, 'roomLeft', `p.room === '${tmp}'`);
  assert.equal(await alice.evaluate((j) => window.muc.roomInfo(j).then(() => 'ok', (e) => e.condition), tmp), 'item-not-found');

  // destroy
  await alice.evaluate((j) => window.muc.destroy(j, 'fini'), group);
  const [d] = await waitEvent(bob, 'roomLeft', `p.room === '${group}'`);
  assert.equal(d.destroyed, true);
  assert.equal(d.reason, 'fini');
  await close(alice, bob);
});

test('favoris synchronisés entre appareils et connexion automatique', async () => {
  const pc = await login('carol', 'pc');
  await pc.evaluate((j) => window.muc.addBookmark({ jid: j, name: 'Général', nick: 'Caro', autojoin: true }), channel);
  const phone = await login('carol', 'phone');
  const bms = await phone.evaluate(() => window.muc.getBookmarks());
  assert.deepEqual(bms, [{ jid: channel, name: 'Général', nick: 'Caro', autojoin: true }]);
  const joined = await phone.evaluate(async () => (await window.muc.autojoin('Carol')).map((r) => r.nick));
  assert.deepEqual(joined, ['Caro']);
  await phone.evaluate((j) => window.muc.removeBookmark(j), channel);
  assert.deepEqual(await pc.evaluate(() => window.muc.getBookmarks()), []);
  await close(pc, phone);
});

test('même compte sur deux appareils dans un salon : un seul participant, messages sur les deux', async () => {
  const pc = await login('alice', 'pc');
  const phone = await login('alice', 'phone');
  const bob = await login('bob');
  await bob.evaluate((j) => window.muc.join(j, 'Bob'), channel);
  await pc.evaluate((j) => window.muc.join(j, 'Alice'), channel);
  await phone.evaluate((j) => window.muc.join(j, 'Alice'), channel);
  await sleep(200);
  const joins = await bob.evaluate(() => window.events.filter((e) => e.ev === 'occupant' && e.p.change === 'join' && e.p.occupant.nick === 'Alice').length);
  assert.equal(joins, 1);
  await bob.evaluate((j) => window.muc.send(j, 'coucou', { id: 'x1' }), channel);
  await waitEvent(pc, 'groupMessage', `p.id === 'x1'`);
  await waitEvent(phone, 'groupMessage', `p.id === 'x1'`);
  // closing one device keeps Alice in the room
  await phone.context().close();
  await sleep(300);
  assert.equal(await bob.evaluate((j) => window.muc.rooms.get(j).occupants.has('Alice'), channel), true);
  await pc.context().close();
  await waitEvent(bob, 'occupant', `p.change === 'leave' && p.occupant.nick === 'Alice'`);
  await close(bob);
});

test("les salons permanents survivent au redémarrage du serveur", async () => {
  // covered by store persistence: check the channel is still listed with its history after restart
  const before = await login('carol');
  const h1 = await before.evaluate((j) => window.muc.history(j, { max: 100 }), channel);
  await close(before);
  await env.restartServer();
  const after = await login('carol');
  const h2 = await after.evaluate((j) => window.muc.history(j, { max: 100 }), channel);
  assert.deepEqual(h2.messages.map((m) => m.body), h1.messages.map((m) => m.body));
  assert.ok(h2.messages.length >= 4);
  assert.deepEqual((await after.evaluate(() => window.muc.listPublicRooms())).map((r) => r.jid), [channel]);
  await close(after);
});
