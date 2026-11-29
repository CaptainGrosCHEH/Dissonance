// Server administration from the web app (account given with -admins).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, admin, bob;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
async function openApp() {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 760 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  page.on('dialog', (d) => d.accept(page.nextPrompt ?? undefined));
  await page.goto(env.base + '/');
  return page;
}
async function register(page, user, pw = `secret-${user}`) {
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', pw);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
}
async function login(page, user, pw) {
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', pw);
  await page.getByRole('button', { name: 'Se connecter' }).click();
}
const nav = (p, label) => p.locator('.sidebar .side-scroll').getByRole('button', { name: label, exact: true }).click();

before(async () => {
  env = await startEnv({ args: ['-admins', 'admin'] });
  admin = await openApp();
  bob = await openApp();
  await register(admin, 'admin');
  await register(bob, 'bob');
});
after(async () => env?.close());

test('section Administration visible uniquement pour les administrateurs ; tableau de bord', async () => {
  await admin.getByRole('button', { name: 'Administration du serveur' }).waitFor();
  assert.equal(await bob.getByRole('button', { name: 'Administration du serveur' }).count(), 0);
  // a non-admin is refused by the server too
  const refused = await bob.evaluate(() => window.xmppChatStore.admin.stats().then(() => 'ok', (e) => e.condition));
  assert.equal(refused, 'forbidden');
  await admin.getByRole('button', { name: 'Administration du serveur' }).click();
  await admin.locator('.stat-card[data-stat="Comptes"] .stat-value', { hasText: '2' }).waitFor();
  await admin.locator('.stat-card[data-stat="En ligne"] .stat-value', { hasText: '2' }).waitFor();
  await shot(admin, 'admin-1-tableau-de-bord');
});

test('comptes : créer, changer le mot de passe, suspendre, déconnecter, supprimer', async () => {
  await nav(admin, 'Comptes');
  await admin.fill('input[name=new-user]', 'carol');
  await admin.fill('input[name=new-password]', 'Carotte-sauvage-1');
  await admin.getByRole('button', { name: 'Créer', exact: true }).click();
  await admin.locator('tr[data-user="carol"]').waitFor();
  // carol can log in with that password
  const carol = await openApp();
  await login(carol, 'carol', 'Carotte-sauvage-1');
  await carol.waitForSelector('.app');
  await admin.getByRole('button', { name: 'Actualiser' }).count(); // (no-op)
  // new password
  admin.nextPrompt = 'nouveau-mdp';
  await admin.locator('tr[data-user="carol"]').getByRole('button', { name: 'Mot de passe' }).click();
  await admin.getByText('Mot de passe changé').waitFor();
  // suspend: carol is disconnected and cannot log in any more
  await admin.locator('tr[data-user="carol"]').getByRole('button', { name: 'Suspendre' }).click();
  await admin.locator('tr[data-user="carol"] .tag.red', { hasText: 'suspendu' }).waitFor();
  await carol.waitForFunction(() => window.xmppChatStore.status !== 'online', null, { timeout: 8000 });
  const c2 = await openApp();
  await login(c2, 'carol', 'nouveau-mdp');
  await c2.getByText('Ce compte a été suspendu par un administrateur').first().waitFor({ timeout: 8000 });
  await admin.locator('tr[data-user="carol"]').getByRole('button', { name: 'Réactiver' }).click();
  await admin.locator('tr[data-user="carol"] .tag.red').waitFor({ state: 'detached' });
  const c3 = await openApp();
  await login(c3, 'carol', 'nouveau-mdp');
  await c3.waitForSelector('.app');
  // kick
  await admin.getByPlaceholder('Rechercher un compte').fill('car');
  await admin.locator('tr[data-user="carol"]').getByRole('button', { name: 'Déconnecter' }).click();
  await admin.getByText('Déconnecté', { exact: true }).waitFor();
  // delete
  await admin.locator('tr[data-user="carol"]').getByRole('button', { name: 'Supprimer' }).click();
  await admin.locator('tr[data-user="carol"]').waitFor({ state: 'detached' });
  assert.equal(await admin.evaluate(() => window.xmppChatStore.admin.users('carol').then((r) => r.total)), 0);
  await admin.getByPlaceholder('Rechercher un compte').fill('');
  await admin.locator('tr[data-user="bob"]').waitFor();
  await shot(admin, 'admin-2-comptes');
});

test('administrateur supplémentaire et inscriptions fermées', async () => {
  await admin.locator('tr[data-user="bob"]').getByRole('button', { name: 'Rendre admin' }).click();
  await admin.locator('tr[data-user="bob"] .tag', { hasText: 'admin' }).waitFor();
  await bob.reload();
  await bob.waitForSelector('.app');
  await bob.getByRole('button', { name: 'Administration du serveur' }).waitFor({ timeout: 8000 });
  await admin.locator('tr[data-user="bob"]').getByRole('button', { name: 'Retirer admin' }).click();

  await nav(admin, 'Sécurité et anti-abus');
  await admin.selectOption('select[name=registration]', 'closed');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await admin.getByText('Paramètres enregistrés').waitFor();
  await nav(admin, 'Paramètres généraux');
  await admin.fill('textarea[name=motd]', 'Bienvenue sur le serveur de test');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await admin.getByText('Paramètres enregistrés').last().waitFor();
  const res = await fetch(env.base + '/config.json').then((r) => r.json());
  assert.equal(res.registration, false);
  // registration refused, message of the day at login
  const p = await openApp();
  await p.getByText('Inscriptions fermées').waitFor();
  assert.equal(await p.getByRole('button', { name: /S’inscrire/ }).count(), 0);
  await login(p, 'bob', 'secret-bob');
  await p.locator('.announce-bar', { hasText: 'Bienvenue sur le serveur de test' }).waitFor();
});

test('salons : liste, type, suppression', async () => {
  const room = await bob.evaluate(() => window.xmppChatStore.createChannel('Discussion', ''));
  await nav(admin, 'Salons et groupes');
  const row = admin.locator(`tr[data-room="${room.split('@')[0]}"]`);
  await row.waitFor();
  await row.getByRole('button', { name: 'En vocal' }).click();
  await row.locator('td', { hasText: 'Vocal' }).first().waitFor();
  await bob.waitForFunction((r) => window.xmppChatStore.rooms.get(r)?.voice === true, room, { timeout: 8000 });
  await row.getByRole('button', { name: 'Supprimer' }).click();
  await row.waitFor({ state: 'detached' });
  await bob.waitForFunction((r) => !window.xmppChatStore.rooms.has(r), room, { timeout: 8000 });
});

test('annonce à tout le monde, journal, sauvegarde', async () => {
  await nav(admin, 'Annonce');
  await admin.fill('textarea[name=announce]', 'Maintenance ce soir à 22 h');
  await admin.getByRole('button', { name: 'Envoyer à tout le monde' }).click();
  await admin.getByText(/Annonce envoyée à 2 compte/).waitFor();
  await bob.locator('.announce-bar', { hasText: 'Maintenance ce soir à 22 h' }).waitFor();
  await nav(admin, 'Journal du serveur');
  await admin.locator('.admin-logs', { hasText: 'annonce envoyée' }).waitFor();
  await nav(admin, 'Sauvegarde');
  const dl = admin.waitForEvent('download');
  await admin.getByRole('button', { name: 'Télécharger la sauvegarde' }).click();
  const file = await (await dl).path();
  const { readFileSync } = await import('node:fs');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(data.users.admin && data.users.bob && !data.users.carol);
  assert.equal(data.settings.registration, 'closed');
  await shot(admin, 'admin-3-sauvegarde');
});
