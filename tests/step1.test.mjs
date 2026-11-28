// Step 1: accounts, authentication, roster/subscriptions, presence, 1:1 chat, offline messages, carbons.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

let env;
before(async () => {
  env = await startEnv();
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});

test("inscription et connexion avec chaque mécanisme SASL", async () => {
  const a = await env.login('alice', 'secret-alice', { register: true, resource: 'pc' });
  assert.equal(await a.evaluate(() => window.client.jid), 'alice@localhost/pc');
  await a.evaluate(() => window.client.disconnect());
  for (const mechanism of ['SCRAM-SHA-256', 'SCRAM-SHA-1', 'PLAIN']) {
    const p = await env.login('alice', 'secret-alice', { mechanism });
    assert.match(await p.evaluate(() => window.client.jid), /^alice@localhost\//, mechanism);
    await p.evaluate(() => window.client.disconnect());
    await p.context().close();
  }
  await a.context().close();
});

test('mauvais mot de passe et compte en double refusés', async () => {
  const p = await env.device();
  const err = await p.evaluate(() =>
    window.client.connect({ service: window.service, jid: 'alice@localhost', password: 'faux' }).then(() => 'ok', (e) => e.condition ?? e.message));
  assert.equal(err, 'not-authorized');
  const p2 = await env.device();
  const dup = await p2.evaluate(() =>
    window.client.connect({ service: window.service, jid: 'alice@localhost', password: 'autre-mdp', register: true }).then(() => 'ok', (e) => e.condition ?? e.message));
  assert.equal(dup, 'conflict');
  await p.context().close();
  await p2.context().close();
});

test('ajout de contact, abonnement mutuel et présence', async () => {
  const bob = await env.login('bob', 'secret-bob', { register: true, resource: 'phone' });
  const alice = await env.login('alice', 'secret-alice', { resource: 'pc' });
  await alice.evaluate(() => window.client.addContact('bob@localhost', 'Bob'));
  await waitEvent(bob, 'subscriptionRequest', "p.from === 'alice@localhost'");
  await bob.evaluate(() => window.client.approveSubscription('alice@localhost'));

  await alice.waitForFunction(() => window.client.roster.get('bob@localhost')?.subscription === 'both');
  await bob.waitForFunction(() => window.client.roster.get('alice@localhost')?.subscription === 'both');
  await alice.waitForFunction(() => window.client.presenceOf('bob@localhost') !== null);
  await bob.waitForFunction(() => window.client.presenceOf('alice@localhost') !== null);
  assert.equal(await alice.evaluate(() => window.client.roster.get('bob@localhost').name), 'Bob');

  // status change propagates
  await bob.evaluate(() => window.client.setPresence({ show: 'away', status: 'En réunion' }));
  await alice.waitForFunction(() => window.client.presenceOf('bob@localhost')?.status === 'En réunion');
  assert.equal(await alice.evaluate(() => window.client.presenceOf('bob@localhost').show), 'away');

  // going offline is seen
  await bob.evaluate(() => window.client.disconnect());
  await alice.waitForFunction(() => window.client.presenceOf('bob@localhost') === null);
  await bob.context().close();
  await alice.context().close();
});

test('messages 1-à-1 en direct, accusés de réception, anti-usurpation', async () => {
  const alice = await env.login('alice', 'secret-alice', { resource: 'pc' });
  const bob = await env.login('bob', 'secret-bob', { resource: 'phone' });
  const sent = await alice.evaluate(() => window.client.sendMessage('bob@localhost', 'Salut Bob ! <b>&amp; é</b>').id);
  const [m] = await waitEvent(bob, 'message', `p.id === '${sent}'`);
  assert.equal(m.body, 'Salut Bob ! <b>&amp; é</b>');
  assert.equal(m.from, 'alice@localhost');
  assert.equal(m.outgoing, false);
  await waitEvent(alice, 'receipt', `p.id === '${sent}' && p.from === 'bob@localhost'`);

  // a forged "from" is overwritten by the server
  await bob.evaluate(() =>
    window.client.conn.sendRaw('<message xmlns="jabber:client" to="alice@localhost" from="admin@localhost" type="chat" id="forged"><body>je suis admin</body></message>'));
  const [f] = await waitEvent(alice, 'message', "p.id === 'forged'");
  assert.equal(f.from, 'bob@localhost');
  await alice.context().close();
  await bob.context().close();
});

test('messages hors ligne délivrés à la connexion avec horodatage', async () => {
  const alice = await env.login('alice', 'secret-alice');
  await alice.evaluate(() => {
    window.client.sendMessage('bob@localhost', 'message 1', { id: 'off1' });
    window.client.sendMessage('bob@localhost', 'message 2', { id: 'off2' });
  });
  await sleep(300);
  const bob = await env.login('bob', 'secret-bob');
  const msgs = await waitEvent(bob, 'message', "p.id === 'off1' || p.id === 'off2'");
  await waitEvent(bob, 'message', "p.id === 'off2'");
  const all = await bob.evaluate(() => window.events.filter((e) => e.ev === 'message').map((e) => e.p));
  assert.deepEqual(all.map((m) => m.body), ['message 1', 'message 2']);
  assert.ok(all.every((m) => m.delayed));
  void msgs;
  // not delivered twice
  const bob2 = await env.login('bob', 'secret-bob');
  await sleep(500);
  assert.equal(await bob2.evaluate(() => window.events.filter((e) => e.ev === 'message').length), 0);
  for (const p of [alice, bob, bob2]) await p.context().close();
});

test('multi-appareils : copies (carbons) des messages reçus et envoyés', async () => {
  const pc = await env.login('alice', 'secret-alice', { resource: 'pc' });
  const phone = await env.login('alice', 'secret-alice', { resource: 'phone' });
  const bob = await env.login('bob', 'secret-bob', { resource: 'tab' });
  await sleep(200);

  // bob → alice (bare JID): both devices get it
  await bob.evaluate(() => window.client.sendMessage('alice@localhost', 'à tous tes appareils', { id: 'b1' }));
  await waitEvent(pc, 'message', "p.id === 'b1' && !p.outgoing");
  await waitEvent(phone, 'message', "p.id === 'b1' && !p.outgoing");

  // alice on pc → bob: phone receives a "sent" carbon
  await pc.evaluate(() => window.client.sendMessage('bob@localhost', 'envoyé depuis le PC', { id: 'a1' }));
  const [c] = await waitEvent(phone, 'message', "p.id === 'a1'");
  assert.equal(c.carbon, 'sent');
  assert.equal(c.outgoing, true);
  assert.equal(c.peer, 'bob@localhost');
  for (const p of [pc, phone, bob]) await p.context().close();
});

test('suppression de contact retire les abonnements des deux côtés', async () => {
  const alice = await env.login('alice', 'secret-alice');
  const bob = await env.login('bob', 'secret-bob');
  await alice.evaluate(() => window.client.removeContact('bob@localhost'));
  await alice.waitForFunction(() => !window.client.roster.has('bob@localhost'));
  await bob.waitForFunction(() => window.client.roster.get('alice@localhost')?.subscription === 'none');
  await bob.waitForFunction(() => window.client.presenceOf('alice@localhost') === null);
  await alice.context().close();
  await bob.context().close();
});

test('le serveur survit à du XML invalide', async () => {
  const p = await env.login('alice', 'secret-alice');
  await p.evaluate(() => window.client.conn.sendRaw('<message><oops'));
  await waitEvent(p, 'disconnected');
  const p2 = await env.login('alice', 'secret-alice');
  assert.ok(await p2.evaluate(() => window.client.ping()) >= 0);
  await p.context().close();
  await p2.context().close();
});
