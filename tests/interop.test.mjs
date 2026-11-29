// Compatibility tests against ANY XMPP server (Prosody, ejabberd, Openfire…).
//
//   XMPP_SERVICE=wss://chat.exemple.fr/xmpp-websocket XMPP_DOMAIN=exemple.fr \
//   XMPP_ACCOUNTS="test1:motdepasse1,test2:motdepasse2" \
//   node --test --test-concurrency=1 tests/interop.test.mjs
//
// Without XMPP_ACCOUNTS, two accounts are created by in-band registration (XEP-0077),
// which must then be allowed by the server (Prosody: allow_registration = true and
// min_seconds_between_registrations = 0).
// Without XMPP_SERVICE, the tests run against the bundled server.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, waitEvent, sleep } from './helpers.mjs';

const external = process.env.XMPP_SERVICE ? { service: process.env.XMPP_SERVICE, domain: process.env.XMPP_DOMAIN } : undefined;
if (external && !external.domain) throw new Error('XMPP_DOMAIN est requis avec XMPP_SERVICE');

let env;
let A, B; // { user, password }
const report = [];
const note = (feature, ok, detail = '') => report.push(`${ok ? '✔' : '✘'} ${feature}${detail ? ' — ' + detail : ''}`);

before(async () => {
  env = await startEnv({ external });
  if (process.env.XMPP_ACCOUNTS) {
    [A, B] = process.env.XMPP_ACCOUNTS.split(',').map((p) => {
      const i = p.indexOf(':');
      return { user: p.slice(0, i), password: p.slice(i + 1) };
    });
  } else {
    const tag = Math.random().toString(36).slice(2, 7);
    A = { user: `interop${tag}a`, password: `mdp-${tag}-a-x` };
    B = { user: `interop${tag}b`, password: `mdp-${tag}-b-x` };
    for (const acc of [A, B]) await (await env.login(acc.user, acc.password, { register: true })).context().close();
  }
});
afterEach(() => env?.closeAll());
after(async () => {
  console.log('\n=== Compatibilité avec ' + (external ? external.service : 'le serveur intégré') + ' ===\n' + report.join('\n') + '\n');
  await env?.close();
});

const loginA = (o) => env.login(A.user, A.password, o);
const loginB = (o) => env.login(B.user, B.password, o);
const bare = (acc) => (acc.user.includes('@') ? acc.user : `${acc.user}@${env.domain}`);

test('connexion, authentification, ping', async () => {
  const a = await loginA();
  const mech = await a.evaluate(() => window.client.conn.lastMechanism ?? '');
  assert.ok(await a.evaluate(() => window.client.jid));
  await a.evaluate(() => window.client.ping());
  note('Connexion WebSocket + SASL', true, mech);
});

test('contacts, abonnement et présence', async () => {
  const a = await loginA();
  const b = await loginB();
  await a.evaluate((j) => window.client.addContact(j, 'B'), bare(B));
  await waitEvent(b, 'subscriptionRequest', `p.from === '${bare(A)}'`, 10000).catch(() => {});
  await b.evaluate((j) => window.client.approveSubscription(j), bare(A));
  await a.waitForFunction((j) => ['both'].includes(window.client.roster.get(j)?.subscription), bare(B), { timeout: 10000 });
  await a.waitForFunction((j) => window.client.presenceOf(j) !== null, bare(B), { timeout: 10000 });
  note('Liste de contacts et présence', true);
});

test('messages 1-à-1 et accusés de réception', async () => {
  const a = await loginA();
  const b = await loginB();
  await sleep(300);
  const id = await a.evaluate((j) => window.client.sendMessage(j, 'test de compatibilité').id, bare(B));
  await waitEvent(b, 'message', `p.id === '${id}'`, 10000);
  let receipts = true;
  await waitEvent(a, 'receipt', `p.id === '${id}'`, 5000).catch(() => (receipts = false));
  note('Messages 1-à-1', true);
  note('Accusés de réception (XEP-0184)', receipts);
});

test('salons (MUC) : création, arrivée, messages, historique', async () => {
  const a = await loginA();
  const b = await loginB();
  const service = await a.evaluate(() => window.muc.ready);
  assert.ok(service, 'aucun service de salons trouvé');
  const room = await a.evaluate(async () => (await window.muc.createChannel('Test interop', 'A')).jid);
  try {
    await b.evaluate((j) => window.muc.join(j, 'B'), room);
    await waitEvent(a, 'occupant', "p.occupant.nick === 'B'", 10000);
    await b.evaluate((j) => window.muc.send(j, 'bonjour le salon', { id: 'interop-m1' }), room);
    await waitEvent(a, 'groupMessage', "p.id === 'interop-m1'", 10000);
    note('Salons (XEP-0045)', true, service);
    const info = await a.evaluate((j) => window.muc.roomInfo(j), room);
    note('Salon permanent configurable', info.persistent);
    const h = await a.evaluate((j) => window.muc.history(j, { max: 10 }).then((r) => r.messages.length, () => -1), room);
    note('Archive des salons (XEP-0313)', h > 0, h < 0 ? 'non disponible' : `${h} message(s)`);
    const bm = await a.evaluate((j) => window.muc.addBookmark({ jid: j, name: 'x', nick: 'A', autojoin: false }).then(() => window.muc.removeBookmark(j)).then(() => true, () => false), room);
    note('Favoris de salons (XEP-0048)', bm);
  } finally {
    await a.evaluate((j) => window.muc.destroy(j).catch(() => {}), room);
  }
});

test('envoi de fichiers (XEP-0363) depuis le navigateur', async () => {
  const a = await loginA();
  let service = '';
  try {
    service = await a.evaluate(() => window.uploader.discover());
  } catch {
    note('Envoi de fichiers', false, 'service introuvable');
    return;
  }
  const res = await a.evaluate(async () => {
    const blob = window.randomBlob(50000, 'image/png');
    try {
      const att = await window.uploader.upload(blob, { name: 'interop.png' });
      const back = await fetch(att.url);
      return (await window.sha256(await back.blob())) === (await window.sha256(blob)) ? 'ok' : 'contenu différent';
    } catch (e) {
      return String(e.message || e) + ' (CORS non autorisé par le serveur ?)';
    }
  });
  note('Envoi de fichiers', res === 'ok', res === 'ok' ? service : res);
  assert.equal(res, 'ok');
});

test('appel audio 1-à-1 (Jingle)', async () => {
  const a = await loginA();
  const b = await loginB();
  const stun = await a.evaluate(() => window.calls.iceServers());
  note('Serveurs STUN/TURN annoncés (XEP-0215)', stun.length > 0, stun.map((s) => s.urls).join(' '));
  for (const p of [a, b]) await p.evaluate(() => (window.calls.iceServers = async () => []));
  await a.evaluate((j) => window.calls.call(j), bare(B));
  await waitEvent(b, 'incomingCall', 'true', 10000);
  await b.evaluate(() => window.lastCall().accept());
  await waitEvent(a, 'callState', "p.state === 'active'", 20000);
  const end = Date.now() + 15000;
  let bytes = 0;
  while (Date.now() < end && bytes < 2000) {
    bytes = await b.evaluate(async () => (await window.lastCall().stats()).audio.received);
    await sleep(300);
  }
  note('Appels audio/vidéo 1-à-1', bytes >= 2000);
  assert.ok(bytes >= 2000);
  await a.evaluate(() => window.lastCall().hangup());
});

test('appel de groupe sans relais (mesh WebRTC) dans un salon', async () => {
  const a = await loginA();
  const b = await loginB();
  await a.evaluate(() => window.muc.ready);
  await b.evaluate(() => window.muc.ready);
  const room = await a.evaluate(async () => (await window.muc.createRoom('Interop vocal', 'A', { persistent: false, voice: true })).jid);
  try {
    await b.evaluate((j) => window.muc.join(j, 'B'), room);
    const mode = await a.evaluate((j) => window.group.modeFor(j), room);
    await a.evaluate((j) => window.joinGroup(j, { mode: 'mesh' }), room);
    await b.evaluate((j) => window.joinGroup(j, { mode: 'mesh' }), room);
    const end = Date.now() + 20000;
    let frames = 0;
    while (Date.now() < end && frames <= 25) {
      frames = await a.evaluate(() => window.gcPeer('B')?.audioFrames ?? 0);
      await sleep(300);
    }
    note('Appels de groupe (mesh, tout serveur)', frames > 25);
    note('Appels de groupe via relais', mode === 'relay', mode === 'relay' ? 'serveur intégré' : 'non disponible : le mesh sera utilisé');
    assert.ok(frames > 25);
  } finally {
    await a.evaluate((j) => window.muc.destroy(j).catch(() => {}), room);
  }
});
