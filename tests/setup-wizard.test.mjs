// First-run assistant (server/setup.go, client Setup.tsx) and the configurable password policy (server/password.go).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env;
before(async () => {
  env = await startEnv({ setup: true });
});
after(async () => env?.close());

const token = () => /Code d'installation : (\S+)/.exec(env.serverLog())?.[1];

test('assistant de premier lancement', async () => {
  const tok = token();
  assert.match(tok, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const cfg = await (await fetch(env.base + '/config.json')).json();
  assert.equal(cfg.setup, true);
  // nobody can grab the server meanwhile: sign-ups are closed and a wrong code is refused
  const bad = await fetch(env.base + '/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'AAAA-BBBB-CCCC', admin: { user: 'pirate', password: 'Tr3s-long-mot' } }) });
  assert.equal(bad.status, 403);

  const ctx = await env.browser.newContext();
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  await page.goto(env.base + '/?setup=' + tok);
  await page.getByRole('heading', { name: 'Configuration de Dissonance' }).waitFor();
  assert.equal(await page.inputValue('input[name=setup-token]'), tok);
  await page.getByRole('button', { name: 'Suivant' }).click();
  await page.fill('input[name=admin-user]', 'patronne');
  await page.fill('input[name=admin-password]', 'patronne123');
  await page.fill('input[name=admin-password2]', 'patronne123');
  await page.getByRole('button', { name: 'Suivant' }).click();
  await page.locator('.error', { hasText: /identifiant/ }).waitFor();
  await page.fill('input[name=admin-password]', 'Cheval-Agrafe-29');
  await page.fill('input[name=admin-password2]', 'Cheval-Agrafe-29');
  await page.getByRole('button', { name: 'Suivant' }).click();
  await page.locator('input[name=registration][value=invite]').check();
  await page.getByRole('button', { name: 'Suivant' }).click();
  await page.getByRole('button', { name: 'Suivant' }).click(); // no SMTP
  await page.selectOption('select[name=totp]', 'optional');
  await page.fill('input[name=password-min]', '10');
  await page.selectOption('select[name=password-classes]', '3');
  await page.getByRole('button', { name: 'Suivant' }).click();
  await page.locator('.setup-summary', { hasText: 'patronne@localhost' }).waitFor();
  await page.getByRole('button', { name: 'Terminer et se connecter' }).click();
  await page.waitForSelector('.app');
  await page.getByRole('button', { name: 'Administration du serveur' }).waitFor();
  assert.equal(new URL(page.url()).search, '');

  // done once: the code no longer works and the settings are in place
  const again = await fetch(env.base + '/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tok, admin: { user: 'x', password: 'Tr3s-long-mot' } }) });
  assert.notEqual(again.status, 200);
  const cfg2 = await (await fetch(env.base + '/config.json')).json();
  assert.equal(cfg2.setup, false);
  assert.equal(cfg2.passwordPolicy.min, 10);
  assert.equal(cfg2.passwordPolicy.classes, 3);
  const settings = await page.evaluate(() => window.xmppChatStore.admin.settings());
  assert.equal(settings.registration, 'invite');
  assert.equal(settings.extra.totp, 'optional');

  // the policy applies to the administration too
  const weak = await page.evaluate(() => window.xmppChatStore.admin.createUser('essai', 'abcdefghij').then(() => 'ok', (e) => e.text || e.message));
  assert.match(weak, /sortes de caractères/);
  const ok = await page.evaluate(() => window.xmppChatStore.admin.createUser('essai', 'Abcdefghi-7').then(() => 'ok', (e) => e.text || e.message));
  assert.equal(ok, 'ok');
});
