// Confirmation of the e-mail address at sign-up (Administration → Sécurité et anti-abus).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startEnv, sleep } from './helpers.mjs';

let env, admin, smtp, mails = [];
async function page() {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 800 } });
  env.contexts.add(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('[page error]', e.message));
  await p.goto(env.base + '/');
  return p;
}
async function register(p, user, email) {
  await p.getByRole('button', { name: /S’inscrire/ }).click();
  await p.fill('input[name=user]', user);
  await p.fill('input[name=password]', `secret-${user}`);
  if (email !== undefined) await p.fill('input[name=email]', email);
  await p.getByRole('button', { name: 'Créer mon compte' }).click();
}
async function login(p, user) {
  await p.fill('input[name=user]', user);
  await p.fill('input[name=password]', `secret-${user}`);
  await p.getByRole('button', { name: 'Se connecter' }).click();
}
const linkFor = async (to, after = 0) => {
  for (let i = 0; i < 50; i++) {
    const m = mails.slice(after).find((x) => x.includes('verify=') && x.includes(to));
    if (m) return /https?:\/\/\S+verify=\S+/.exec(m)[0];
    await sleep(100);
  }
  throw new Error('pas de lien pour ' + to);
};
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

before(async () => {
  smtp = await startSMTP();
  env = await startEnv();
  admin = await page();
  await register(admin, 'admin'); // first account: administrator, before the option
  await admin.waitForSelector('.app');
});
after(async () => {
  await env?.close();
  smtp?.close();
});

test('option refusée tant que l’envoi d’e-mails n’est pas configuré, puis activée', async () => {
  const refused = await admin.evaluate(() => window.xmppChatStore.admin.saveSettings({ extra: { email_verification: 'required' } }).then(() => 'ok', (e) => e.text));
  assert.match(refused, /envoi d’e-mails/);
  await admin.evaluate((port) => window.xmppChatStore.admin.saveSettings({ extra: { smtp_host: '127.0.0.1', smtp_port: String(port), smtp_tls: 'none', smtp_from: 'Chat <noreply@localhost>' } }), smtp.address().port);
  // through the administration page
  await admin.getByRole('button', { name: 'Administration du serveur' }).click();
  await admin.locator('[data-admin-page=security]').click();
  await admin.selectOption('select[name=email-verification]', 'required');
  await admin.fill('textarea[name=email-domains]', 'exemple.fr');
  await admin.getByRole('button', { name: 'Enregistrer' }).click();
  await admin.getByText('Paramètres enregistrés').last().waitFor();
  await admin.locator('fieldset').first().evaluate((e) => e.scrollIntoView());
  await admin.screenshot({ path: '/tmp/xmpp-ui-shots/verif-1-admin.png' });
  const cfg = await (await fetch(env.base + '/config.json')).json();
  assert.equal(cfg.emailVerification, true);
});

test('inscription : adresse demandée, lien reçu, connexion refusée avant confirmation, puis acceptée', async () => {
  const p = await page();
  // domain not allowed
  await register(p, 'dora', 'dora@ailleurs.org');
  await p.getByText('réservées à certaines adresses').waitFor();
  // good address: account created, waiting
  const before = mails.length;
  await p.fill('input[name=email]', 'Dora@exemple.fr');
  await p.getByRole('button', { name: 'Créer mon compte' }).click();
  await p.getByText('Compte créé ! Un lien de confirmation a été envoyé à D…a@exemple.fr').waitFor();
  await p.screenshot({ path: '/tmp/xmpp-ui-shots/verif-2-compte-cree.png' });
  const link = await linkFor('dora@exemple.fr', before);
  assert.ok(mails.slice(before).some((m) => m.includes('dora@localhost')));
  // login before the link: refused, with the offer of a new link
  await login(p, 'dora');
  await p.getByText('Adresse e-mail non confirmée').waitFor();
  const n = mails.length;
  await p.getByRole('button', { name: 'Renvoyer le lien de confirmation' }).click();
  await p.getByText('un nouveau lien vient d’être envoyé').waitFor();
  const link2 = await linkFor('dora@exemple.fr', n);
  assert.notEqual(link2, link);
  // the address of an account cannot be used again
  const q = await page();
  await register(q, 'dora2', 'dora@exemple.fr');
  await q.getByText('déjà utilisée par un compte').waitFor();
  // the first link no longer works (replaced), the second opens the account
  const old = await page();
  await old.goto(env.base + '/?' + link.split('?')[1]);
  await old.getByText('Lien invalide ou déjà utilisé.').waitFor();
  await p.goto(env.base + '/?' + link2.split('?')[1]);
  await p.getByText('Adresse confirmée, ton compte dora est activé').waitFor();
  await p.screenshot({ path: '/tmp/xmpp-ui-shots/verif-3-confirme.png' });
  await p.getByRole('button', { name: 'Se connecter' }).click();
  await login(p, 'dora');
  await p.waitForSelector('.app');
  // the address became the recovery address of the account
  const sec = await p.evaluate(() => window.xmppChatStore.accountClient.security());
  assert.equal(sec.email, 'dora@exemple.fr');
});

test('administration : compte en attente signalé, confirmé à la main', async () => {
  const p = await page();
  await register(p, 'eric', 'eric@exemple.fr');
  await p.getByText('Compte créé !').waitFor();
  await admin.locator('[data-admin-page=users]').click();
  const row = admin.locator('tr[data-user=eric]');
  await row.locator('.tag', { hasText: 'e-mail non confirmé' }).waitFor();
  await row.getByRole('button', { name: 'Confirmer l’adresse' }).click();
  await admin.getByText('Adresse confirmée').last().waitFor();
  await row.locator('.tag', { hasText: 'e-mail non confirmé' }).waitFor({ state: 'detached' });
  await login(p, 'eric');
  await p.waitForSelector('.app');
});

test('applications XMPP : le formulaire d’inscription demande l’adresse (XEP-0077)', async () => {
  const p = await env.device();
  const form = await p.evaluate(async (base) => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/xmpp-websocket', 'xmpp');
    const frames = [];
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    ws.addEventListener('message', (e) => frames.push(String(e.data)));
    ws.send("<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' to='localhost' version='1.0'/>");
    await new Promise((r) => setTimeout(r, 300));
    ws.send("<iq xmlns='jabber:client' type='get' id='r1'><query xmlns='jabber:iq:register'/></iq>");
    await new Promise((r) => setTimeout(r, 500));
    ws.close();
    return frames.find((f) => f.includes("id='r1'") || f.includes('id="r1"')) ?? '';
  }, env.base);
  assert.match(form, /<email/);
  assert.match(form, /var="email"|var='email'/);
});
