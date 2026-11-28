// Profiles: nickname (XEP-0172) and avatar (XEP-0084) over PEP, readable by non-contacts.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.mjs';

let env;
before(async () => {
  env = await startEnv();
  for (const u of ['alice', 'bob']) await (await env.login(u, `secret-${u}`, { register: true })).context().close();
});
afterEach(() => env?.closeAll());
after(async () => {
  await env?.close();
});

test('pseudo et avatar publiés, lisibles par un non-contact, format standard', async () => {
  const alice = await env.login('alice', 'secret-alice');
  await alice.evaluate(() => {
    window.profiles = new window.XMPP.ProfileManager(window.client);
    window.raw = [];
    window.client.conn.on('rawOut', (t) => window.raw.push(t));
  });
  await alice.evaluate(async () => {
    const c = new OffscreenCanvas(600, 400);
    const g = c.getContext('2d');
    g.fillStyle = '#e91e63';
    g.fillRect(0, 0, 600, 400);
    await window.profiles.setAvatar(await c.convertToBlob({ type: 'image/png' }));
    await window.profiles.setNick('Alice Merveille');
  });
  const out = await alice.evaluate(() => window.raw.join('\n'));
  for (const n of ['node="urn:xmpp:avatar:data"', 'node="urn:xmpp:avatar:metadata"', 'width="256"', 'node="http://jabber.org/protocol/nick"', '<nick xmlns="http://jabber.org/protocol/nick">Alice Merveille</nick>'])
    assert.ok(out.includes(n), n);

  const bob = await env.login('bob', 'secret-bob'); // not a contact
  const p = await bob.evaluate(async () => {
    const pm = new window.XMPP.ProfileManager(window.client);
    const prof = await pm.get('alice@localhost');
    const img = new Image();
    img.src = prof.avatar;
    await img.decode();
    return { nick: prof.nick, w: img.naturalWidth, h: img.naturalHeight, hash: prof.avatarHash };
  });
  assert.deepEqual([p.nick, p.w, p.h], ['Alice Merveille', 256, 256]);
  assert.match(p.hash, /^[0-9a-f]{40}$/);

  await alice.evaluate(() => window.profiles.setAvatar(null));
  const gone = await bob.evaluate(async () => (await new window.XMPP.ProfileManager(window.client).get('alice@localhost')).avatar);
  assert.equal(gone, null);
});
