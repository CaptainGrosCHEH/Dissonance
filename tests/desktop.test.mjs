// Desktop application (desktop/, Electron): first launch, the server's page in the window,
// links to other sites kept out, the push-to-talk bridge. Skipped when desktop/node_modules is missing
// (cd desktop && npm install).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startEnv } from './helpers.mjs';

const pw = await import('playwright').catch(() => import('/opt/npm-tools/node_modules/playwright/index.mjs'));
const root = new URL('..', import.meta.url).pathname;
const electronBin = join(root, 'desktop', 'node_modules', 'electron', 'dist', 'electron');
const skip = !existsSync(electronBin) || !process.env.DISPLAY ? 'Electron absent (cd desktop && npm install) ou pas d’écran (xvfb-run)' : false;

let env, app, home;
before(async () => {
  if (skip) return;
  env = await startEnv();
  home = mkdtempSync(join(tmpdir(), 'dissonance-desktop-'));
  app = await pw._electron.launch({
    executablePath: electronBin,
    args: [join(root, 'desktop'), '--no-sandbox'],
    env: { ...process.env, XDG_CONFIG_HOME: home, HOME: home, BROWSER: 'true' }, // links "opened in the browser": nothing launched
  });
});
after(async () => {
  // quit for real (closing the window only hides it in the notification area)
  if (app) await Promise.race([Promise.all([app.waitForEvent('close'), app.evaluate(({ app }) => app.quit()).catch(() => {})]), new Promise((r) => setTimeout(r, 5000))]);
  await env?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

test('premier lancement : adresse du serveur, puis l’application web', { skip }, async () => {
  const win = await app.firstWindow();
  await win.waitForSelector('#url');
  await win.fill('#url', 'http://127.0.0.1:1'); // nobody there
  await win.click('#go');
  await win.locator('#error', { hasText: 'Aucun serveur Dissonance' }).waitFor();
  win.once('dialog', (d) => d.accept()); // http:// asks for a confirmation
  await win.fill('#url', env.base);
  await win.click('#go');
  await win.waitForURL(env.base + '/');
  await win.getByRole('button', { name: /S’inscrire/ }).waitFor();
  assert.equal(await win.evaluate(() => typeof window.dissonanceDesktop?.setPttKey), 'function');
  assert.equal(await win.evaluate(() => typeof window.setup), 'undefined');
  assert.equal(await win.evaluate(() => typeof require), 'undefined');
  await win.screenshot({ path: '/tmp/xmpp-ui-shots/desktop-1.png' }).catch(() => {});
});

test('liens externes hors de la fenêtre, appuyer-pour-parler relayé', { skip }, async () => {
  const win = await app.firstWindow();
  // navigating to another site is refused (it would open in the usual browser)
  await win.evaluate(() => { location.href = 'https://example.org/'; });
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(new URL(win.url()).origin, new URL(env.base).origin);
  // the main process sends the key presses to the page
  await win.evaluate(() => { window.__ptt = []; window.dissonanceDesktop.onPtt((d) => window.__ptt.push(d)); });
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.webContents.send('ptt', true);
    w.webContents.send('ptt', false);
  });
  await win.waitForFunction(() => window.__ptt.join() === 'true,false');
  // the configuration is kept for the next start
  const dir = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.ok(dir.startsWith(home), dir);
  assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).server, env.base + '/');
});
