// OMEMO end-to-end encryption, version 0.3 of XEP-0384 (namespace "eu.siacs.conversations.axolotl"),
// the version spoken by Conversations, Dino, Gajim, Monal, Cheogram, Movim…
//   - device list: PEP node eu.siacs.conversations.axolotl.devicelist (item "current")
//   - bundle: PEP node eu.siacs.conversations.axolotl.bundles:<device id> (access_model=open)
//   - message: <encrypted><header sid><key rid [prekey]/>…<iv/></header><payload/></encrypted>,
//     payload = AES-128-GCM, per-device key = Signal-encrypted (16-byte key ‖ 16-byte GCM tag)
// OMEMO 2 ("urn:xmpp:omemo:2", see v2.ts) is spoken too, with the same device id and identity key:
// a message is encrypted with OMEMO 2 for the devices that publish an OMEMO 2 device list and with
// 0.3 for the others (both elements in the same message when needed); OMEMO 2 is preferred on reception.
// Trust: "blind trust before verification" (BTBV, as Conversations): new devices are trusted until
// one device of that contact is verified; after that, new devices need a manual decision.

import type { XmppClient } from '../client';
import { bareJid } from '../client';
import { StanzaError } from '../connection';
import { Emitter } from '../emitter';
import { b64decodeBytes, b64encode } from '../sasl';
import { type XNode, child, childText, childrenOf, x } from '../xml';
import { type KeyPair, concat, edPublicOf, edToMont, generateKeyPair, xeddsaSign, xeddsaVerify } from './curve';
import {
  type IdentityKeyPair, type PreKeyBundle, type SessionRecord, decryptPreKey, decryptWhisper, emptyRecord, encrypt as sessionEncrypt,
  initiateSession, parsePub, serializePub,
} from './signal';
import type { KV } from './storage';
import {
  BUNDLES2_NODE, type Bundle2, DEVICES2_NODE, NS2, type Record2, decryptKex2, decryptMessage2, decryptPayload, emptyRecord2,
  encrypt2, encryptPayload, initiate2, parseEncrypted2, parseEnvelope, sceEnvelope,
} from './v2';

export const OMEMO_NS = 'eu.siacs.conversations.axolotl';
export const DEVICELIST_NODE = OMEMO_NS + '.devicelist';
export const BUNDLES_NODE = OMEMO_NS + '.bundles:';
const PUBSUB = 'http://jabber.org/protocol/pubsub';
const PREKEY_COUNT = 100;
const SPK_ROTATE_MS = 7 * 24 * 3600e3;
const enc = new TextEncoder();
const dec = new TextDecoder();

export type Trust = 'blind' | 'verified' | 'untrusted' | 'undecided';

export interface DeviceInfo {
  jid: string;
  id: number;
  fingerprint: string; // hex, 64 chars (as shown by Conversations / Dino)
  trust: Trust | 'unknown'; // unknown = key not fetched yet
  active: boolean; // listed in the contact's current device list
  self?: boolean; // this device
}

export interface Decrypted {
  text: string | null; // null: key transport message (no content)
  deviceId: number;
  trust: Trust;
  fingerprint: string;
}

export class OmemoError extends Error {
  constructor(message: string, public code: 'no-devices' | 'no-session' | 'not-for-us' | 'decrypt' | 'invalid', public jids: string[] = []) {
    super(message);
  }
}

interface OwnState {
  deviceId: number;
  registrationId: number;
  identity: IdentityKeyPair;
  spk: { id: number; kp: KeyPair; sig: Uint8Array; sig2?: Uint8Array; created: number };
  oldSpk?: { id: number; kp: KeyPair; until: number };
  nextPreKeyId: number;
}

interface IdentityRecord {
  key: Uint8Array; // serialized identity key (33 bytes)
  trust: Trust;
}

const hex = (b: Uint8Array) => [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
export const fingerprintOf = (identitySer: Uint8Array) => hex(parsePub(identitySer));
/** 64 hex chars grouped by 8, like Conversations. */
export const formatFingerprint = (fp: string) => fp.match(/.{1,8}/g)?.join(' ') ?? fp;
const randomId = () => (crypto.getRandomValues(new Uint32Array(1))[0] % 0x7ffffffe) + 1;
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

async function sha256hex(s: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
}

function publishOptions(maxItems?: string) {
  const f = (v: string, val: string) => x('field', { var: v }, x('value', {}, val));
  return x('publish-options', {},
    x('x', { xmlns: 'jabber:x:data', type: 'submit' },
      x('field', { var: 'FORM_TYPE', type: 'hidden' }, x('value', {}, 'http://jabber.org/protocol/pubsub#publish-options')),
      f('pubsub#persist_items', 'true'), f('pubsub#access_model', 'open'), maxItems ? f('pubsub#max_items', maxItems) : null));
}

export function parseBundle2(el: Element | null): Bundle2 {
  const spkEl = child(el, 'spk', NS2);
  const sig = childText(el, 'spks', NS2);
  const ik = childText(el, 'ik', NS2);
  if (!el || !spkEl || !sig || !ik) throw new OmemoError('bundle incomplet', 'invalid');
  const b64 = (s: string) => b64decodeBytes(s.replace(/\s+/g, ''));
  return {
    identityKey: b64(ik),
    signedPreKeyId: parseInt(spkEl.getAttribute('id') ?? '0', 10),
    signedPreKey: b64(spkEl.textContent ?? ''),
    signedPreKeySignature: b64(sig),
    preKeys: childrenOf(child(el, 'prekeys', NS2), 'pk')
      .map((p) => ({ id: parseInt(p.getAttribute('id') ?? '', 10), key: b64(p.textContent ?? '') }))
      .filter((p) => Number.isInteger(p.id) && p.key.length === 32),
  };
}

/** Identity record key (0.3 serialized X25519 form) of an OMEMO 2 Ed25519 identity. */
function identityFromEd(ed: Uint8Array): Uint8Array {
  const u = edToMont(ed);
  if (!u) throw new OmemoError("clé d'identité invalide", 'invalid');
  return serializePub(u);
}

/** The <encrypted/> element to read in a message: OMEMO 2 first, then 0.3. */
export function encryptedOf(msg: Element | null | undefined): Element | undefined {
  if (!msg) return undefined;
  return child(msg, 'encrypted', NS2) ?? child(msg, 'encrypted', OMEMO_NS) ?? undefined;
}

export function parseDeviceList(list: Element | null): number[] {
  return childrenOf(list, 'device')
    .map((d) => parseInt(d.getAttribute('id') ?? '', 10))
    .filter((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31);
}

export function parseBundle(el: Element | null): PreKeyBundle & { preKeys: { id: number; key: Uint8Array }[] } {
  const spkEl = child(el, 'signedPreKeyPublic');
  const sig = childText(el, 'signedPreKeySignature');
  const ik = childText(el, 'identityKey');
  if (!el || !spkEl || !sig || !ik) throw new OmemoError('bundle incomplet', 'invalid');
  const b64 = (s: string) => b64decodeBytes(s.replace(/\s+/g, ''));
  const preKeys = childrenOf(child(el, 'prekeys'), 'preKeyPublic')
    .map((p) => ({ id: parseInt(p.getAttribute('preKeyId') ?? '', 10), key: b64(p.textContent ?? '') }))
    .filter((p) => Number.isInteger(p.id));
  return {
    identityKey: b64(ik),
    signedPreKeyId: parseInt(spkEl.getAttribute('signedPreKeyId') ?? '0', 10),
    signedPreKey: b64(spkEl.textContent ?? ''),
    signedPreKeySignature: b64(sig),
    preKeys,
  };
}

/** Parsed <encrypted/> element. */
export function parseEncrypted(el: Element) {
  const header = child(el, 'header');
  const sid = parseInt(header?.getAttribute('sid') ?? '', 10);
  const iv = childText(header, 'iv');
  if (!header || !Number.isInteger(sid) || !iv) throw new OmemoError('message OMEMO invalide', 'invalid');
  return {
    sid,
    iv: iv.trim(),
    payload: childText(el, 'payload')?.trim() ?? null,
    keys: childrenOf(header, 'key').map((k) => ({
      rid: parseInt(k.getAttribute('rid') ?? '', 10),
      prekey: k.getAttribute('prekey') === 'true' || k.getAttribute('prekey') === '1',
      data: (k.textContent ?? '').trim(),
    })),
  };
}

const cacheKey = (sid: number, iv: string, payload: string | null) => sha256hex(`${sid}|${iv}|${payload ?? ''}`);
const cacheKey2 = (sid: number, payload: string | null) => sha256hex(`2|${sid}|${payload ?? ''}`);
type Version = 1 | 2;
const listNode = (v: Version) => (v === 2 ? DEVICES2_NODE : DEVICELIST_NODE);

type Events = { devices: { jid: string }; trust: { jid: string } };

export class OmemoManager extends Emitter<Events> {
  own!: OwnState;
  ready: Promise<void>;
  private lists = { 1: new Map<string, number[]>(), 2: new Map<string, number[]>() };
  private listFetch = { 1: new Map<string, Promise<number[]>>(), 2: new Map<string, Promise<number[]>>() };
  private queue: Promise<unknown> = Promise.resolve();
  private republish: ReturnType<typeof setTimeout> | null = null;
  private readyResolve!: () => void;
  private readyReject!: (e: unknown) => void;

  constructor(private client: XmppClient, private kv: KV) {
    super();
    this.ready = new Promise((res, rej) => {
      this.readyResolve = res;
      this.readyReject = rej;
    });
    this.ready.catch(() => {});
    client.conn.on('message', (el) => {
      this.onKeyTransport(el);
      const items = child(child(el, 'event', PUBSUB + '#event'), 'items');
      const node = items?.getAttribute('node');
      if (node !== DEVICELIST_NODE && node !== DEVICES2_NODE) return;
      const from = bareJid(el.getAttribute('from') ?? client.bare);
      const v: Version = node === DEVICES2_NODE ? 2 : 1;
      const item = child(items, 'item');
      const ids = parseDeviceList(v === 2 ? child(item, 'devices', NS2) : child(item, 'list', OMEMO_NS));
      void this.setList(from, ids, v);
    });
  }

  get deviceId() {
    return this.own?.deviceId ?? 0;
  }
  get fingerprint() {
    return this.own ? hex(this.own.identity.pub) : '';
  }
  /** Our identity key in its OMEMO 2 (Ed25519) form. */
  get identityEd() {
    return edPublicOf(this.own.identity.priv);
  }

  /** Serializes everything that touches keys and sessions. */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // ---------- own keys ----------

  async start() {
    try {
      await this.init();
      this.readyResolve();
    } catch (e) {
      this.readyReject(e);
      throw e;
    }
  }

  private async init() {
    let own = await this.kv.get<OwnState>('own');
    if (!own) {
      const identity = generateKeyPair();
      const spkKp = generateKeyPair();
      own = {
        deviceId: randomId(),
        registrationId: (crypto.getRandomValues(new Uint16Array(1))[0] % 16380) + 1,
        identity,
        spk: { id: 1, kp: spkKp, sig: await xeddsaSign(identity.priv, serializePub(spkKp.pub)), created: Date.now() },
        nextPreKeyId: 1,
      };
      await this.kv.set('own', own);
    }
    this.own = own;
    await this.rotateSignedPreKey();
    await this.fillPreKeys();
    await this.publishBundle();
    await this.ensureInOwnList(1);
    await this.ensureInOwnList(2);
  }

  private async rotateSignedPreKey() {
    const own = this.own;
    if (own.oldSpk && own.oldSpk.until < Date.now()) delete own.oldSpk;
    if (Date.now() - own.spk.created > SPK_ROTATE_MS) {
      own.oldSpk = { id: own.spk.id, kp: own.spk.kp, until: Date.now() + 4 * SPK_ROTATE_MS };
      const kp = generateKeyPair();
      own.spk = { id: own.spk.id + 1, kp, sig: await xeddsaSign(own.identity.priv, serializePub(kp.pub)), created: Date.now() };
    }
    // OMEMO 2 signs the raw key (0.3 the serialized one): an Ed25519 signature with our identity
    if (!own.spk.sig2) own.spk.sig2 = await xeddsaSign(own.identity.priv, own.spk.kp.pub);
    await this.kv.set('own', own);
  }

  private async fillPreKeys() {
    const have = await this.kv.keys('pk:');
    for (let n = have.length; n < PREKEY_COUNT; n++) {
      await this.kv.set('pk:' + this.own.nextPreKeyId, generateKeyPair());
      this.own.nextPreKeyId++;
    }
    await this.kv.set('own', this.own);
  }

  async publishBundle() {
    const own = this.own;
    const ids = (await this.kv.keys('pk:')).map((k) => parseInt(k.slice(3), 10)).sort((a, b) => a - b);
    const pre = [];
    for (const id of ids) {
      const kp = await this.kv.get<KeyPair>('pk:' + id);
      if (kp) pre.push(x('preKeyPublic', { preKeyId: id }, b64encode(serializePub(kp.pub))));
    }
    const bundle = x('bundle', { xmlns: OMEMO_NS },
      x('signedPreKeyPublic', { signedPreKeyId: own.spk.id }, b64encode(serializePub(own.spk.kp.pub))),
      x('signedPreKeySignature', {}, b64encode(own.spk.sig)),
      x('identityKey', {}, b64encode(serializePub(own.identity.pub))),
      x('prekeys', {}, ...pre));
    await this.publish(BUNDLES_NODE + own.deviceId, bundle);
    const pre2 = [];
    for (const id of ids) {
      const kp = await this.kv.get<KeyPair>('pk:' + id);
      if (kp) pre2.push(x('pk', { id }, b64encode(kp.pub)));
    }
    const bundle2 = x('bundle', { xmlns: NS2 },
      x('spk', { id: own.spk.id }, b64encode(own.spk.kp.pub)),
      x('spks', {}, b64encode(own.spk.sig2!)),
      x('ik', {}, b64encode(this.identityEd)),
      x('prekeys', {}, ...pre2));
    // one item per device in a shared node (XEP-0384 §5.3.2), so the node keeps several items
    await this.publish(BUNDLES2_NODE, bundle2, String(own.deviceId), 'max');
  }

  private async publish(node: string, payload: XNode, itemId = 'current', maxItems?: string) {
    const iq = (opts: boolean) => this.client.conn.iq('set', undefined,
      x('pubsub', { xmlns: PUBSUB }, x('publish', { node }, x('item', { id: itemId }, payload)), opts ? publishOptions(maxItems) : null));
    try {
      await iq(true);
    } catch (e) {
      // servers without publish-options (or with another access model): publish with defaults
      if (e instanceof StanzaError && (e.condition === 'conflict' || e.condition === 'feature-not-implemented' || e.condition === 'bad-request')) await iq(false);
      else throw e;
    }
  }

  private async ensureInOwnList(v: Version) {
    const ids = await this.fetchList(this.client.bare, v);
    if (!ids.includes(this.own.deviceId)) await this.publishList([...ids, this.own.deviceId], v);
  }

  private async publishList(ids: number[], v: Version) {
    ids = [...new Set(ids)];
    this.lists[v].set(this.client.bare, ids);
    if (v === 2) await this.publish(DEVICES2_NODE, x('devices', { xmlns: NS2 }, ...ids.map((id) => x('device', { id, label: id === this.own.deviceId ? 'Dissonance' : undefined }))));
    else await this.publish(DEVICELIST_NODE, x('list', { xmlns: OMEMO_NS }, ...ids.map((id) => x('device', { id }))));
  }

  /** Removes other devices of ours from the published lists (e.g. old browsers). */
  async removeOwnDevices(ids: number[]) {
    for (const v of [1, 2] as Version[]) {
      const cur = await this.fetchList(this.client.bare, v);
      const keep = cur.filter((id) => id === this.own.deviceId || !ids.includes(id));
      if (keep.length !== cur.length) await this.publishList(keep, v);
    }
    this.emit('devices', { jid: this.client.bare });
  }

  // ---------- device lists ----------

  private async setList(jid: string, ids: number[], v: Version) {
    this.lists[v].set(jid, ids);
    await this.kv.set((v === 2 ? 'devs2:' : 'devs:') + jid, ids);
    if (jid === this.client.bare && this.own && !ids.includes(this.own.deviceId)) {
      void this.publishList([...ids, this.own.deviceId], v).catch(() => {});
    }
    this.emit('devices', { jid });
  }

  private async fetchList(jid: string, v: Version): Promise<number[]> {
    jid = bareJid(jid);
    let p = this.listFetch[v].get(jid);
    if (p) return p;
    p = (async () => {
      try {
        const to = jid === this.client.bare ? undefined : jid;
        const res = await this.client.conn.iq('get', to, x('pubsub', { xmlns: PUBSUB }, x('items', { node: listNode(v), max_items: 1 })));
        const item = child(child(child(res, 'pubsub', PUBSUB), 'items'), 'item');
        const ids = parseDeviceList(v === 2 ? child(item, 'devices', NS2) : child(item, 'list', OMEMO_NS));
        await this.setList(jid, ids, v);
        return ids;
      } catch (e) {
        if (e instanceof StanzaError) {
          await this.setList(jid, [], v);
          return [];
        }
        const cached = await this.kv.get<number[]>((v === 2 ? 'devs2:' : 'devs:') + jid);
        return cached ?? [];
      } finally {
        this.listFetch[v].delete(jid);
      }
    })();
    this.listFetch[v].set(jid, p);
    return p;
  }

  private async idsOf(jid: string, v: Version, refresh: boolean) {
    if (!refresh) {
      const c = this.lists[v].get(jid);
      if (c) return c;
    }
    return this.fetchList(jid, v);
  }

  /** Device ids of a contact, both OMEMO versions (cached; `refresh` asks the server again). */
  async deviceIds(jid: string, refresh = false): Promise<number[]> {
    jid = bareJid(jid);
    const [a, b] = await Promise.all([this.idsOf(jid, 1, refresh), this.idsOf(jid, 2, refresh)]);
    return [...new Set([...a, ...b])];
  }

  /** Device ids per version: OMEMO 2 when the device publishes it, 0.3 otherwise. */
  private async targetsOf(jid: string, refresh: boolean) {
    const [v1, v2] = await Promise.all([this.idsOf(jid, 1, refresh), this.idsOf(jid, 2, refresh)]);
    return { v2, v1: v1.filter((id) => !v2.includes(id)) };
  }

  /** True if the contact has at least one device that can receive OMEMO messages. */
  async supports(jid: string, refresh = false) {
    const ids = (await this.deviceIds(jid, refresh)).filter((id) => !(jid === this.client.bare && id === this.deviceId));
    return ids.length > 0;
  }

  /** Devices of a contact with their fingerprints (fetching unknown keys), for the trust screen. */
  async devices(jid: string): Promise<DeviceInfo[]> {
    jid = bareJid(jid);
    const ids = await this.deviceIds(jid, true);
    const known = (await this.kv.keys(`ident:${jid}:`)).map((k) => parseInt(k.slice(k.lastIndexOf(':') + 1), 10));
    const out: DeviceInfo[] = [];
    for (const id of [...new Set([...ids, ...known])]) {
      if (jid === this.client.bare && id === this.deviceId) {
        out.push({ jid, id, fingerprint: this.fingerprint, trust: 'verified', active: true, self: true });
        continue;
      }
      let rec = await this.kv.get<IdentityRecord>(`ident:${jid}:${id}`);
      if (!rec && ids.includes(id)) {
        try {
          const two = (await this.idsOf(jid, 2, false)).includes(id);
          const key = two ? identityFromEd((await this.fetchBundle2(jid, id)).identityKey) : (await this.fetchBundle(jid, id)).identityKey;
          await this.lock(() => this.checkIdentity(jid, id, key));
          rec = await this.kv.get<IdentityRecord>(`ident:${jid}:${id}`);
        } catch {
          /* no bundle */
        }
      }
      out.push({ jid, id, fingerprint: rec ? fingerprintOf(rec.key) : '', trust: rec?.trust ?? 'unknown', active: ids.includes(id) });
    }
    return out;
  }

  async setTrust(jid: string, id: number, trust: Trust) {
    jid = bareJid(jid);
    await this.lock(async () => {
      const rec = await this.kv.get<IdentityRecord>(`ident:${jid}:${id}`);
      if (!rec) return;
      rec.trust = trust;
      await this.kv.set(`ident:${jid}:${id}`, rec);
    });
    this.emit('trust', { jid });
  }

  /** Records the identity key of a device and returns its trust level (BTBV). Call inside lock(). */
  private async checkIdentity(jid: string, id: number, key: Uint8Array): Promise<Trust> {
    const k = `ident:${jid}:${id}`;
    const rec = await this.kv.get<IdentityRecord>(k);
    if (rec && eq(rec.key, key)) return rec.trust;
    let verified = false;
    for (const other of await this.kv.keys(`ident:${jid}:`)) {
      if ((await this.kv.get<IdentityRecord>(other))?.trust === 'verified') verified = true;
    }
    // a key that changes for the same device id is never accepted silently once something is verified
    const trust: Trust = verified ? 'undecided' : 'blind';
    await this.kv.set(k, { key, trust } satisfies IdentityRecord);
    if (rec) await this.kv.del(`sess:${jid}:${id}`);
    this.emit('trust', { jid });
    return trust;
  }

  private async fetchBundle(jid: string, id: number) {
    const to = jid === this.client.bare ? undefined : jid;
    const res = await this.client.conn.iq('get', to, x('pubsub', { xmlns: PUBSUB }, x('items', { node: BUNDLES_NODE + id, max_items: 1 })));
    const item = child(child(child(res, 'pubsub', PUBSUB), 'items'), 'item');
    const b = parseBundle(child(item, 'bundle', OMEMO_NS));
    const ok = await xeddsaVerify(parsePub(b.identityKey), b.signedPreKey, b.signedPreKeySignature);
    if (!ok) throw new OmemoError(`signature du bundle invalide (${jid}, appareil ${id})`, 'invalid');
    return b;
  }

  private async fetchBundle2(jid: string, id: number) {
    const to = jid === this.client.bare ? undefined : jid;
    const res = await this.client.conn.iq('get', to, x('pubsub', { xmlns: PUBSUB }, x('items', { node: BUNDLES2_NODE }, x('item', { id: String(id) }))));
    const item = childrenOf(child(child(res, 'pubsub', PUBSUB), 'items'), 'item').find((i) => i.getAttribute('id') === String(id));
    return parseBundle2(child(item ?? null, 'bundle', NS2));
  }

  // ---------- encryption ----------

  /**
   * Builds the <encrypted/> elements for every trusted device of `jids` and of our other devices:
   * OMEMO 2 for the devices that publish it, 0.3 for the others (one or two elements).
   * `plaintext` null makes key transport elements (no payload).
   */
  async encrypt(jids: string[], plaintext: string | null): Promise<XNode[]> {
    await this.ready;
    const me = this.client.bare;
    const peers = [...new Set(jids.map(bareJid))].filter((j) => j !== me);
    // network first (device lists and bundles), outside the lock
    const lists = new Map<string, { v1: number[]; v2: number[] }>();
    // ask the server again when nothing is cached, or when the cache says "no device" (a list published
    // before we were contacts reaches us by no notification)
    const stale = (j: string) => !this.lists[1].has(j) || !this.lists[2].has(j) || (!this.lists[1].get(j)!.length && !this.lists[2].get(j)!.length);
    await Promise.all([...peers, me].map(async (j) => lists.set(j, await this.targetsOf(j, stale(j)))));
    const missing = peers.filter((j) => !lists.get(j)!.v1.length && !lists.get(j)!.v2.length);
    if (missing.length) throw new OmemoError(`pas d'appareil OMEMO pour ${missing.join(', ')}`, 'no-devices', missing);
    const notSelf = (jid: string) => (id: number) => !(jid === me && id === this.deviceId);
    const targets = [...lists].flatMap(([jid, l]) => [
      ...l.v1.filter(notSelf(jid)).map((id) => ({ jid, id, v: 1 as Version })),
      ...l.v2.filter(notSelf(jid)).map((id) => ({ jid, id, v: 2 as Version })),
    ]);
    const bundles = new Map<string, Promise<unknown>>();
    for (const t of targets) {
      const tk = `${t.v}:${t.jid}:${t.id}`;
      if (t.v === 1 && !(await this.kv.get(`sess:${t.jid}:${t.id}`))) bundles.set(tk, this.fetchBundle(t.jid, t.id));
      if (t.v === 2 && !(await this.kv.get<Record2>(`sess2:${t.jid}:${t.id}`))?.current) bundles.set(tk, this.fetchBundle2(t.jid, t.id));
    }
    for (const p of bundles.values()) p.catch(() => {});

    return this.lock(async () => {
      const reached = new Set<string>();
      const out: XNode[] = [];
      const t1 = targets.filter((t) => t.v === 1), t2 = targets.filter((t) => t.v === 2);
      const allowed = async (jid: string, id: number) => {
        const ident = await this.kv.get<IdentityRecord>(`ident:${jid}:${id}`);
        return !(ident && (ident.trust === 'untrusted' || ident.trust === 'undecided'));
      };

      if (t2.length) {
        const { payload, keyMaterial } = await encryptPayload(plaintext === null ? null : sceEnvelope(plaintext, me));
        const byJid = new Map<string, XNode[]>();
        for (const t of t2) {
          try {
            if (!(await allowed(t.jid, t.id))) continue;
            const sk = `sess2:${t.jid}:${t.id}`;
            let rec = (await this.kv.get<Record2>(sk)) ?? emptyRecord2();
            if (!rec.current) {
              const b = (await bundles.get(`2:${t.jid}:${t.id}`)) as Bundle2 | undefined ?? (await this.fetchBundle2(t.jid, t.id));
              const trust = await this.checkIdentity(t.jid, t.id, identityFromEd(b.identityKey));
              if (trust === 'untrusted' || trust === 'undecided') continue;
              rec = { current: await initiate2(this.own.identity, this.identityEd, b), previous: rec.previous };
            }
            const r = await encrypt2(rec.current!, keyMaterial);
            await this.kv.set(sk, rec);
            const list = byJid.get(t.jid) ?? [];
            list.push(x('key', { rid: t.id, kex: r.kex ? 'true' : undefined }, b64encode(r.data)));
            byJid.set(t.jid, list);
            reached.add(t.jid);
          } catch (e) {
            console.warn(`OMEMO 2 : appareil ${t.id} de ${t.jid} ignoré`, e);
          }
        }
        if (byJid.size) {
          const payloadB64 = payload ? b64encode(payload) : null;
          if (plaintext !== null) await this.kv.set('plain:' + (await cacheKey2(this.deviceId, payloadB64)), plaintext);
          out.push(x('encrypted', { xmlns: NS2 },
            x('header', { sid: this.deviceId }, ...[...byJid].map(([jid, keys]) => x('keys', { jid }, ...keys))),
            payloadB64 ? x('payload', {}, payloadB64) : null));
        }
      }

      if (t1.length) {
        const key = crypto.getRandomValues(new Uint8Array(16));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        let payload: Uint8Array | null = null;
        let keyMaterial: Uint8Array;
        if (plaintext !== null) {
          const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
          const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, k, enc.encode(plaintext)));
          payload = ct.slice(0, ct.length - 16);
          keyMaterial = concat(key, ct.slice(ct.length - 16));
        } else keyMaterial = concat(key, crypto.getRandomValues(new Uint8Array(16)));
        const keys: XNode[] = [];
        for (const t of t1) {
          try {
            if (!(await allowed(t.jid, t.id))) continue;
            const sk = `sess:${t.jid}:${t.id}`;
            let rec = await this.kv.get<SessionRecord>(sk);
            if (!rec?.current) {
              const b = (await bundles.get(`1:${t.jid}:${t.id}`)) as Awaited<ReturnType<OmemoManager['fetchBundle']>> | undefined ?? (await this.fetchBundle(t.jid, t.id));
              const trust = await this.checkIdentity(t.jid, t.id, b.identityKey);
              if (trust === 'untrusted' || trust === 'undecided') continue;
              const pk = b.preKeys.length ? b.preKeys[crypto.getRandomValues(new Uint32Array(1))[0] % b.preKeys.length] : undefined;
              const state = await initiateSession(this.own.identity, this.own.registrationId, { ...b, preKeyId: pk?.id, preKey: pk?.key });
              rec = { ...(rec ?? emptyRecord()), current: state };
            }
            const r = await sessionEncrypt(rec, keyMaterial);
            await this.kv.set(sk, rec);
            keys.push(x('key', { rid: t.id, prekey: r.type === 'prekey' ? 'true' : undefined }, b64encode(r.body)));
            reached.add(t.jid);
          } catch (e) {
            console.warn(`OMEMO : appareil ${t.id} de ${t.jid} ignoré`, e);
          }
        }
        if (keys.length) {
          const ivB64 = b64encode(iv), payloadB64 = payload ? b64encode(payload) : null;
          if (plaintext !== null) await this.kv.set('plain:' + (await cacheKey(this.deviceId, ivB64, payloadB64)), plaintext);
          out.push(x('encrypted', { xmlns: OMEMO_NS },
            x('header', { sid: this.deviceId }, ...keys, x('iv', {}, ivB64)),
            payloadB64 ? x('payload', {}, payloadB64) : null));
        }
      }
      const unreached = peers.filter((j) => !reached.has(j));
      if (unreached.length) throw new OmemoError(`aucun appareil OMEMO utilisable pour ${unreached.join(', ')}`, 'no-session', unreached);
      if (!out.length) {
        // nobody else to encrypt for (only this device): an OMEMO 2 element without keys keeps the text readable here
        const { payload } = await encryptPayload(plaintext === null ? null : sceEnvelope(plaintext, me));
        const payloadB64 = payload ? b64encode(payload) : null;
        if (plaintext !== null) await this.kv.set('plain:' + (await cacheKey2(this.deviceId, payloadB64)), plaintext);
        out.push(x('encrypted', { xmlns: NS2 }, x('header', { sid: this.deviceId }), payloadB64 ? x('payload', {}, payloadB64) : null));
      }
      return out;
    });
  }

  /** Stanza children for an encrypted message (OMEMO elements + hints + fallback body for other clients). */
  async messageNodes(jids: string[], plaintext: string): Promise<XNode[]> {
    const els = await this.encrypt(jids, plaintext);
    // EME names the version older clients can read when there is one
    const legacy = els.some((e) => e.attrs.xmlns === OMEMO_NS);
    return [
      ...els,
      x('encryption', { xmlns: 'urn:xmpp:eme:0', namespace: legacy ? OMEMO_NS : NS2, name: legacy ? 'OMEMO' : 'OMEMO 2' }),
      x('store', { xmlns: 'urn:xmpp:hints' }),
    ];
  }

  // ---------- decryption ----------

  /**
   * Decrypts an <encrypted/> element sent by `sender` (bare JID). When the message carries both OMEMO
   * versions and this one has no key for our device, the other element is tried.
   */
  async decrypt(el: Element, sender: string): Promise<Decrypted> {
    try {
      return el.namespaceURI === NS2 ? await this.decrypt2(el, sender) : await this.decrypt1(el, sender);
    } catch (e) {
      const other = el.parentElement && child(el.parentElement, 'encrypted', el.namespaceURI === NS2 ? OMEMO_NS : NS2);
      if (other && e instanceof OmemoError && e.code === 'not-for-us') {
        return other.namespaceURI === NS2 ? this.decrypt2(other, sender) : this.decrypt1(other, sender);
      }
      throw e;
    }
  }

  private async identOf(sender: string, sid: number) {
    if (sender === this.client.bare && sid === this.deviceId) return { trust: 'verified' as Trust, fingerprint: this.fingerprint };
    const r = await this.kv.get<IdentityRecord>(`ident:${sender}:${sid}`);
    return { trust: r?.trust ?? ('blind' as Trust), fingerprint: r ? fingerprintOf(r.key) : '' };
  }

  private async decrypt2(el: Element, sender: string): Promise<Decrypted> {
    await this.ready;
    sender = bareJid(sender);
    let m: ReturnType<typeof parseEncrypted2>;
    try {
      m = parseEncrypted2(el);
    } catch (e) {
      throw new OmemoError(String((e as Error).message), 'invalid');
    }
    const ck = await cacheKey2(m.sid, m.payload);
    const cached = await this.kv.get<string>('plain:' + ck);
    if (cached !== undefined) return { text: cached, deviceId: m.sid, ...(await this.identOf(sender, m.sid)) };
    if (sender === this.client.bare && m.sid === this.deviceId) throw new OmemoError('message envoyé depuis cet appareil (texte non conservé)', 'not-for-us');
    const me = this.client.bare.toLowerCase();
    const k = m.keys.find((kk) => kk.rid === this.deviceId && (!kk.jid || kk.jid === me));
    if (!k) throw new OmemoError('message non chiffré pour cet appareil', 'not-for-us');

    let cachedInLock: string | undefined;
    const keyMaterial = await this.lock(async () => {
      cachedInLock = await this.kv.get<string>('plain:' + ck);
      if (cachedInLock !== undefined) return new Uint8Array(0);
      const sk = `sess2:${sender}:${m.sid}`;
      const rec = (await this.kv.get<Record2>(sk)) ?? emptyRecord2();
      const data = b64decodeBytes(k.data);
      let out: { record: Record2; plaintext: Uint8Array };
      if (k.kex) {
        const own = this.own;
        const r = await decryptKex2(rec, data, {
          identity: own.identity,
          ourEd: this.identityEd,
          signedPreKey: async (id) => (id === own.spk.id ? own.spk.kp : id === own.oldSpk?.id ? own.oldSpk.kp : undefined),
          preKey: (id) => this.kv.get<KeyPair>('pk:' + id),
        });
        await this.checkIdentity(sender, m.sid, identityFromEd(r.identityKey));
        if (r.usedPreKeyId !== undefined) {
          await this.kv.del('pk:' + r.usedPreKeyId);
          this.scheduleRepublish();
        }
        out = r;
      } else {
        out = await decryptMessage2(rec, data);
      }
      await this.kv.set(sk, out.record);
      return out.plaintext;
    }).catch((e) => {
      throw e instanceof OmemoError ? e : new OmemoError('déchiffrement impossible : ' + (e?.message ?? e), 'decrypt');
    });

    if (cachedInLock !== undefined) return { text: cachedInLock, deviceId: m.sid, ...(await this.identOf(sender, m.sid)) };
    if (m.payload === null) return { text: null, deviceId: m.sid, ...(await this.identOf(sender, m.sid)) };
    let text: string;
    try {
      text = parseEnvelope(await decryptPayload(b64decodeBytes(m.payload), keyMaterial), sender);
    } catch (e) {
      throw new OmemoError(String((e as Error).message ?? 'contenu du message altéré'), 'decrypt');
    }
    await this.kv.set('plain:' + ck, text);
    return { text, deviceId: m.sid, ...(await this.identOf(sender, m.sid)) };
  }

  private async decrypt1(el: Element, sender: string): Promise<Decrypted> {
    await this.ready;
    sender = bareJid(sender);
    const m = parseEncrypted(el);
    const ck = await cacheKey(m.sid, m.iv, m.payload);
    const cached = await this.kv.get<string>('plain:' + ck);
    const identOf = () => this.identOf(sender, m.sid);
    if (cached !== undefined) return { text: cached, deviceId: m.sid, ...(await identOf()) };
    if (sender === this.client.bare && m.sid === this.deviceId) throw new OmemoError('message envoyé depuis cet appareil (texte non conservé)', 'not-for-us');
    const k = m.keys.find((kk) => kk.rid === this.deviceId);
    if (!k) throw new OmemoError("message non chiffré pour cet appareil", 'not-for-us');

    let cachedInLock: string | undefined;
    const keyMaterial = await this.lock(async () => {
      // the same message may be decrypted twice at once (live and from the archive): only once really
      cachedInLock = await this.kv.get<string>('plain:' + ck);
      if (cachedInLock !== undefined) return new Uint8Array(0);
      const sk = `sess:${sender}:${m.sid}`;
      const rec = (await this.kv.get<SessionRecord>(sk)) ?? emptyRecord();
      const data = b64decodeBytes(k.data);
      let out: { record: SessionRecord; plaintext: Uint8Array };
      if (k.prekey) {
        const own = this.own;
        const r = await decryptPreKey(rec, data, {
          identity: own.identity,
          registrationId: own.registrationId,
          signedPreKey: async (id) => (id === own.spk.id ? own.spk.kp : id === own.oldSpk?.id ? own.oldSpk.kp : undefined),
          preKey: (id) => this.kv.get<KeyPair>('pk:' + id),
        });
        await this.checkIdentity(sender, m.sid, r.identityKey);
        if (r.usedPreKeyId !== undefined) {
          await this.kv.del('pk:' + r.usedPreKeyId);
          this.scheduleRepublish();
        }
        out = r;
      } else {
        out = await decryptWhisper(rec, data);
      }
      await this.kv.set(sk, out.record);
      return out.plaintext;
    }).catch((e) => {
      throw e instanceof OmemoError ? e : new OmemoError('déchiffrement impossible : ' + (e?.message ?? e), 'decrypt');
    });

    if (cachedInLock !== undefined) return { text: cachedInLock, deviceId: m.sid, ...(await identOf()) };
    if (m.payload === null) return { text: null, deviceId: m.sid, ...(await identOf()) };
    let key = keyMaterial, payload = b64decodeBytes(m.payload);
    if (keyMaterial.length >= 32) {
      key = keyMaterial.slice(0, 16);
      payload = concat(payload, keyMaterial.slice(16, 32));
    }
    let text: string;
    try {
      const ck2 = await crypto.subtle.importKey('raw', key as BufferSource, 'AES-GCM', false, ['decrypt']);
      const iv = b64decodeBytes(m.iv);
      text = dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource, tagLength: 128 }, ck2, payload as BufferSource));
    } catch {
      throw new OmemoError('contenu du message altéré', 'decrypt');
    }
    await this.kv.set('plain:' + ck, text);
    return { text, deviceId: m.sid, ...(await identOf()) };
  }

  /** Empty OMEMO messages (no payload) only move the ratchet forward: handled here, silently. */
  private onKeyTransport(el: Element) {
    let msg: Element | null = el;
    let from = el.getAttribute('from') ?? '';
    const carbon = child(el, 'sent', 'urn:xmpp:carbons:2') ?? child(el, 'received', 'urn:xmpp:carbons:2');
    if (carbon) {
      if (bareJid(from) !== this.client.bare) return;
      msg = child(child(carbon, 'forwarded', 'urn:xmpp:forward:0'), 'message');
      from = msg?.getAttribute('from') ?? '';
    }
    const encEl = encryptedOf(msg);
    if (!msg || !encEl || child(encEl, 'payload') || msg.getAttribute('type') === 'groupchat' || msg.getAttribute('type') === 'error') return;
    void this.decrypt(encEl, from || this.client.bare).catch(() => {});
  }

  private scheduleRepublish() {
    if (this.republish) return;
    this.republish = setTimeout(() => {
      this.republish = null;
      void this.lock(async () => {
        await this.fillPreKeys();
        await this.publishBundle();
      }).catch((e) => console.warn('OMEMO : publication du bundle impossible', e));
    }, 1000);
  }
}

export { accountStorage, IdbKV, MemoryKV, type KV } from './storage';
export { encryptFile, decryptAesgcmUrl, isAesgcmUrl, safeBlobType } from './files';
