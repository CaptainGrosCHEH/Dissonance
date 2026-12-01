// Groups and permissions (ACL): groups with rights, rules per category and per room.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, alice, bob, carol, annonces, secret, jeux, vocal;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
async function openApp(user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 860 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
  await page.getByRole('button', { name: 'Salons', exact: true }).click();
  return page;
}
before(async () => {
  env = await startEnv();
  alice = await openApp('alice'); // administrator
  bob = await openApp('bob');
  carol = await openApp('carol');
  [annonces, secret, jeux, vocal] = await alice.evaluate(async () => {
    const s = window.xmppChatStore;
    return [await s.createChannel('Annonces', ''), await s.createChannel('Secret', ''), await s.createChannel('Jeux', '', false, 'Loisirs'), await s.createChannel('Vocal', '', true)];
  });
  for (const p of [alice, bob, carol]) await p.evaluate((rs) => rs.forEach((r) => (window.xmppChatStore.encPref['room:' + r] = false)), [annonces, secret, jeux]);
});
after(async () => env?.close());

test('groupe créé dans l’administration, avec des membres', async () => {
  await alice.getByRole('button', { name: 'Administration du serveur' }).click();
  await alice.locator('.side-scroll').getByRole('button', { name: 'Groupes et permissions', exact: true }).click();
  await alice.locator('.role-card[data-role="Tout le monde"]').waitFor();
  await alice.getByRole('button', { name: 'Nouveau groupe' }).click();
  await alice.fill('input[name=role-name]', 'VIP');
  await alice.locator('input[name=perm-create_rooms]').check();
  await alice.getByRole('button', { name: 'Enregistrer' }).click();
  await alice.locator('.role-card[data-role="VIP"]').waitFor();
  await alice.getByLabel('Ajouter au groupe VIP').fill('bob');
  await alice.locator('.role-card[data-role="VIP"]').getByRole('button', { name: 'Ajouter' }).click();
  await alice.locator('.role-card[data-role="VIP"] .tag', { hasText: 'bob' }).waitFor();
  await shot(alice, 'acl-1-groupes');
});

test('salon d’annonces : tout le monde lit, seuls les VIP écrivent', async () => {
  await alice.evaluate((r) => (window.xmppChatStore.section = 'channels', window.xmppChatStore.open('room:' + r)), annonces);
  await alice.getByRole('button', { name: 'Paramètres du salon' }).first().click();
  await alice.locator('.perm-section summary').click();
  await alice.selectOption('select[name="acl-everyone-send"]', 'deny');
  await alice.selectOption('select[name="acl-' + (await alice.evaluate(async () => (await window.xmppChatStore.admin.roles()).roles.find((r) => r.name === 'VIP').id)) + '-send"]', 'allow');
  await shot(alice, 'acl-2-salon');
  await alice.getByRole('button', { name: 'Enregistrer les permissions' }).click();
  await alice.keyboard.press('Escape');
  // carol: read only
  await carol.evaluate((r) => window.xmppChatStore.refreshRoomInfo(r), annonces);
  await carol.locator(`[data-conv="room:${annonces}"]`).click();
  await carol.getByText('Vous n’avez pas la permission d’écrire dans ce salon.').waitFor();
  const refused = await carol.evaluate((r) => window.xmppChatStore.client.conn.sendRaw(`<message xmlns="jabber:client" to="${r}" type="groupchat" id="c1"><body>Je force</body></message>`), annonces);
  void refused;
  // bob (VIP) writes
  await bob.evaluate((r) => window.xmppChatStore.refreshRoomInfo(r), annonces);
  await bob.locator(`[data-conv="room:${annonces}"]`).click();
  await bob.getByRole('textbox', { name: 'Message' }).fill('Message VIP');
  await bob.getByRole('textbox', { name: 'Message' }).press('Enter');
  await carol.locator('.msg', { hasText: 'Message VIP' }).waitFor();
  await sleep(300);
  assert.equal(await bob.locator('.msg', { hasText: 'Je force' }).count(), 0);
});

test('salon caché : invisible et fermé pour ceux qui n’y ont pas accès', async () => {
  const vip = await alice.evaluate(async () => (await window.xmppChatStore.admin.roles()).roles.find((r) => r.name === 'VIP').id);
  await alice.evaluate(([r, vip]) => window.xmppChatStore.muc.setACL({ room: r }, [{ group: 'everyone', perm: 'view', value: 'deny' }, { group: vip, perm: 'view', value: 'allow' }]), [secret, vip]);
  await carol.locator(`[data-conv="room:${secret}"]`).waitFor({ state: 'detached' });
  await bob.locator(`[data-conv="room:${secret}"]`).waitFor();
  const err = await carol.evaluate((r) => window.xmppChatStore.joinRoom(r).then(() => 'ok', (e) => e.text || e.condition), secret);
  assert.match(err, /pas accès/);
  // bob leaves the group: he is taken out of the room
  await alice.evaluate(() => window.xmppChatStore.admin.assignRole('bob', '', true));
  await bob.locator(`[data-conv="room:${secret}"]`).waitFor({ state: 'detached' });
});

test('catégorie : pas de fichiers ; vocal refusé', async () => {
  await alice.evaluate(() => window.xmppChatStore.muc.setACL({ category: 'Loisirs' }, [{ group: 'everyone', perm: 'attach', value: 'deny' }]));
  await carol.evaluate((r) => window.xmppChatStore.refreshRoomInfo(r), jeux);
  await carol.locator(`[data-conv="room:${jeux}"]`).click();
  await carol.getByRole('textbox', { name: 'Message' }).waitFor();
  assert.equal(await carol.getByRole('button', { name: 'Joindre un fichier' }).count(), 0);
  // menu ⋯ of the category opens its permissions
  await alice.getByRole('button', { name: 'Salons', exact: true }).click();
  await alice.locator('.category[data-category="cat-Loisirs"] h3').hover();
  await alice.getByRole('button', { name: 'Gérer la catégorie Loisirs' }).click();
  await alice.getByRole('menuitem', { name: 'Permissions' }).click();
  assert.equal(await alice.inputValue('select[name="acl-everyone-attach"]'), 'deny');
  await alice.keyboard.press('Escape');
  // voice
  await alice.evaluate((r) => window.xmppChatStore.muc.setACL({ room: r }, [{ group: 'everyone', perm: 'voice', value: 'deny' }]), vocal);
  const err = await carol.evaluate((r) => window.xmppChatStore.group.join(r, { mode: 'relay' }).then(() => 'ok', (e) => e.text || e.condition), vocal);
  assert.match(err, /permission de rejoindre ce vocal/);
});
