// User profile: nickname (XEP-0172) and avatar (XEP-0084), published with PEP.
// Readable by anyone (access_model=open) so people in a shared room see them too.
// Same formats as Conversations, Gajim, Dino, Monal.

import { bareJid, type XmppClient } from './client';
import { StanzaError } from './connection';
import { Emitter } from './emitter';
import { b64decodeBytes, b64encode } from './sasl';
import { child, childText, childrenOf, x } from './xml';

const PUBSUB = 'http://jabber.org/protocol/pubsub';
export const NICK_NS = 'http://jabber.org/protocol/nick';
export const AVATAR_DATA_NS = 'urn:xmpp:avatar:data';
export const AVATAR_META_NS = 'urn:xmpp:avatar:metadata';

export interface Profile {
  jid: string;
  nick: string;
  avatar: string | null; // object URL
  avatarHash: string;
}

type Events = { profile: Profile };

async function sha1Hex(data: Uint8Array) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', data as BufferSource));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function publishOptions(access: string) {
  const f = (v: string, val: string) => x('field', { var: v }, x('value', {}, val));
  return x('publish-options', {},
    x('x', { xmlns: 'jabber:x:data', type: 'submit' },
      x('field', { var: 'FORM_TYPE', type: 'hidden' }, x('value', {}, 'http://jabber.org/protocol/pubsub#publish-options')),
      f('pubsub#persist_items', 'true'), f('pubsub#access_model', access)));
}

/** Resize an image to a square avatar (PNG, default 256 px), cropping the center. */
export async function makeAvatar(file: Blob, size = 256): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const canvas = new OffscreenCanvas(size, size);
  canvas.getContext('2d')!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
  bmp.close();
  return canvas.convertToBlob({ type: 'image/png' });
}

export class ProfileManager extends Emitter<Events> {
  private cache = new Map<string, Profile>();
  private pending = new Map<string, Promise<Profile>>();

  constructor(private client: XmppClient) {
    super();
    // live updates from contacts (PEP notifications)
    client.conn.on('message', (el) => {
      const ev = child(el, 'event', PUBSUB + '#event');
      const items = child(ev, 'items');
      const node = items?.getAttribute('node');
      if (node !== NICK_NS && node !== AVATAR_META_NS) return;
      const jid = bareJid(el.getAttribute('from') ?? client.bare);
      this.cache.delete(jid);
      void this.get(jid, true);
    });
  }

  peek(jid: string): Profile | undefined {
    return this.cache.get(bareJid(jid));
  }

  /** Profile of a user (cached). */
  get(jid: string, force = false): Promise<Profile> {
    jid = bareJid(jid);
    const c = this.cache.get(jid);
    if (c && !force) return Promise.resolve(c);
    let p = this.pending.get(jid);
    if (!p) {
      p = this.fetch(jid).finally(() => this.pending.delete(jid));
      this.pending.set(jid, p);
    }
    return p;
  }

  private async items(jid: string, node: string, id?: string): Promise<Element[]> {
    try {
      const to = jid === this.client.bare ? undefined : jid;
      const res = await this.client.conn.iq('get', to, x('pubsub', { xmlns: PUBSUB }, x('items', { node, max_items: id ? undefined : '1' }, id ? x('item', { id }) : null)));
      return childrenOf(child(child(res, 'pubsub', PUBSUB), 'items'), 'item');
    } catch (e) {
      if (e instanceof StanzaError) return [];
      throw e;
    }
  }

  private async fetch(jid: string): Promise<Profile> {
    const old = this.cache.get(jid);
    const nickItem = (await this.items(jid, NICK_NS))[0];
    const nick = childText(nickItem, 'nick', NICK_NS) ?? '';
    let avatar = old?.avatar ?? null;
    let avatarHash = old?.avatarHash ?? '';
    const meta = (await this.items(jid, AVATAR_META_NS))[0];
    const info = child(child(meta, 'metadata', AVATAR_META_NS), 'info');
    const id = info?.getAttribute('id') ?? '';
    if (!id) {
      avatar = null;
      avatarHash = '';
    } else if (id !== avatarHash) {
      const dataItem = (await this.items(jid, AVATAR_DATA_NS, id))[0];
      const b64 = childText(dataItem, 'data', AVATAR_DATA_NS);
      if (b64) {
        const bytes = b64decodeBytes(b64.replace(/\s+/g, ''));
        if ((await sha1Hex(bytes)) === id) {
          if (old?.avatar) URL.revokeObjectURL(old.avatar);
          // never a page type for a blob: URL of our origin (see safeBlobType)
          const t = info?.getAttribute('type') ?? '';
          avatar = URL.createObjectURL(new Blob([bytes as BlobPart], { type: /^image\/(png|jpeg|gif|webp|avif)$/.test(t) ? t : 'image/png' }));
          avatarHash = id;
        }
      }
    }
    const p: Profile = { jid, nick, avatar, avatarHash };
    this.cache.set(jid, p);
    this.emit('profile', p);
    return p;
  }

  async setNick(nick: string) {
    await this.client.conn.iq('set', undefined,
      x('pubsub', { xmlns: PUBSUB },
        x('publish', { node: NICK_NS }, x('item', { id: 'current' }, x('nick', { xmlns: NICK_NS }, nick))),
        publishOptions('open')));
    await this.get(this.client.bare, true);
  }

  /** Publish an avatar image (resized to 256 px PNG). Pass null to remove it. */
  async setAvatar(image: Blob | null) {
    if (!image) {
      await this.client.conn.iq('set', undefined,
        x('pubsub', { xmlns: PUBSUB }, x('publish', { node: AVATAR_META_NS }, x('item', { id: 'current' }, x('metadata', { xmlns: AVATAR_META_NS }))), publishOptions('open')));
      await this.get(this.client.bare, true);
      return;
    }
    const png = await makeAvatar(image);
    const bytes = new Uint8Array(await png.arrayBuffer());
    const id = await sha1Hex(bytes);
    // data first, then metadata (XEP-0084 §4)
    await this.client.conn.iq('set', undefined,
      x('pubsub', { xmlns: PUBSUB }, x('publish', { node: AVATAR_DATA_NS }, x('item', { id }, x('data', { xmlns: AVATAR_DATA_NS }, b64encode(bytes)))), publishOptions('open')));
    await this.client.conn.iq('set', undefined,
      x('pubsub', { xmlns: PUBSUB },
        x('publish', { node: AVATAR_META_NS },
          x('item', { id }, x('metadata', { xmlns: AVATAR_META_NS }, x('info', { id, bytes: String(bytes.length), type: 'image/png', width: '256', height: '256' })))),
        publishOptions('open')));
    await this.get(this.client.bare, true);
  }
}
