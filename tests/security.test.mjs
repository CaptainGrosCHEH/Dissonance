// Account security and anti-abuse: registration with a question or an invitation, reports
// handled by the administration, limits on failed logins, two-factor authentication (TOTP,
// remembered device, recovery codes), application passwords for native apps, password reset by
// e-mail (local SMTP server), audit log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { startEnv, sleep } from './helpers.mjs';

const c2sPort = 26000 + Math.floor(Math.random() * 2000);
let env, admin, bob, smtp, mails = [];
const shot = (page, name) => page.screenshot({ path: `/tmp/xmpp-ui-shots/${name}.png` }).catch(() => {});
async function page() {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 800 } });
  env.contexts.add(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('[page error]', e.message));
  return p;
}
async function register(p, user, extra = async () => {}) {
  await p.getByRole('button', { name: /S’inscrire/ }).click();
  await p.fill('input[name=user]', user);
  await p.fill('input[name=password]', `secret-${user}`);
  await extra(p);
  await p.getByRole('button', { name: 'Créer mon compte' }).click();
}
async function login(p, user, password = `secret-${user}`) {
  await p.fill('input[name=user]', user);
  await p.fill('input[name=password]', password);
  await p.getByRole('button', { name: 'Se connecter' }).click();
}
const nav = (p, label) => p.locator('.sidebar .side-scroll').getByRole('button', { name: label, exact: true }).click();
const b32 = (s) => {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of s.replace(/\s|=/g, '').toUpperCase()) bits += alpha.indexOf(c).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
};
function totp(secret, offset = 0) {
  const step = Math.floor(Date.now() / 30000) + offset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', b32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const words = { zéro: 0, un: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12 };
function solve(q) {
  const m = /Combien font (\S+) (plus|moins|fois) (\S+) \?/.exec(q);
  const a = words[m[1]], b = words[m[3]];
  return String(m[2] === 'plus' ? a + b : m[2] === 'moins' ? a - b : a * b);
}
// minimal SMTP server: keeps the messages
function startSMTP() {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      let data = false, buf = '', body = '';
      sock.write('220 test ESMTP\r\n');
      sock.on('data', (d) => {
        buf += d.toString();
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (data) {
            if (line === '.') {
              data = false;
              mails.push(body);
              sock.write('250 OK\r\n');
            } else body += line + '\n';
            continue;
          }
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 test\r\n');
          else if (cmd === 'DATA') (data = true, body = '', sock.write('354 go\r\n'));
          else if (cmd === 'QUIT') (sock.write('221 bye\r\n'), sock.end());
          else sock.write('250 OK\r\n');
        }
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
function native(args) {
  return new Promise((resolve) => {
    const p = spawn(process.env.PYTHON ?? 'python3', [join(import.meta.dirname, 'c2s_client.py'), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    const t = setTimeout(() => p.kill(), 15000);
    p.on('exit', () => (clearTimeout(t), resolve(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)))));
  });
}

before(async () => {
  smtp = await startSMTP();
  env = await startEnv({ args: ['-c2s', `127.0.0.1:${c2sPort}`, '-c2s-tls', ''] });
  admin = await page();
  await admin.goto(env.base + '/');
  await register(admin, 'admin'); // first account: administrator
  await admin.waitForSelector('.app');
  await admin.getByRole('button', { name: 'Administration du serveur' }).click();
});
after(async () => {
  await env?.close();
  smtp?.close();
});

test('inscription avec question anti-robots, puis sur invitation', async () => {
  await nav(admin, 'Sécurité et anti-abus');
  await admin.selectOption('select[name=registration]', 'captcha');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await admin.getByText('Paramètres enregistrés').waitFor();
  bob = await page();
  await bob.goto(env.base + '/');
  // wrong answer refused
  await register(bob, 'bob', async (p) => {
    await p.locator('input[name=captcha]').fill('999');
  });
  await bob.getByRole('alert').filter({ hasText: 'Réponse à la question incorrecte' }).waitFor();
  // a new question, the right answer
  const label = bob.locator('label', { has: bob.locator('input[name=captcha]') });
  await bob.waitForFunction(() => /Combien/.test(document.querySelector('input[name=captcha]')?.parentElement?.textContent ?? ''));
  const q = await label.textContent();
  await bob.locator('input[name=captcha]').fill(solve(q));
  await bob.getByRole('button', { name: 'Créer mon compte' }).click();
  await bob.waitForSelector('.app');

  // invitations only
  await admin.selectOption('select[name=registration]', 'invite');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await nav(admin, 'Invitations');
  await admin.fill('input[name=invite-note]', 'pour carol');
  await admin.getByRole('button', { name: 'Créer', exact: true }).click();
  const url = await admin.getByTestId('invite-url').textContent();
  const carol = await page();
  await carol.goto(env.base + '/');
  await carol.getByRole('button', { name: /invitation/ }).waitFor();
  await carol.goto(url.replace(/^https?:\/\/[^/]+/, env.base));
  await carol.getByRole('heading', { name: 'Créer un compte' }).waitFor();
  await carol.fill('input[name=user]', 'carol');
  await carol.fill('input[name=password]', 'secret-carol');
  await carol.getByRole('button', { name: 'Créer mon compte' }).click();
  await carol.waitForSelector('.app');
  // used up: nobody else
  const dave = await page();
  await dave.goto(url.replace(/^https?:\/\/[^/]+/, env.base));
  await dave.fill('input[name=user]', 'dave');
  await dave.fill('input[name=password]', 'secret-dave');
  await dave.getByRole('button', { name: 'Créer mon compte' }).click();
  await dave.getByRole('alert').filter({ hasText: 'invitation invalide' }).waitFor();
  await nav(admin, 'Comptes');
  await nav(admin, 'Invitations');
  await admin.locator('td', { hasText: 'carol' }).first().waitFor();
});

test('signalement d’un message, traité par l’administration (message supprimé)', async () => {
  await admin.getByRole('button', { name: 'Salons', exact: true }).click();
  const room = await admin.evaluate(() => window.xmppChatStore.createChannel('Accueil', ''));
  await admin.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.evaluate((r) => (window.xmppChatStore.encPref['room:' + r] = false), room);
  await bob.getByRole('button', { name: 'Salons', exact: true }).click();
  await bob.locator(`[data-conv="room:${room}"]`).click();
  await sleep(500);
  await admin.getByRole('textbox', { name: 'Message' }).fill('Achetez des montres pas chères sur spam.example');
  await admin.getByRole('textbox', { name: 'Message' }).press('Enter');
  const m = bob.locator('.msg', { hasText: 'montres pas chères' });
  await m.hover();
  await m.getByRole('button', { name: 'Signaler' }).click();
  await bob.locator('.modal').getByLabel('Précisions').fill('publicité');
  await bob.locator('.modal').getByRole('button', { name: 'Signaler' }).click();
  await bob.getByText('Signalement envoyé').waitFor();
  await admin.getByRole('button', { name: 'Administration du serveur' }).click();
  await nav(admin, 'Signalements');
  const card = admin.locator('.report-card').first();
  await card.getByText('montres pas chères').waitFor();
  await shot(admin, 'security-1-reports');
  await card.getByRole('button', { name: 'Supprimer le message' }).click();
  await bob.locator('.msg-text.retracted', { hasText: 'modération' }).waitFor();
  await nav(admin, 'Journal d’audit');
  await admin.locator('td', { hasText: 'signalement traité' }).waitFor();
});

test('trop d’échecs de connexion : connexions refusées un moment', async () => {
  await nav(admin, 'Sécurité et anti-abus');
  await admin.fill('input[name=login-failures]', '3');
  await admin.selectOption('select[name=registration]', 'open');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await admin.getByText('Paramètres enregistrés').last().waitFor();
  const p = await page();
  await p.goto(env.base + '/');
  for (let i = 0; i < 3; i++) {
    await login(p, 'carol', 'mauvais');
    await p.getByRole('alert').filter({ hasText: 'incorrect' }).waitFor();
    await p.waitForFunction(() => window.xmppChatStore.status === 'login');
    await sleep(300);
  }
  await login(p, 'carol', 'secret-carol');
  await p.getByRole('alert').filter({ hasText: 'Trop d’essais' }).waitFor();
  await admin.fill('input[name=login-failures]', '0');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
});

test('double authentification : activation, connexion avec code, appareil de confiance, mot de passe d’application', async () => {
  await bob.getByRole('button', { name: 'Paramètres' }).first().click();
  await bob.locator('.modal').getByRole('button', { name: 'Gérer' }).click();
  await bob.getByRole('button', { name: 'Activer la double authentification' }).click();
  await bob.locator('svg.qr').waitFor();
  const secret = (await bob.getByTestId('totp-secret').textContent()).replace(/\s/g, '');
  await bob.getByLabel('Code affiché').fill('000000');
  await bob.getByRole('button', { name: 'Activer', exact: true }).click();
  await bob.locator('.modal .error').waitFor();
  await bob.getByLabel('Code affiché').fill(totp(secret));
  await bob.getByRole('button', { name: 'Activer', exact: true }).click();
  const codes = (await bob.getByTestId('recovery-codes').textContent()).split('\n');
  assert.equal(codes.length, 10);
  await shot(bob, 'security-2-recovery');
  await bob.getByRole('button', { name: 'J’ai noté les codes' }).click();
  // application password for a native app
  await bob.getByLabel('Nom de l’application').fill('Téléphone');
  await bob.getByRole('button', { name: 'Créer un mot de passe' }).click();
  const appPw = await bob.getByTestId('app-password').textContent();
  await shot(bob, 'security-3-panel');

  // login in a new browser: code asked, wrong then right, device remembered
  const p = await page();
  await p.goto(env.base + '/');
  await login(p, 'bob');
  await p.getByRole('heading', { name: 'Double authentification' }).waitFor();
  await p.fill('input[name=otp]', '123456');
  await p.getByRole('button', { name: 'Valider' }).click();
  await p.getByRole('alert').filter({ hasText: 'Code incorrect' }).waitFor();
  await sleep(31000 - (Date.now() % 30000)); // the code used to activate is not accepted again: next period
  await p.fill('input[name=otp]', totp(secret));
  await p.getByLabel(/Faire confiance/).check();
  await p.getByRole('button', { name: 'Valider' }).click();
  await p.waitForSelector('.app');
  await p.reload();
  await p.waitForSelector('.app'); // remembered: no code
  // a recovery code works once
  const q = await page();
  await q.goto(env.base + '/');
  await login(q, 'bob');
  await q.fill('input[name=otp]', codes[0]);
  await q.getByRole('button', { name: 'Valider' }).click();
  await q.waitForSelector('.app');

  // native app: the account password is not enough, the application password is
  const withPw = await native(['bob@localhost', 'secret-bob', '127.0.0.1', String(c2sPort), 'starttls', '-', '-', '-']);
  assert.ok(!withPw.find((e) => e.event === 'session'), JSON.stringify(withPw));
  const withApp = await native(['bob@localhost', appPw, '127.0.0.1', String(c2sPort), 'starttls', '-', '-', '-']);
  assert.ok(withApp.find((e) => e.event === 'session'), JSON.stringify(withApp));

  // administration: 2FA shown, connections listed
  await nav(admin, 'Comptes');
  await admin.locator('tr[data-user="bob"] .tag', { hasText: '2FA' }).waitFor();
  await nav(admin, 'Connexions');
  await admin.locator('tr[data-session="bob"]').first().waitFor();
});

test('mot de passe oublié : lien reçu par e-mail', async () => {
  await nav(admin, 'E-mail');
  await admin.fill('input[name=smtp-host]', '127.0.0.1');
  await admin.fill('input[name=smtp-port]', String(smtp.address().port));
  await admin.selectOption('select[name=smtp-tls]', 'none');
  await admin.fill('input[name=smtp-from]', 'Chat <noreply@localhost>');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await admin.getByText('Paramètres enregistrés').last().waitFor();
  await admin.fill('input[name=test-to]', 'admin@example.org');
  await admin.getByRole('button', { name: 'Envoyer un e-mail d’essai' }).click();
  await admin.getByText('E-mail d’essai envoyé').waitFor();
  assert.ok(mails.some((m) => m.includes('fonctionne')));

  const carol = await page();
  await carol.goto(env.base + '/');
  await login(carol, 'carol');
  await carol.waitForSelector('.app');
  // the address receives reset links: changing it needs the current password
  const refused = await carol.evaluate(() => window.xmppChatStore.accountClient.setEmail('pirate@example.org', 'faux').then(() => 'ok', (e) => String(e.message ?? e)));
  assert.match(refused, /not-authorized|incorrect/);
  await carol.evaluate(() => window.xmppChatStore.accountClient.setEmail('carol@example.org', 'secret-carol'));
  await carol.close();

  const p = await page();
  await p.goto(env.base + '/');
  await p.getByRole('button', { name: 'Mot de passe oublié ?' }).click();
  await p.fill('input[name=user]', 'carol');
  await p.getByRole('button', { name: 'Envoyer le lien' }).click();
  await p.getByText('un lien vient d’y être envoyé').waitFor();
  for (let i = 0; i < 50 && !mails.some((m) => m.includes('reset=')); i++) await sleep(100);
  const link = /https?:\/\/\S+reset=\S+/.exec(mails.find((m) => m.includes('reset=')))[0];
  await p.goto(env.base + '/?' + link.split('?')[1]);
  await p.getByLabel('Nouveau mot de passe').fill('nouveau-secret');
  await p.getByLabel('Confirmation').fill('nouveau-secret');
  await p.getByRole('button', { name: 'Enregistrer' }).click();
  await p.getByText('Mot de passe changé pour carol').waitFor();
  await p.getByRole('button', { name: 'Se connecter' }).click();
  await login(p, 'carol', 'nouveau-secret');
  await p.waitForSelector('.app');
});
