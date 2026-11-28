// XEP-0402 bookmarks over PEP (with migration from XEP-0048) and 1:1 message archive (XEP-0313).
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

let env;
before(async () => {
  env = await startEnv();
  for (const u of ['alice', 'bob', 'carol']) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});
const login = (u, resource) => env.login(u, `secret-${u}`, resource ? { resource } : {});

test('favoris au format XEP-0402 (Conversations, Gajim, Dino), synchronisés en direct', async () => {
  const pc = await login('alice', 'pc');
  const phone = await login('alice', 'phone');
  assert.equal(await pc.evaluate(() => window.muc.bookmarkMode()), 'pep');
  await pc.evaluate(() => {
    window.raw = [];
    window.client.conn.on('rawOut', (t) => window.raw.push(t));
  });
  await pc.evaluate(() => window.muc.addBookmark({ jid: 'jeux@conference.localhost', name: 'Jeux', nick: 'Ali', autojoin: true }));
  const pub = await pc.evaluate(() => window.raw.find((t) => t.includes('<publish ')));
  for (const needle of ['node="urn:xmpp:bookmarks:1"', 'id="jeux@conference.localhost"', 'xmlns="urn:xmpp:bookmarks:1"', 'autojoin="true"', '<nick>Ali</nick>', 'pubsub#access_model', 'whitelist']) {
    assert.ok(pub.includes(needle), needle);
  }
  // the other device is notified and sees the same list
  await phone.waitForFunction(() => window.events.some((e) => e.ev === 'bookmarks' && e.p.length === 1), null, { timeout: 5000 }).catch(() => {});
  assert.deepEqual(await phone.evaluate(() => window.muc.getBookmarks()), [{ jid: 'jeux@conference.localhost', name: 'Jeux', nick: 'Ali', autojoin: true }]);
  await pc.evaluate(() => window.muc.addBookmark({ jid: 'film@conference.localhost', name: 'Films', nick: '', autojoin: false }));
  await pc.evaluate(() => window.muc.removeBookmark('jeux@conference.localhost'));
  assert.deepEqual((await phone.evaluate(() => window.muc.getBookmarks())).map((b) => b.jid), ['film@conference.localhost']);
});

test('les favoris sont privés', async () => {
  const bob = await login('bob');
  const res = await bob.evaluate(() =>
    window.client.conn.iq('get', 'alice@localhost', window.XMPP.x('pubsub', { xmlns: 'http://jabber.org/protocol/pubsub' }, window.XMPP.x('items', { node: 'urn:xmpp:bookmarks:1' })))
      .then(() => 'lisible', (e) => e.condition));
  assert.equal(res, 'item-not-found');
});

test("migration automatique depuis l'ancien format XEP-0048", async () => {
  const carol = await login('carol');
  // simulate an old client: write legacy private storage directly
  await carol.evaluate(() =>
    window.client.conn.iq('set', undefined, window.XMPP.x('query', { xmlns: 'jabber:iq:private' },
      window.XMPP.x('storage', { xmlns: 'storage:bookmarks' },
        window.XMPP.x('conference', { jid: 'vieux@conference.localhost', name: 'Ancien', autojoin: 'true' }, window.XMPP.x('nick', {}, 'Caro'))))));
  const first = await carol.evaluate(() => window.muc.getBookmarks());
  assert.deepEqual(first, [{ jid: 'vieux@conference.localhost', name: 'Ancien', nick: 'Caro', autojoin: true }]);
  // now stored in PEP
  const pep = await carol.evaluate(async () => {
    const r = await window.client.conn.iq('get', undefined, window.XMPP.x('pubsub', { xmlns: 'http://jabber.org/protocol/pubsub' }, window.XMPP.x('items', { node: 'urn:xmpp:bookmarks:1' })));
    return [...r.getElementsByTagName('item')].map((i) => i.getAttribute('id'));
  });
  assert.deepEqual(pep, ['vieux@conference.localhost']);
});

test('historique des messages privés : retrouvé sur un nouvel appareil, par pages, conversation par conversation', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const carol = await login('carol');
  for (let i = 1; i <= 5; i++) {
    const [from, to] = i % 2 ? [alice, 'bob@localhost'] : [bob, 'alice@localhost'];
    await from.evaluate(([t, i]) => window.client.sendMessage(t, `message ${i}`, { id: `h${i}` }), [to, i]);
    await sleep(30);
  }
  await carol.evaluate(() => window.client.sendMessage('alice@localhost', 'autre conversation'));
  await sleep(200);
  const fresh = await login('alice', 'nouveau');
  const all = await fresh.evaluate(() => window.client.history('bob@localhost'));
  assert.deepEqual(all.messages.map((m) => [m.body, m.outgoing, m.peer]), [
    ['message 1', true, 'bob@localhost'], ['message 2', false, 'bob@localhost'], ['message 3', true, 'bob@localhost'],
    ['message 4', false, 'bob@localhost'], ['message 5', true, 'bob@localhost'],
  ]);
  assert.equal(all.complete, true);
  const page = await fresh.evaluate(() => window.client.history('bob@localhost', { max: 2 }));
  assert.deepEqual(page.messages.map((m) => m.body), ['message 4', 'message 5']);
  const older = await fresh.evaluate((b) => window.client.history('bob@localhost', { max: 2, before: b }), page.first);
  assert.deepEqual(older.messages.map((m) => m.body), ['message 2', 'message 3']);
  // history results are not shown as new incoming messages
  assert.equal(await fresh.evaluate(() => window.events.filter((e) => e.ev === 'message').length), 0);
  // bob's view of the same conversation
  const b2 = await login('bob', 'tablette');
  const bv = await b2.evaluate(() => window.client.history('alice@localhost'));
  assert.deepEqual(bv.messages.map((m) => m.outgoing), [false, true, false, true, false]);
});

test("l'historique et les données survivent à un redémarrage (écriture différée vidée à l'arrêt)", async () => {
  const alice = await login('alice');
  await alice.evaluate(() => window.client.sendMessage('bob@localhost', 'juste avant l’arrêt', { id: 'last' }));
  await sleep(50); // less than the write delay
  await env.closeAll();
  await env.restartServer();
  const a2 = await login('alice');
  const h = await a2.evaluate(() => window.client.history('bob@localhost'));
  assert.equal(h.messages.at(-1).body, 'juste avant l’arrêt');
});
