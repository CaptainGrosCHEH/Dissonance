// High-level XMPP client: roster, presence, 1:1 chat, carbons, delivery receipts.

import { type Attachment, attachmentNodes, parseAttachment } from './attachments';
import { Connection, type ConnectOptions, newId } from './connection';
import { Emitter } from './emitter';
import { threadOf } from './extras';
import { type MessageMeta, RETRACT_FALLBACK, cutRanges, parseMeta, retractNodes } from './edits';
import { type ArchiveFilter, NS, type XNode, child, childNS, childText, childrenOf, mamQueryForm, x } from './xml';

const BLOCKING_NS = 'urn:xmpp:blocking';

const OMEMO_NS = 'eu.siacs.conversations.axolotl';
const OMEMO2_NS = 'urn:xmpp:omemo:2';

export const bareJid = (jid: string) => jid.split('/')[0].toLowerCase();
export const resourceOf = (jid: string) => (jid.includes('/') ? jid.slice(jid.indexOf('/') + 1) : '');

export type Subscription = 'none' | 'to' | 'from' | 'both';
export interface RosterItem {
  jid: string;
  name: string;
  groups: string[];
  subscription: Subscription;
  ask: boolean; // our subscription request is pending
}

export type Show = 'available' | 'away' | 'chat' | 'dnd' | 'xa';
export interface ResourcePresence {
  show: Show;
  status: string;
  priority: number;
}

export const CHAT_STATES_NS = 'http://jabber.org/protocol/chatstates';
export const CHAT_MARKERS_NS = 'urn:xmpp:chat-markers:0';
export type ChatState = 'active' | 'composing' | 'paused' | 'inactive' | 'gone';
const CHAT_STATES: ChatState[] = ['composing', 'paused', 'active', 'inactive', 'gone'];

export interface ChatMessage {
  id: string;
  from: string; // bare JID of the author
  to: string; // bare JID of the recipient
  peer: string; // bare JID of the conversation partner
  body: string;
  type: string;
  stamp: Date;
  delayed: boolean;
  outgoing: boolean;
  carbon?: 'sent' | 'received';
  attachment?: Attachment;
  archiveId?: string;
  /** OMEMO <encrypted/> element: `body` is then only the fallback text, decrypt with OmemoManager */
  encrypted?: Element;
  /** reactions (XEP-0444): this message only sets the sender's reactions to message `id` */
  reactionsTo?: { id: string; emojis: string[] };
  /** correction, retraction, reply (body without the quote unless encrypted: see meta.replyCut) */
  meta: MessageMeta;
  /** thread (XEP-0201): id of its first message */
  thread?: string;
}

export function parseReactions(msgEl: Element) {
  const r = child(msgEl, 'reactions', 'urn:xmpp:reactions:0');
  if (!r || !r.getAttribute('id')) return undefined;
  return { id: r.getAttribute('id')!, emojis: [...new Set(childrenOf(r, 'reaction').map((e) => (e.textContent ?? '').trim()).filter(Boolean))].slice(0, 20) };
}

const MAM_NS = 'urn:xmpp:mam:2';

type ClientEvents = {
  online: string;
  disconnected: { reason: string };
  roster: RosterItem[];
  rosterItem: RosterItem | { jid: string; removed: true };
  presence: { jid: string; resource: string; presence: ResourcePresence | null };
  subscriptionRequest: { from: string };
  message: ChatMessage;
  receipt: { id: string; from: string };
  displayed: { peer: string; id: string; mine: boolean };
  chatState: { from: string; state: ChatState };
  blocklist: string[];
};

export class XmppClient extends Emitter<ClientEvents> {
  conn = new Connection();
  roster = new Map<string, RosterItem>();
  /** blocked addresses or domains (XEP-0191) */
  blocked = new Set<string>();
  presences = new Map<string, Map<string, ResourcePresence>>();
  pendingRequests = new Set<string>();
  ownPresence: ResourcePresence = { show: 'available', status: '', priority: 0 };
  /** Domains handled by other modules (e.g. the MUC service): ignored by the 1:1 chat logic. */
  serviceDomains = new Set<string>();

  private isService(jid: string) {
    const bare = bareJid(jid);
    return this.serviceDomains.has(bare.slice(bare.indexOf('@') + 1));
  }

  get jid() {
    return this.conn.jid;
  }
  get bare() {
    return bareJid(this.conn.jid);
  }

  constructor() {
    super();
    this.conn.on('disconnected', (d) => this.emit('disconnected', d));
    this.conn.on('message', (el) => this.onMessage(el));
    this.conn.on('presence', (el) => this.onPresence(el));
    this.conn.handleIq((iq) => this.onIq(iq));
  }

  async connect(opts: ConnectOptions & { presence?: Partial<ResourcePresence> }) {
    await this.conn.connect(opts);
    await this.fetchRoster();
    await this.fetchBlocklist().catch(() => {});
    try {
      await this.conn.iq('set', undefined, x('enable', { xmlns: NS.carbons }));
    } catch {
      /* carbons unsupported: fine */
    }
    this.setPresence(opts.presence ?? {});
    this.emit('online', this.jid);
    return this.jid;
  }

  disconnect() {
    try {
      this.conn.send(x('presence', { type: 'unavailable' }));
    } catch {}
    this.conn.disconnect();
  }

  // ---------- roster ----------

  private parseItem(el: Element): RosterItem {
    return {
      jid: bareJid(el.getAttribute('jid') ?? ''),
      name: el.getAttribute('name') ?? '',
      groups: childrenOf(el, 'group').map((g) => g.textContent ?? ''),
      subscription: (el.getAttribute('subscription') ?? 'none') as Subscription,
      ask: el.getAttribute('ask') === 'subscribe',
    };
  }

  async fetchBlocklist() {
    const res = await this.conn.iq('get', undefined, x('blocklist', { xmlns: BLOCKING_NS }));
    this.blocked = new Set(childrenOf(child(res, 'blocklist', BLOCKING_NS), 'item').map((i) => i.getAttribute('jid') ?? '').filter(Boolean));
    this.emit('blocklist', [...this.blocked]);
  }

  /** Block (or unblock) an address: no more messages, calls or presence from it. */
  async setBlocked(jid: string, on: boolean) {
    await this.conn.iq('set', undefined, x(on ? 'block' : 'unblock', { xmlns: BLOCKING_NS }, x('item', { jid })));
    if (on) this.blocked.add(jid);
    else this.blocked.delete(jid);
    this.emit('blocklist', [...this.blocked]);
  }

  isBlocked(jid: string) {
    const bare = bareJid(jid);
    return this.blocked.has(bare) || this.blocked.has(bare.split('@').pop() ?? '');
  }

  async fetchRoster() {
    const res = await this.conn.iq('get', undefined, x('query', { xmlns: NS.roster }));
    this.roster.clear();
    for (const it of childrenOf(child(res, 'query', NS.roster), 'item')) {
      const item = this.parseItem(it);
      this.roster.set(item.jid, item);
    }
    this.emit('roster', [...this.roster.values()]);
    return [...this.roster.values()];
  }

  private onIq(iq: Element): boolean {
    const q = child(iq, 'query', NS.roster);
    if (q && iq.getAttribute('type') === 'set') {
      const from = iq.getAttribute('from');
      if (from && bareJid(from) !== this.bare) return false; // spoofed push
      for (const it of childrenOf(q, 'item')) {
        const item = this.parseItem(it);
        if (it.getAttribute('subscription') === 'remove') {
          this.roster.delete(item.jid);
          this.emit('rosterItem', { jid: item.jid, removed: true });
        } else {
          this.roster.set(item.jid, item);
          this.emit('rosterItem', item);
        }
      }
      this.conn.send(x('iq', { type: 'result', id: iq.getAttribute('id') ?? '' }));
      return true;
    }
    const blk = child(iq, 'block', BLOCKING_NS) ?? child(iq, 'unblock', BLOCKING_NS);
    if (blk && iq.getAttribute('type') === 'set') {
      const from = iq.getAttribute('from');
      if (from && bareJid(from) !== this.bare) return false;
      const items = childrenOf(blk, 'item').map((i) => i.getAttribute('jid') ?? '').filter(Boolean);
      if (blk.localName === 'block') items.forEach((j) => this.blocked.add(j));
      else if (items.length) items.forEach((j) => this.blocked.delete(j));
      else this.blocked.clear();
      this.emit('blocklist', [...this.blocked]);
      this.conn.send(x('iq', { type: 'result', id: iq.getAttribute('id') ?? '' }));
      return true;
    }
    if (child(iq, 'ping', NS.ping) && iq.getAttribute('type') === 'get') {
      this.conn.send(x('iq', { type: 'result', id: iq.getAttribute('id') ?? '', to: iq.getAttribute('from') ?? undefined }));
      return true;
    }
    return false;
  }

  /** Add a contact to the roster and ask to see their presence. */
  async addContact(jid: string, name = '', groups: string[] = []) {
    jid = bareJid(jid);
    await this.conn.iq('set', undefined, x('query', { xmlns: NS.roster }, x('item', { jid, name }, ...groups.map((g) => x('group', {}, g)))));
    this.conn.send(x('presence', { to: jid, type: 'subscribe' }));
  }

  async renameContact(jid: string, name: string, groups?: string[]) {
    const cur = this.roster.get(bareJid(jid));
    const g = groups ?? cur?.groups ?? [];
    await this.conn.iq('set', undefined, x('query', { xmlns: NS.roster }, x('item', { jid: bareJid(jid), name }, ...g.map((n) => x('group', {}, n)))));
  }

  async removeContact(jid: string) {
    await this.conn.iq('set', undefined, x('query', { xmlns: NS.roster }, x('item', { jid: bareJid(jid), subscription: 'remove' })));
  }

  approveSubscription(jid: string) {
    jid = bareJid(jid);
    this.pendingRequests.delete(jid);
    this.conn.send(x('presence', { to: jid, type: 'subscribed' }));
    // reciprocate so both sides see each other
    const it = this.roster.get(jid);
    if (!it || (it.subscription !== 'to' && it.subscription !== 'both' && !it.ask)) {
      this.conn.send(x('presence', { to: jid, type: 'subscribe' }));
    }
  }

  denySubscription(jid: string) {
    jid = bareJid(jid);
    this.pendingRequests.delete(jid);
    this.conn.send(x('presence', { to: jid, type: 'unsubscribed' }));
  }

  // ---------- presence ----------

  setPresence(p: Partial<ResourcePresence>) {
    this.ownPresence = { ...this.ownPresence, ...p };
    const { show, status, priority } = this.ownPresence;
    this.conn.send(
      x('presence', {},
        show !== 'available' ? x('show', {}, show) : null,
        status ? x('status', {}, status) : null,
        priority ? x('priority', {}, String(priority)) : null),
    );
  }

  private onPresence(el: Element) {
    const from = el.getAttribute('from') ?? '';
    if (this.isService(from)) return;
    const bare = bareJid(from);
    const type = el.getAttribute('type') ?? '';
    if (type === 'subscribe') {
      const it = this.roster.get(bare);
      // contact we already asked → approve automatically (mutual add)
      if (it && (it.ask || it.subscription === 'to')) {
        this.conn.send(x('presence', { to: bare, type: 'subscribed' }));
      } else {
        this.pendingRequests.add(bare);
        this.emit('subscriptionRequest', { from: bare });
      }
      return;
    }
    if (type === 'subscribed' || type === 'unsubscribe' || type === 'unsubscribed' || type === 'error') return;
    const res = resourceOf(from);
    let map = this.presences.get(bare);
    if (type === 'unavailable') {
      map?.delete(res);
      if (map && !map.size) this.presences.delete(bare);
      this.emit('presence', { jid: bare, resource: res, presence: null });
      return;
    }
    if (type !== '') return;
    if (!map) this.presences.set(bare, (map = new Map()));
    const pres: ResourcePresence = {
      show: (childText(el, 'show') as Show) || 'available',
      status: childText(el, 'status') ?? '',
      priority: parseInt(childText(el, 'priority') ?? '0', 10) || 0,
    };
    map.set(res, pres);
    this.emit('presence', { jid: bare, resource: res, presence: pres });
  }

  /** Best presence across resources (null = offline). */
  presenceOf(jid: string): ResourcePresence | null {
    const map = this.presences.get(bareJid(jid));
    if (!map?.size) return null;
    const rank: Record<Show, number> = { chat: 5, available: 4, away: 3, xa: 2, dnd: 1 };
    return [...map.values()].sort((a, b) => b.priority - a.priority || rank[b.show] - rank[a.show])[0];
  }

  // ---------- messages ----------

  /** Send a chat message. With an attachment and no text, the body is the file URL (compatible with all clients). */
  /** Sets our reactions to a message (XEP-0444); an empty list removes them. */
  react(to: string, messageId: string, emojis: string[]) {
    this.conn.send(x('message', { to: bareJid(to), type: 'chat', id: newId() },
      x('reactions', { xmlns: 'urn:xmpp:reactions:0', id: messageId }, ...emojis.map((e) => x('reaction', {}, e))),
      x('store', { xmlns: 'urn:xmpp:hints' })));
  }

  sendMessage(to: string, body: string, opts: { id?: string; attachment?: Attachment; extra?: XNode[]; fallback?: string; noReceipt?: boolean } = {}): ChatMessage {
    const id = opts.id ?? newId();
    to = bareJid(to);
    const att = opts.attachment;
    if (att && !body) body = att.url;
    // with `extra` (e.g. OMEMO), the visible <body> is the fallback text for other clients
    this.conn.send(
      x('message', { to, type: 'chat', id }, x('body', {}, opts.fallback ?? body), ...(att ? attachmentNodes(att) : []), ...(opts.extra ?? []),
        opts.noReceipt ? null : x('request', { xmlns: NS.receipts })),
    );
    return { id, from: this.bare, to, peer: to, body, type: 'chat', stamp: new Date(), delayed: false, outgoing: true, attachment: att, meta: {} };
  }

  /** Typing notification (XEP-0085). */
  sendChatState(to: string, state: ChatState) {
    this.conn.send(x('message', { to: bareJid(to), type: 'chat', id: newId() }, x(state, { xmlns: CHAT_STATES_NS }), x('no-store', { xmlns: 'urn:xmpp:hints' })));
  }

  /** Read marker (XEP-0333) for the message with this id. */
  sendDisplayed(to: string, id: string) {
    this.conn.send(x('message', { to: bareJid(to), type: 'chat', id: newId() }, x('displayed', { xmlns: CHAT_MARKERS_NS, id }), x('store', { xmlns: 'urn:xmpp:hints' })));
  }

  /** Retracts one of our messages (XEP-0424). */
  retract(to: string, id: string) {
    this.conn.send(x('message', { to: bareJid(to), type: 'chat', id: newId() }, x('body', {}, RETRACT_FALLBACK), ...retractNodes(id)));
  }

  sendFile(to: string, attachment: Attachment, caption = '', opts: { id?: string } = {}): ChatMessage {
    return this.sendMessage(to, caption, { ...opts, attachment });
  }

  /**
   * Load past 1:1 messages with a contact from the server archive (XEP-0313), latest first page.
   * Pass `before: result.first` to load older ones.
   */
  async history(jid: string, opts: { max?: number; before?: string; after?: string; filter?: ArchiveFilter } = {}) {
    const queryid = newId();
    const messages: ChatMessage[] = [];
    const off = this.conn.on('message', (el) => {
      const result = child(el, 'result', MAM_NS);
      if (!result || result.getAttribute('queryid') !== queryid || bareJid(el.getAttribute('from') ?? this.bare) !== this.bare) return;
      const fwd = child(result, 'forwarded', NS.forward);
      const inner = child(fwd, 'message');
      if (!inner) return;
      const m = this.parseChat(inner, childNS(fwd, NS.delay));
      if (m) {
        m.archiveId = result.getAttribute('id') ?? '';
        messages.push(m);
      }
    });
    try {
      const res = await this.conn.iq('set', undefined,
        x('query', { xmlns: MAM_NS, queryid },
          mamQueryForm({ ...opts.filter, with: jid ? bareJid(jid) : undefined }),
          x('set', { xmlns: 'http://jabber.org/protocol/rsm' }, x('max', {}, String(opts.max ?? 50)),
            opts.after !== undefined ? x('after', {}, opts.after) : x('before', {}, opts.before ?? ''))));
      const fin = child(res, 'fin', MAM_NS);
      const rsm = child(fin, 'set', 'http://jabber.org/protocol/rsm');
      return { messages, complete: fin?.getAttribute('complete') === 'true', first: childText(rsm, 'first') ?? '', count: parseInt(childText(rsm, 'count') ?? '0', 10) };
    } finally {
      off();
    }
  }

  private parseChat(msgEl: Element, delayEl?: Element | null): ChatMessage | null {
    const encrypted = (child(msgEl, 'encrypted', OMEMO2_NS) ?? child(msgEl, 'encrypted', OMEMO_NS));
    const reactionsTo = parseReactions(msgEl);
    const meta = parseMeta(msgEl);
    let body = childText(msgEl, 'body') ?? ((encrypted && child(encrypted, 'payload')) || reactionsTo || meta.retracted ? '' : null);
    if (body === null) return null;
    if (meta.retract || meta.retracted) body = '';
    else if (!encrypted) body = cutRanges(body, meta.replyCut);
    const fromBare = bareJid(msgEl.getAttribute('from') ?? this.bare);
    const toBare = bareJid(msgEl.getAttribute('to') ?? this.bare);
    const outgoing = fromBare === this.bare;
    const delay = delayEl ?? childNS(msgEl, NS.delay);
    const stamp = delay?.getAttribute('stamp');
    return {
      id: msgEl.getAttribute('id') ?? '',
      from: fromBare,
      to: toBare,
      peer: outgoing ? toBare : fromBare,
      body,
      type: msgEl.getAttribute('type') ?? 'chat',
      stamp: stamp ? new Date(stamp) : new Date(),
      delayed: !!delay,
      outgoing,
      attachment: parseAttachment(msgEl),
      encrypted: (child(msgEl, 'encrypted', OMEMO2_NS) ?? child(msgEl, 'encrypted', OMEMO_NS)) ?? undefined,
      reactionsTo,
      meta,
      thread: threadOf(msgEl),
    };
  }

  private onMessage(el: Element) {
    if (child(el, 'result', MAM_NS)) return; // archive results are collected by history()
    let from = el.getAttribute('from') ?? '';
    if (this.isService(from)) return;
    let msgEl = el;
    let carbon: 'sent' | 'received' | undefined;
    const carbonEl = child(el, 'sent', NS.carbons) ?? child(el, 'received', NS.carbons);
    if (carbonEl) {
      if (bareJid(from) !== this.bare) return; // forged carbon
      const inner = child(child(carbonEl, 'forwarded', NS.forward), 'message');
      if (!inner) return;
      carbon = carbonEl.localName as 'sent' | 'received';
      msgEl = inner;
      from = inner.getAttribute('from') ?? '';
    }
    const type = msgEl.getAttribute('type') ?? 'normal';
    if (type === 'error' || type === 'groupchat') return; // groupchat handled by MUC module
    const fromBare = bareJid(from);
    const toBare = bareJid(msgEl.getAttribute('to') ?? this.bare);
    const id = msgEl.getAttribute('id') ?? '';

    const receipt = child(msgEl, 'received', NS.receipts);
    if (receipt) {
      if (!carbon) this.emit('receipt', { id: receipt.getAttribute('id') ?? '', from: fromBare });
      return;
    }
    // read marker (XEP-0333): the other person (or my other device) saw up to this message
    const shown = child(msgEl, 'displayed', CHAT_MARKERS_NS);
    if (shown?.getAttribute('id')) {
      const mine = fromBare === this.bare;
      this.emit('displayed', { peer: mine ? toBare : fromBare, id: shown.getAttribute('id')!, mine });
    }
    // typing (XEP-0085), only from the other person
    const state = CHAT_STATES.find((s) => child(msgEl, s, CHAT_STATES_NS));
    if (state && fromBare !== this.bare && !carbon) this.emit('chatState', { from: fromBare, state });
    const encrypted = (child(msgEl, 'encrypted', OMEMO2_NS) ?? child(msgEl, 'encrypted', OMEMO_NS)) ?? undefined;
    const reactionsTo = parseReactions(msgEl);
    const meta = parseMeta(msgEl);
    let body = childText(msgEl, 'body') ?? ((encrypted && child(encrypted, 'payload')) || reactionsTo ? '' : null);
    if (body === null) return;
    if (meta.retract) body = '';
    else if (!encrypted) body = cutRanges(body, meta.replyCut);
    const outgoing = fromBare === this.bare;
    if (!outgoing && !carbon && child(msgEl, 'request', NS.receipts) && id) {
      this.conn.send(x('message', { to: from, id: newId() }, x('received', { xmlns: NS.receipts, id })));
    }
    const delay = childNS(msgEl, NS.delay) ?? childNS(el, NS.delay);
    const stamp = delay?.getAttribute('stamp');
    this.emit('message', {
      id,
      from: fromBare,
      to: toBare,
      peer: outgoing ? toBare : fromBare,
      body,
      type,
      stamp: stamp ? new Date(stamp) : new Date(),
      delayed: !!delay,
      outgoing,
      carbon,
      attachment: encrypted ? undefined : parseAttachment(msgEl),
      encrypted,
      reactionsTo,
      meta,
      thread: threadOf(msgEl),
    });
  }

  async ping(): Promise<number> {
    const t = performance.now();
    await this.conn.iq('get', this.conn.domain, x('ping', { xmlns: NS.ping }));
    return performance.now() - t;
  }
}
