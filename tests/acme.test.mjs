// Let's Encrypt (ACME): the server obtains its certificate from a test ACME server (Pebble) with
// the HTTP-01 challenge, then serves HTTPS and native apps (direct TLS) with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

const root = join(import.meta.dirname, '..');
const havePebble = (() => {
  try {
    execFileSync('pebble', ['-h'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return e.status === 2; // usage printed
  }
})();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('certificat obtenu auprès d’un serveur ACME (Pebble) et utilisé en HTTPS et TLS direct', { skip: !havePebble && 'pebble absent' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acme-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
    '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const base = 30000 + Math.floor(Math.random() * 1000) * 10;
  writeFileSync(join(dir, 'pebble.json'), JSON.stringify({ pebble: { listenAddress: `127.0.0.1:${base}`, managementListenAddress: `127.0.0.1:${base + 1}`,
    certificate: join(dir, 'cert.pem'), privateKey: join(dir, 'key.pem'), httpPort: base + 2, tlsPort: base + 3, ocspResponderURL: '', externalAccountBindingRequired: false } }));
  const pebble = spawn('pebble', ['-config', join(dir, 'pebble.json')], { env: { ...process.env, PEBBLE_VA_NOSLEEP: '1' }, stdio: 'ignore' });
  const bin = join(dir, 'xmppd');
  execFileSync('go', ['build', '-o', bin, '.'], { cwd: join(root, 'server'), stdio: 'inherit' });
  let log = '';
  const srv = spawn(bin, ['-domain', 'localhost', '-listen', `127.0.0.1:${base + 4}`, '-data', join(dir, 'store.json'), '-acme', '-acme-directory', `https://127.0.0.1:${base}/dir`,
    '-acme-ca', join(dir, 'cert.pem'), '-acme-http', `127.0.0.1:${base + 2}`, '-c2s', '', '-c2s-tls', `127.0.0.1:${base + 5}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  srv.stderr.on('data', (d) => (log += d));
  try {
    for (let i = 0; i < 100 && !log.includes('certificat obtenu'); i++) await sleep(100);
    assert.match(log, /certificat obtenu/, log);
    assert.ok(existsSync(join(dir, 'letsencrypt', 'certificat.pem')));
    await sleep(300);
    const issuer = (port) => new Promise((resolve, reject) => {
      const s = tls.connect({ host: '127.0.0.1', port, servername: 'localhost', rejectUnauthorized: false }, () => {
        resolve(s.getPeerCertificate().issuer.CN);
        s.end();
      });
      s.on('error', reject);
    });
    assert.match(await issuer(base + 4), /Pebble/);
    assert.match(await issuer(base + 5), /Pebble/);
    // HTTP port: challenges, and a redirection to https for the rest
    const r = await fetch(`http://127.0.0.1:${base + 2}/`, { redirect: 'manual' });
    assert.equal(r.status, 301);
  } finally {
    srv.kill();
    pebble.kill();
  }
});
