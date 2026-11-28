// Regression tests of the security audit (version 1.10.1): each test is a hole that was closed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, sleep } from './helpers.mjs';

let env, admin, mod;
async function openApp(user) {
  const ctx = await env.browser.newContext({ viewport: { width: 1280, height: 800 } });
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
/** Result of a promise in the page: 'ok' or the error text. */
const outcome = (page, fn, arg) => page.evaluate(async ({ src, arg }) => {
  try {
    await new Function('arg', `return (${src})(arg)`)(arg);
    return 'ok';
  } catch (e) {
    return 'ERR ' + (e.condition ?? '') + ' ' + (e.message ?? e);
  }
}, { src: fn.toString(), arg });

before(async () => {
  env = await startEnv();
  admin = await openApp('root'); // first account: administrator
  mod = await openApp('modo');
  // a role with the "users" right (create accounts, passwords, suspend…)
  await admin.evaluate(async () => {
    const a = window.xmppChatStore.admin;
    await a.saveRole({ name: 'Modération', perms: ['users', 'sessions'] });
    const { roles } = await a.roles();
    await a.assignRole('modo', roles.find((r) => r.name === 'Modération').id);
  });
  await sleep(300);
});
after(async () => env?.close());

test('rôle « utilisateurs » : ne peut ni créer un administrateur ni prendre le compte d’un administrateur', async () => {
  // its own rights still work on ordinary accounts
  assert.equal(await outcome(mod, () => window.xmppChatStore.admin.createUser('lambda', 'secret-lambda')), 'ok');
  assert.equal(await outcome(mod, () => window.xmppChatStore.admin.setPassword('lambda', 'autre-secret')), 'ok');
  // but nothing against an administrator or the creation of a new one
  assert.match(await outcome(mod, () => window.xmppChatStore.admin.createUser('pirate', 'secret-pirate', true)), /forbidden/);
  assert.match(await outcome(mod, () => window.xmppChatStore.admin.setPassword('root', 'je-prends-ta-place')), /forbidden/);
  assert.match(await outcome(mod, () => window.xmppChatStore.admin.resetTwoFactor('root')), /forbidden/);
  assert.match(await outcome(mod, () => window.xmppChatStore.admin.disableUser('root', true)), /forbidden/);
  assert.match(await outcome(mod, () => window.xmppChatStore.admin.kickUser('root')), /forbidden/);
  const users = await admin.evaluate(() => window.xmppChatStore.admin.users(''));
  const list = users.users ?? users;
  assert.ok(!list.some((u) => u.name === 'pirate'), 'administrateur créé');
  assert.equal(list.find((u) => u.name === 'root').admin, true);
});

test('mot de passe d’application : aucune modification de la sécurité du compte ni administration', async () => {
  const appPw = await admin.evaluate(() => window.xmppChatStore.accountClient.createAppPassword('Test'));
  const app = await env.login('root', appPw);
  await sleep(500);
  const r = await app.evaluate(async () => {
    const X = window.XMPP;
    const ask = async (type, name, attrs = {}, text) => {
      try {
        await window.client.conn.iq(type, undefined, X.x(name, { xmlns: 'urn:xmppchat:account:0', ...attrs }, text));
        return 'ok';
      } catch (e) {
        return e.condition ?? String(e);
      }
    };
    return {
      read: await ask('get', 'security'),
      email: await ask('set', 'email', { password: 'secret-root' }, 'pirate@example.org'),
      app: await ask('set', 'app-password-create', { name: 'autre' }),
      totp: await ask('set', 'totp-begin'),
      exp: await ask('get', 'export-token'),
      admin: await window.client.conn.iq('get', undefined, X.x('stats', { xmlns: 'urn:xmppchat:admin:0' })).then(() => 'ok', (e) => e.condition),
    };
  });
  assert.deepEqual(r, { read: 'ok', email: 'forbidden', app: 'forbidden', totp: 'forbidden', exp: 'feature-not-implemented', admin: 'forbidden' });
});

test('changer l’adresse e-mail demande le mot de passe ; changer le mot de passe ferme les autres sessions', async () => {
  assert.match(await outcome(mod, () => window.xmppChatStore.accountClient.setEmail('x@example.org', 'faux')), /not-authorized|incorrect/);
  assert.equal(await outcome(mod, () => window.xmppChatStore.accountClient.setEmail('modo@example.org', 'secret-modo')), 'ok');
  const other = await env.login('modo', 'secret-modo');
  await sleep(800);
  assert.equal(await outcome(mod, () => window.xmppChatStore.accountClient.changePassword('secret-modo', 'nouveau-secret')), 'ok');
  // the other session is closed by the server; the one that changed the password stays
  const gone = await other.evaluate(async () => {
    const X = window.XMPP;
    await new Promise((r) => setTimeout(r, 1500));
    try {
      await Promise.race([window.client.conn.iq('get', undefined, X.x('ping', { xmlns: 'urn:xmpp:ping' })), new Promise((_, j) => setTimeout(() => j(new Error('timeout')), 3000))]);
      return false;
    } catch {
      return true;
    }
  });
  assert.ok(gone, 'ancienne session toujours ouverte');
  assert.equal(await outcome(mod, () => window.xmppChatStore.accountClient.security()), 'ok');
});

test('en-têtes HTTP : CSP stricte, pas d’encadrement, nosniff ; fichiers déchiffrés jamais en type « page »', async () => {
  const res = await fetch(env.base + '/');
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /script-src 'self' blob:;/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  // the application still works under this policy (no violation reported)
  const violations = await admin.evaluate(() => new Promise((r) => {
    const seen = [];
    document.addEventListener('securitypolicyviolation', (e) => seen.push(e.violatedDirective + ' ' + e.blockedURI));
    setTimeout(() => r(seen), 1500);
  }));
  assert.deepEqual(violations, []);
  // type given to blob: URLs of decrypted files (the test page exposes the client library)
  const page = await env.device();
  const t2 = await page.evaluate(() => ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'image/png', 'video/mp4', 'text/plain; charset=utf-8', 'TEXT/HTML', '']
    .map((t) => window.XMPP.safeBlobType(t)));
  assert.deepEqual(t2, ['application/octet-stream', 'application/octet-stream', 'application/octet-stream', 'image/png', 'video/mp4', 'text/plain', 'application/octet-stream', 'application/octet-stream']);
});

test('salon privé : lectures et sondages invisibles pour les non-membres', async () => {
  // a private group (members only) created through the client library
  const owner = await env.login('root', 'secret-root');
  const stranger = await env.login('lambda', 'autre-secret');
  const jid = 'secret-' + Date.now() + '@conference.localhost';
  await owner.evaluate(async (jid) => {
    const X = window.XMPP;
    window.client.conn.send(X.x('presence', { to: jid + '/root' }, X.x('x', { xmlns: 'http://jabber.org/protocol/muc' })));
    await new Promise((r) => setTimeout(r, 500));
    const f = (v, val) => X.x('field', { var: v }, X.x('value', {}, val));
    await window.client.conn.iq('set', jid, X.x('query', { xmlns: 'http://jabber.org/protocol/muc#owner' },
      X.x('x', { xmlns: 'jabber:x:data', type: 'submit' }, f('FORM_TYPE', 'http://jabber.org/protocol/muc#roomconfig'),
        f('muc#roomconfig_membersonly', '1'), f('muc#roomconfig_publicroom', '0'), f('muc#roomconfig_persistentroom', '1'))));
  }, jid);
  const answer = await stranger.evaluate(async (jid) => {
    const X = window.XMPP;
    const ask = (q) => window.client.conn.iq('get', jid, q).then(() => 'ok', (e) => e.condition);
    return {
      reads: await ask(X.x('reads', { xmlns: 'urn:xmppchat:reads:0' })),
      poll: await ask(X.x('results', { xmlns: 'urn:xmppchat:poll:0', poll: 'x' })),
    };
  }, jid);
  assert.deepEqual(answer, { reads: 'forbidden', poll: 'forbidden' });
});
