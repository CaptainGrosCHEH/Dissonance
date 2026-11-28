// Attachments in messages: XEP-0066 (OOB URL, understood by every XMPP client)
// plus XEP-0446 file metadata (name, type, size, dimensions) for richer display.

import { XNode, child, childText, x } from './xml';

export const OOB_NS = 'jabber:x:oob';
export const FILE_META_NS = 'urn:xmpp:file:metadata:0';

export interface Attachment {
  url: string;
  name: string;
  size: number;
  mediaType: string;
  width?: number;
  height?: number;
  duration?: number; // milliseconds
}

export function attachmentNodes(a: Attachment): XNode[] {
  return [
    x('x', { xmlns: OOB_NS }, x('url', {}, a.url), a.name ? x('desc', {}, a.name) : null),
    x('file', { xmlns: FILE_META_NS },
      x('media-type', {}, a.mediaType),
      x('name', {}, a.name),
      x('size', {}, String(a.size)),
      a.width ? x('width', {}, String(a.width)) : null,
      a.height ? x('height', {}, String(a.height)) : null,
      a.duration ? x('length', {}, String(Math.round(a.duration))) : null),
  ];
}

export function parseAttachment(el: Element): Attachment | undefined {
  const oob = child(el, 'x', OOB_NS);
  const url = childText(oob, 'url')?.trim();
  if (!url || !/^https?:\/\//i.test(url)) return undefined;
  const meta = child(el, 'file', FILE_META_NS);
  const num = (n: string) => {
    const v = parseInt(childText(meta, n) ?? '', 10);
    return Number.isFinite(v) && v > 0 ? v : undefined;
  };
  let name = childText(meta, 'name') || childText(oob, 'desc') || '';
  if (!name) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    } catch {
      name = 'fichier';
    }
  }
  return {
    url,
    name,
    size: num('size') ?? 0,
    mediaType: childText(meta, 'media-type') || guessType(name),
    width: num('width'),
    height: num('height'),
    duration: num('length'),
  };
}

const extTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  opus: 'audio/ogg', m4a: 'audio/mp4', pdf: 'application/pdf', txt: 'text/plain', zip: 'application/zip',
};

export function guessType(name: string): string {
  return extTypes[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}
