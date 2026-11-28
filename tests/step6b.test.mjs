// Web Push: a fake push service (standing in for Google/Mozilla/Apple) receives what the server sends,
// checks the VAPID signature and decrypts the RFC 8291 payload with Node's crypto.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

let env, service, received = [], respondStatus = 201;
const ua = crypto.createECDH('prime256v1');
ua.generateKeys();
const authSecret = crypto.randomBytes(16);
const b64u = (b) => Buffer.from(b).toString('base64url');

function hkdf(salt, ikm, info, len) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
}

/** RFC 8291 decryption, written independently from the server's Go code. */
function decrypt(body) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  assert.equal(rs, 4096);
  const shared = ua.computeSecret(asPublic);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'délimiteur de dernier bloc');
  return JSON.parse(plain.subarray(0, plain.length - 1).toString());
}

function checkVapid(header, origin) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.ok(m, 'en-tête VAPID');
  const [h, c, s] = m[1].split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.aud, origin);
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp < Date.now() / 1000 + 86400);
  assert.match(claims.sub, /^mailto:/);
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(Buffer.from(m[2], 'base64url').subarray(1, 33)), y: b64u(Buffer.from(m[2], 'base64url').subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), 'signature VAPID');
  return m[2];
}

before(async () => {
  service = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(respondStatus).end();
    });
  });
  await new Promise((r) => service.listen(0, '127.0.0.1', r));
  env = await startEnv({ args: ['-push-allow-http'] });
  for (const u of ['alice', 'bob']) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
});
afterEach(() => env?.closeAll());
after(async () => {
  service?.close();
  await env?.close();
});

const endpoint = (p) => `http://127.0.0.1:${service.address().port}/push/${p}`;
async function subscribe(page, path, preview = true) {
  await page.evaluate(([ep, p256dh, auth, preview]) =>
    window.client.conn.iq('set', undefined, window.XMPP.x('enable', { xmlns: 'urn:xmppchat:webpush:0', endpoint: ep, p256dh, auth, preview: preview ? '1' : '0' })),
  [endpoint(path), b64u(ua.getPublicKey()), b64u(authSecret), preview]);
}
async function nextPush(path, timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    const i = received.findIndex((r) => r.path === '/push/' + path);
    if (i >= 0) return received.splice(i, 1)[0];
    if (Date.now() > end) throw new Error('aucune notification reçue');
    await sleep(50);
  }
}

test('la clé publique VAPID est fournie à l’application', async () => {
  const cfg = await (await fetch(env.base + '/config.json')).json();
  assert.equal(Buffer.from(cfg.vapidPublicKey, 'base64url').length, 65);
});

test('message privé et appel reçus hors ligne : notification chiffrée, signée, urgente', async () => {
  const bob = await env.login('bob', 'secret-bob');
  await subscribe(bob, 'bob');
  await bob.context().close();
  await sleep(200);
  const alice = await env.login('alice', 'secret-alice');
  await alice.evaluate(() => window.client.sendMessage('bob@localhost', 'Tu viens ce soir ?'));
  const push = await nextPush('bob');
  const cfg = await (await fetch(env.base + '/config.json')).json();
  assert.equal(checkVapid(push.headers.authorization, `http://127.0.0.1:${service.address().port}`), cfg.vapidPublicKey);
  assert.equal(push.headers['content-encoding'], 'aes128gcm');
  assert.equal(push.headers.urgency, 'high');
  assert.ok(Number(push.headers.ttl) > 0);
  assert.ok(push.headers.topic.length <= 32);
  assert.deepEqual(decrypt(push.body), { t: 'message', title: 'alice', body: 'Tu viens ce soir ?', tag: 'dm:alice@localhost', url: '/#dm:alice@localhost' });

  await alice.evaluate(() => window.calls.call('bob@localhost', { video: true }));
  const call = decrypt((await nextPush('bob')).body);
  assert.equal(call.t, 'call');
  assert.equal(call.body, 'Appel vidéo entrant');
  await alice.evaluate(() => window.lastCall().hangup());
});

test('pas de notification quand le destinataire est connecté', async () => {
  const bob = await env.login('bob', 'secret-bob');
  const alice = await env.login('alice', 'secret-alice');
  await alice.evaluate(() => window.client.sendMessage('bob@localhost', 'en direct'));
  await waitEvent(bob, 'message', "p.body === 'en direct'");
  await sleep(300);
  assert.equal(received.filter((r) => r.path === '/push/bob').length, 0);
});

test('contenu masqué si l’utilisateur le demande ; demandes de contact, groupes, invitations', async () => {
  const bob = await env.login('bob', 'secret-bob');
  await subscribe(bob, 'bob', false);
  const group = await (await env.login('alice', 'secret-alice')).evaluate(async () => {
    const r = await window.muc.createGroup('Soirée', 'Alice', ['bob@localhost']);
    return r.jid;
  });
  await bob.evaluate((g) => window.muc.join(g, 'Bob'), group);
  await bob.context().close();
  await sleep(200);
  received = [];
  const alice = await env.login('alice', 'secret-alice');
  await alice.evaluate(() => window.client.sendMessage('bob@localhost', 'secret !'));
  assert.equal(decrypt((await nextPush('bob')).body).body, 'Nouveau message');
  await alice.evaluate((g) => window.muc.join(g, 'Alice').then(() => window.muc.send(g, 'On commande des pizzas')), group);
  const g = decrypt((await nextPush('bob')).body);
  assert.deepEqual([g.t, g.title], ['group', 'Soirée']);
  const carol = await env.login('carol', 'secret-carol', { register: true });
  await carol.evaluate(() => window.client.addContact('bob@localhost'));
  assert.equal(decrypt((await nextPush('bob')).body).t, 'contact');
});

test('abonnement expiré (410) : supprimé, plus d’envoi', async () => {
  const bob = await env.login('bob', 'secret-bob');
  await subscribe(bob, 'bob');
  await bob.context().close();
  await sleep(200);
  received = [];
  respondStatus = 410;
  const alice = await env.login('alice', 'secret-alice');
  await alice.evaluate(() => window.client.sendMessage('bob@localhost', 'un'));
  await nextPush('bob');
  await sleep(300);
  respondStatus = 201;
  await alice.evaluate(() => window.client.sendMessage('bob@localhost', 'deux'));
  await sleep(800);
  assert.equal(received.filter((r) => r.path === '/push/bob').length, 0);
});

test('le service worker affiche la notification reçue (titre, texte, regroupement, lien)', async (t) => {
  // the default headless shell always denies notifications: use Chrome's full headless mode here
  const { chromium } = await import('playwright').catch(() => import('/opt/npm-tools/node_modules/playwright/index.mjs'));
  const full = await chromium.launch({ channel: 'chromium', args: ['--no-sandbox'] });
  t.after(() => full.close().catch(() => {})); // closed even if an assertion fails
  const ctx = await full.newContext();
  await ctx.grantPermissions(['notifications'], { origin: env.base });
  const page = await ctx.newPage();
  await page.goto(env.base + '/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cdp = await ctx.newCDPSession(page);
  const regId = new Promise((resolve) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => {
    const r = e.registrations.find((x) => x.scopeURL.startsWith(env.base) && !x.isDeleted);
    if (r) resolve(r.registrationId);
  }));
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: env.base,
    registrationId: await regId,
    data: JSON.stringify({ t: 'message', title: 'alice', body: 'Coucou depuis le push', tag: 'dm:alice@localhost', url: '/#dm:alice@localhost' }),
  });
  await page.waitForFunction(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length > 0, null, { polling: 200, timeout: 5000 }).catch(() => {});
  const shown = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body, n.tag, n.data.url]));
  assert.deepEqual(shown, [['alice', 'Coucou depuis le push', 'dm:alice@localhost', '/#dm:alice@localhost']]);
});
