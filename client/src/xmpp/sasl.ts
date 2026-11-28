// SASL mechanisms: SCRAM-SHA-256, SCRAM-SHA-1 (RFC 5802/7677) and PLAIN, using WebCrypto.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64encode = (data: Uint8Array | string): string => {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

export const b64decodeBytes = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const b64decode = (s: string): string => dec.decode(b64decodeBytes(s));

type Hash = 'SHA-1' | 'SHA-256';

async function hmac(hash: Hash, key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data as BufferSource));
}

async function digest(hash: Hash, data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(hash, data as BufferSource));
}

async function hi(hash: Hash, password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = hash === 'SHA-1' ? 160 : 256;
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash, salt: salt as BufferSource, iterations }, k, bits));
}

const xor = (a: Uint8Array, b: Uint8Array) => a.map((v, i) => v ^ b[i]);

const saslName = (s: string) => s.normalize('NFKC').replace(/=/g, '=3D').replace(/,/g, '=2C');

export interface Mechanism {
  name: string;
  initial(): Promise<string>; // raw (not base64) initial response
  challenge(data: string): Promise<string>;
  success(data: string): Promise<void>;
}

export class Plain implements Mechanism {
  name = 'PLAIN';
  constructor(private user: string, private pass: string) {}
  async initial() {
    return `\0${this.user}\0${this.pass}`;
  }
  async challenge(): Promise<string> {
    throw new Error('PLAIN: challenge inattendu');
  }
  async success() {}
}

export class Scram implements Mechanism {
  name: string;
  private hash: Hash;
  private cnonce = b64encode(crypto.getRandomValues(new Uint8Array(18)));
  private clientFirstBare = '';
  private serverSignature: Uint8Array | null = null;

  constructor(hash: Hash, private user: string, private pass: string) {
    this.hash = hash;
    this.name = hash === 'SHA-1' ? 'SCRAM-SHA-1' : 'SCRAM-SHA-256';
  }

  async initial() {
    this.clientFirstBare = `n=${saslName(this.user)},r=${this.cnonce}`;
    return 'n,,' + this.clientFirstBare;
  }

  async challenge(serverFirst: string) {
    const attrs = Object.fromEntries(serverFirst.split(',').map((p) => [p[0], p.slice(2)]));
    const nonce = attrs.r, salt = attrs.s, iter = parseInt(attrs.i, 10);
    if (!nonce?.startsWith(this.cnonce) || !salt || !(iter > 0)) throw new Error('SCRAM: challenge invalide');
    const salted = await hi(this.hash, this.pass.normalize('NFKC'), b64decodeBytes(salt), iter);
    const clientKey = await hmac(this.hash, salted, enc.encode('Client Key'));
    const storedKey = await digest(this.hash, clientKey);
    const withoutProof = `c=${b64encode('n,,')},r=${nonce}`;
    const authMessage = enc.encode(`${this.clientFirstBare},${serverFirst},${withoutProof}`);
    const clientSignature = await hmac(this.hash, storedKey, authMessage);
    const serverKey = await hmac(this.hash, salted, enc.encode('Server Key'));
    this.serverSignature = await hmac(this.hash, serverKey, authMessage);
    return `${withoutProof},p=${b64encode(xor(clientKey, clientSignature))}`;
  }

  async success(data: string) {
    const v = data.split(',').find((p) => p.startsWith('v='))?.slice(2);
    if (!v || !this.serverSignature || v !== b64encode(this.serverSignature)) {
      throw new Error('SCRAM: signature du serveur invalide');
    }
  }
}

export function pickMechanism(offered: string[], user: string, pass: string, preferred?: string): Mechanism {
  const all: Record<string, () => Mechanism> = {
    'SCRAM-SHA-256': () => new Scram('SHA-256', user, pass),
    'SCRAM-SHA-1': () => new Scram('SHA-1', user, pass),
    PLAIN: () => new Plain(user, pass),
  };
  const order = preferred ? [preferred] : Object.keys(all);
  for (const m of order) if (offered.includes(m) && all[m]) return all[m]();
  throw new Error('Aucun mécanisme SASL compatible: ' + offered.join(', '));
}
