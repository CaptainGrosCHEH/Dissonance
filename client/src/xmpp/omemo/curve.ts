// Curve25519 for the Signal protocol, without dependencies: X25519 key agreement (RFC 7748) and
// XEdDSA signatures (Signal specification), i.e. Ed25519 signatures made with an X25519 key.
// BigInt arithmetic: fast enough for messaging (a few ms per operation).

const P = 2n ** 255n - 19n;
const Q = 2n ** 252n + 27742317777372353535851937790883648493n; // group order
const mod = (a: bigint, m = P) => ((a % m) + m) % m;

function pow(b: bigint, e: bigint, m = P): bigint {
  let r = 1n;
  b = mod(b, m);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}
const inv = (a: bigint) => pow(a, P - 2n);
const D = mod(-121665n * inv(121666n));
const D2 = mod(2n * D);
const SQRTM1 = pow(2n, (P - 1n) / 4n);

export const bytesToNum = (b: Uint8Array): bigint => {
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]);
  return n;
};
export const numToBytes = (n: bigint, len = 32): Uint8Array => {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
};

// ---------- X25519 ----------

export function clamp(k: Uint8Array): Uint8Array {
  const c = k.slice(0, 32);
  c[0] &= 248;
  c[31] &= 127;
  c[31] |= 64;
  return c;
}

export function x25519(scalar: Uint8Array, u: Uint8Array): Uint8Array {
  const k = bytesToNum(clamp(scalar));
  const uu = u.slice(0, 32);
  uu[31] &= 127;
  const x1 = mod(bytesToNum(uu));
  let x2 = 1n, z2 = 0n, x3 = x1, z3 = 1n, swap = 0n;
  for (let t = 254n; t >= 0n; t--) {
    const kt = (k >> t) & 1n;
    swap ^= kt;
    if (swap) [x2, x3, z2, z3] = [x3, x2, z3, z2];
    swap = kt;
    const A = x2 + z2, AA = (A * A) % P, B = x2 - z2, BB = (B * B) % P, E = AA - BB;
    const C = x3 + z3, Dd = x3 - z3, DA = (Dd * A) % P, CB = (C * B) % P;
    x3 = mod((DA + CB) ** 2n);
    z3 = mod(x1 * mod((DA - CB) ** 2n));
    x2 = mod(AA * BB);
    z2 = mod(E * (AA + 121665n * E));
  }
  if (swap) [x2, z2] = [x3, z3];
  return numToBytes(mod(x2 * inv(z2)));
}

const BASE_U = numToBytes(9n);
export const x25519Public = (priv: Uint8Array) => x25519(priv, BASE_U);

// ---------- Ed25519 points (extended coordinates) ----------

type Pt = [bigint, bigint, bigint, bigint]; // X, Y, Z, T
const ZERO: Pt = [0n, 1n, 1n, 0n];
const BY = mod(4n * inv(5n));
const BX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const BASE: Pt = [BX, BY, 1n, mod(BX * BY)];

function add(p: Pt, q: Pt): Pt {
  const A = mod((p[1] - p[0]) * (q[1] - q[0]));
  const B = mod((p[1] + p[0]) * (q[1] + q[0]));
  const C = mod(p[3] * D2 * q[3]);
  const Dd = mod(p[2] * 2n * q[2]);
  const E = B - A, F = Dd - C, G = Dd + C, H = B + A;
  return [mod(E * F), mod(G * H), mod(F * G), mod(E * H)];
}

function mul(p: Pt, n: bigint): Pt {
  let r = ZERO;
  let a = p;
  while (n > 0n) {
    if (n & 1n) r = add(r, a);
    a = add(a, a);
    n >>= 1n;
  }
  return r;
}

function encode(p: Pt): Uint8Array {
  const zi = inv(p[2]);
  const x = mod(p[0] * zi), y = mod(p[1] * zi);
  const b = numToBytes(y);
  b[31] |= Number(x & 1n) << 7;
  return b;
}

function decode(b: Uint8Array): Pt | null {
  const sign = (b[31] >> 7) & 1;
  const yb = b.slice(0, 32);
  yb[31] &= 127;
  const y = bytesToNum(yb);
  if (y >= P) return null;
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n), v = mod(D * y2 + 1n);
  const v3 = (v * v % P) * v % P;
  let x = mod(u * v3 * pow(u * v3 % P * v3 % P * v % P, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 === mod(-u)) x = mod(x * SQRTM1);
  else if (vx2 !== u) return null;
  if (x === 0n && sign) return null;
  if (Number(x & 1n) !== sign) x = P - x;
  return [x, y, 1n, mod(x * y)];
}

async function sha512(...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-512', concat(...parts) as BufferSource));
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------- XEdDSA ----------

/** XEdDSA signature (64 bytes) of `msg` with an X25519 private key. */
export async function xeddsaSign(priv: Uint8Array, msg: Uint8Array, random = crypto.getRandomValues(new Uint8Array(64))): Promise<Uint8Array> {
  const k = mod(bytesToNum(clamp(priv)), Q);
  const A = mul(BASE, bytesToNum(clamp(priv)));
  const Aenc = encode(A);
  // use the key whose Edwards public key has sign bit 0 (XEdDSA "calculate_key_pair")
  const a = Aenc[31] & 0x80 ? mod(-k, Q) : k;
  Aenc[31] &= 0x7f;
  const prefix = new Uint8Array(32).fill(0xff);
  prefix[0] = 0xfe; // hash1
  const r = mod(bytesToNum(await sha512(prefix, numToBytes(a), msg, random)), Q);
  const R = encode(mul(BASE, r));
  const h = mod(bytesToNum(await sha512(R, Aenc, msg)), Q);
  const s = mod(r + h * a, Q);
  return concat(R, numToBytes(s));
}

/** Verifies an XEdDSA signature against an X25519 public key (32 bytes, without the 0x05 prefix). */
export async function xeddsaVerify(pub: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> {
  if (sig.length !== 64 || pub.length !== 32) return false;
  const edPub = montToEd(pub);
  if (!edPub) return false;
  edPub[31] |= sig[63] & 0x80;
  const s2 = sig.slice();
  s2[63] &= 0x7f;
  return ed25519Verify(edPub, msg, s2);
}

/** Plain Ed25519 verification (RFC 8032), the signatures of OMEMO 2 bundles. */
export async function ed25519Verify(edPub: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> {
  if (sig.length !== 64 || edPub.length !== 32) return false;
  const A = decode(edPub);
  const R = sig.slice(0, 32);
  const s = bytesToNum(sig.slice(32));
  if (!A || s >= Q) return false;
  const h = mod(bytesToNum(await sha512(R, edPub, msg)), Q);
  const check = add(mul(BASE, s), mul([mod(-A[0]), A[1], A[2], mod(-A[3])], h));
  const enc = encode(check);
  return enc.every((v, i) => v === R[i]);
}

/** Ed25519 form (sign bit 0) of an X25519 public key: y = (u - 1) / (u + 1). */
export function montToEd(pub: Uint8Array): Uint8Array | null {
  const ub = pub.slice();
  ub[31] &= 127;
  const u = bytesToNum(ub);
  if (u >= P || mod(u + 1n) === 0n) return null;
  return numToBytes(mod((u - 1n) * inv(u + 1n)));
}

/** X25519 form of an Ed25519 public key: u = (1 + y) / (1 - y). */
export function edToMont(edPub: Uint8Array): Uint8Array | null {
  const yb = edPub.slice();
  yb[31] &= 127;
  const y = bytesToNum(yb);
  if (y >= P || mod(1n - y) === 0n) return null;
  return numToBytes(mod((1n + y) * inv(1n - y)));
}

/** Ed25519 public key of our X25519 identity, as XEdDSA signs with it (sign bit forced to 0). */
export function edPublicOf(priv: Uint8Array): Uint8Array {
  const A = encode(mul(BASE, bytesToNum(clamp(priv))));
  A[31] &= 0x7f;
  return A;
}

export interface KeyPair {
  priv: Uint8Array; // 32 bytes, clamped
  pub: Uint8Array; // 32 bytes
}

export function generateKeyPair(): KeyPair {
  const priv = clamp(crypto.getRandomValues(new Uint8Array(32)));
  return { priv, pub: x25519Public(priv) };
}
