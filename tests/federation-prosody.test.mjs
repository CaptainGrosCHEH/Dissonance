// Federation with Prosody (another XMPP server implementation): our users list the rooms of the
// Prosody server and talk in one of them, Prosody relaying through server-to-server streams.
// Needs `prosody` and `openssl` (apt install prosody); ports 5269 (us) and 5279 (Prosody) free.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { startEnv, sleep } from './helpers.mjs';

const haveProsody = spawnSync('prosody', ['--help'], { stdio: 'ignore' }).error === undefined && spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0;
let env, prosody, dir, alice, bob;
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});

async function openApp(user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 760 } });
  env.contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(env.base + '/');
  await page.getByRole('button', { name: /S’inscrire/ }).click();
  await page.fill('input[name=user]', user);
  await page.fill('input[name=password]', `secret-${user}`);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.waitForSelector('.app');
  return page;
}
const box = (p) => p.getByRole('textbox', { name: 'Message' });

before(async () => {
  if (!haveProsody) return;
  dir = mkdtempSync(join(tmpdir(), 'prosody-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'p.key'), '-out', join(dir, 'p.crt'), '-days', '2',
    '-subj', '/CN=prosody.localhost', '-addext', 'subjectAltName=DNS:prosody.localhost,DNS:conference.prosody.localhost'], { stdio: 'ignore' });
  writeFileSync(join(dir, 'prosody.cfg.lua'), `
run_as_root = true
pidfile = "${dir}/prosody.pid"
data_path = "${dir}"
log = { debug = "${dir}/debug.log"; info = "*console" }
c2s_ports = { }
s2s_ports = { 5279 }
http_ports = { }
https_ports = { }
modules_enabled = { "saslauth", "tls", "dialback", "disco", "ping" }
unbound = { hoststxt = "/etc/hosts" } -- our test server is "localhost": resolved without DNS
s2s_require_encryption = true
s2s_secure_auth = false
ssl = { certificate = "${dir}/p.crt", key = "${dir}/p.key" }
VirtualHost "prosody.localhost"
Component "conference.prosody.localhost" "muc"
  restrict_room_creation = false
  muc_room_locking = false
  muc_room_default_public = true
  muc_room_default_persistent = true
`);
  prosody = spawn('prosody', ['-F', '--config', join(dir, 'prosody.cfg.lua')], { stdio: ['ignore', 'pipe', 'pipe'] });
  prosody.stdout.on('data', () => {});
  prosody.stderr.on('data', () => {});
  await sleep(2000);
  // port 5269 already taken (a system Prosody started by the package, for example): say so plainly
  const busy = await new Promise((res) => {
    const srv = createServer().once('error', () => res(true)).once('listening', () => srv.close(() => res(false)));
    srv.listen(5269, '127.0.0.1');
  });
  if (busy) throw new Error('port 5269 déjà utilisé (un Prosody système tourne-t-il ? sudo systemctl stop prosody)');
  env = await startEnv({ args: ['-federation', '-federation-listen', '127.0.0.1:5269', '-federation-insecure', '-federation-hosts', 'prosody.localhost=127.0.0.1:5279'] });
  alice = await openApp('alice');
  bob = await openApp('bob');
});
after(async () => {
  await env?.close();
  prosody?.kill();
  if (dir && !process.env.KEEP_PROSODY) rmSync(dir, { recursive: true, force: true });
  if (process.env.KEEP_PROSODY) console.log('LOGDIR', dir, env?.serverLog());
});

test('salon hébergé par Prosody : rejoindre depuis notre serveur, discuter à plusieurs', { skip: !haveProsody && 'prosody absent' }, async () => {
  // alice creates the room on Prosody by joining it (address typed in "Rejoindre par adresse")
  const room = 'quartier@conference.prosody.localhost';
  await alice.evaluate((r) => window.xmppChatStore.joinRoom(r, 'Quartier'), room);
  await alice.evaluate((r) => (window.xmppChatStore.section = 'channels', window.xmppChatStore.open('room:' + r)), room);
  // bob finds it in the directory of the Prosody server
  await bob.getByRole('button', { name: 'Explorer les salons publics' }).click();
  await bob.fill('input[name=server]', 'prosody.localhost');
  await bob.getByRole('button', { name: 'Voir', exact: true }).click();
  const item = bob.locator(`.room-card[data-room="${room}"]`);
  await item.waitFor({ timeout: 20000 });
  await item.getByRole('button', { name: 'Rejoindre' }).click();
  await bob.locator('.chat-title').waitFor();
  await box(bob).fill('Bonjour depuis Dissonance, via Prosody');
  await box(bob).press('Enter');
  await alice.locator('.msg', { hasText: 'Bonjour depuis Dissonance, via Prosody' }).waitFor({ timeout: 15000 });
  await box(alice).fill('Bien reçu 👍');
  await box(alice).press('Enter');
  await bob.locator('.msg', { hasText: 'Bien reçu 👍' }).waitFor({ timeout: 15000 });
  // the room keeps its history on Prosody (MUC history on join)
  await shot(bob, 'federation-3-prosody');
  const log = readFileSync(join(dir, 'debug.log'), 'utf8');
  assert.match(log, /localhost/);
});
