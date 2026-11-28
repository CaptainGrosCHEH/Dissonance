// OMEMO in the application: automatic encryption between users of OMEMO clients, several devices
// per account, encrypted files, history after reload, private groups, trust screen.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startEnv, sleep } from './helpers.mjs';

let env, alice, bob, alice2;
const SECRET = 'Rendez-vous secret à 18 h 🔐';

async function openApp() {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 760 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(env.base + '/');
  return page;
}
async function register(page, user) {
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
}
async function loginUI(page, user) {
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForSelector('.app');
}
const omemoReady = (page) => page.waitForFunction(() => window.xmppChatStore.omemoState === 'ready');
async function say(page, text) {
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill(text);
  await box.press('Enter');
}
const encryptedMsg = (page, text) => page.locator('.msg[data-encrypted="1"]', { hasText: text });
before(async () => {
  env = await startEnv();
  alice = await openApp();
  bob = await openApp();
  await register(alice, 'alice');
  await register(bob, 'bob');
  await omemoReady(alice);
  await omemoReady(bob);
  await alice.getByRole('button', { name: 'Ajouter un contact' }).first().click();
  await alice.fill('input[name=jid]', 'bob');
  await alice.getByRole('button', { name: 'Envoyer la demande' }).click();
  await bob.getByRole('button', { name: 'Accepter alice@localhost' }).click();
  await alice.locator('.conv-item[data-conv="dm:bob@localhost"] .status-dot.available').waitFor();
});
after(async () => {
  await env?.close();
});

test('chiffrement automatique entre deux utilisateurs OMEMO, illisible pour le serveur', async () => {
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await alice.locator('[data-testid=enc-toggle][aria-pressed=true]').waitFor();
  assert.match(await alice.getByRole('textbox', { name: 'Message' }).getAttribute('placeholder'), /chiffré/);
  await say(alice, SECRET);
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await encryptedMsg(bob, SECRET).waitFor();
  await bob.locator('[data-testid=enc-toggle][aria-pressed=true]').waitFor();
  await say(bob, 'Bien reçu, chiffré aussi');
  await encryptedMsg(alice, 'Bien reçu, chiffré aussi').waitFor();
  await alice.locator('.delivered, .read-mark').first().waitFor(); // receipts (or read markers) still work
  await sleep(800); // the server writes its data at most every 500 ms
  const disk = env.dump();
  assert.ok(disk.includes('urn:xmpp:omemo:2'), 'messages archivés (OMEMO 2 entre nos clients)');
  assert.ok(!disk.includes('Rendez-vous secret') && !disk.includes('Bien reçu, chiffré'), 'texte en clair sur le serveur');
  await alice.screenshot({ path: '/tmp/xmpp-ui-shots/omemo-1-conversation.png' }).catch(() => {});
});

test('fichier chiffré (aesgcm://) : envoyé, stocké chiffré, affiché chez le destinataire', async () => {
  // a small PNG drawn in the page
  const png = await alice.evaluate(async () => {
    const c = new OffscreenCanvas(40, 30);
    const g = c.getContext('2d');
    g.fillStyle = '#e33';
    g.fillRect(0, 0, 40, 30);
    const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    return [...b];
  });
  await alice.locator('input[type=file]').setInputFiles({ name: 'carre-rouge.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  const img = bob.locator('.msg[data-encrypted="1"] .att-image img');
  await img.waitFor({ timeout: 10000 });
  assert.match(await img.getAttribute('src'), /^blob:/);
  assert.equal(await img.evaluate((i) => i.complete && i.naturalWidth), 40);
  // the uploaded file on the server is ciphertext: no PNG signature
  await sleep(300);
  assert.ok(existsSync(join(env.dataDir, 'uploads')), 'fichier envoyé');
  assert.ok(!env.dump().includes('\x89PNG'), 'fichier en clair sur le serveur');
});

test('deuxième appareil : reçoit les nouveaux messages, ses envois arrivent partout', async () => {
  alice2 = await openApp();
  await loginUI(alice2, 'alice');
  await omemoReady(alice2);
  // bob learns the new device from the device list notification (PEP)
  await bob.waitForFunction(async () => (await window.xmppChatStore.omemo.deviceIds('alice@localhost')).length === 2, null, { timeout: 8000 });
  await say(bob, 'Pour tes deux appareils');
  await encryptedMsg(alice, 'Pour tes deux appareils').waitFor();
  await alice2.locator('[data-conv="dm:bob@localhost"]').click();
  await encryptedMsg(alice2, 'Pour tes deux appareils').waitFor();
  // older messages were not encrypted for this new device (forward secrecy), and say so
  await alice2.locator('.msg.failed', { hasText: 'illisible' }).first().waitFor();
  await say(alice2, 'Envoyé depuis le deuxième appareil');
  await encryptedMsg(bob, 'Envoyé depuis le deuxième appareil').waitFor();
  await encryptedMsg(alice, 'Envoyé depuis le deuxième appareil').waitFor(); // carbon, decrypted too
});

test('historique lisible après rechargement (texte conservé sur l’appareil)', async () => {
  await alice.reload();
  await alice.waitForSelector('.app');
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await encryptedMsg(alice, SECRET).waitFor();
  await encryptedMsg(alice, 'Bien reçu, chiffré aussi').waitFor();
  assert.equal(await alice.locator('.msg.failed').count(), 0);
});

test('empreintes : identiques des deux côtés, vérification manuelle', async () => {
  const bobFp = await bob.evaluate(() => window.xmppChatStore.omemo.fingerprint);
  await alice.getByRole('button', { name: 'Appareils et empreintes' }).click();
  const dev = alice.locator('.omemo-person', { hasText: 'bob@localhost' }).locator('.omemo-device');
  await dev.first().waitFor();
  const shown = (await dev.first().locator('.fingerprint').textContent()).replace(/\s+/g, '');
  assert.equal(shown, bobFp);
  await dev.first().getByRole('button', { name: 'Vérifié' }).click();
  await dev.first().getByText('vérifié').waitFor();
  await alice.screenshot({ path: '/tmp/xmpp-ui-shots/omemo-2-empreintes.png' }).catch(() => {});
  await alice.keyboard.press('Escape');
  await alice.locator('.modal').waitFor({ state: 'detached' }).catch(async () => {
    await alice.getByRole('button', { name: /Fermer/ }).first().click();
  });
});

test('désactiver le chiffrement : message envoyé en clair', async () => {
  await alice.locator('[data-testid=enc-toggle]').click();
  await alice.locator('[data-testid=enc-toggle][aria-pressed=false]').waitFor();
  await say(alice, 'Message en clair');
  const m = bob.locator('.msg', { hasText: 'Message en clair' });
  await m.waitFor();
  assert.equal(await m.getAttribute('data-encrypted'), null);
  await alice.locator('[data-testid=enc-toggle]').click();
  await alice.locator('[data-testid=enc-toggle][aria-pressed=true]').waitFor();
});

test('groupe privé chiffré (membres et appareils connus)', async () => {
  const room = await alice.evaluate(() => window.xmppChatStore.createGroup('Secret', ['bob@localhost']));
  await bob.waitForFunction((r) => window.xmppChatStore.invitations.some((i) => i.room === r), room, { timeout: 8000 });
  await bob.evaluate((r) => window.xmppChatStore.acceptInvitation(r), room);
  await alice.waitForFunction((r) => window.xmppChatStore.encryptionOn('room:' + r), room, { timeout: 8000 });
  await say(alice, 'Bienvenue dans le groupe chiffré');
  await encryptedMsg(bob, 'Bienvenue dans le groupe chiffré').waitFor({ timeout: 8000 });
  await bob.waitForFunction((r) => window.xmppChatStore.encryptionOn('room:' + r), room, { timeout: 8000 });
  await say(bob, 'Réponse chiffrée au groupe');
  await encryptedMsg(alice, 'Réponse chiffrée au groupe').waitFor();
  await sleep(800);
  assert.ok(!env.dump().includes('Bienvenue dans le groupe chiffré'));
});
