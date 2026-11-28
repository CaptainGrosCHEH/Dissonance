// OMEMO 2 (XEP-0384 version 0.8+, namespace "urn:xmpp:omemo:2"): X3DH + Double Ratchet with the
// parameters of the specification (the ones of python-twomemo, Gajim, Dino 0.5, Kaidan…).
//   - identity keys are published in Ed25519 form; ours is our X25519 identity seen through the
//     birational map (sign bit 0, the key XEdDSA signs with), so both OMEMO versions share one identity
//   - X3DH: HKDF-SHA-256(0xFF*32 ‖ DH1 ‖ DH2 ‖ DH3 ‖ DH4, salt 0*32, "OMEMO X3DH") → 32 bytes
//   - root chain: HKDF(DH, salt = root key, "OMEMO Root Chain") → new root key ‖ chain key
//   - message chain: HMAC(ck, 0x02) = next chain key, HMAC(ck, 0x01) = message key
//   - message: HKDF(mk, salt 0*32, "OMEMO Message Key Material", 80) → AES-256-CBC key ‖ HMAC key ‖ IV,
//     OMEMOAuthenticatedMessage{mac = HMAC(AD ‖ OMEMOMessage)[:16], message}, AD = IK_initiator ‖ IK_responder
//   - payload: SCE envelope (XEP-0420) under a random 32-byte key: HKDF("OMEMO Payload", 80) →
//     AES-256-CBC + HMAC truncated to 16 bytes; the per-device key material is key ‖ mac (48 bytes)

import { type KeyPair, concat, ed25519Verify, edToMont, generateKeyPair, x25519 } from './curve';
import { type Chain, aesCbc, hkdf, hmac, pbBytes, pbDecode, pbEncode, pbNum } from './signal';

export const NS2 = 'urn:xmpp:omemo:2';
export const DEVICES2_NODE = NS2 + ':devices';
export const BUNDLES2_NODE = NS2 + ':bundles';
const SCE_NS = 'urn:xmpp:sce:1';
const MAX_SKIP = 1000;
const MAX_SKIPPED_TOTAL = 1000;
const MAX_PREVIOUS_STATES = 10;
const enc = new TextEncoder();
const dec = new TextDecoder();
const zeros = new Uint8Array(32);
const hex = (b: Uint8Array) => [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
const eq = (a?: Uint8Array, b?: Uint8Array) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

export interface Bundle2 {
  identityKey: Uint8Array; // Ed25519, 32 bytes
  signedPreKeyId: number;
  signedPreKey: Uint8Array; // X25519, 32 bytes
  signedPreKeySignature: Uint8Array;
  preKeys: { id: number; key: Uint8Array }[];
}

export interface State2 {
  rootKey: Uint8Array;
  sendRatchet: KeyPair;
  sendChain: Chain;
  prevSendCount: number;
  theirRatchet: Uint8Array;
  recvChain?: Chain;
  skipped: { ratchet: string; n: number; mk: Uint8Array }[];
  ad: Uint8Array; // IK_initiator ‖ IK_responder (Ed25519)
  remoteIdentity: Uint8Array; // Ed25519
  /** Key exchange to repeat until the other side answers (we started the session). */
  kex?: { pkId: number; spkId: number; ik: Uint8Array; ek: Uint8Array };
  /** Ephemeral key of the key exchange that created the session (to recognise repeated ones). */
  ek: Uint8Array;
}
export interface Record2 {
  current: State2 | null;
  previous: State2[];
}
export const emptyRecord2 = (): Record2 => ({ current: null, previous: [] });

// ---------- primitives ----------

async function rootStep(rootKey: Uint8Array, dh: Uint8Array): Promise<[Uint8Array, Chain]> {
  const d = await hkdf(dh, rootKey, 'OMEMO Root Chain', 64);
  return [d.slice(0, 32), { key: d.slice(32), index: 0 }];
}
const chainMk = (c: Chain) => hmac(c.key, Uint8Array.of(1));
const chainNext = async (c: Chain): Promise<Chain> => ({ key: await hmac(c.key, Uint8Array.of(2)), index: c.index + 1 });

async function aeadKeys(mk: Uint8Array) {
  const d = await hkdf(mk, zeros, 'OMEMO Message Key Material', 80);
  return { enc: d.slice(0, 32), auth: d.slice(32, 64), iv: d.slice(64, 80) };
}

const omemoMessage = (n: number, pn: number, dh: Uint8Array, ct?: Uint8Array) => pbEncode([[1, n], [2, pn], [3, dh], [4, ct]]);

async function x3dhSecret(parts: Uint8Array[]) {
  return hkdf(concat(new Uint8Array(32).fill(0xff), ...parts), zeros, 'OMEMO X3DH', 32);
}

function mont(edPub: Uint8Array) {
  const u = edToMont(edPub);
  if (!u) throw new Error("clé d'identité invalide");
  return u;
}

// ---------- session setup ----------

/** We start a session from a published bundle (checks the signature of the signed pre-key). */
export async function initiate2(identity: KeyPair, ourEd: Uint8Array, b: Bundle2): Promise<State2> {
  if (!(await ed25519Verify(b.identityKey, b.signedPreKey, b.signedPreKeySignature))) throw new Error('signature du bundle invalide');
  if (!b.preKeys.length) throw new Error('bundle sans pré-clé');
  const pk = b.preKeys[crypto.getRandomValues(new Uint32Array(1))[0] % b.preKeys.length];
  const ek = generateKeyPair();
  const ss = await x3dhSecret([
    x25519(identity.priv, b.signedPreKey), x25519(ek.priv, mont(b.identityKey)), x25519(ek.priv, b.signedPreKey), x25519(ek.priv, pk.key),
  ]);
  const sendRatchet = generateKeyPair();
  const [root, sendChain] = await rootStep(ss, x25519(sendRatchet.priv, b.signedPreKey));
  return {
    rootKey: root, sendRatchet, sendChain, prevSendCount: 0, theirRatchet: b.signedPreKey, skipped: [],
    ad: concat(ourEd, b.identityKey), remoteIdentity: b.identityKey,
    kex: { pkId: pk.id, spkId: b.signedPreKeyId, ik: ourEd, ek: ek.pub }, ek: ek.pub,
  };
}

// ---------- encryption ----------

/** Encrypts the 48-byte key material for one device. Mutates the state. */
export async function encrypt2(s: State2, keyMaterial: Uint8Array): Promise<{ kex: boolean; data: Uint8Array }> {
  const mk = await chainMk(s.sendChain);
  const k = await aeadKeys(mk);
  const ct = await aesCbc('encrypt', k.enc, k.iv, keyMaterial);
  const msg = omemoMessage(s.sendChain.index, s.prevSendCount, s.sendRatchet.pub, ct);
  const mac = (await hmac(k.auth, concat(s.ad, msg))).slice(0, 16);
  const auth = pbEncode([[1, mac], [2, msg]]);
  s.sendChain = await chainNext(s.sendChain);
  if (!s.kex) return { kex: false, data: auth };
  const kx = s.kex;
  return { kex: true, data: pbEncode([[1, kx.pkId], [2, kx.spkId], [3, kx.ik], [4, kx.ek], [5, auth]]) };
}

// ---------- decryption ----------

async function decryptWithState(state: State2, auth: Uint8Array): Promise<{ state: State2; plaintext: Uint8Array }> {
  const s = structuredClone(state);
  const am = pbDecode(auth);
  const mac = pbBytes(am, 1), msg = pbBytes(am, 2);
  if (!mac || !msg) throw new Error('message incomplet');
  const m = pbDecode(msg);
  const n = pbNum(m, 1) ?? 0, pn = pbNum(m, 2) ?? 0, dh = pbBytes(m, 3), ct = pbBytes(m, 4);
  if (!dh || dh.length !== 32 || !ct) throw new Error('message incomplet');
  const dhHex = hex(dh);
  let mk: Uint8Array | undefined;
  const si = s.skipped.findIndex((k) => k.ratchet === dhHex && k.n === n);
  if (si >= 0) {
    mk = s.skipped[si].mk;
    s.skipped.splice(si, 1);
  } else {
    if (!eq(dh, s.theirRatchet) || !s.recvChain) {
      // keys left in the current receiving chain, then a full Diffie-Hellman ratchet step
      if (s.recvChain) {
        if (pn - s.recvChain.index > MAX_SKIP) throw new Error('trop de messages manquants');
        while (s.recvChain.index < pn) {
          s.skipped.push({ ratchet: hex(s.theirRatchet), n: s.recvChain.index, mk: await chainMk(s.recvChain) });
          s.recvChain = await chainNext(s.recvChain);
        }
      }
      {
        const [r1, recv] = await rootStep(s.rootKey, x25519(s.sendRatchet.priv, dh));
        const next = generateKeyPair();
        const [r2, send] = await rootStep(r1, x25519(next.priv, dh));
        s.rootKey = r2;
        s.theirRatchet = dh;
        s.recvChain = recv;
        s.prevSendCount = s.sendChain.index;
        s.sendRatchet = next;
        s.sendChain = send;
      }
    }
    const rc = s.recvChain!;
    if (n < rc.index) throw new Error('message déjà reçu');
    if (n - rc.index > MAX_SKIP) throw new Error('trop de messages manquants');
    let c = rc;
    while (c.index < n) {
      s.skipped.push({ ratchet: dhHex, n: c.index, mk: await chainMk(c) });
      c = await chainNext(c);
    }
    mk = await chainMk(c);
    s.recvChain = await chainNext(c);
    if (s.skipped.length > MAX_SKIPPED_TOTAL) s.skipped.splice(0, s.skipped.length - MAX_SKIPPED_TOTAL);
  }
  const k = await aeadKeys(mk);
  const want = (await hmac(k.auth, concat(s.ad, msg))).slice(0, 16);
  if (!eq(want, mac)) throw new Error('MAC invalide');
  const plaintext = await aesCbc('decrypt', k.enc, k.iv, ct);
  delete s.kex; // the other side answered: the session is confirmed
  return { state: s, plaintext };
}

export async function decryptMessage2(record: Record2, auth: Uint8Array): Promise<{ record: Record2; plaintext: Uint8Array }> {
  const states = [record.current, ...record.previous].filter(Boolean) as State2[];
  let lastErr: unknown = new Error('aucune session');
  for (let i = 0; i < states.length; i++) {
    try {
      const { state, plaintext } = await decryptWithState(states[i], auth);
      return { record: { current: state, previous: states.filter((_, j) => j !== i).slice(0, MAX_PREVIOUS_STATES) }, plaintext };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export interface KeyLookup2 {
  identity: KeyPair;
  ourEd: Uint8Array;
  signedPreKey(id: number): Promise<KeyPair | undefined>;
  preKey(id: number): Promise<KeyPair | undefined>;
}

/** Key exchange (kex='true'): builds the session as responder if needed, then decrypts. */
export async function decryptKex2(record: Record2, data: Uint8Array, keys: KeyLookup2) {
  const kx = pbDecode(data);
  const pkId = pbNum(kx, 1), spkId = pbNum(kx, 2), ik = pbBytes(kx, 3), ek = pbBytes(kx, 4), auth = pbBytes(kx, 5);
  if (pkId === undefined || spkId === undefined || !ik || ik.length !== 32 || !ek || ek.length !== 32 || !auth) throw new Error("échange de clés incomplet");
  const states = [record.current, ...record.previous].filter(Boolean) as State2[];
  if (states.some((s) => eq(s.ek, ek))) {
    const r = await decryptMessage2(record, auth);
    return { ...r, identityKey: ik, usedPreKeyId: undefined as number | undefined };
  }
  const spk = await keys.signedPreKey(spkId);
  if (!spk) throw new Error('pré-clé signée inconnue');
  const pk = await keys.preKey(pkId);
  if (!pk) throw new Error('pré-clé déjà utilisée ou inconnue');
  const ss = await x3dhSecret([x25519(spk.priv, mont(ik)), x25519(keys.identity.priv, ek), x25519(spk.priv, ek), x25519(pk.priv, ek)]);
  const m = pbDecode(pbBytes(pbDecode(auth), 2) ?? new Uint8Array(0));
  const dh = pbBytes(m, 3);
  if (!dh || dh.length !== 32) throw new Error('message incomplet');
  const [r1, recvChain] = await rootStep(ss, x25519(spk.priv, dh));
  const sendRatchet = generateKeyPair();
  const [r2, sendChain] = await rootStep(r1, x25519(sendRatchet.priv, dh));
  const fresh: State2 = {
    rootKey: r2, sendRatchet, sendChain, prevSendCount: 0, theirRatchet: dh, recvChain, skipped: [],
    ad: concat(ik, keys.ourEd), remoteIdentity: ik, ek,
  };
  const { state, plaintext } = await decryptWithState(fresh, auth);
  return { record: { current: state, previous: states.slice(0, MAX_PREVIOUS_STATES) }, plaintext, identityKey: ik, usedPreKeyId: pkId };
}

// ---------- payload (SCE envelope) ----------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** XEP-0420 envelope around a message body, with random padding. */
export function sceEnvelope(body: string, from: string): string {
  const pad = crypto.getRandomValues(new Uint8Array(1))[0] % 32;
  const rpad = [...crypto.getRandomValues(new Uint8Array(pad))].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
  return `<envelope xmlns='${SCE_NS}'><content><body xmlns='jabber:client'>${esc(body)}</body></content>` +
    `<rpad>${rpad}</rpad><from jid='${esc(from)}'/></envelope>`;
}

/** Body of an SCE envelope; throws if the envelope says it comes from someone else. */
export function parseEnvelope(xml: string, sender: string): string {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const env = doc.documentElement;
  if (!env || env.localName !== 'envelope' || env.namespaceURI !== SCE_NS || doc.getElementsByTagName('parsererror').length) {
    throw new Error('enveloppe SCE invalide');
  }
  const from = [...env.children].find((c) => c.localName === 'from')?.getAttribute('jid');
  if (from && from.split('/')[0].toLowerCase() !== sender.toLowerCase()) throw new Error("l'enveloppe ne vient pas de l'expéditeur");
  const content = [...env.children].find((c) => c.localName === 'content');
  const body = content && [...content.children].find((c) => c.localName === 'body');
  return body?.textContent ?? '';
}

async function payloadKeys(key: Uint8Array) {
  const d = await hkdf(key, zeros, 'OMEMO Payload', 80);
  return { enc: d.slice(0, 32), auth: d.slice(32, 64), iv: d.slice(64, 80) };
}

export async function encryptPayload(plaintext: string | null): Promise<{ payload: Uint8Array | null; keyMaterial: Uint8Array }> {
  if (plaintext === null) return { payload: null, keyMaterial: new Uint8Array(48) }; // empty message (spec: zeros)
  const key = crypto.getRandomValues(new Uint8Array(32));
  const k = await payloadKeys(key);
  const payload = await aesCbc('encrypt', k.enc, k.iv, enc.encode(plaintext));
  const mac = (await hmac(k.auth, payload)).slice(0, 16);
  return { payload, keyMaterial: concat(key, mac) };
}

export async function decryptPayload(payload: Uint8Array, keyMaterial: Uint8Array): Promise<string> {
  if (keyMaterial.length !== 48) throw new Error('clé de message invalide');
  const k = await payloadKeys(keyMaterial.slice(0, 32));
  const mac = (await hmac(k.auth, payload)).slice(0, 16);
  if (!eq(mac, keyMaterial.slice(32))) throw new Error('contenu du message altéré');
  return dec.decode(await aesCbc('decrypt', k.enc, k.iv, payload));
}

// ---------- XML ----------

export function parseEncrypted2(el: Element) {
  const header = [...el.children].find((c) => c.localName === 'header');
  const sid = parseInt(header?.getAttribute('sid') ?? '', 10);
  if (!header || !Number.isInteger(sid)) throw new Error('message OMEMO 2 invalide');
  const payloadEl = [...el.children].find((c) => c.localName === 'payload');
  const keys: { jid: string; rid: number; kex: boolean; data: string }[] = [];
  for (const ks of [...header.children].filter((c) => c.localName === 'keys')) {
    const jid = (ks.getAttribute('jid') ?? '').toLowerCase();
    for (const k of [...ks.children].filter((c) => c.localName === 'key')) {
      keys.push({
        jid, rid: parseInt(k.getAttribute('rid') ?? '', 10),
        kex: k.getAttribute('kex') === 'true' || k.getAttribute('kex') === '1', data: (k.textContent ?? '').replace(/\s+/g, ''),
      });
    }
  }
  return { sid, payload: payloadEl ? (payloadEl.textContent ?? '').replace(/\s+/g, '') : null, keys };
}
