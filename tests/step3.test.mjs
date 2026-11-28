// Step 3: file sending (XEP-0363) in 1:1 chats, groups and channels.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, waitEvent } from './helpers.mjs';

let env;
before(async () => {
  env = await startEnv();
  for (const u of ['alice', 'bob', 'carol']) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});
const login = (u) => env.login(u, `secret-${u}`);

test("découverte du service d'envoi et taille maximale", async () => {
  const a = await login('alice');
  assert.equal(await a.evaluate(() => window.uploader.discover()), 'upload.localhost');
  assert.equal(await a.evaluate(() => window.uploader.maxSize), 100 * 1024 * 1024);
});

test('image en message privé : progression, dimensions, téléchargement identique', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const sent = await alice.evaluate(async () => {
    const canvas = new OffscreenCanvas(320, 200);
    const g = canvas.getContext('2d');
    g.fillStyle = '#5865f2';
    g.fillRect(0, 0, 320, 200);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const progress = [];
    const att = await window.uploader.upload(blob, { name: 'capture écran.png', onProgress: (s, t) => progress.push([s, t]) });
    window.client.sendFile('bob@localhost', att, '', { id: 'img1' });
    return { att, hash: await window.sha256(blob), lastProgress: progress.at(-1) };
  });
  assert.equal(sent.lastProgress[0], sent.att.size);
  const [m] = await waitEvent(bob, 'message', "p.id === 'img1'");
  assert.equal(m.body, m.attachment.url); // plain clients just see the link
  assert.equal(m.attachment.name, 'capture écran.png');
  assert.equal(m.attachment.mediaType, 'image/png');
  assert.equal(m.attachment.width, 320);
  assert.equal(m.attachment.height, 200);
  assert.equal(m.attachment.size, sent.att.size);

  const got = await bob.evaluate(async (url) => {
    const r = await fetch(url);
    return { hash: await window.sha256(await r.blob()), disp: r.headers.get('content-disposition'), type: r.headers.get('content-type') };
  }, m.attachment.url);
  assert.equal(got.hash, sent.hash);
  assert.equal(got.type, 'image/png');
  assert.match(got.disp, /^inline/);

  // security headers on served files
  const r = await fetch(m.attachment.url);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
});

test('gros fichier dans un groupe privé : reçu par les membres et présent dans l’historique', async () => {
  const alice = await login('alice');
  const bob = await login('bob');
  const group = await alice.evaluate(async () => (await window.muc.createGroup('Partage', 'Alice', ['bob@localhost'])).jid);
  await bob.evaluate((j) => window.muc.join(j, 'Bob'), group);
  const sent = await alice.evaluate(async (j) => {
    const blob = window.randomBlob(3 * 1024 * 1024 + 7, 'application/zip');
    const att = await window.uploader.upload(blob, { name: 'rapport final é.zip' });
    window.muc.sendFile(j, att, 'Voici le rapport', { id: 'f1' });
    return { att, hash: await window.sha256(blob) };
  }, group);
  const [m] = await waitEvent(bob, 'groupMessage', "p.id === 'f1'");
  assert.equal(m.body, 'Voici le rapport');
  assert.equal(m.attachment.name, 'rapport final é.zip');
  assert.equal(m.attachment.size, 3 * 1024 * 1024 + 7);
  const hash = await bob.evaluate(async (u) => window.sha256(await (await fetch(u)).blob()), m.attachment.url);
  assert.equal(hash, sent.hash);
  const r = await fetch(m.attachment.url, { method: 'HEAD' });
  assert.match(r.headers.get('content-disposition'), /^attachment/); // zip is downloaded, not displayed

  const hist = await bob.evaluate((j) => window.muc.history(j), group);
  assert.equal(hist.messages.at(-1).attachment.url, m.attachment.url);
});

test('salon public : vidéo avec lecture partielle (Range)', async () => {
  const alice = await login('alice');
  const carol = await login('carol');
  const ch = await alice.evaluate(async () => (await window.muc.createChannel('Médias', 'Alice')).jid);
  await carol.evaluate((j) => window.muc.join(j, 'Carol'), ch);
  await alice.evaluate(async (j) => {
    const att = await window.uploader.upload(window.randomBlob(200000, 'video/mp4'), { name: 'clip.mp4' });
    window.muc.sendFile(j, att, '', { id: 'v1' });
  }, ch);
  const [m] = await waitEvent(carol, 'groupMessage', "p.id === 'v1'");
  assert.equal(m.attachment.mediaType, 'video/mp4');
  const r = await fetch(m.attachment.url, { headers: { Range: 'bytes=100-199' } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 100);
});

test('fichiers dangereux : HTML téléchargé et non affiché, nom de fichier nettoyé', async () => {
  const alice = await login('alice');
  const att = await alice.evaluate(() =>
    window.uploader.upload(new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), { name: '../../etc/page.html' }));
  assert.match(att.url, /\/page\.html$/);
  assert.doesNotMatch(att.url, /\.\./);
  const r = await fetch(att.url);
  assert.match(r.headers.get('content-disposition'), /^attachment/);
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
});

test("abus de l'envoi HTTP : mauvaise taille, réutilisation, emplacement inventé, mauvais nom", async () => {
  const alice = await login('alice');
  const slot = await alice.evaluate(() => window.uploader.requestSlot('a.txt', 10, 'text/plain'));
  let r = await fetch(slot.put, { method: 'PUT', body: '0123456789', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r.status, 201);
  r = await fetch(slot.put, { method: 'PUT', body: '0123456789', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r.status, 409); // already uploaded, cannot be overwritten

  const slot2 = await alice.evaluate(() => window.uploader.requestSlot('b.txt', 10, 'text/plain'));
  r = await fetch(slot2.put, { method: 'PUT', body: '12345', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r.status, 400); // wrong size
  r = await fetch(slot2.put, { method: 'PUT', body: '0123456789', headers: { 'Content-Type': 'text/html' } });
  assert.equal(r.status, 400); // different type than announced
  r = await fetch(slot2.put.replace(/\/upload\/[^/]+\//, '/upload/AAAAAAAAAAAAAAAAAAAAAA/'), { method: 'PUT', body: '0123456789' });
  assert.equal(r.status, 403);
  r = await fetch(slot.get.replace(/a\.txt$/, 'autre.txt'));
  assert.equal(r.status, 404);
});

test('annulation en cours d’envoi', async () => {
  const alice = await login('alice');
  const res = await alice.evaluate(async () => {
    const ctl = new AbortController();
    const p = window.uploader.upload(window.randomBlob(20 * 1024 * 1024, 'application/octet-stream'), {
      name: 'gros.bin',
      signal: ctl.signal,
      onProgress: (s) => s > 0 && ctl.abort(),
    });
    setTimeout(() => ctl.abort(), 50);
    return p.then(() => 'terminé', (e) => e.name);
  });
  assert.equal(res, 'AbortError');
});

test('les fichiers restent disponibles après redémarrage du serveur', async () => {
  const alice = await login('alice');
  const att = await alice.evaluate(() => window.uploader.upload(new Blob(['persistant'], { type: 'text/plain' }), { name: 'note.txt' }));
  await env.closeAll();
  await env.restartServer();
  const r = await fetch(att.url);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'persistant');
});

test('limites : taille maximale et quota par utilisateur', async () => {
  const small = await startEnv({ args: ['-max-upload-mb', '1', '-upload-quota-mb', '2'] });
  try {
    const p = await small.login('dave', 'secret-dave', { register: true });
    // client-side check (size known from discovery)
    assert.equal(await p.evaluate(() => window.uploader.upload(window.randomBlob(1.5 * 1048576, 'application/zip'), { name: 'x.zip' }).then(() => 'ok', (e) => e.constructor.name + ':' + e.maxSize)),
      'FileTooLargeError:1048576');
    // server-side check even if the client skips its own
    assert.equal(await p.evaluate(() => { window.uploader.maxSize = 0; return window.uploader.requestSlot('x.zip', 5 * 1048576, 'application/zip').then(() => 'ok', (e) => e.constructor.name); }),
      'FileTooLargeError');
    // quota: two files of 0.9 MB fit in 2 MB, a third does not
    for (let i = 0; i < 2; i++) await p.evaluate(() => window.uploader.upload(window.randomBlob(0.9 * 1048576, 'application/zip'), { name: 'q.zip' }));
    assert.equal(await p.evaluate(() => window.uploader.upload(window.randomBlob(0.9 * 1048576, 'application/zip'), { name: 'q.zip' }).then(() => 'ok', (e) => e.condition)),
      'resource-constraint');
  } finally {
    await small.close();
  }
});
