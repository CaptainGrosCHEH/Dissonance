// Custom emojis and sticker packs of the server (urn:xmppchat:emoji:0).
import type { XmppClient } from './client';
import { child, childrenOf, x } from './xml';

export const EMOJI_NS = 'urn:xmppchat:emoji:0';

export interface CustomEmoji { name: string; url: string; by?: string }
export interface StickerPack { id: string; name: string; items: { id: string; name: string; url: string }[] }

export class EmojiClient {
  constructor(private client: XmppClient) {}

  private async call(type: 'get' | 'set', name: string, attrs: Record<string, string> = {}) {
    const res = await this.client.conn.iq(type, this.client.conn.domain, x(name, { xmlns: EMOJI_NS, ...attrs }));
    return child(res, name, EMOJI_NS);
  }

  async list(): Promise<{ emojis: CustomEmoji[]; packs: StickerPack[] }> {
    const el = await this.call('get', 'emojis');
    return {
      emojis: childrenOf(el, 'emoji').map((e) => ({ name: e.getAttribute('name') ?? '', url: e.getAttribute('url') ?? '', by: e.getAttribute('by') ?? '' })),
      packs: childrenOf(el, 'pack').map((p) => ({
        id: p.getAttribute('id') ?? '', name: p.getAttribute('name') ?? '',
        items: childrenOf(p, 'sticker').map((s) => ({ id: s.getAttribute('id') ?? '', name: s.getAttribute('name') ?? '', url: s.getAttribute('url') ?? '' })),
      })),
    };
  }
  addEmoji(name: string, url: string) {
    return this.call('set', 'emoji-add', { name, url });
  }
  deleteEmoji(name: string) {
    return this.call('set', 'emoji-delete', { name });
  }
  async addPack(name: string): Promise<string> {
    return child(await this.call('set', 'pack-add', { name }), 'pack', EMOJI_NS)?.getAttribute('id') ?? '';
  }
  deletePack(id: string) {
    return this.call('set', 'pack-delete', { id });
  }
  addSticker(pack: string, name: string, url: string) {
    return this.call('set', 'sticker-add', { pack, name, url });
  }
  deleteSticker(pack: string, id: string) {
    return this.call('set', 'sticker-delete', { pack, id });
  }
}
