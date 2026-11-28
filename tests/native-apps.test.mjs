// Native XMPP applications over TCP (port 5222 STARTTLS, 5223 direct TLS), here slixmpp, talk
// with people using the web app.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { startEnv } from './helpers.mjs';

const port = 25000 + Math.floor(Math.random() * 2000);
let env, bob;
async function openApp(user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 760 } });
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
function native(args) {
  return new Promise((resolve) => {
    const p = spawn(process.env.PYTHON ?? 'python3', [join(import.meta.dirname, 'c2s_client.py'), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => p.kill(), 20000);
    p.on('exit', () => (clearTimeout(t), resolve({ events: out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)), err })));
  });
}
before(async () => {
  env = await startEnv({ args: ['-c2s', `127.0.0.1:${port}`, '-c2s-tls', `127.0.0.1:${port + 1}`] });
  bob = await openApp('bob');
  const alice = await openApp('alice');
  await alice.close();
});
after(async () => env?.close());

test('STARTTLS (5222) : connexion, message vers l’application web et réponse', async () => {
  const run = native(['alice@localhost', 'secret-alice', '127.0.0.1', String(port), 'starttls', 'bob@localhost', 'Bonjour depuis une appli native', 'réponse']);
  await bob.locator('[data-conv="dm:alice@localhost"]').click({ timeout: 15000 });
  await bob.locator('.msg-text', { hasText: 'Bonjour depuis une appli native' }).waitFor();
  const box = bob.getByRole('textbox', { name: 'Message' });
  await box.fill('Bien reçu, voici la réponse');
  await box.press('Enter');
  const { events, err } = await run;
  assert.ok(events.find((e) => e.event === 'session'), err);
  assert.ok(events.find((e) => e.event === 'message' && e.body.includes('voici la réponse')), JSON.stringify(events) + err);
});

test('TLS direct (5223) et mauvais mot de passe refusé', async () => {
  const ok = await native(['alice@localhost', 'secret-alice', '127.0.0.1', String(port + 1), 'direct', 'bob@localhost', 'via TLS direct', '-']);
  assert.ok(ok.events.find((e) => e.event === 'sent'), ok.err);
  await bob.locator('.msg-text', { hasText: 'via TLS direct' }).waitFor();
  const bad = await native(['alice@localhost', 'faux', '127.0.0.1', String(port), 'starttls', '-', '-', '-']);
  assert.ok(bad.events.find((e) => e.event === 'failed_auth'), JSON.stringify(bad.events) + bad.err);
});
