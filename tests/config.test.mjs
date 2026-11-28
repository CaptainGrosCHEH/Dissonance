// Configuration file dissonance.ini: example written on the first launch without options, options
// read from the file, the command line wins, errors are explained.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
const bin = process.env.TEST_SERVER_BIN ? join(root, process.env.TEST_SERVER_BIN) : join(dir, 'xmppd');
if (!process.env.TEST_SERVER_BIN) execFileSync('go', ['build', '-o', bin, '.'], { cwd: join(root, 'server'), stdio: 'inherit' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(args, cwd, ms = 1500) {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => p.kill(), ms);
    p.on('exit', (code) => (clearTimeout(t), resolve({ out, code })));
  });
}

test('premier lancement sans option : exemple de configuration écrit', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cfg1-'));
  const { out } = await run([], d);
  assert.match(out, /exemple écrit dans dissonance\.ini/);
  const ini = readFileSync(join(d, 'dissonance.ini'), 'utf8');
  for (const k of ['domain', 'listen', 'federation', 'acme', 'c2s', 'db']) assert.match(ini, new RegExp(`^# ${k} =`, "m"));
  assert.equal(execFileSync(bin, ['exemple-config']).toString(), ini);
});

test('options lues dans le fichier, la ligne de commande passe avant', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cfg2-'));
  const port = 31000 + Math.floor(Math.random() * 2000);
  writeFileSync(join(d, 'dissonance.ini'), `﻿# essai
[Serveur]
domain = "chat.essai.fr"
listen = 127.0.0.1:${port}
register = non
[Données]
data = donnees/store.json
[Applications]
c2s =
c2s-tls =
`);
  const p = spawn(bin, [], { cwd: d, stdio: 'ignore' });
  try {
    let cfg;
    for (let i = 0; i < 50 && !cfg; i++) {
      await sleep(100);
      cfg = await fetch(`http://127.0.0.1:${port}/config.json`).then((r) => r.json()).catch(() => null);
    }
    assert.equal(cfg.domain, 'chat.essai.fr');
    assert.equal(cfg.registration, false);
    assert.ok(existsSync(join(d, 'donnees')), 'dossier de données du fichier');
  } finally {
    p.kill();
  }
  await sleep(200);
  const p2 = spawn(bin, ['-domain', 'autre.fr'], { cwd: d, stdio: 'ignore' });
  try {
    let cfg;
    for (let i = 0; i < 50 && !cfg; i++) {
      await sleep(100);
      cfg = await fetch(`http://127.0.0.1:${port}/config.json`).then((r) => r.json()).catch(() => null);
    }
    assert.equal(cfg.domain, 'autre.fr');
  } finally {
    p2.kill();
  }
});

test('option inconnue ou valeur invalide : message clair', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cfg3-'));
  // the name used before version 1.10 is still read
  writeFileSync(join(d, 'xmppchat.ini'), 'domaine = x\n');
  let r = await run([], d);
  assert.match(r.out, /xmppchat\.ini, ligne 1 : option inconnue « domaine »/);
  writeFileSync(join(d, 'a.ini'), 'max-upload-mb = beaucoup\n');
  r = await run(['-config', 'a.ini'], d);
  assert.match(r.out, /ligne 1 : max-upload-mb/);
});
