// Stream Management (XEP-0198): acknowledgements, resumption after a dropped connection, end of
// the wait (messages kept), clean close. A raw XMPP-over-WebSocket client plays a phone app.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import { startEnv, sleep } from './helpers.mjs';

let env, bob;
const TLSPORT = 18270 + Math.floor(Math.random() * 500);

/** Minimal client: frames received are kept in order; wait(re) returns the first one matching. */
async function raw(user) {
  const ws = new WebSocket(env.service, 'xmpp');
  const frames = [];
  let seen = 0;
  ws.onmessage = (e) => frames.push(String(e.data));
  await new Promise((ok, ko) => ((ws.onopen = ok), (ws.onerror = ko)));
  const c = {
    ws,
    frames,
    send: (x) => ws.send(x),
    async wait(re, timeout = 5000) {
      const end = Date.now() + timeout;
      for (;;) {
        for (let i = seen; i < frames.length; i++) {
          if (re.test(frames[i])) {
            seen = i + 1;
            return frames[i];
          }
        }
        if (Date.now() > end) throw new Error('attendu : ' + re + '\nreçu : ' + frames.slice(-8).join('\n'));
        await sleep(30);
      }
    },
    async open() {
      c.send(`<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' to='localhost' version='1.0'/>`);
      return c.wait(/<features|<stream:features/);
    },
    async login() {
      await c.open();
      c.send(`<auth xmlns='urn:ietf:params:xml:ns:xmpp-sasl' mechanism='PLAIN'>${Buffer.from(`\0${user}\0secret-${user}`).toString('base64')}</auth>`);
      await c.wait(/<success/);
      return c.open();
    },
    close: () => ws.close(),
  };
  return c;
}
const h = (x) => +(/ h='(\d+)'/.exec(x) ?? /h="(\d+)"/.exec(x))[1];
const msg = (to, body) => bob.evaluate(({ to, body }) => void window.client.sendMessage(to, body), { to, body });

before(async () => {
  env = await startEnv({ args: ['-c2s', `127.0.0.1:${TLSPORT - 1}`, '-c2s-tls', `127.0.0.1:${TLSPORT}`] });
  for (const u of ['alice', 'carol']) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
  bob = await env.login('bob', 'secret-bob', { register: true });
});
after(async () => env?.close());

let previd = '';
test('activation, accusés de réception (<r/> et <a/>)', async () => {
  const a = await raw('alice');
  const features = await a.login();
  assert.match(features, /urn:xmpp:sm:3/);
  a.send(`<iq xmlns='jabber:client' type='set' id='b1'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'><resource>telephone</resource></bind></iq>`);
  await a.wait(/alice@localhost\/telephone/);
  a.send(`<enable xmlns='urn:xmpp:sm:3' resume='true'/>`);
  const enabled = await a.wait(/<enabled/);
  previd = /id='([^']+)'/.exec(enabled)[1];
  assert.match(enabled, /resume='true'/);
  // two stanzas from the client, then a request: the server counts 2
  a.send(`<presence xmlns='jabber:client'/>`);
  a.send(`<iq xmlns='jabber:client' type='get' id='p1'><ping xmlns='urn:xmpp:ping'/></iq>`);
  await a.wait(/id='p1'|id="p1"/);
  a.send(`<r xmlns='urn:xmpp:sm:3'/>`);
  assert.equal(h(await a.wait(/<a /)), 2);
  // messages to the phone: the server asks for an acknowledgement after a few stanzas
  for (let i = 1; i <= 5; i++) await msg('alice@localhost/telephone', 'message ' + i);
  await a.wait(/message 5/);
  assert.ok(a.frames.some((f) => f.startsWith('<r xmlns')), 'demande d’accusé envoyée par le serveur');
  // the phone acknowledges only up to the first message, then its connection drops (no </close>)
  // stanzas counted by the server start after <enabled/>
  const afterEnabled = a.frames.slice(a.frames.findIndex((f) => f.includes('<enabled')) + 1);
  const counted = (list) => list.filter((f) => /^<(message|presence|iq)[ >]/.test(f)).length;
  const hAck = counted(afterEnabled.slice(0, afterEnabled.findIndex((f) => f.includes('message 1')) + 1));
  assert.ok(hAck >= 1);
  a.send(`<a xmlns='urn:xmpp:sm:3' h='${hAck}'/>`);
  await sleep(200);
  globalThis.hAck = hAck;
  a.close();
  await sleep(500);
});

test('connexion perdue : session en attente, toujours en ligne ; reprise avec les messages non confirmés', async () => {
  // still "online" for the others, and new messages are kept
  await msg('alice@localhost/telephone', 'pendant la coupure');
  await sleep(300);
  const a = await raw('alice');
  const features = await a.login();
  assert.match(features, /urn:xmpp:sm:3/);
  a.send(`<resume xmlns='urn:xmpp:sm:3' previd='${previd}' h='${globalThis.hAck}'/>`);
  const resumed = await a.wait(/<resumed/);
  assert.match(resumed, new RegExp(`previd='${previd}'`));
  assert.equal(h(resumed), 2); // what the server had handled from the phone
  // messages 2 to 5 again (not acknowledged), then the one sent during the drop; not message 1
  for (const m of ['message 2', 'message 3', 'message 4', 'message 5', 'pendant la coupure']) {
    await a.wait(new RegExp(m));
  }
  assert.ok(!a.frames.some((f) => f.includes('message 1')));
  // the same resource keeps working: a reply reaches bob
  a.send(`<message xmlns='jabber:client' to='bob@localhost' type='chat' id='rep'><body>me revoilà</body></message>`);
  await bob.waitForFunction(() => window.events.some((e) => e.ev === 'message' && e.p.body === 'me revoilà'));
  a.send(`<close xmlns='urn:ietf:params:xml:ns:xmpp-framing'/>`);
  await sleep(300);
});

test('fermeture volontaire : pas de reprise possible ; identifiant inconnu refusé', async () => {
  const a = await raw('alice');
  await a.login();
  a.send(`<resume xmlns='urn:xmpp:sm:3' previd='${previd}' h='0'/>`);
  assert.match(await a.wait(/<failed/), /item-not-found/);
  a.send(`<resume xmlns='urn:xmpp:sm:3' previd='inconnu' h='0'/>`);
  assert.match(await a.wait(/<failed/), /item-not-found/);
  // after a failed resumption, an ordinary login goes on
  a.send(`<iq xmlns='jabber:client' type='set' id='b2'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'/></iq>`);
  await a.wait(/<jid>alice@localhost\//);
  a.close();
});

test('personne ne reprend : la session se termine, les messages non confirmés sont gardés', async () => {
  const c = await raw('carol');
  await c.login();
  c.send(`<iq xmlns='jabber:client' type='set' id='b1'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'><resource>tel</resource></bind></iq>`);
  await c.wait(/carol@localhost\/tel/);
  c.send(`<presence xmlns='jabber:client'/>`);
  c.send(`<enable xmlns='urn:xmpp:sm:3' resume='true' max='2'/>`);
  assert.match(await c.wait(/<enabled/), /max='2'/);
  await msg('carol@localhost', 'jamais confirmé');
  await c.wait(/jamais confirmé/);
  c.close();
  await sleep(300);
  await msg('carol@localhost', 'pendant l’attente');
  await sleep(2600); // the wait ends
  const back = await env.login('carol', 'secret-carol');
  await back.waitForFunction(() => window.events.filter((e) => e.ev === 'message' && /jamais confirmé|pendant l’attente/.test(e.p.body ?? '')).length === 2, null, { timeout: 8000 });
});

test('compte exclu par l’administration : pas de session en attente', async () => {
  const a = await raw('alice');
  await a.login();
  a.send(`<iq xmlns='jabber:client' type='set' id='b1'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'><resource>x</resource></bind></iq>`);
  await a.wait(/alice@localhost\/x/);
  a.send(`<enable xmlns='urn:xmpp:sm:3' resume='true'/>`);
  const id = /id='([^']+)'/.exec(await a.wait(/<enabled/))[1];
  // alice is the first account: administrator of herself is enough to test the kick
  a.send(`<iq xmlns='jabber:client' type='set' id='k1' to='localhost'><kick-session xmlns='urn:xmppchat:admin:0' name='alice' resource='x'/></iq>`);
  await sleep(500);
  const b = await raw('alice');
  await b.login();
  b.send(`<resume xmlns='urn:xmpp:sm:3' previd='${id}' h='0'/>`);
  assert.match(await b.wait(/<failed/), /item-not-found/);
  b.close();
});

/** The same over TCP (direct TLS, port 5223), as the phone applications do. */
async function rawTCP(user) {
  const sock = tls.connect({ host: '127.0.0.1', port: TLSPORT, rejectUnauthorized: false });
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', (d) => (buf += d));
  sock.on('error', () => {});
  await new Promise((ok) => sock.once('secureConnect', ok));
  let seen = 0;
  const c = {
    sock,
    send: (x) => sock.write(x),
    get text() { return buf; },
    async wait(re, timeout = 5000) {
      const end = Date.now() + timeout;
      for (;;) {
        const m = re.exec(buf.slice(seen));
        if (m) {
          seen += m.index + m[0].length;
          return buf.slice(seen - m[0].length - 400 < 0 ? 0 : seen - m[0].length - 400, seen + 400);
        }
        if (Date.now() > end) throw new Error('attendu : ' + re + '\nreçu : ' + buf.slice(-600));
        await sleep(30);
      }
    },
    async login() {
      const hdr = `<?xml version='1.0'?><stream:stream to='localhost' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' version='1.0'>`;
      c.send(hdr);
      await c.wait(/<\/stream:features>/);
      c.send(`<auth xmlns='urn:ietf:params:xml:ns:xmpp-sasl' mechanism='PLAIN'>${Buffer.from(`\0${user}\0secret-${user}`).toString('base64')}</auth>`);
      await c.wait(/<success/);
      c.send(hdr);
      return c.wait(/<\/stream:features>/);
    },
  };
  return c;
}

test('applications sur TCP (TLS) : coupure puis reprise, puis fin propre par </stream:stream>', async () => {
  const a = await rawTCP('carol');
  assert.match(await a.login(), /urn:xmpp:sm:3/);
  a.send(`<iq type='set' id='b1'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'><resource>android</resource></bind></iq>`);
  await a.wait(/carol@localhost\/android/);
  a.send(`<presence/><enable xmlns='urn:xmpp:sm:3' resume='true'/>`);
  const id = /id='([^']+)'/.exec(await a.wait(/<enabled[^>]*>/))[1];
  await msg('carol@localhost/android', 'avant la coupure');
  await a.wait(/avant la coupure/);
  a.sock.destroy(); // network lost: no </stream:stream>
  await sleep(400);
  await msg('carol@localhost/android', 'pendant la coupure tcp');
  const b = await rawTCP('carol');
  await b.login();
  b.send(`<resume xmlns='urn:xmpp:sm:3' previd='${id}' h='0'/>`);
  await b.wait(/<resumed/);
  await b.wait(/avant la coupure/); // not acknowledged: sent again
  await b.wait(/pendant la coupure tcp/);
  b.send(`<a xmlns='urn:xmpp:sm:3' h='100'/>`); // more than sent: ignored, not fatal
  b.send(`<r xmlns='urn:xmpp:sm:3'/>`);
  await b.wait(/<a xmlns='urn:xmpp:sm:3' h='\d+'\/>/);
  // clean end: no hibernation
  b.send('</stream:stream>');
  await sleep(400);
  const c = await rawTCP('carol');
  await c.login();
  c.send(`<resume xmlns='urn:xmpp:sm:3' previd='${id}' h='0'/>`);
  assert.match(await c.wait(/<failed[\s\S]*?<\/failed>/), /item-not-found/);
  c.sock.destroy();
});
