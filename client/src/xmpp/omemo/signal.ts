// Signal protocol, version 3 (libsignal-protocol-java/C), as used by OMEMO 0.3
// ("eu.siacs.conversations.axolotl": Conversations, Dino, Gajim, Monal…).
// X3DH session setup with pre-keys, Double Ratchet, WhisperMessage / PreKeyWhisperMessage
// wire format (protobuf), HMAC-SHA256 truncated to 8 bytes, AES-256-CBC.

import { type KeyPair, concat, generateKeyPair, x25519 } from './curve';

const VERSION = 3;
const VERSION_BYTE = (VERSION << 4) | VERSION; // 0x33
const MAX_SKIP = 2000;
const MAX_RECEIVER_CHAINS = 5;
const MAX_PREVIOUS_STATES = 10;
const enc = new TextEncoder();

// ---------- primitives ----------

export const serializePub = (pub: Uint8Array) => concat(Uint8Array.of(0x05), pub);
export function parsePub(b: Uint8Array): Uint8Array {
  if (b.length === 33 && b[0] === 0x05) return b.slice(1);
  if (b.length === 32) return b.slice(); // tolerate unprefixed keys
  throw new Error('clé publique invalide');
}
const eq = (a?: Uint8Array, b?: Uint8Array) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

export async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data as BufferSource));
}

export async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, len: number): Promise<Uint8Array> {
  const prk = await hmac(salt.length ? salt : new Uint8Array(32), ikm);
  const out: Uint8Array[] = [];
  let t: Uint8Array = new Uint8Array(0);
  const inf = enc.encode(info);
  for (let i = 1; out.reduce((n, p) => n + p.length, 0) < len; i++) {
    t = await hmac(prk, concat(t, inf, Uint8Array.of(i)));
    out.push(t);
  }
  return concat(...out).slice(0, len);
}

export async function aesCbc(mode: 'encrypt' | 'decrypt', key: Uint8Array, iv: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey('raw', key as BufferSource, 'AES-CBC', false, [mode]);
  return new Uint8Array(await crypto.subtle[mode]({ name: 'AES-CBC', iv: iv as BufferSource }, k, data as BufferSource));
}

// ---------- protobuf (just what the Signal messages need) ----------

export type PbValue = number | Uint8Array;
export function pbEncode(fields: [number, PbValue | undefined][]): Uint8Array {
  const out: number[] = [];
  const varint = (n: number) => {
    n = n >>> 0;
    while (n > 0x7f) {
      out.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    out.push(n);
  };
  for (const [num, v] of fields) {
    if (v === undefined) continue;
    if (typeof v === 'number') {
      varint((num << 3) | 0);
      varint(v);
    } else {
      varint((num << 3) | 2);
      varint(v.length);
      for (const b of v) out.push(b);
    }
  }
  return Uint8Array.from(out);
}

export function pbDecode(b: Uint8Array): Map<number, PbValue> {
  const m = new Map<number, PbValue>();
  let i = 0;
  const varint = () => {
    let n = 0, shift = 0, byte: number;
    do {
      if (i >= b.length) throw new Error('protobuf tronqué');
      byte = b[i++];
      if (shift < 32) n += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return n;
  };
  while (i < b.length) {
    const tag = varint();
    const wt = tag & 7, num = Math.floor(tag / 8);
    if (wt === 0) m.set(num, varint());
    else if (wt === 2) {
      const len = varint();
      if (i + len > b.length) throw new Error('protobuf tronqué');
      m.set(num, b.slice(i, i + len));
      i += len;
    } else if (wt === 5) i += 4;
    else if (wt === 1) i += 8;
    else throw new Error('protobuf invalide');
  }
  return m;
}
export const pbBytes = (m: Map<number, PbValue>, n: number) => {
  const v = m.get(n);
  return v instanceof Uint8Array ? v : undefined;
};
export const pbNum = (m: Map<number, PbValue>, n: number) => {
  const v = m.get(n);
  return typeof v === 'number' ? v : undefined;
};

// ---------- state ----------

export interface Chain {
  key: Uint8Array;
  index: number;
}
interface ReceiverChain {
  ratchet: Uint8Array; // their ratchet public key (32 bytes)
  chain: Chain;
  skipped: { index: number; seed: Uint8Array }[];
}
export interface SessionState {
  localIdentity: Uint8Array; // serialized (33 bytes)
  remoteIdentity: Uint8Array; // serialized (33 bytes)
  rootKey: Uint8Array;
  sendRatchet: KeyPair;
  sendChain: Chain;
  receivers: ReceiverChain[];
  previousCounter: number;
  aliceBaseKey: Uint8Array; // serialized base key that created the session
  pendingPreKey?: { preKeyId?: number; signedPreKeyId: number; baseKey: Uint8Array };
  localRegistrationId: number;
  remoteRegistrationId: number;
}
export interface SessionRecord {
  current: SessionState | null;
  previous: SessionState[];
}
export const emptyRecord = (): SessionRecord => ({ current: null, previous: [] });

export interface IdentityKeyPair extends KeyPair {}

export interface PreKeyBundle {
  identityKey: Uint8Array; // serialized
  signedPreKeyId: number;
  signedPreKey: Uint8Array; // serialized
  signedPreKeySignature: Uint8Array;
  preKeyId?: number;
  preKey?: Uint8Array; // serialized
  registrationId?: number;
}

async function rootStep(rootKey: Uint8Array, theirRatchet: Uint8Array, ours: KeyPair): Promise<[Uint8Array, Chain]> {
  const d = await hkdf(x25519(ours.priv, theirRatchet), rootKey, 'WhisperRatchet', 64);
  return [d.slice(0, 32), { key: d.slice(32), index: 0 }];
}

async function messageKeys(seed: Uint8Array) {
  const d = await hkdf(seed, new Uint8Array(32), 'WhisperMessageKeys', 80);
  return { cipher: d.slice(0, 32), mac: d.slice(32, 64), iv: d.slice(64, 80) };
}
const chainSeed = (c: Chain) => hmac(c.key, Uint8Array.of(1));
const chainNext = async (c: Chain): Promise<Chain> => ({ key: await hmac(c.key, Uint8Array.of(2)), index: c.index + 1 });

async function masterKeys(parts: Uint8Array[]) {
  const d = await hkdf(concat(new Uint8Array(32).fill(0xff), ...parts), new Uint8Array(32), 'WhisperText', 64);
  return { root: d.slice(0, 32), chain: d.slice(32) };
}

// ---------- session setup ----------

/** Alice: builds a session from a published bundle (the caller must have verified the signature). */
export async function initiateSession(ourIdentity: IdentityKeyPair, ourRegistrationId: number, b: PreKeyBundle): Promise<SessionState> {
  const theirIdentity = parsePub(b.identityKey);
  const theirSpk = parsePub(b.signedPreKey);
  const base = generateKeyPair();
  const parts = [x25519(ourIdentity.priv, theirSpk), x25519(base.priv, theirIdentity), x25519(base.priv, theirSpk)];
  if (b.preKey) parts.push(x25519(base.priv, parsePub(b.preKey)));
  const mk = await masterKeys(parts);
  const sendRatchet = generateKeyPair();
  const [root, sendChain] = await rootStep(mk.root, theirSpk, sendRatchet);
  return {
    localIdentity: serializePub(ourIdentity.pub),
    remoteIdentity: serializePub(theirIdentity),
    rootKey: root,
    sendRatchet,
    sendChain,
    receivers: [{ ratchet: theirSpk, chain: { key: mk.chain, index: 0 }, skipped: [] }],
    previousCounter: 0,
    aliceBaseKey: serializePub(base.pub),
    pendingPreKey: { preKeyId: b.preKey ? b.preKeyId : undefined, signedPreKeyId: b.signedPreKeyId, baseKey: serializePub(base.pub) },
    localRegistrationId: ourRegistrationId,
    remoteRegistrationId: b.registrationId ?? 0,
  };
}

async function respondSession(
  ourIdentity: IdentityKeyPair, ourRegistrationId: number, signedPreKey: KeyPair, oneTimePreKey: KeyPair | undefined,
  theirIdentitySer: Uint8Array, theirBaseSer: Uint8Array, theirRegistrationId: number,
): Promise<SessionState> {
  const theirIdentity = parsePub(theirIdentitySer);
  const theirBase = parsePub(theirBaseSer);
  const parts = [x25519(signedPreKey.priv, theirIdentity), x25519(ourIdentity.priv, theirBase), x25519(signedPreKey.priv, theirBase)];
  if (oneTimePreKey) parts.push(x25519(oneTimePreKey.priv, theirBase));
  const mk = await masterKeys(parts);
  return {
    localIdentity: serializePub(ourIdentity.pub),
    remoteIdentity: serializePub(theirIdentity),
    rootKey: mk.root,
    sendRatchet: signedPreKey,
    sendChain: { key: mk.chain, index: 0 },
    receivers: [],
    previousCounter: 0,
    aliceBaseKey: serializePub(theirBase),
    localRegistrationId: ourRegistrationId,
    remoteRegistrationId: theirRegistrationId,
  };
}

// ---------- encryption ----------

export interface Encrypted {
  type: 'prekey' | 'whisper';
  body: Uint8Array;
}

/** Encrypts with the record's current session; mutates and returns the record. */
export async function encrypt(record: SessionRecord, plaintext: Uint8Array): Promise<Encrypted> {
  const s = record.current;
  if (!s) throw new Error('aucune session');
  const mk = await messageKeys(await chainSeed(s.sendChain));
  const ct = await aesCbc('encrypt', mk.cipher, mk.iv, plaintext);
  const msg = concat(Uint8Array.of(VERSION_BYTE), pbEncode([[1, serializePub(s.sendRatchet.pub)], [2, s.sendChain.index], [3, s.previousCounter], [4, ct]]));
  const mac = (await hmac(mk.mac, concat(s.localIdentity, s.remoteIdentity, msg))).slice(0, 8);
  const whisper = concat(msg, mac);
  s.sendChain = await chainNext(s.sendChain);
  if (!s.pendingPreKey) return { type: 'whisper', body: whisper };
  const p = s.pendingPreKey;
  const pk = pbEncode([[5, s.localRegistrationId], [1, p.preKeyId], [6, p.signedPreKeyId], [2, p.baseKey], [3, s.localIdentity], [4, whisper]]);
  return { type: 'prekey', body: concat(Uint8Array.of(VERSION_BYTE), pk) };
}

// ---------- decryption ----------

const clone = <T>(v: T): T => structuredClone(v);

async function decryptWithState(state: SessionState, whisper: Uint8Array): Promise<{ state: SessionState; plaintext: Uint8Array }> {
  if (whisper.length < 1 + 8 || whisper[0] >> 4 !== VERSION) throw new Error('version de message non prise en charge');
  const s = clone(state);
  const pb = pbDecode(whisper.slice(1, whisper.length - 8));
  const ratchetSer = pbBytes(pb, 1), ct = pbBytes(pb, 4);
  const counter = pbNum(pb, 2) ?? 0;
  if (!ratchetSer || !ct) throw new Error('message incomplet');
  const theirRatchet = parsePub(ratchetSer);
  let rc = s.receivers.find((r) => eq(r.ratchet, theirRatchet));
  if (!rc) {
    // new ratchet key from the other side: DH ratchet step
    const [root1, recvChain] = await rootStep(s.rootKey, theirRatchet, s.sendRatchet);
    const newRatchet = generateKeyPair();
    const [root2, sendChain] = await rootStep(root1, theirRatchet, newRatchet);
    s.rootKey = root2;
    rc = { ratchet: theirRatchet, chain: recvChain, skipped: [] };
    s.receivers.unshift(rc);
    if (s.receivers.length > MAX_RECEIVER_CHAINS) s.receivers.length = MAX_RECEIVER_CHAINS;
    s.previousCounter = Math.max(s.sendChain.index - 1, 0);
    s.sendRatchet = newRatchet;
    s.sendChain = sendChain;
  }
  let seed: Uint8Array;
  if (counter < rc.chain.index) {
    const i = rc.skipped.findIndex((k) => k.index === counter);
    if (i < 0) throw new Error('message déjà reçu ou trop ancien');
    seed = rc.skipped[i].seed;
    rc.skipped.splice(i, 1);
  } else {
    if (counter - rc.chain.index > MAX_SKIP) throw new Error('trop de messages manquants');
    while (rc.chain.index < counter) {
      rc.skipped.push({ index: rc.chain.index, seed: await chainSeed(rc.chain) });
      rc.chain = await chainNext(rc.chain);
    }
    if (rc.skipped.length > MAX_SKIP) rc.skipped.splice(0, rc.skipped.length - MAX_SKIP);
    seed = await chainSeed(rc.chain);
    rc.chain = await chainNext(rc.chain);
  }
  const mk = await messageKeys(seed);
  const mac = (await hmac(mk.mac, concat(s.remoteIdentity, s.localIdentity, whisper.slice(0, whisper.length - 8)))).slice(0, 8);
  if (!eq(mac, whisper.slice(whisper.length - 8))) throw new Error('MAC invalide');
  const plaintext = await aesCbc('decrypt', mk.cipher, mk.iv, ct);
  delete s.pendingPreKey; // the other side has our session: stop sending pre-key messages
  return { state: s, plaintext };
}

/** Decrypts a WhisperMessage with any state of the record; returns the updated record. */
export async function decryptWhisper(record: SessionRecord, whisper: Uint8Array): Promise<{ record: SessionRecord; plaintext: Uint8Array }> {
  const states = [record.current, ...record.previous].filter(Boolean) as SessionState[];
  let lastErr: unknown = new Error('aucune session');
  for (let i = 0; i < states.length; i++) {
    try {
      const { state, plaintext } = await decryptWithState(states[i], whisper);
      const others = states.filter((_, j) => j !== i);
      return { record: { current: state, previous: others.slice(0, MAX_PREVIOUS_STATES) }, plaintext };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export interface PreKeyLookup {
  identity: IdentityKeyPair;
  registrationId: number;
  signedPreKey(id: number): Promise<KeyPair | undefined>;
  preKey(id: number): Promise<KeyPair | undefined>;
}

export interface ParsedPreKeyMessage {
  registrationId: number;
  preKeyId?: number;
  signedPreKeyId: number;
  baseKey: Uint8Array;
  identityKey: Uint8Array;
  message: Uint8Array;
}

export function parsePreKeyMessage(b: Uint8Array): ParsedPreKeyMessage {
  if (b.length < 2 || b[0] >> 4 !== VERSION) throw new Error('version de message non prise en charge');
  const pb = pbDecode(b.slice(1));
  const baseKey = pbBytes(pb, 2), identityKey = pbBytes(pb, 3), message = pbBytes(pb, 4);
  const signedPreKeyId = pbNum(pb, 6);
  if (!baseKey || !identityKey || !message || signedPreKeyId === undefined) throw new Error('message de pré-clé incomplet');
  return { registrationId: pbNum(pb, 5) ?? 0, preKeyId: pbNum(pb, 1), signedPreKeyId, baseKey, identityKey, message };
}

/**
 * Bob: decrypts a PreKeyWhisperMessage, creating the session if needed.
 * Returns the id of the one-time pre-key that was used (to delete and replace it).
 */
export async function decryptPreKey(record: SessionRecord, b: Uint8Array, keys: PreKeyLookup) {
  const m = parsePreKeyMessage(b);
  // same session already set up (message repeated, e.g. from the archive)
  const states = [record.current, ...record.previous].filter(Boolean) as SessionState[];
  if (states.some((s) => eq(s.aliceBaseKey, m.baseKey))) {
    const r = await decryptWhisper(record, m.message);
    return { ...r, identityKey: m.identityKey, usedPreKeyId: undefined as number | undefined };
  }
  const spk = await keys.signedPreKey(m.signedPreKeyId);
  if (!spk) throw new Error('pré-clé signée inconnue');
  let opk: KeyPair | undefined;
  if (m.preKeyId !== undefined) {
    opk = await keys.preKey(m.preKeyId);
    if (!opk) throw new Error('pré-clé déjà utilisée ou inconnue');
  }
  const fresh = await respondSession(keys.identity, keys.registrationId, spk, opk, m.identityKey, m.baseKey, m.registrationId);
  const { state, plaintext } = await decryptWithState(fresh, m.message);
  const previous = states.slice(0, MAX_PREVIOUS_STATES);
  return { record: { current: state, previous }, plaintext, identityKey: m.identityKey, usedPreKeyId: m.preKeyId };
}
