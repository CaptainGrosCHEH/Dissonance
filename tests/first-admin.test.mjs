// The very first account created on a new server becomes its administrator (no -admins needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env;
before(async () => {
  env = await startEnv();
});
after(async () => env?.close());

async function register(user) {
  const ctx = await env.browser.newContext();
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
  return page;
}

test('premier compte administrateur, les suivants non', async () => {
  const first = await register('patron');
  await first.getByRole('button', { name: 'Administration du serveur' }).waitFor();
  const second = await register('invite');
  await second.waitForTimeout(1500);
  assert.equal(await second.getByRole('button', { name: 'Administration du serveur' }).count(), 0);
  assert.equal(await second.evaluate(() => window.xmppChatStore.admin.stats().then(() => 'ok', (e) => e.condition)), 'forbidden');
  // the first one can hand the role to others
  await first.getByRole('button', { name: 'Administration du serveur' }).click();
  await first.locator('.side-scroll').getByRole('button', { name: 'Comptes', exact: true }).click();
  await first.locator('tr[data-user="patron"] .tag', { hasText: 'admin' }).waitFor();
  await first.locator('tr[data-user="invite"]').getByRole('button', { name: 'Rendre admin' }).click();
  await first.locator('tr[data-user="invite"] .tag', { hasText: 'admin' }).waitFor();
});
