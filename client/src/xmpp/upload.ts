// HTTP File Upload (XEP-0363) with progress and cancellation.

import { type Attachment, guessType } from './attachments';
import type { XmppClient } from './client';
import { StanzaError } from './connection';
import { NS, child, childText, childrenOf, x } from './xml';

export const UPLOAD_NS = 'urn:xmpp:http:upload:0';

export class FileTooLargeError extends Error {
  constructor(public maxSize: number) {
    super(`Fichier trop volumineux (maximum ${Math.round(maxSize / 1048576)} Mo)`);
  }
}

export interface UploadOptions {
  name?: string;
  onProgress?: (sent: number, total: number) => void;
  signal?: AbortSignal;
}

async function mediaInfo(file: Blob, type: string): Promise<Partial<Attachment>> {
  try {
    if (type.startsWith('image/') && typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(file);
      const out = { width: bmp.width, height: bmp.height };
      bmp.close();
      return out;
    }
    if ((type.startsWith('video/') || type.startsWith('audio/')) && typeof document !== 'undefined') {
      const el = document.createElement(type.startsWith('video/') ? 'video' : 'audio');
      const url = URL.createObjectURL(file);
      try {
        el.preload = 'metadata';
        el.src = url;
        await new Promise<void>((resolve, reject) => {
          el.onloadedmetadata = () => resolve();
          el.onerror = () => reject();
          setTimeout(reject, 3000);
        });
        const v = el as HTMLVideoElement;
        return {
          duration: Number.isFinite(el.duration) ? el.duration * 1000 : undefined,
          width: v.videoWidth || undefined,
          height: v.videoHeight || undefined,
        };
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } catch {
    /* metadata is optional */
  }
  return {};
}

export class FileUploader {
  service = '';
  maxSize = 0;

  constructor(private client: XmppClient) {}

  async discover(): Promise<string> {
    const conn = this.client.conn;
    const items = await conn.iq('get', conn.domain, x('query', { xmlns: NS.discoItems }));
    for (const it of childrenOf(child(items, 'query', NS.discoItems), 'item')) {
      const jid = it.getAttribute('jid') ?? '';
      try {
        const info = await conn.iq('get', jid, x('query', { xmlns: NS.discoInfo }));
        const q = child(info, 'query', NS.discoInfo);
        if (!childrenOf(q, 'feature').some((f) => f.getAttribute('var') === UPLOAD_NS)) continue;
        this.service = jid;
        for (const form of childrenOf(q, 'x', 'jabber:x:data')) {
          for (const f of childrenOf(form, 'field')) {
            if (f.getAttribute('var') === 'max-file-size') this.maxSize = parseInt(childText(f, 'value') ?? '0', 10) || 0;
          }
        }
        return jid;
      } catch {
        /* next */
      }
    }
    throw new Error("Le serveur ne propose pas l'envoi de fichiers");
  }

  async requestSlot(name: string, size: number, type: string): Promise<{ put: string; get: string; headers: Record<string, string> }> {
    if (!this.service) await this.discover();
    if (this.maxSize && size > this.maxSize) throw new FileTooLargeError(this.maxSize);
    let res: Element;
    try {
      res = await this.client.conn.iq('get', this.service, x('request', { xmlns: UPLOAD_NS, filename: name, size: String(size), 'content-type': type }));
    } catch (e) {
      if (e instanceof StanzaError) {
        const tooLarge = child(child(e.stanza, 'error'), 'file-too-large', UPLOAD_NS);
        if (tooLarge) throw new FileTooLargeError(parseInt(childText(tooLarge, 'max-file-size') ?? '0', 10));
      }
      throw e;
    }
    const slot = child(res, 'slot', UPLOAD_NS);
    const put = child(slot, 'put');
    const headers: Record<string, string> = {};
    for (const h of childrenOf(put, 'header')) {
      const n = h.getAttribute('name') ?? '';
      // only headers allowed by XEP-0363
      if (/^(authorization|cookie|expires)$/i.test(n)) headers[n] = (h.textContent ?? '').replace(/[\r\n]/g, '');
    }
    return { put: put?.getAttribute('url') ?? '', get: child(slot, 'get')?.getAttribute('url') ?? '', headers };
  }

  /** Upload a file and return the attachment to put in a message. */
  async upload(file: Blob, opts: UploadOptions = {}): Promise<Attachment> {
    const name = opts.name ?? (file as File).name ?? 'fichier';
    const type = file.type || guessType(name);
    const slot = await this.requestSlot(name, file.size, type);
    if (!/^https?:\/\//.test(slot.put) || !/^https?:\/\//.test(slot.get)) throw new Error('Emplacement invalide');
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', slot.put);
      xhr.setRequestHeader('Content-Type', type);
      for (const [k, v] of Object.entries(slot.headers)) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (ev) => opts.onProgress?.(ev.loaded, ev.total || file.size);
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Envoi refusé (${xhr.status}) : ${xhr.responseText.trim()}`)));
      xhr.onerror = () => reject(new Error("Erreur réseau pendant l'envoi"));
      xhr.onabort = () => reject(new DOMException('Envoi annulé', 'AbortError'));
      opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
      xhr.send(file);
    });
    opts.onProgress?.(file.size, file.size);
    return { url: slot.get, name, size: file.size, mediaType: type, ...(await mediaInfo(file, type)) };
  }
}
