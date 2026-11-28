// Encrypted file sharing (XEP-0454, "aesgcm://" links), as Conversations, Dino, Gajim and Monal:
// the file is encrypted with AES-256-GCM (tag appended), uploaded as is, and the link
// aesgcm://host/path#<iv hex><key hex> is sent inside the OMEMO message.

const hex = (b: Uint8Array) => [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

export const isAesgcmUrl = (url: string) => /^aesgcm:\/\/[^#]+#[0-9a-f]{88}([0-9a-f]{8})?$/i.test(url.trim());

/** Encrypts a file; upload `file`, then share `toAesgcm(httpsUrl)`. */
export async function encryptFile(input: File): Promise<{ file: File; toAesgcm: (url: string) => string }> {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, k, await input.arrayBuffer());
  const file = new File([ct], input.name, { type: 'application/octet-stream' });
  return { file, toAesgcm: (url) => url.replace(/^https?:\/\//i, 'aesgcm://').replace(/#.*$/, '') + '#' + hex(iv) + hex(key) };
}

/**
 * Type given to a blob: URL. Such a URL belongs to our origin, so a page type (text/html, SVG,
 * XML…) chosen by the sender would run with access to the account and the OMEMO keys if opened in
 * a tab. Only passive types are kept, the rest becomes a plain download.
 */
export function safeBlobType(type: string | null | undefined): string {
  const t = (type ?? '').toLowerCase().split(';')[0].trim();
  if (/^image\/(png|jpeg|gif|webp|avif)$/.test(t) || /^(audio|video)\/[a-z0-9.+-]+$/.test(t) || t === 'text/plain') return t;
  return 'application/octet-stream';
}

/** Downloads and decrypts an aesgcm:// link (fetched over https). */
export async function decryptAesgcmUrl(url: string, type = 'application/octet-stream'): Promise<Blob> {
  const [loc, frag] = url.trim().split('#');
  const raw = unhex(frag);
  // 12-byte IV (current) or 16-byte IV (older clients) followed by the 32-byte key
  const ivLen = raw.length === 48 ? 16 : 12;
  const iv = raw.slice(0, ivLen), key = raw.slice(ivLen, ivLen + 32);
  let http = loc.replace(/^aesgcm:\/\//i, 'https://');
  // the link always says https; a server tried locally without TLS serves the same path over http
  if (typeof location !== 'undefined' && location.protocol === 'http:' && new URL(http).host === location.host) http = 'http' + http.slice(5);
  const res = await fetch(http);
  if (!res.ok) throw new Error('téléchargement impossible (' + res.status + ')');
  const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, k, await res.arrayBuffer());
  return new Blob([plain], { type: safeBlobType(type) });
}
