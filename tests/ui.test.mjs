// End-to-end tests through the real user interface (two people clicking around).
// Screenshots are written to $SHOTS (default: /tmp/xmpp-ui-shots).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { startEnv, sleep } from './helpers.mjs';

const SHOTS = process.env.SHOTS ?? '/tmp/xmpp-ui-shots';
mkdirSync(SHOTS, { recursive: true });

let env, alice, bob;
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` });

async function openApp(viewport = { width: 1280, height: 760 }) {
  const ctx = await env.browser.newContext({ viewport, permissions: ['notifications'] });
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

before(async () => {
  env = await startEnv();
  alice = await openApp();
  bob = await openApp();
});
after(async () => {
  await env?.close();
});

test('inscription par l’interface', async () => {
  await shot(alice, '01-connexion');
  await register(alice, 'alice');
  await register(bob, 'bob');
  await alice.getByText('Bienvenue, alice !').waitFor();
  await shot(alice, '02-accueil');
});

test('ajout de contact et acceptation', async () => {
  await alice.getByRole('button', { name: 'Ajouter un contact' }).first().click();
  await alice.fill('input[name=jid]', 'bob');
  await alice.fill('input[name=name]', 'Bob');
  await shot(alice, '03-ajout-contact');
  await alice.getByRole('button', { name: 'Envoyer la demande' }).click();
  await bob.getByText('veut vous ajouter').waitFor();
  await shot(bob, '04-demande-recue');
  await bob.getByRole('button', { name: 'Accepter alice@localhost' }).click();
  // both see each other online
  await alice.locator('.conv-item[data-conv="dm:bob@localhost"] .status-dot.available').waitFor();
  await bob.locator('.conv-item[data-conv="dm:alice@localhost"] .status-dot.available').waitFor();
});

test('messages privés : envoi, badge non lu, réponse, accusé de réception', async () => {
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  const box = alice.getByRole('textbox', { name: 'Message' });
  await box.fill('Salut Bob ! Tu as vu https://example.org ?');
  await box.press('Enter');
  await bob.locator('[data-conv="dm:alice@localhost"] .badge').waitFor();
  await shot(bob, '05-non-lu');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await bob.getByText('Salut Bob ! Tu as vu').waitFor();
  assert.equal(await bob.locator('.msg-text a[href="https://example.org"]').count(), 1);
  const reply = bob.getByRole('textbox', { name: 'Message' });
  await reply.fill('Oui, top !\nDeux lignes.');
  await reply.press('Enter');
  await alice.getByText('Oui, top !').waitFor();
  await alice.locator('.delivered, .read-mark').first().waitFor(); // « Lu » replaces the check mark once read
  await shot(alice, '06-conversation');
});

test('envoi d’une image et d’un fichier', async () => {
  const png = await alice.evaluate(async () => {
    const c = new OffscreenCanvas(480, 270);
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 480, 270);
    grad.addColorStop(0, '#5865f2');
    grad.addColorStop(1, '#eb459e');
    g.fillStyle = grad;
    g.fillRect(0, 0, 480, 270);
    g.fillStyle = '#fff';
    g.font = 'bold 40px sans-serif';
    g.fillText('Photo de vacances', 60, 150);
    const b = await c.convertToBlob({ type: 'image/png' });
    return [...new Uint8Array(await b.arrayBuffer())];
  });
  await alice.locator('input[type=file]').setInputFiles([
    { name: 'vacances.png', mimeType: 'image/png', buffer: Buffer.from(png) },
    { name: 'compte-rendu.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 faux pdf de test') },
  ]);
  const img = bob.locator('.att-image img');
  await img.waitFor();
  await bob.waitForFunction(() => document.querySelector('.att-image img')?.naturalWidth === 480);
  await bob.locator('.att-file', { hasText: 'compte-rendu.pdf' }).waitFor();
  await shot(bob, '07-fichiers');
});

let channel;
test('salon : création, découverte par un autre, discussion, membres', async () => {
  await alice.getByRole('button', { name: 'Créer ou rejoindre' }).click();
  await alice.getByText('Nouveau salon', { exact: true }).click();
  await alice.fill('input[name=name]', 'Général');
  await alice.fill('input[name=desc]', 'On parle de tout');
  await alice.getByRole('button', { name: 'Créer', exact: true }).click();
  await alice.locator('.chat-title', { hasText: 'Général' }).waitFor();
  channel = (await alice.evaluate(() => window.xmppChatStore.active)).slice(5);

  await bob.getByRole('button', { name: 'Explorer les salons publics' }).click();
  await bob.getByText('Général').waitFor();
  await shot(bob, '08-explorer');
  // public channels are joined automatically: the directory just opens it
  await bob.locator('.explore-item', { hasText: 'Général' }).getByRole('button', { name: /^(Rejoindre|Ouvrir)$/ }).click();
  await bob.locator('.chat-title', { hasText: 'Général' }).waitFor();
  const box = bob.getByRole('textbox', { name: 'Message' });
  await box.fill('Bonjour tout le monde 👋');
  await box.press('Enter');
  await alice.getByText('Bonjour tout le monde').waitFor();
  // the sender's own message is confirmed by the room (no longer shown as pending)
  await bob.locator('.msg.pending').waitFor({ state: 'detached' });
  await alice.locator('.members .member', { hasText: 'bob' }).waitFor();
  await shot(alice, '09-salon');
});

test('salon vocal : rejoindre, tuiles, indicateur dans la liste des salons', async () => {
  // voice happens in voice rooms (text rooms have none)
  const vocal = await alice.evaluate(() => window.xmppChatStore.createChannel('Vocal', '', true));
  await alice.evaluate((r) => (window.xmppChatStore.section = 'channels', window.xmppChatStore.open('room:' + r)), vocal);
  await alice.locator('.voice-lobby').getByRole('button', { name: 'Rejoindre le vocal' }).click();
  await alice.locator('.voice-panel').waitFor();
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-voice="${vocal}"]`).click();
  await alice.locator('.voice-grid .tile', { hasText: 'bob' }).waitFor();
  await bob.locator('.voice-grid .tile', { hasText: 'alice' }).waitFor();
  // camera on for alice
  await alice.getByRole('button', { name: 'Activer la caméra' }).first().click();
  await bob.waitForFunction(() => document.querySelector('.voice-grid .tile canvas')?.width > 0, null, { timeout: 15000 });
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator('.voice-users .voice-user', { hasText: 'alice' }).waitFor();
  await sleep(1500);
  await shot(bob, '10-vocal');
  await alice.getByRole('button', { name: 'Quitter le vocal' }).first().click();
  await bob.getByRole('button', { name: 'Quitter le vocal' }).first().click();
  await alice.locator('.voice-panel').waitFor({ state: 'detached' });
});

test('appel vidéo 1-à-1 : sonnerie, décrocher, raccrocher', async () => {
  await alice.getByRole('button', { name: 'Messages privés et groupes' }).click();
  await alice.locator('[data-conv="dm:bob@localhost"]').click();
  await alice.getByRole('button', { name: 'Appel vidéo' }).click();
  await bob.locator('.incoming-call').waitFor();
  await shot(bob, '11-appel-entrant');
  await bob.getByRole('button', { name: 'Répondre', exact: true }).click();
  await alice.getByText('En communication').waitFor({ timeout: 15000 });
  await alice.waitForFunction(() => {
    const v = document.querySelector('.remote-video');
    return v && v.videoWidth > 0;
  }, null, { timeout: 15000 });
  await sleep(1000);
  await shot(alice, '12-appel-video');
  await alice.getByRole('button', { name: 'Raccrocher' }).click();
  await bob.locator('.call-view').waitFor({ state: 'detached' });
});

test('groupe privé : création avec un contact, invitation acceptée', async () => {
  await alice.getByRole('button', { name: 'Nouveau groupe' }).click();
  await alice.fill('input[name=name]', 'Les copains');
  await alice.locator('.pick', { hasText: 'Bob' }).locator('input').check();
  await shot(alice, '13-nouveau-groupe');
  await alice.getByRole('button', { name: 'Créer le groupe' }).click();
  await bob.getByRole('button', { name: 'Messages privés et groupes' }).click();
  await bob.getByText('invitation de alice').waitFor();
  await bob.getByRole('button', { name: 'Accepter l’invitation' }).click();
  await bob.locator('.chat-title', { hasText: 'Les copains' }).waitFor();
  const box = bob.getByRole('textbox', { name: 'Message' });
  await box.fill('Merci pour l’invitation !');
  await box.press('Enter');
  await alice.getByText('Merci pour l’invitation').waitFor();
  await shot(alice, '14-groupe');
});

test('rechargement : reconnexion automatique, salons rejoints et historique retrouvés', async () => {
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.locator('[data-conv="dm:alice@localhost"]').click();
  await bob.getByText('Salut Bob ! Tu as vu').waitFor({ timeout: 10000 });
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${channel}"]`).click();
  await bob.getByText('Bonjour tout le monde').waitFor({ timeout: 10000 });
});

test('affichage mobile', async () => {
  const phone = await openApp({ width: 390, height: 780 });
  await phone.getByRole('button', { name: /S’inscrire/ }).click();
  await phone.fill('input[name=user]', 'carol');
  await phone.fill('input[name=password]', 'secret-carol');
  await phone.getByRole('button', { name: 'Créer mon compte' }).click();
  await phone.waitForSelector('.app');
  await phone.getByRole('button', { name: 'Explorer les salons publics' }).click();
  await phone.getByRole('button', { name: /^(Rejoindre|Ouvrir)$/ }).first().click();
  await phone.locator('.chat-title').waitFor();
  await sleep(500);
  await shot(phone, '15-mobile-salon');
  await phone.getByRole('button', { name: 'Retour' }).click();
  await phone.locator('.sidebar').waitFor();
  await shot(phone, '16-mobile-liste');
});

test('application installable (PWA) : manifest et service worker', async () => {
  const m = await (await fetch(env.base + '/manifest.webmanifest')).json();
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  const sw = await alice.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return reg.active?.state;
  });
  assert.equal(sw, 'activated');
  // the shell loads offline from the cache
  await alice.context().setOffline(true);
  const offline = await alice.context().newPage();
  await offline.goto(env.base + '/');
  await offline.locator('#root').waitFor({ state: 'attached' });
  assert.ok((await offline.content()).includes('manifest.webmanifest'));
  await alice.context().setOffline(false);
});

test("ouverture par http://127.0.0.1 : le domaine XMPP vient du serveur, l'inscription fonctionne", async () => {
  const ctx = await env.browser.newContext();
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  await page.goto(env.base.replace('localhost', '127.0.0.1') + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.getByText('identifiant@localhost').waitFor(); // not @127.0.0.1
  await page.fill('input[name=user]', 'zoe');
  await page.fill('input[name=password]', 'secret-zoe');
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.getByText('Bienvenue, zoe !').waitFor({ timeout: 10000 });
});

test('clic droit sur une personne : menu, message privé, ajout en ami, profil, modération', async () => {
  // carol (not a friend of alice) joins the channel and talks
  const carol = await openApp();
  await carol.getByRole('button', { name: /S’inscrire/ }).click();
  await carol.fill('input[name=user]', 'carol2');
  await carol.fill('input[name=password]', 'secret-carol2');
  await carol.getByRole('button', { name: 'Créer mon compte' }).click();
  await carol.waitForSelector('.app');
  await carol.getByRole('button', { name: 'Explorer les salons publics' }).click();
  await carol.locator('.explore-item', { hasText: 'Général' }).getByRole('button', { name: /^(Rejoindre|Ouvrir)$/ }).click();
  const box = carol.getByRole('textbox', { name: 'Message' });
  await box.fill('Coucou, je suis nouvelle');
  await box.press('Enter');

  await alice.getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator(`[data-conv="room:${channel}"]`).click();
  await alice.getByText('Coucou, je suis nouvelle').waitFor();
  // right click on the author name of carol's message
  await alice.locator('.msg', { hasText: 'Coucou, je suis nouvelle' }).locator('.msg-author').click({ button: 'right' });
  const menu = alice.getByRole('menu');
  await menu.waitFor();
  for (const label of ['Profil', 'Envoyer un message', 'Mentionner', 'Ajouter en ami', 'Copier l’adresse', 'Exclure du salon…', 'Bannir…', 'Nommer modérateur (admin)'])
    await menu.getByRole('menuitem', { name: label }).waitFor();
  await shot(alice, '17-menu-clic-droit');
  await menu.getByRole('menuitem', { name: 'Ajouter en ami' }).click();
  await carol.getByText('veut vous ajouter').waitFor({ timeout: 10000 }).catch(async () => {
    await carol.getByRole('button', { name: 'Messages privés et groupes' }).click();
    await carol.getByText('veut vous ajouter').waitFor();
  });

  // mention inserts @nick in the composer
  await alice.getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator(`[data-conv="room:${channel}"]`).click();
  await alice.locator('.members .member', { hasText: 'carol2' }).click({ button: 'right' });
  await alice.getByRole('menuitem', { name: 'Mentionner' }).click();
  await alice.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.value === '@carol2 ');

  // left click opens the profile card, then "Envoyer un message" opens the DM
  await alice.locator('.members .member', { hasText: 'carol2' }).click();
  await alice.getByRole('dialog', { name: 'Profil' }).getByText('carol2@localhost').waitFor();
  await shot(alice, '18-profil');
  await alice.getByRole('dialog', { name: 'Profil' }).getByRole('button', { name: 'Envoyer un message' }).click();
  await alice.locator('.chat-title', { hasText: 'carol2' }).waitFor();

  // moderation from the members list
  await alice.getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator(`[data-conv="room:${channel}"]`).click();
  await alice.locator('.members .member', { hasText: 'carol2' }).click({ button: 'right' });
  await alice.getByRole('menuitem', { name: 'Exclure du salon…' }).click();
  await alice.locator('.modal').getByRole('button', { name: 'Confirmer' }).click();
  await carol.getByText(/Vous avez été exclu/).waitFor();
  // a plain member gets no moderation entries
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${channel}"]`).click();
  await bob.locator('.members .member', { hasText: 'alice' }).click({ button: 'right' });
  await bob.getByRole('menu').waitFor();
  assert.equal(await bob.getByRole('menuitem', { name: 'Bannir' }).count(), 0);
  await bob.keyboard.press('Escape');
  await bob.getByRole('menu').waitFor({ state: 'detached' });
});

test('profil : avatar et pseudo visibles par les autres', async () => {
  await alice.getByRole('button', { name: 'Mon profil' }).click();
  const png = await alice.evaluate(async () => {
    const c = new OffscreenCanvas(300, 300);
    const g = c.getContext('2d');
    g.fillStyle = '#f0b232';
    g.fillRect(0, 0, 300, 300);
    g.fillStyle = '#5865f2';
    g.beginPath();
    g.arc(150, 150, 90, 0, Math.PI * 2);
    g.fill();
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  });
  await alice.locator('.profile-avatar input[type=file]').setInputFiles({ name: 'moi.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await alice.getByText('Avatar mis à jour').waitFor();
  await alice.fill('input[name=nick]', 'Alice Merveille');
  await alice.getByRole('button', { name: 'Enregistrer' }).click();
  await alice.getByText('Pseudo enregistré').waitFor();
  await alice.keyboard.press('Escape');
  // bob sees the avatar picture in the room member list (fresh view after reload)
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${channel}"]`).click();
  await bob.locator('.members .member', { hasText: 'alice' }).locator('.avatar img').waitFor({ timeout: 10000 });
  await bob.getByRole('button', { name: 'Messages privés et groupes' }).click();
  await bob.locator('[data-conv="dm:alice@localhost"] .avatar img').waitFor();
  await bob.locator('[data-conv="dm:alice@localhost"]', { hasText: 'Alice Merveille' }).waitFor();
  await shot(bob, '19-avatars');
});
