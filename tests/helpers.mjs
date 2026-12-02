// Shared helpers for end-to-end tests: Go server + headless Chrome via Playwright.
import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
// Playwright: local install (npm i -D playwright) or the sandbox's global copy
const { chromium } = await import('playwright').catch(() => import('/opt/npm-tools/node_modules/playwright/index.mjs'));

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  return new Promise((res) => {
    const s = net.createServer().listen(0, () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
}

export async function startEnv(opts = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'xmpp-e2e-'));
  const bin = join(tmp, 'xmppd');
  // TEST_DB=sqlite runs the whole suite on the SQLite backend; TEST_DB=mysql on MariaDB/MySQL
  // (TEST_MYSQL_DSN, emptied first). TEST_GO_TAGS overrides the build tags.
  const sqlite = process.env.TEST_DB === 'sqlite';
  const mysql = process.env.TEST_DB === 'mysql' ? process.env.TEST_MYSQL_DSN : '';
  if (process.env.TEST_DB === 'mysql' && !mysql) throw new Error('TEST_DB=mysql : définir TEST_MYSQL_DSN');
  const tags = process.env.TEST_GO_TAGS ?? (mysql ? 'extdrivers' : sqlite ? 'cgosqlite' : '');
  // TEST_SERVER_BIN: test a release binary (e.g. build/dissonance-linux-amd64) instead of building one
  if (process.env.TEST_SERVER_BIN) copyFileSync(process.env.TEST_SERVER_BIN, bin);
  else execFileSync('go', ['build', ...(tags ? ['-tags', tags] : []), '-o', bin, '.'], { cwd: join(root, 'server'), stdio: 'inherit' });
  if (mysql) {
    // empty the test database: migrate an empty store over it
    writeFileSync(join(tmp, 'empty.json'), '{}');
    execFileSync(bin, ['migrate', '-force', `json:${join(tmp, 'empty.json')}`, `mysql:${mysql}`], { stdio: 'ignore' });
  }
  execFileSync('node', ['build.mjs'], { cwd: join(root, 'client'), stdio: 'ignore' });
  const port = await freePort();
  const ext = opts.external; // { service, domain }: run against another XMPP server
  let proc;
  let log = '';
  const launch = async () => {
    const args = ['-listen', `127.0.0.1:${port}`, '-setup=' + (opts.setup ? 'true' : 'false'), '-domain', 'localhost', '-data', join(tmp, 'store.json'), '-web', join(root, 'client', 'www'),
      '-public-url', `http://localhost:${port}`, ...(sqlite ? ['-db', `sqlite:${join(tmp, 'xmpp.db')}`] : []), ...(mysql ? ['-db', `mysql:${mysql}`, '-upload-dir', join(tmp, 'uploads')] : []), ...(opts.args ?? [])];
    proc = spawn(bin, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, ...(opts.env ?? {}) },
    });
    proc.stderr.on('data', (d) => (log += d));
    for (let i = 0; i < 50; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/harness.html`);
        if (r.ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('le serveur ne démarre pas' + (log ? ' :\n' + log.slice(-2000) : ''));
  };
  await launch();
  const browser = await chromium.launch({
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  // the application opens on the rooms of the server (1.18); the tests written before expect the
  // private messages, as the setting "À l'ouverture" chooses (invite-start.test.mjs tests the default)
  if (!opts.realStart) {
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (o) => {
      const c = await newContext(o);
      await c.addInitScript(() => {
        try {
          if (!localStorage.getItem('xmppchat.startPage')) localStorage.setItem('xmppchat.startPage', 'home');
        } catch {}
      });
      return c;
    };
  }
  const base = `http://localhost:${port}`;
  const env = {
    base,
    dataDir: tmp,
    /** Everything the server persisted (data files, uploads, and the MariaDB content when used), as text. */
    dump() {
      const walk = (dir) => readdirSync(dir).map((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : f === 'xmppd' ? '' : readFileSync(p, 'latin1');
      }).join('');
      let out = walk(tmp);
      if (mysql) {
        const file = join(tmpdir(), `xmpp-dump-${Date.now()}.json`);
        execFileSync(bin, ['migrate', `mysql:${mysql}`, `json:${file}`], { stdio: 'ignore' });
        out += readFileSync(file, 'utf8');
        rmSync(file, { force: true });
      }
      return out;
    },
    domain: ext?.domain ?? 'localhost',
    service: ext?.service ?? `ws://localhost:${port}/xmpp-websocket`,
    browser,
    serverLog: () => log,
    contexts: new Set(),
    /** Close every browser profile still open (run after each test so failures don't leak sessions). */
    async closeAll() {
      for (const c of [...env.contexts]) await c.close().catch(() => {});
      await new Promise((r) => setTimeout(r, 150));
    },
    async restartServer() {
      const exited = new Promise((r) => proc.once('exit', r));
      proc.kill();
      await exited;
      await launch();
    },
    async close() {
      await browser.close();
      const exited = new Promise((r) => (proc.exitCode !== null ? r() : proc.once('exit', r)));
      proc.kill();
      await exited;
      rmSync(tmp, { recursive: true, force: true });
    },
    /** Opens a fresh browser profile ("device") with the library loaded. */
    async device() {
      const ctx = await browser.newContext();
      env.contexts.add(ctx);
      ctx.on('close', () => env.contexts.delete(ctx));
      const page = await ctx.newPage();
      page.on('pageerror', (e) => console.error('[page error]', e));
      await page.goto(`${base}/harness.html`);
      await page.waitForFunction(() => document.body.dataset.ready === '1');
      await page.evaluate((service) => {
        window.service = service;
        window.events = [];
        window.client = new window.XMPP.XmppClient();
        for (const ev of ['online', 'disconnected', 'roster', 'rosterItem', 'presence', 'subscriptionRequest', 'message', 'receipt']) {
          window.client.on(ev, (p) => window.events.push({ ev, p: JSON.parse(JSON.stringify(p)) }));
        }
        window.muc = new window.XMPP.MucManager(window.client);
        window.uploader = new window.XMPP.FileUploader(window.client);
        window.calls = new window.XMPP.CallManager(window.client);
        window.callList = [];
        window.calls.on('call', (c) => {
          window.callList.push(c);
          const rec = (ev, p) => window.events.push({ ev, p: { sid: c.sid, ...p } });
          c.on('state', (s) => rec('callState', { state: s }));
          c.on('ended', ({ reason }) => rec('callEnded', { reason }));
          c.on('remoteMute', (m) => rec('remoteMute', m));
          if (c.direction === 'incoming') rec('incomingCall', { from: c.peer, media: c.media });
        });
        window.lastCall = () => window.callList.at(-1);
        window.group = new window.XMPP.GroupCallManager(window.client, window.muc);
        window.group.on('participants', (p) => window.events.push({ ev: 'participants', p: JSON.parse(JSON.stringify(p)) }));
        window.joinGroup = async (room, opts) => {
          const c = await window.group.join(room, opts);
          window.gc = c;
          const plain = (p) => ({ id: p.id, nick: p.nick, jid: p.jid, audio: p.audio, video: p.video });
          c.on('peerJoined', (p) => window.events.push({ ev: 'gcJoin', p: plain(p) }));
          c.on('peerLeft', (p) => window.events.push({ ev: 'gcLeave', p }));
          c.on('peerState', (p) => window.events.push({ ev: 'gcState', p: plain(p) }));
          c.on('speaking', (p) => window.events.push({ ev: 'gcSpeaking', p }));
          c.on('ended', (p) => window.events.push({ ev: 'gcEnded', p }));
          return { id: c.myId, peers: [...c.peers.values()].map((p) => p.nick).sort() };
        };
        window.gcPeer = (nick) => [...(window.gc?.peers.values() ?? [])].find((p) => p.nick === nick);
        window.sha256 = async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
        window.randomBlob = (size, type) => {
          const buf = new Uint8Array(size);
          for (let i = 0; i < size; i += 65536) crypto.getRandomValues(buf.subarray(i, Math.min(size, i + 65536)));
          return new Blob([buf], { type });
        };
        for (const ev of ['roomJoined', 'roomLeft', 'occupant', 'groupMessage', 'subject', 'invitation', 'decline', 'privateMessage', 'configChanged', 'roomError', 'bookmarks']) {
          window.muc.on(ev, (p) => {
            const plain = p instanceof window.XMPP.Room ? { jid: p.jid, nick: p.nick } : p;
            window.events.push({ ev, p: JSON.parse(JSON.stringify(plain)) });
          });
        }
      }, env.service);
      return page;
    },
    /** Device connected as user (registering when register=true). */
    async login(user, password, opts = {}) {
      const page = await env.device();
      await page.evaluate(
        ({ user, password, opts, domain }) => window.client.connect({ service: window.service, jid: user.includes('@') ? user : `${user}@${domain}`, password, ...opts }),
        { user, password, opts, domain: env.domain },
      );
      return page;
    },
  };
  return env;
}

/** Wait until an event matching the predicate (given as a string body) appears in the page. */
export async function waitEvent(page, ev, predicateSrc = 'true', timeout = 5000) {
  const fn = new Function('p', `return (${predicateSrc});`);
  void fn; // syntax check
  await page.waitForFunction(
    ({ ev, src }) => window.events.some((e) => e.ev === ev && new Function('p', `return (${src});`)(e.p)),
    { ev, src: predicateSrc },
    { timeout },
  );
  return page.evaluate(
    ({ ev, src }) => window.events.filter((e) => e.ev === ev && new Function('p', `return (${src});`)(e.p)).map((e) => e.p),
    { ev, src: predicateSrc },
  );
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
