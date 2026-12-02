// Push notifications of the XMPP applications (XEP-0357). Server A hosts the accounts; on server B
// a connected client plays the push service ("app server") of Conversations/Monal: it receives
// the PubSub publications through the federation, and answers them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let A, B, alice, bob, svc, svcJid;
const PA = 16270 + Math.floor(Math.random() * 500), PB = PA + 1;

before(async () => {
  A = await startEnv({ args: ['-federation', '-federation-listen', `127.0.0.1:${PA}`, '-federation-insecure', '-federation-hosts', `b.localhost=127.0.0.1:${PB}`] });
  B = await startEnv({ args: ['-domain', 'b.localhost', '-federation', '-federation-listen', `127.0.0.1:${PB}`, '-federation-insecure', '-federation-hosts', `localhost=127.0.0.1:${PA}`] });
  alice = await A.login('alice', 'secret-alice', { register: true }); // first account: administrator
  bob = await A.login('bob', 'secret-bob', { register: true });
  svc = await B.login('push@b.localhost', 'secret-push', { register: true });
  svcJid = await svc.evaluate(() => {
    window.publications = [];
    window.answer = 'result';
    const { x } = window.XMPP;
    window.client.conn.handleIq((iq) => {
      const ps = iq.getElementsByTagNameNS('http://jabber.org/protocol/pubsub', 'publish')[0];
      if (!ps) return false;
      const fields = {};
      const notif = iq.getElementsByTagNameNS('urn:xmpp:push:0', 'notification')[0];
      for (const f of notif?.getElementsByTagNameNS('jabber:x:data', 'field') ?? []) fields[f.getAttribute('var')] = f.getElementsByTagNameNS('jabber:x:data', 'value')[0]?.textContent ?? '';
      const opts = iq.getElementsByTagNameNS('http://jabber.org/protocol/pubsub', 'publish-options')[0];
      window.publications.push({ from: iq.getAttribute('from'), node: ps.getAttribute('node'), fields, secret: opts ? (opts.textContent ?? '') : '' });
      const id = iq.getAttribute('id'), to = iq.getAttribute('from');
      window.client.conn.send(window.answer === 'result'
        ? x('iq', { type: 'result', id, to })
        : x('iq', { type: 'error', id, to }, x('error', { type: 'cancel' }, x('item-not-found', { xmlns: 'urn:ietf:params:xml:ns:xmpp-stanzas' }))));
      return true;
    });
    return window.client.jid;
  });
});
after(async () => {
  await A?.close();
  await B?.close();
});

const iq = (page, type, to, xml) => page.evaluate(async ({ type, to, xml }) => {
  const el = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  const { x } = window.XMPP;
  const conv = (n) => x(n.localName, Object.fromEntries([...n.attributes].map((a) => [a.name, a.value])), ...[...n.childNodes].map((c) => (c.nodeType === 3 ? c.textContent : conv(c))));
  try {
    const r = await window.client.conn.iq(type, to, conv(el));
    return { ok: true, xml: new XMLSerializer().serializeToString(r) };
  } catch (e) {
    return { ok: false, condition: e?.condition ?? String(e) };
  }
}, { type, to, xml });

const send = (page, to, body) => page.evaluate(({ to, body }) => void window.client.sendMessage(to, body), { to, body });

test('le compte annonce urn:xmpp:push:0 ; inscription d’une application', async () => {
  const disco = await iq(alice, 'get', 'alice@localhost', `<query xmlns='http://jabber.org/protocol/disco#info'/>`);
  assert.ok(disco.xml.includes('urn:xmpp:push:0'), disco.xml);
  const r = await iq(alice, 'set', undefined, `<enable xmlns='urn:xmpp:push:0' jid='${svcJid}' node='noeud-1'><x xmlns='jabber:x:data' type='submit'><field var='FORM_TYPE'><value>http://jabber.org/protocol/pubsub#publish-options</value></field><field var='secret'><value>s3cret</value></field></x></enable>`);
  assert.ok(r.ok, JSON.stringify(r));
  // a push service of this very server is refused (it must be another server)
  const own = await iq(alice, 'set', undefined, `<enable xmlns='urn:xmpp:push:0' jid='bob@localhost' node='x'/>`);
  assert.equal(own.condition, 'not-allowed');
});

test('message reçu hors ligne : notification au service, sans contenu par défaut', async () => {
  await alice.evaluate(() => window.client.disconnect());
  await sleep(300);
  await send(bob, 'alice@localhost', 'Rendez-vous à 18 h');
  await svc.waitForFunction(() => window.publications.length >= 1, null, { timeout: 15000 });
  const p = await svc.evaluate(() => window.publications[0]);
  assert.equal(p.from, 'alice@localhost');
  assert.equal(p.node, 'noeud-1');
  assert.equal(p.fields.FORM_TYPE, 'urn:xmpp:push:summary');
  assert.equal(p.fields['message-count'], '1');
  assert.ok(p.secret.includes('s3cret'), 'publish-options transmises');
  assert.equal(p.fields['last-message-body'], undefined);
  assert.equal(p.fields['last-message-sender'], undefined);
});

test('administration : expéditeur et texte inclus si demandé', async () => {
  const admin = await A.login('alice', 'secret-alice');
  const r = await iq(admin, 'set', 'localhost', `<settings xmlns='urn:xmppchat:admin:0'><setting name='xmpp_push_content' value='body'/></settings>`);
  assert.ok(r.ok, JSON.stringify(r));
  await admin.evaluate(() => window.client.disconnect());
  await sleep(1200);
  await send(bob, 'alice@localhost', 'Second message');
  await svc.waitForFunction(() => window.publications.length >= 2, null, { timeout: 15000 });
  const p = await svc.evaluate(() => window.publications[1]);
  assert.equal(p.fields['message-count'], '1'); // the first one was delivered at the last login
  assert.equal(p.fields['last-message-sender'], 'bob@localhost');
  assert.equal(p.fields['last-message-body'], 'Second message');
});

test('connecté : pas de notification ; service qui refuse : inscription retirée', async () => {
  const back = await A.login('alice', 'secret-alice');
  await sleep(300);
  const n = await svc.evaluate(() => window.publications.length);
  await send(bob, 'alice@localhost', 'Tu es là ?');
  await sleep(1500);
  assert.equal(await svc.evaluate(() => window.publications.length), n);
  await back.evaluate(() => window.client.disconnect());
  // the service now says the node is unknown: the server forgets the registration
  await svc.evaluate(() => (window.answer = 'error'));
  await sleep(1200);
  await send(bob, 'alice@localhost', 'Troisième');
  await svc.waitForFunction((n) => window.publications.length === n + 1, n, { timeout: 15000 });
  await sleep(1500);
  await send(bob, 'alice@localhost', 'Quatrième');
  await sleep(2000);
  assert.equal(await svc.evaluate(() => window.publications.length), n + 1);
});

test('désinscription', async () => {
  const again = await A.login('alice', 'secret-alice');
  const r = await iq(again, 'set', undefined, `<enable xmlns='urn:xmpp:push:0' jid='${svcJid}' node='noeud-2'/>`);
  assert.ok(r.ok);
  const d = await iq(again, 'set', undefined, `<disable xmlns='urn:xmpp:push:0' jid='${svcJid}'/>`);
  assert.ok(d.ok);
  await again.evaluate(() => window.client.disconnect());
  await svc.evaluate(() => (window.answer = 'result'));
  const n = await svc.evaluate(() => window.publications.length);
  await sleep(1200);
  await send(bob, 'alice@localhost', 'Plus de notification');
  await sleep(2000);
  assert.equal(await svc.evaluate(() => window.publications.length), n);
});

test('session en attente de reprise (XEP-0198) : le téléphone est réveillé', async () => {
  // a raw client, like a phone app: push registered, stream management with resumption
  const ws = new WebSocket(A.service, 'xmpp');
  const frames = [];
  ws.onmessage = (e) => frames.push(String(e.data));
  await new Promise((ok) => (ws.onopen = ok));
  const wait = async (re) => {
    for (let i = 0; i < 200; i++) {
      if (frames.some((f) => re.test(f))) return;
      await sleep(25);
    }
    throw new Error('attendu ' + re + ' : ' + frames.slice(-4).join('\n'));
  };
  const open = `<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' to='localhost' version='1.0'/>`;
  ws.send(open);
  await wait(/mechanisms/);
  ws.send(`<auth xmlns='urn:ietf:params:xml:ns:xmpp-sasl' mechanism='PLAIN'>${Buffer.from('\0alice\0secret-alice').toString('base64')}</auth>`);
  await wait(/<success/);
  ws.send(open);
  await wait(/urn:xmpp:sm:3/);
  ws.send(`<iq xmlns='jabber:client' type='set' id='b'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'><resource>iphone</resource></bind></iq>`);
  await wait(/alice@localhost\/iphone/);
  ws.send(`<iq xmlns='jabber:client' type='set' id='e'><enable xmlns='urn:xmpp:push:0' jid='${svcJid}' node='noeud-sm'/></iq>`);
  await wait(/id="e"|id='e'/);
  ws.send(`<presence xmlns='jabber:client'/>`);
  ws.send(`<enable xmlns='urn:xmpp:sm:3' resume='true'/>`);
  await wait(/<enabled/);
  ws.close(); // the phone went to sleep: the session waits
  await sleep(500);
  const n = await svc.evaluate(() => window.publications.length);
  await sleep(1200);
  await send(bob, 'alice@localhost', 'Réveille-toi');
  await svc.waitForFunction((n) => window.publications.slice(n).some((p) => p.node === 'noeud-sm'), n, { timeout: 15000 });
});
