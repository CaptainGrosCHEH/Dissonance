// OMEMO interoperability: our client (browser) against python-oldmemo, an independent OMEMO 0.3
// implementation (Gajim / Slixmpp) that interoperates with Conversations and Dino.
// Messages travel through the real server: PEP device lists and bundles, chat messages.
// Needs Python 3 with:  pip install 'oldmemo[xml]' 'twomemo[xml]'   (or OMEMO_PYTHON=/path/to/venv/bin/python)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEnv, sleep } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PY = process.env.OMEMO_PYTHON || 'python3';
const havePeer = spawnSync(PY, ['-c', 'import oldmemo.etree, twomemo.etree, xmlschema'], { stdio: 'ignore' }).status === 0;
const OMEMO_NS = 'eu.siacs.conversations.axolotl';

let env;
before(async () => {
  if (!havePeer) return;
  env = await startEnv();
});
after(async () => {
  await env?.close();
});

/** Our client with OMEMO on a fresh device. */
async function ours(user) {
  const page = await env.login(user, `secret-${user}`, { register: true });
  await page.evaluate(async () => {
    window.omemo = new window.XMPP.OmemoManager(window.client, new window.XMPP.MemoryKV());
    window.decrypted = [];
    window.client.on('message', async (m) => {
      if (!m.encrypted) return;
      try {
        const d = await window.omemo.decrypt(m.encrypted, m.from);
        window.decrypted.push({ id: m.id, from: m.from, fallback: m.body, ...d });
      } catch (e) {
        window.decrypted.push({ id: m.id, error: String(e.message ?? e) });
      }
    });
    await window.omemo.start();
  });
  return page;
}

/** python-oldmemo peer; its XMPP traffic goes through a browser page acting as a plain connection. */
async function referencePeer(user, version = 1, register = true) {
  const NS = version === 2 ? 'urn:xmpp:omemo:2' : OMEMO_NS;
  const page = await env.login(user, `secret-${user}`, { register });
  await page.evaluate((NS) => {
    const X = window.XMPP;
    window.raw = (xml) => Object.assign(Object.create(X.XNode.prototype), { toString: () => xml });
    window.inbox = [];
    window.client.conn.on('message', (el) => {
      let msg = el;
      const carbon = X.child(el, 'received', 'urn:xmpp:carbons:2');
      if (carbon) msg = X.child(X.child(carbon, 'forwarded', 'urn:xmpp:forward:0'), 'message');
      const enc = X.child(msg, 'encrypted', NS);
      if (enc) window.inbox.push({ from: msg.getAttribute('from').split('/')[0], xml: X.serialize(enc), body: X.childText(msg, 'body') });
    });
  }, NS);
  const proc = spawn(PY, ['-u', join(here, 'omemo_peer.py'), String(version)], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let seq = 0;
  const reply = (o) => proc.stdin.write(JSON.stringify(o) + '\n');
  createInterface({ input: proc.stdout }).on('line', async (line) => {
    const m = JSON.parse(line);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
      return;
    }
    // callback from the python peer: do the XMPP part
    try {
      const res = await page.evaluate(async (m) => {
        const X = window.XMPP, c = window.client;
        const PS = 'http://jabber.org/protocol/pubsub';
        if (m.op === 'publish') {
          const f = (v, val) => X.x('field', { var: v }, X.x('value', {}, val));
          await c.conn.iq('set', undefined, X.x('pubsub', { xmlns: PS },
            X.x('publish', { node: m.node }, X.x('item', { id: m.item ?? 'current' }, window.raw(m.xml))),
            X.x('publish-options', {}, X.x('x', { xmlns: 'jabber:x:data', type: 'submit' },
              X.x('field', { var: 'FORM_TYPE', type: 'hidden' }, X.x('value', {}, PS + '#publish-options')), f('pubsub#access_model', 'open'),
              m.item ? f('pubsub#max_items', 'max') : null))));
          return {};
        }
        if (m.op === 'fetch') {
          try {
            const q = m.item ? X.x('items', { node: m.node }, X.x('item', { id: m.item })) : X.x('items', { node: m.node, max_items: 1 });
            const res = await c.conn.iq('get', m.jid === c.bare ? undefined : m.jid, X.x('pubsub', { xmlns: PS }, q));
            const item = X.childrenOf(X.child(X.child(res, 'pubsub', PS), 'items'), 'item').find((i) => !m.item || i.getAttribute('id') === m.item);
            return { xml: item?.firstElementChild ? X.serialize(item.firstElementChild) : '' };
          } catch {
            return { xml: '' };
          }
        }
        if (m.op === 'send') {
          window.sentEmpty = (window.sentEmpty ?? 0) + (m.empty ? 1 : 0);
          c.conn.send(X.x('message', { to: m.to, type: 'chat', id: X.newId() }, window.raw(m.xml), X.x('store', { xmlns: 'urn:xmpp:hints' })));
          return {};
        }
        throw new Error('op inconnue ' + m.op);
      }, m);
      reply({ cb: m.cb, ok: true, ...res });
    } catch (e) {
      reply({ cb: m.cb, ok: false, error: String(e) });
    }
  });
  const call = (cmd, args = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, (m) => (m.ok ? resolve(m) : reject(new Error(m.error))));
      reply({ id, cmd, ...args });
    });
  const info = await call('init', { jid: `${user}@${env.domain}` });
  return {
    page, info, call,
    close: () => proc.kill(),
    /** Next OMEMO message received by the peer, decrypted by python-oldmemo. */
    async receive(timeout = 8000) {
      await page.waitForFunction(() => window.inbox.length > 0, null, { timeout });
      const m = await page.evaluate(() => window.inbox.shift());
      return { ...(await call('decrypt', { from: m.from, xml: m.xml })), body: m.body };
    },
    /** Sends a message encrypted by python-oldmemo. */
    async send(to, text) {
      const { xml } = await call('encrypt', { to: [to], text });
      await page.evaluate(({ to, xml, NS }) => {
        const X = window.XMPP;
        window.client.conn.send(X.x('message', { to, type: 'chat', id: X.newId() }, X.x('body', {}, '[OMEMO]'), window.raw(xml),
          X.x('encryption', { xmlns: 'urn:xmpp:eme:0', namespace: NS, name: 'OMEMO' }), X.x('store', { xmlns: 'urn:xmpp:hints' })));
      }, { to, xml, NS });
    },
  };
}

// python-omemo shows identity keys in their Ed25519 form, we (like Conversations) in X25519 form:
// compare them through the birational map y = (u - 1) / (u + 1), ignoring the sign bit.
function sameIdentity(x25519Hex, ed25519Hex) {
  const P = 2n ** 255n - 19n;
  const le = (h) => BigInt('0x' + (h.match(/../g) ?? []).reverse().join(''));
  const pow = (b, e) => {
    let r = 1n;
    for (b %= P; e; e >>= 1n, b = (b * b) % P) if (e & 1n) r = (r * b) % P;
    return r;
  };
  const u = le(x25519Hex);
  const y = ((((u - 1n) % P) + P) % P) * pow(u + 1n, P - 2n) % P;
  return y === le(ed25519Hex) % 2n ** 255n;
}

async function sendOurs(page, to, text) {
  return page.evaluate(async ({ to, text }) => {
    const nodes = await window.omemo.messageNodes([to], text);
    return window.client.sendMessage(to, text, { extra: nodes, fallback: 'Message chiffré avec OMEMO' }).id;
  }, { to, text });
}

async function nextDecrypted(page, n, timeout = 8000) {
  await page.waitForFunction((n) => window.decrypted.length >= n, n, { timeout });
  return page.evaluate((n) => window.decrypted[n - 1], n);
}

test('OMEMO : messages échangés avec python-oldmemo dans les deux sens', { skip: !havePeer && 'python-oldmemo absent' }, async () => {
  const alice = await ours('alice');
  const bob = await referencePeer('bob');
  try {
    // our device list and bundle are readable by the reference implementation
    const devs = await bob.call('devices', { jid: 'alice@localhost' });
    assert.deepEqual(devs.devices, [await alice.evaluate(() => window.omemo.deviceId)]);

    // we start the session (X3DH as initiator, python verifies nothing ; we verify its XEdDSA signature)
    await sendOurs(alice, 'bob@localhost', 'Bonjour Bob 🔐 é à ç');
    let got = await bob.receive();
    assert.equal(got.text, 'Bonjour Bob 🔐 é à ç');
    assert.ok(sameIdentity(await alice.evaluate(() => window.omemo.fingerprint), got.fingerprint));
    assert.equal(got.body, 'Message chiffré avec OMEMO'); // what a client without OMEMO shows

    await sendOurs(alice, 'bob@localhost', 'deuxième message');
    assert.equal((await bob.receive()).text, 'deuxième message');

    // answer from python: Double Ratchet step on our side
    await bob.send('alice@localhost', 'Salut Alice, bien reçu');
    // python may first send an empty message to complete the handshake: skip it
    let d;
    for (let i = 1; ; i++) {
      d = await nextDecrypted(alice, i);
      if (d.error) assert.fail(d.error);
      if (d.text !== null) break;
    }
    assert.equal(d.text, 'Salut Alice, bien reçu');
    // the key we bound to this device is the identity key published in its bundle
    const published = await alice.evaluate(async (id) => {
      const X = window.XMPP;
      const res = await window.client.conn.iq('get', 'bob@localhost', X.x('pubsub', { xmlns: 'http://jabber.org/protocol/pubsub' },
        X.x('items', { node: 'eu.siacs.conversations.axolotl.bundles:' + id })));
      return X.fingerprintOf(X.b64decodeBytes(res.getElementsByTagName('identityKey')[0].textContent));
    }, bob.info.deviceId);
    assert.equal(d.fingerprint, published);
    assert.equal(d.trust, 'blind');
    let count = await alice.evaluate(() => window.decrypted.length);

    // several messages in a row in each direction, then alternating
    for (const t of ['un', 'deux', 'trois']) await bob.send('alice@localhost', t);
    for (const t of ['un', 'deux', 'trois']) {
      d = await nextDecrypted(alice, ++count);
      assert.equal(d.text, t);
    }
    for (let i = 0; i < 4; i++) {
      await sendOurs(alice, 'bob@localhost', `aller ${i}`);
      // python can interleave an empty "heartbeat" message: our side must accept it too
      got = await bob.receive();
      while (got.text === null) got = await bob.receive();
      assert.equal(got.text, `aller ${i}`);
      await bob.send('alice@localhost', `retour ${i}`);
      do d = await nextDecrypted(alice, ++count);
      while (d.text === null);
      assert.equal(d.text, `retour ${i}`);
    }
    // a message our device already decrypted (e.g. reloaded from the archive) is still readable
    const again = await alice.evaluate(async () => {
      const { messages } = await window.client.history('bob@localhost', { max: 50 });
      const enc = messages.filter((m) => m.encrypted && !m.outgoing);
      const out = [];
      for (const m of enc) out.push((await window.omemo.decrypt(m.encrypted, m.from)).text);
      return out.filter((t) => t !== null);
    });
    assert.ok(again.includes('Salut Alice, bien reçu') && again.includes('retour 3'), JSON.stringify(again));
    // and our own sent messages too (kept locally: they are not encrypted for the sending device)
    const mine = await alice.evaluate(async () => {
      const { messages } = await window.client.history('bob@localhost', { max: 50 });
      const out = [];
      for (const m of messages.filter((m) => m.encrypted && m.outgoing)) out.push((await window.omemo.decrypt(m.encrypted, m.from)).text);
      return out;
    });
    assert.ok(mine.includes('Bonjour Bob 🔐 é à ç') && mine.includes('aller 3'), JSON.stringify(mine));
  } finally {
    bob.close();
  }
});

test('OMEMO : session ouverte par python-oldmemo (notre appareil répond au X3DH)', { skip: !havePeer && 'python-oldmemo absent' }, async () => {
  const carol = await ours('carol');
  const dave = await referencePeer('dave');
  try {
    // python fetches our bundle, checks our XEdDSA signature and uses one of our pre-keys
    await dave.send('carol@localhost', 'Bonjour Carol');
    const d = await nextDecrypted(carol, 1);
    assert.equal(d.error, undefined);
    assert.equal(d.text, 'Bonjour Carol');
    assert.equal(d.deviceId, dave.info.deviceId);
    // the used pre-key is replaced and the bundle republished
    await sleep(1500);
    const bundleCount = await carol.evaluate(async () => {
      const X = window.XMPP;
      const res = await window.client.conn.iq('get', undefined, X.x('pubsub', { xmlns: 'http://jabber.org/protocol/pubsub' },
        X.x('items', { node: 'eu.siacs.conversations.axolotl.bundles:' + window.omemo.deviceId })));
      return res.getElementsByTagName('preKeyPublic').length;
    });
    assert.equal(bundleCount, 100);
    await sendOurs(carol, 'dave@localhost', 'Bonjour Dave');
    let got = await dave.receive();
    while (got.text === null) got = await dave.receive();
    assert.equal(got.text, 'Bonjour Dave');
  } finally {
    dave.close();
  }
});

test('OMEMO : fichier chiffré aesgcm:// lisible par une autre implémentation (XEP-0454)', { skip: !havePeer && 'python-oldmemo absent' }, async () => {
  const erin = await ours('erin');
  const peer = await referencePeer('frank');
  try {
    const r = await erin.evaluate(async () => {
      const input = new File([new TextEncoder().encode('contenu secret du fichier 📎')], 'note.txt', { type: 'text/plain' });
      const { file, toAesgcm } = await window.XMPP.encryptFile(input);
      const url = toAesgcm('https://upload.example/abc/note.txt');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return { url, data: btoa(s), valid: window.XMPP.isAesgcmUrl(url) };
    });
    assert.ok(r.valid);
    assert.match(r.url, /^aesgcm:\/\/upload\.example\/abc\/note\.txt#[0-9a-f]{88}$/);
    const { data } = await peer.call('aesgcm', { fragment: r.url.split('#')[1], data: r.data });
    assert.equal(Buffer.from(data, 'base64').toString(), 'contenu secret du fichier 📎');
  } finally {
    peer.close();
  }
});

// ---------- OMEMO 2 (urn:xmpp:omemo:2) against python-twomemo ----------

/** Namespaces of the <encrypted/> elements of the last message the page sent. */
async function lastSentVersions(page, to) {
  return page.evaluate(async (to) => {
    const { messages } = await window.client.history(to, { max: 5 });
    const raw = messages.filter((m) => m.outgoing && m.encrypted).pop()?.encrypted?.parentElement;
    return raw ? [...raw.children].filter((c) => c.localName === 'encrypted').map((c) => c.namespaceURI) : [];
  }, to);
}

test('OMEMO 2 : messages échangés avec python-twomemo dans les deux sens (SCE, Ed25519)', { skip: !havePeer && 'python-twomemo absent' }, async () => {
  const alice = await ours('alice2');
  const bob = await referencePeer('bob2', 2);
  try {
    // we publish an OMEMO 2 device list and bundle readable by twomemo (its schema validation included)
    const devs = await bob.call('devices', { jid: 'alice2@localhost' });
    assert.deepEqual(devs.devices, [await alice.evaluate(() => window.omemo.deviceId)]);

    await sendOurs(alice, 'bob2@localhost', 'Bonjour Bob 🔐 OMEMO 2 <b>&</b>');
    let got = await bob.receive();
    assert.equal(got.text, 'Bonjour Bob 🔐 OMEMO 2 <b>&</b>');
    // python shows the Ed25519 form: the same identity as our X25519 fingerprint
    assert.ok(sameIdentity(await alice.evaluate(() => window.omemo.fingerprint), got.fingerprint));
    // only the OMEMO 2 element: the contact publishes no 0.3 device
    assert.deepEqual(await lastSentVersions(alice, 'bob2@localhost'), ['urn:xmpp:omemo:2']);

    await sendOurs(alice, 'bob2@localhost', 'deuxième');
    assert.equal((await bob.receive()).text, 'deuxième');

    await bob.send('alice2@localhost', 'Salut Alice, OMEMO 2 reçu');
    let d;
    let count = 0;
    do d = await nextDecrypted(alice, ++count);
    while (!d.error && d.text === null);
    assert.equal(d.error, undefined);
    assert.equal(d.text, 'Salut Alice, OMEMO 2 reçu');
    assert.equal(d.deviceId, bob.info.deviceId);
    // the key we bound to this device is the Ed25519 identity published in its OMEMO 2 bundle
    const ik = await alice.evaluate(async (id) => {
      const X = window.XMPP;
      const res = await window.client.conn.iq('get', 'bob2@localhost', X.x('pubsub', { xmlns: 'http://jabber.org/protocol/pubsub' },
        X.x('items', { node: 'urn:xmpp:omemo:2:bundles' }, X.x('item', { id: String(id) }))));
      return [...X.b64decodeBytes(res.getElementsByTagName('ik')[0].textContent)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }, bob.info.deviceId);
    assert.ok(sameIdentity(d.fingerprint, ik));

    for (const t of ['un', 'deux', 'trois']) await bob.send('alice2@localhost', t);
    for (const t of ['un', 'deux', 'trois']) {
      do d = await nextDecrypted(alice, ++count);
      while (d.text === null);
      assert.equal(d.error, undefined);
      assert.equal(d.text, t);
    }
    for (let i = 0; i < 3; i++) {
      await sendOurs(alice, 'bob2@localhost', `aller ${i}`);
      got = await bob.receive();
      while (got.text === null) got = await bob.receive();
      assert.equal(got.text, `aller ${i}`);
      await bob.send('alice2@localhost', `retour ${i}`);
      do d = await nextDecrypted(alice, ++count);
      while (d.text === null);
      assert.equal(d.text, `retour ${i}`);
    }
    // reloaded from the archive: still readable (received and sent)
    const again = await alice.evaluate(async () => {
      const { messages } = await window.client.history('bob2@localhost', { max: 50 });
      const out = [];
      for (const m of messages.filter((m) => m.encrypted)) out.push((await window.omemo.decrypt(m.encrypted, m.from)).text);
      return out.filter((t) => t !== null);
    });
    assert.ok(again.includes('Salut Alice, OMEMO 2 reçu') && again.includes('retour 2') && again.includes('aller 2'), JSON.stringify(again));
  } finally {
    bob.close();
  }
});

test('OMEMO 2 : session ouverte par python-twomemo (notre appareil répond au X3DH)', { skip: !havePeer && 'python-twomemo absent' }, async () => {
  const carol = await ours('carol2');
  const dave = await referencePeer('dave2', 2);
  try {
    // twomemo checks our Ed25519 signature on the signed pre-key, then uses one of our pre-keys
    await dave.send('carol2@localhost', 'Bonjour Carol');
    const d = await nextDecrypted(carol, 1);
    assert.equal(d.error, undefined);
    assert.equal(d.text, 'Bonjour Carol');
    // a second message before any answer still carries the key exchange: same session
    await dave.send('carol2@localhost', 'encore moi');
    assert.equal((await nextDecrypted(carol, 2)).text, 'encore moi');
    await sleep(1500);
    const n = await carol.evaluate(async () => {
      const X = window.XMPP;
      const res = await window.client.conn.iq('get', undefined, X.x('pubsub', { xmlns: 'http://jabber.org/protocol/pubsub' },
        X.x('items', { node: 'urn:xmpp:omemo:2:bundles' }, X.x('item', { id: String(window.omemo.deviceId) }))));
      return res.getElementsByTagName('pk').length;
    });
    assert.equal(n, 100); // used pre-key replaced
    await sendOurs(carol, 'dave2@localhost', 'Bonjour Dave');
    let got = await dave.receive();
    while (got.text === null) got = await dave.receive();
    assert.equal(got.text, 'Bonjour Dave');
  } finally {
    dave.close();
  }
});

test('OMEMO : un même message pour un appareil OMEMO 2 et un appareil OMEMO 0.3 du contact', { skip: !havePeer && 'python-omemo absent' }, async () => {
  const erin = await ours('erin2');
  const v2 = await referencePeer('frank2', 2);
  const v1 = await referencePeer('frank2', 1, false); // second device of the same account, 0.3 only
  try {
    await erin.evaluate(() => window.omemo.deviceIds('frank2@localhost', true));
    await sendOurs(erin, 'frank2@localhost', 'pour tous tes appareils');
    assert.deepEqual((await lastSentVersions(erin, 'frank2@localhost')).sort(), ['eu.siacs.conversations.axolotl', 'urn:xmpp:omemo:2']);
    let a = await v2.receive();
    while (a.text === null) a = await v2.receive();
    let b = await v1.receive();
    while (b.text === null) b = await v1.receive();
    assert.equal(a.text, 'pour tous tes appareils');
    assert.equal(b.text, 'pour tous tes appareils');
    // both answer: one through each version
    await v1.send('erin2@localhost', 'réponse 0.3');
    await v2.send('erin2@localhost', 'réponse 2');
    const texts = [];
    for (let i = 1; texts.length < 2 && i < 10; i++) {
      const d = await nextDecrypted(erin, i);
      assert.equal(d.error, undefined);
      if (d.text !== null) texts.push(d.text);
    }
    assert.deepEqual(texts.sort(), ['réponse 0.3', 'réponse 2']);
  } finally {
    v1.close();
    v2.close();
  }
});
