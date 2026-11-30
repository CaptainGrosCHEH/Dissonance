// Long pages scroll inside their panel (the window itself never scrolls): administration pages
// taller than the screen must be reachable to the bottom.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env, page;
before(async () => {
  env = await startEnv();
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 650 } });
  env.contexts.add(ctx);
  page = await ctx.newPage();
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', 'alice');
  await page.fill('input[name=password]', 'secret-alice');
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
  await page.getByRole('button', { name: 'Administration du serveur' }).click();
});
after(async () => env?.close());

for (const name of ['Sécurité et anti-abus', 'Modération automatique', 'Paramètres généraux', 'E-mail']) {
  test(`page « ${name} » : défilement jusqu’en bas`, async () => {
    await page.locator('.side-scroll').getByRole('button', { name, exact: true }).click();
    await page.waitForSelector('.admin-body form');
    const m = await page.evaluate(() => {
      const b = document.querySelector('.admin-body');
      return { client: b.clientHeight, scroll: b.scrollHeight, win: innerHeight };
    });
    assert.ok(m.client <= m.win, `le panneau dépasse de la fenêtre : ${JSON.stringify(m)}`);
    const save = page.locator('.admin-body').getByRole('button', { name: 'Enregistrer' }).last();
    await save.scrollIntoViewIfNeeded();
    const box = await save.boundingBox();
    assert.ok(box && box.y + box.height <= m.win, 'bouton Enregistrer hors de l’écran');
  });
}
