// Multi-User Chat (XEP-0045): public channels ("salons") and private invite-only groups,
// with archive (XEP-0313), invitations (mediated XEP-0045 + direct XEP-0249) and bookmarks (XEP-0048).

import { type Attachment, attachmentNodes, parseAttachment } from './attachments';
import { CHAT_MARKERS_NS, CHAT_STATES_NS, bareJid, parseReactions, resourceOf, type Show, type XmppClient } from './client';
import { StanzaError, newId, stanzaErrorOf } from './connection';
import { Emitter } from './emitter';
import { PINS_NS, POLL_NS, type PollDef, type PollResults, parsePoll, parseResults, pollNodes, threadOf } from './extras';
import { EDIT_NS, type MessageMeta, RETRACT_FALLBACK, cutRanges, parseMeta, retractNodes } from './edits';
import { type ArchiveFilter, NS, type XNode, child, childNS, childText, childrenOf, mamQueryForm, x } from './xml';

const OMEMO_NS = 'eu.siacs.conversations.axolotl';
const OMEMO2_NS = 'urn:xmpp:omemo:2';

export const MUC_NS = {
  muc: 'http://jabber.org/protocol/muc',
  user: 'http://jabber.org/protocol/muc#user',
  admin: 'http://jabber.org/protocol/muc#admin',
  owner: 'http://jabber.org/protocol/muc#owner',
  data: 'jabber:x:data',
  mam: 'urn:xmpp:mam:2',
  rsm: 'http://jabber.org/protocol/rsm',
  sid: 'urn:xmpp:sid:0',
  occupantId: 'urn:xmpp:occupant-id:0',
  private: 'jabber:iq:private',
  bookmarks: 'storage:bookmarks',
  directInvite: 'jabber:x:conference',
} as const;

const PUBSUB_NS = 'http://jabber.org/protocol/pubsub';
const BOOKMARKS2_NS = 'urn:xmpp:bookmarks:1';
const ACL_NS = 'urn:xmppchat:acl:0';
export interface ACLRule { group: string; perm: string; value: 'allow' | 'deny' }
export interface ACLData { groups: { id: string; name: string; color: string }[]; rules: ACLRule[] }

export type Affiliation = 'owner' | 'admin' | 'member' | 'none' | 'outcast';
export type Role = 'moderator' | 'participant' | 'visitor' | 'none';

export interface Occupant {
  nick: string;
  jid: string; // real bare JID ('' if unknown)
  affiliation: Affiliation;
  role: Role;
  show: Show;
  status: string;
}

export interface RoomConfig {
  name: string;
  desc: string;
  persistent: boolean;
  membersOnly: boolean;
  public: boolean;
  allowInvites: boolean;
  changeSubject: boolean;
  /** voice channel (flag of this server; other servers ignore it) */
  voice?: boolean;
  /** only members (and more) write; the others are visitors */
  moderated?: boolean;
  /** voice channels: who talks ('all' or 'members') */
  voiceSpeak?: string;
  /** group of channels in the list */
  category?: string;
  /** seconds between two messages of a participant (0 = off) */
  slowMode?: number;
}

export interface GroupMessage {
  /** posted by a webhook or bot of the server (its name) */
  bot?: string;
  /** poll carried by this message */
  poll?: PollDef;
  /** thread (id of its first message) */
  thread?: string;
  room: string;
  nick: string;
  jid: string; // real bare JID of the author ('' if unknown)
  id: string;
  stanzaId: string;
  body: string;
  stamp: Date;
  delayed: boolean;
  outgoing: boolean;
  archived: boolean;
  attachment?: Attachment;
  /** OMEMO <encrypted/> element (private groups): `body` is the fallback text */
  encrypted?: Element;
  /** reactions (XEP-0444) of the author to the message with this stanza-id */
  reactionsTo?: { id: string; emojis: string[] };
  /** correction, retraction, reply */
  meta: MessageMeta;
}

export interface Bookmark {
  jid: string;
  name: string;
  nick: string;
  autojoin: boolean;
}

export class Room {
  joined = false;
  subject = '';
  occupants = new Map<string, Occupant>();
  affiliation: Affiliation = 'none';
  role: Role = 'none';
  created = false;
  constructor(public jid: string, public nick: string) {}
  get self(): Occupant | undefined {
    return this.occupants.get(this.nick);
  }
}

type MucEvents = {
  bookmarks: Bookmark[];
  roomJoined: Room;
  roomLeft: { room: string; codes: string[]; destroyed: boolean; reason: string };
  occupant: { room: string; occupant: Occupant; change: 'join' | 'leave' | 'update' | 'nick'; oldNick?: string; codes: string[] };
  groupMessage: GroupMessage;
  subject: { room: string; subject: string; nick: string };
  invitation: { room: string; from: string; reason: string; password?: string };
  decline: { room: string; from: string; reason: string };
  privateMessage: { room: string; nick: string; body: string; id: string };
  configChanged: { room: string };
  pinsChanged: { room: string; by: string; action: string; id: string };
  pollResults: { room: string; results: PollResults };
  groupChatState: { room: string; nick: string; state: 'composing' | 'paused' | 'active' };
  groupDisplayed: { room: string; nick: string; jid: string; id: string };
  roomError: { room: string; condition: string; text?: string; id?: string; kind?: 'presence' | 'message' };
};

const fieldMap: Record<keyof RoomConfig, string> = {
  name: 'muc#roomconfig_roomname',
  desc: 'muc#roomconfig_roomdesc',
  persistent: 'muc#roomconfig_persistentroom',
  membersOnly: 'muc#roomconfig_membersonly',
  public: 'muc#roomconfig_publicroom',
  allowInvites: 'muc#roomconfig_allowinvites',
  changeSubject: 'muc#roomconfig_changesubject',
  voice: 'x-xmppchat#roomconfig_voice',
  moderated: 'muc#roomconfig_moderatedroom',
  voiceSpeak: 'x-xmppchat#roomconfig_voicespeak',
  category: 'x-xmppchat#roomconfig_category',
  slowMode: 'x-xmppchat#roomconfig_slowmode',
};

const slugify = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'salon';

export class MucManager extends Emitter<MucEvents> {
  rooms = new Map<string, Room>();
  service = '';
  /** resolves once the MUC service address has been discovered after login */
  ready: Promise<string> = Promise.resolve('');
  private joins = new Map<string, { resolve: (r: Room) => void; reject: (e: Error) => void }>();
  private mamCollectors = new Map<string, (el: Element) => void>();

  constructor(private client: XmppClient) {
    super();
    const conn = client.conn;
    conn.on('online', () => {
      // usual default, then ask the server (other servers may use another address)
      this.setService('conference.' + conn.domain);
      this.ready = this.discoverService().catch(() => this.service);
    });
    conn.on('presence', (el) => this.onPresence(el));
    conn.on('message', (el) => this.onMessage(el));
    conn.on('disconnected', () => {
      for (const r of this.rooms.values()) r.joined = false;
      for (const [, j] of this.joins) j.reject(new Error('déconnecté'));
      this.joins.clear();
    });
  }

  private setService(domain: string) {
    if (this.service) this.client.serviceDomains.delete(this.service);
    this.service = domain;
    this.client.serviceDomains.add(domain);
  }

  /** Find the MUC service through service discovery (XEP-0030). */
  async discoverService(): Promise<string> {
    const conn = this.client.conn;
    const items = await conn.iq('get', conn.domain, x('query', { xmlns: NS.discoItems }));
    for (const it of childrenOf(child(items, 'query', NS.discoItems), 'item')) {
      const jid = it.getAttribute('jid') ?? '';
      try {
        const info = await conn.iq('get', jid, x('query', { xmlns: NS.discoInfo }));
        const q = child(info, 'query', NS.discoInfo);
        const isMuc = childrenOf(q, 'identity').some((i) => i.getAttribute('category') === 'conference') &&
          childrenOf(q, 'feature').some((f) => f.getAttribute('var') === MUC_NS.muc);
        if (isMuc) {
          this.setService(jid);
          return jid;
        }
      } catch {
        /* skip */
      }
    }
    return this.service;
  }

  /** A room of our service, or one joined on another server (federation). */
  private isRoom(jid: string) {
    const b = bareJid(jid);
    return b.endsWith('@' + this.service) || this.rooms.has(b) || this.joins.has(b);
  }

  // ---------- join / leave ----------

  join(roomJid: string, nick: string, opts: { history?: number; since?: Date } = {}): Promise<Room> {
    roomJid = bareJid(roomJid);
    const existing = this.rooms.get(roomJid);
    if (existing?.joined) return Promise.resolve(existing);
    const room = existing ?? new Room(roomJid, nick);
    room.nick = nick;
    this.rooms.set(roomJid, room);
    const { show, status } = this.client.ownPresence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.joins.delete(roomJid);
        reject(new Error('Délai dépassé pour rejoindre ' + roomJid));
      }, 15000);
      this.joins.set(roomJid, {
        resolve: (r) => (clearTimeout(timer), resolve(r)),
        reject: (e) => (clearTimeout(timer), this.rooms.delete(roomJid), reject(e)),
      });
      this.client.conn.send(
        x('presence', { to: `${roomJid}/${nick}` },
          x('x', { xmlns: MUC_NS.muc },
            x('history', opts.since ? { since: opts.since.toISOString() } : { maxstanzas: String(opts.history ?? 20) })),
          show !== 'available' ? x('show', {}, show) : null,
          status ? x('status', {}, status) : null),
      );
    });
  }

  leave(roomJid: string) {
    const room = this.rooms.get(bareJid(roomJid));
    if (!room) return;
    this.client.conn.send(x('presence', { to: `${room.jid}/${room.nick}`, type: 'unavailable' }));
  }

  changeNick(roomJid: string, nick: string) {
    const room = this.rooms.get(bareJid(roomJid));
    if (!room) throw new Error('Salon inconnu');
    this.client.conn.send(x('presence', { to: `${room.jid}/${nick}` }));
  }

  // ---------- messages ----------

  /** Sets our reactions to a room message, identified by its stanza-id (XEP-0444). */
  react(roomJid: string, stanzaId: string, emojis: string[]) {
    this.client.conn.send(x('message', { to: bareJid(roomJid), type: 'groupchat', id: newId() },
      x('reactions', { xmlns: 'urn:xmpp:reactions:0', id: stanzaId }, ...emojis.map((e) => x('reaction', {}, e))),
      x('store', { xmlns: 'urn:xmpp:hints' })));
  }

  send(roomJid: string, body: string, opts: { id?: string; attachment?: Attachment; extra?: XNode[]; fallback?: string } = {}): string {
    const id = opts.id ?? newId();
    const att = opts.attachment;
    if (att && !body) body = att.url;
    this.client.conn.send(x('message', { to: bareJid(roomJid), type: 'groupchat', id }, x('body', {}, opts.fallback ?? body), ...(att ? attachmentNodes(att) : []), ...(opts.extra ?? [])));
    return id;
  }

  sendFile(roomJid: string, attachment: Attachment, caption = '', opts: { id?: string } = {}): string {
    return this.send(roomJid, caption, { ...opts, attachment });
  }

  setSubject(roomJid: string, subject: string) {
    this.client.conn.send(x('message', { to: bareJid(roomJid), type: 'groupchat', id: newId() }, x('subject', {}, subject)));
  }

  sendPrivate(roomJid: string, nick: string, body: string): string {
    const id = newId();
    this.client.conn.send(
      x('message', { to: `${bareJid(roomJid)}/${nick}`, type: 'chat', id }, x('body', {}, body), x('x', { xmlns: MUC_NS.user })),
    );
    return id;
  }

  /** Invite someone; in members-only groups this also makes them a member. */
  invite(roomJid: string, jid: string, reason = '') {
    this.client.conn.send(
      x('message', { to: bareJid(roomJid), id: newId() },
        x('x', { xmlns: MUC_NS.user }, x('invite', { to: bareJid(jid) }, reason ? x('reason', {}, reason) : null))),
    );
  }

  decline(roomJid: string, inviter: string, reason = '') {
    this.client.conn.send(
      x('message', { to: bareJid(roomJid), id: newId() },
        x('x', { xmlns: MUC_NS.user }, x('decline', { to: bareJid(inviter) }, reason ? x('reason', {}, reason) : null))),
    );
  }

  // ---------- creation & configuration ----------

  /** Creates a new room with a unique address derived from its name, joins it and applies the config. */
  async createRoom(name: string, nick: string, config: Partial<RoomConfig> = {}): Promise<Room> {
    if (!this.service) throw new Error('Service de salons inconnu');
    let jid = '';
    for (let i = 0; i < 5 && !jid; i++) {
      const candidate = `${slugify(name)}-${Math.random().toString(36).slice(2, 6)}@${this.service}`;
      try {
        await this.roomInfo(candidate);
      } catch (e) {
        if (e instanceof StanzaError && e.condition === 'item-not-found') jid = candidate;
        else throw e;
      }
    }
    if (!jid) throw new Error("Impossible de trouver une adresse libre");
    const room = await this.join(jid, nick, { history: 0 });
    if (!room.created) throw new Error('Le salon existait déjà');
    await this.setConfig(jid, { name, ...config });
    return room;
  }

  /** Private group: invite-only, hidden, permanent. */
  async createGroup(name: string, nick: string, members: string[] = []): Promise<Room> {
    const room = await this.createRoom(name, nick, { membersOnly: true, public: false, persistent: true, allowInvites: true });
    for (const m of members) this.invite(room.jid, m);
    return room;
  }

  /** Channel: open to everyone, listed in the directory, permanent. */
  createChannel(name: string, nick: string, desc = '', voice = false): Promise<Room> {
    return this.createRoom(name, nick, { membersOnly: false, public: true, persistent: true, desc, ...(voice ? { voice: true } : {}) });
  }

  async getConfig(roomJid: string): Promise<RoomConfig> {
    const res = await this.client.conn.iq('get', bareJid(roomJid), x('query', { xmlns: MUC_NS.owner }));
    const form = child(child(res, 'query', MUC_NS.owner), 'x', MUC_NS.data);
    const values: Record<string, string> = {};
    for (const f of childrenOf(form, 'field')) values[f.getAttribute('var') ?? ''] = childText(f, 'value') ?? '';
    const bool = (v: string) => v === '1' || v === 'true';
    return {
      name: values[fieldMap.name] ?? '',
      desc: values[fieldMap.desc] ?? '',
      persistent: bool(values[fieldMap.persistent]),
      membersOnly: bool(values[fieldMap.membersOnly]),
      public: bool(values[fieldMap.public]),
      allowInvites: bool(values[fieldMap.allowInvites]),
      changeSubject: bool(values[fieldMap.changeSubject]),
      voice: bool(values[fieldMap.voice]),
      moderated: bool(values[fieldMap.moderated]),
      voiceSpeak: values[fieldMap.voiceSpeak] || 'all',
      category: values[fieldMap.category] ?? '',
      slowMode: parseInt(values[fieldMap.slowMode] ?? '0', 10) || 0,
    };
  }

  async setConfig(roomJid: string, config: Partial<RoomConfig>) {
    const fields = Object.entries(config).map(([k, v]) =>
      x('field', { var: fieldMap[k as keyof RoomConfig] }, x('value', {}, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))));
    await this.client.conn.iq('set', bareJid(roomJid),
      x('query', { xmlns: MUC_NS.owner },
        x('x', { xmlns: MUC_NS.data, type: 'submit' },
          x('field', { var: 'FORM_TYPE' }, x('value', {}, 'http://jabber.org/protocol/muc#roomconfig')), ...fields)));
  }

  async destroy(roomJid: string, reason = '') {
    await this.client.conn.iq('set', bareJid(roomJid),
      x('query', { xmlns: MUC_NS.owner }, x('destroy', {}, reason ? x('reason', {}, reason) : null)));
  }

  // ---------- members & moderation ----------

  async getAffiliations(roomJid: string, affiliation: Affiliation): Promise<string[]> {
    const res = await this.client.conn.iq('get', bareJid(roomJid), x('query', { xmlns: MUC_NS.admin }, x('item', { affiliation })));
    return childrenOf(child(res, 'query', MUC_NS.admin), 'item').map((i) => i.getAttribute('jid') ?? '');
  }

  /** All members of a group with their affiliation (owner/admin/member). */
  async getMembers(roomJid: string): Promise<{ jid: string; affiliation: Affiliation }[]> {
    const out: { jid: string; affiliation: Affiliation }[] = [];
    for (const a of ['owner', 'admin', 'member'] as Affiliation[]) {
      for (const jid of await this.getAffiliations(roomJid, a)) out.push({ jid, affiliation: a });
    }
    return out;
  }

  /** Public rooms of Dissonance: the people who took part, connected or not (server/participants.go). */
  async getParticipants(roomJid: string): Promise<{ jid: string; nick: string; last: string }[]> {
    const res = await this.client.conn.iq('get', bareJid(roomJid), x('participants', { xmlns: 'urn:xmppchat:room:0' }));
    return childrenOf(child(res, 'participants', 'urn:xmppchat:room:0'), 'item').map((i) => ({ jid: i.getAttribute('jid') ?? '', nick: i.getAttribute('nick') ?? '', last: i.getAttribute('last') ?? '' }));
  }

  /** Leaving a room for good: removed from its participants. */
  async forgetMe(roomJid: string) {
    await this.client.conn.iq('set', bareJid(roomJid), x('forget', { xmlns: 'urn:xmppchat:room:0' }));
  }

  async setAffiliation(roomJid: string, jid: string, affiliation: Affiliation, reason = '') {
    await this.client.conn.iq('set', bareJid(roomJid),
      x('query', { xmlns: MUC_NS.admin }, x('item', { jid: bareJid(jid), affiliation }, reason ? x('reason', {}, reason) : null)));
  }

  async kick(roomJid: string, nick: string, reason = '') {
    await this.client.conn.iq('set', bareJid(roomJid),
      x('query', { xmlns: MUC_NS.admin }, x('item', { nick, role: 'none' }, reason ? x('reason', {}, reason) : null)));
  }

  ban(roomJid: string, jid: string, reason = '') {
    return this.setAffiliation(roomJid, jid, 'outcast', reason);
  }

  /** Takes the voice (role visitor) for `seconds` (0 = until given back); by nick, or by address. */
  async mute(roomJid: string, who: { nick?: string; jid?: string }, seconds = 0, reason = '') {
    await this.client.conn.iq('set', bareJid(roomJid),
      x('query', { xmlns: MUC_NS.admin }, x('item', { nick: who.nick, jid: who.jid, role: 'visitor' },
        reason ? x('reason', {}, reason) : null, seconds ? x('duration', { xmlns: 'urn:xmppchat:mute:0' }, String(seconds)) : null)));
  }

  async unmute(roomJid: string, who: { nick?: string; jid?: string }) {
    await this.client.conn.iq('set', bareJid(roomJid),
      x('query', { xmlns: MUC_NS.admin }, x('item', { nick: who.nick, jid: who.jid, role: 'participant' })));
  }

  // ---------- discovery ----------

  /** Room service of another server (federation): its disco items, else conference.<domain>. */
  async findService(domain: string): Promise<string> {
    const conn = this.client.conn;
    try {
      const items = await conn.iq('get', domain, x('query', { xmlns: NS.discoItems }));
      for (const it of childrenOf(child(items, 'query', NS.discoItems), 'item')) {
        const jid = it.getAttribute('jid') ?? '';
        try {
          const info = await conn.iq('get', jid, x('query', { xmlns: NS.discoInfo }));
          if ([...info.getElementsByTagName('identity')].some((i) => i.getAttribute('category') === 'conference')) return jid;
        } catch {}
      }
    } catch {}
    return 'conference.' + domain;
  }

  async listPublicRooms(service = this.service): Promise<{ jid: string; name: string }[]> {
    const res = await this.client.conn.iq('get', service, x('query', { xmlns: NS.discoItems }));
    return childrenOf(child(res, 'query', NS.discoItems), 'item').map((i) => ({ jid: i.getAttribute('jid') ?? '', name: i.getAttribute('name') ?? '' }));
  }

  async roomInfo(roomJid: string) {
    const res = await this.client.conn.iq('get', bareJid(roomJid), x('query', { xmlns: NS.discoInfo }));
    const q = child(res, 'query', NS.discoInfo);
    const features = new Set(childrenOf(q, 'feature').map((f) => f.getAttribute('var')));
    const form: Record<string, string> = {};
    for (const f of childrenOf(child(q, 'x', MUC_NS.data), 'field')) form[f.getAttribute('var') ?? ''] = childText(f, 'value') ?? '';
    return {
      jid: bareJid(roomJid),
      name: child(q, 'identity')?.getAttribute('name') ?? '',
      desc: form['muc#roominfo_description'] ?? '',
      subject: form['muc#roominfo_subject'] ?? '',
      occupants: parseInt(form['muc#roominfo_occupants'] ?? '0', 10) || 0,
      membersOnly: features.has('muc_membersonly'),
      persistent: features.has('muc_persistent'),
      public: features.has('muc_public'),
      voice: features.has('urn:xmppchat:voice-channel'),
      moderated: features.has('muc_moderated'),
      category: form['x-xmppchat#roomconfig_category'] ?? '',
      voiceSpeak: form['x-xmppchat#roomconfig_voicespeak'] || 'all',
      slowMode: parseInt(form['x-xmppchat#roomconfig_slowmode'] ?? '0', 10) || 0,
      lang: form['muc#roominfo_lang'] ?? '',
      password: features.has('muc_passwordprotected'),
      /** my rights here (Dissonance: view send attach voice speak); null = not given (other servers) */
      perms: form['x-dissonance#perms'] !== undefined ? form['x-dissonance#perms'].split(' ').filter(Boolean) : null,
    };
  }

  // ---------- permissions of a room or of a category (Dissonance, urn:xmppchat:acl:0) ----------

  async getACL(target: { room?: string; category?: string }): Promise<ACLData> {
    const to = target.room ? bareJid(target.room) : this.service;
    const res = await this.client.conn.iq('get', to, x('acl', { xmlns: ACL_NS, ...(target.category ? { category: target.category } : {}) }));
    const q = child(res, 'acl', ACL_NS);
    return {
      groups: childrenOf(q, 'group').map((g) => ({ id: g.getAttribute('id') ?? '', name: g.getAttribute('name') ?? '', color: g.getAttribute('color') ?? '' })),
      rules: childrenOf(q, 'rule').map((r) => ({ group: r.getAttribute('group') ?? '', perm: r.getAttribute('perm') ?? '', value: (r.getAttribute('value') ?? '') as 'allow' | 'deny' })),
    };
  }

  async setACL(target: { room?: string; category?: string }, rules: ACLRule[]) {
    const to = target.room ? bareJid(target.room) : this.service;
    await this.client.conn.iq('set', to, x('acl', { xmlns: ACL_NS, ...(target.category ? { category: target.category } : {}) },
      ...rules.map((r) => x('rule', { group: r.group, perm: r.perm, value: r.value }))));
  }

  // ---------- archive (XEP-0313) ----------

  /**
   * Page through a room's archive. Default: the latest `max` messages.
   * Pass `before: firstIdOfPreviousPage` to load older ones.
   */
  async history(roomJid: string, opts: { max?: number; before?: string; after?: string; filter?: ArchiveFilter } = {}) {
    const queryid = newId();
    const messages: GroupMessage[] = [];
    roomJid = bareJid(roomJid);
    this.mamCollectors.set(queryid, (el) => {
      const result = child(el, 'result', MUC_NS.mam);
      const fwd = child(result, 'forwarded', NS.forward);
      const inner = child(fwd, 'message');
      if (!inner) return;
      const delay = childNS(fwd, NS.delay);
      const m = this.parseGroupMessage(inner, roomJid, true);
      if (m) {
        m.stanzaId = result?.getAttribute('id') ?? m.stanzaId;
        if (delay?.getAttribute('stamp')) m.stamp = new Date(delay.getAttribute('stamp')!);
        messages.push(m);
      }
    });
    try {
      const set = x('set', { xmlns: MUC_NS.rsm }, x('max', {}, String(opts.max ?? 50)),
        opts.after !== undefined ? x('after', {}, opts.after) : x('before', {}, opts.before ?? ''));
      const res = await this.client.conn.iq('set', roomJid, x('query', { xmlns: MUC_NS.mam, queryid }, opts.filter ? mamQueryForm(opts.filter) : null, set));
      const fin = child(res, 'fin', MUC_NS.mam);
      const rsm = child(fin, 'set', MUC_NS.rsm);
      return {
        messages,
        complete: fin?.getAttribute('complete') === 'true',
        first: childText(rsm, 'first') ?? '',
        last: childText(rsm, 'last') ?? '',
        count: parseInt(childText(rsm, 'count') ?? '0', 10),
      };
    } finally {
      this.mamCollectors.delete(queryid);
    }
  }

  // ---------- bookmarks: XEP-0402 (PEP) when available, else XEP-0048 (private storage) ----------

  private bmMode: Promise<'pep' | 'private'> | null = null;

  /** 'pep' = XEP-0402, shared with Conversations, Gajim, Dino… ; 'private' = legacy XEP-0048 */
  bookmarkMode(): Promise<'pep' | 'private'> {
    return (this.bmMode ??= this.client.conn
      .iq('get', this.client.bare, x('query', { xmlns: NS.discoInfo }))
      .then((res) => {
        const q = child(res, 'query', NS.discoInfo);
        const pep = childrenOf(q, 'identity').some((i) => i.getAttribute('category') === 'pubsub' && i.getAttribute('type') === 'pep');
        const publishOptions = childrenOf(q, 'feature').some((f) => f.getAttribute('var') === 'http://jabber.org/protocol/pubsub#publish-options');
        return pep && publishOptions ? ('pep' as const) : ('private' as const);
      })
      .catch(() => 'private' as const));
  }

  private parseConference(c: Element, jid: string): Bookmark {
    return {
      jid: bareJid(jid),
      name: c.getAttribute('name') ?? '',
      nick: childText(c, 'nick') ?? '',
      autojoin: c.getAttribute('autojoin') === 'true' || c.getAttribute('autojoin') === '1',
    };
  }

  async getBookmarks(): Promise<Bookmark[]> {
    if ((await this.bookmarkMode()) === 'private') return this.getLegacyBookmarks();
    let items: Element[] = [];
    try {
      const res = await this.client.conn.iq('get', undefined, x('pubsub', { xmlns: PUBSUB_NS }, x('items', { node: BOOKMARKS2_NS })));
      items = childrenOf(child(child(res, 'pubsub', PUBSUB_NS), 'items'), 'item');
    } catch (e) {
      if (!(e instanceof StanzaError && e.condition === 'item-not-found')) throw e;
    }
    const list = items
      .map((it) => {
        const c = child(it, 'conference', BOOKMARKS2_NS);
        return c ? this.parseConference(c, it.getAttribute('id') ?? '') : null;
      })
      .filter((b): b is Bookmark => !!b && !!b.jid);
    if (!list.length) {
      // one-time migration from the legacy format
      const legacy = await this.getLegacyBookmarks().catch(() => []);
      for (const b of legacy) await this.publishBookmark(b);
      return legacy;
    }
    return list;
  }

  private async publishBookmark(b: Bookmark) {
    const opt = (v: string, val: string) => x('field', { var: v }, x('value', {}, val));
    await this.client.conn.iq('set', undefined,
      x('pubsub', { xmlns: PUBSUB_NS },
        x('publish', { node: BOOKMARKS2_NS },
          x('item', { id: bareJid(b.jid) },
            x('conference', { xmlns: BOOKMARKS2_NS, name: b.name || undefined, autojoin: b.autojoin ? 'true' : 'false' }, b.nick ? x('nick', {}, b.nick) : null))),
        x('publish-options', {},
          x('x', { xmlns: MUC_NS.data, type: 'submit' },
            x('field', { var: 'FORM_TYPE', type: 'hidden' }, x('value', {}, 'http://jabber.org/protocol/pubsub#publish-options')),
            opt('pubsub#persist_items', 'true'), opt('pubsub#max_items', 'max'),
            opt('pubsub#send_last_published_item', 'never'), opt('pubsub#access_model', 'whitelist')))));
  }

  private async getLegacyBookmarks(): Promise<Bookmark[]> {
    const res = await this.client.conn.iq('get', undefined, x('query', { xmlns: MUC_NS.private }, x('storage', { xmlns: MUC_NS.bookmarks })));
    const storage = child(child(res, 'query', MUC_NS.private), 'storage', MUC_NS.bookmarks);
    return childrenOf(storage, 'conference').map((c) => ({
      jid: bareJid(c.getAttribute('jid') ?? ''),
      name: c.getAttribute('name') ?? '',
      nick: childText(c, 'nick') ?? '',
      autojoin: c.getAttribute('autojoin') === 'true' || c.getAttribute('autojoin') === '1',
    }));
  }

  /** Replace the whole list (legacy storage) — prefer addBookmark/removeBookmark. */
  async setBookmarks(list: Bookmark[]) {
    if ((await this.bookmarkMode()) === 'pep') {
      const current = await this.getBookmarks();
      for (const b of current) if (!list.some((n) => n.jid === b.jid)) await this.removeBookmark(b.jid);
      for (const b of list) await this.publishBookmark(b);
      return;
    }
    await this.setLegacyBookmarks(list);
  }

  private async setLegacyBookmarks(list: Bookmark[]) {
    await this.client.conn.iq('set', undefined,
      x('query', { xmlns: MUC_NS.private },
        x('storage', { xmlns: MUC_NS.bookmarks },
          ...list.map((b) => x('conference', { jid: b.jid, name: b.name, autojoin: b.autojoin ? 'true' : 'false' }, b.nick ? x('nick', {}, b.nick) : null)))));
  }

  async addBookmark(b: Bookmark) {
    if ((await this.bookmarkMode()) === 'pep') return this.publishBookmark(b);
    const list = (await this.getLegacyBookmarks()).filter((x) => x.jid !== bareJid(b.jid));
    list.push({ ...b, jid: bareJid(b.jid) });
    await this.setLegacyBookmarks(list);
  }

  async removeBookmark(jid: string) {
    if ((await this.bookmarkMode()) === 'pep') {
      await this.client.conn.iq('set', undefined,
        x('pubsub', { xmlns: PUBSUB_NS }, x('retract', { node: BOOKMARKS2_NS, notify: 'true' }, x('item', { id: bareJid(jid) }))));
      return;
    }
    await this.setLegacyBookmarks((await this.getLegacyBookmarks()).filter((b) => b.jid !== bareJid(jid)));
  }

  /** Join every bookmarked room flagged autojoin. Returns rooms joined successfully. */
  async autojoin(defaultNick: string): Promise<Room[]> {
    const joined: Room[] = [];
    for (const b of await this.getBookmarks()) {
      if (!b.autojoin) continue;
      try {
        joined.push(await this.join(b.jid, b.nick || defaultNick));
      } catch {
        /* room gone or access lost */
      }
    }
    return joined;
  }

  // ---------- incoming ----------

  private parseOccupant(el: Element, nick: string): { occ: Occupant; codes: string[]; item: Element | null; xUser: Element | null } {
    const xUser = child(el, 'x', MUC_NS.user);
    const item = child(xUser, 'item');
    const codes = childrenOf(xUser, 'status').map((s) => s.getAttribute('code') ?? '');
    return {
      occ: {
        nick,
        jid: item?.getAttribute('jid') ? bareJid(item.getAttribute('jid')!) : '',
        affiliation: (item?.getAttribute('affiliation') ?? 'none') as Affiliation,
        role: (item?.getAttribute('role') ?? 'none') as Role,
        show: (childText(el, 'show') as Show) || 'available',
        status: childText(el, 'status') ?? '',
      },
      codes,
      item,
      xUser,
    };
  }

  private onPresence(el: Element) {
    const from = el.getAttribute('from') ?? '';
    if (!this.isRoom(from)) return;
    const roomJid = bareJid(from);
    const nick = resourceOf(from);
    const room = this.rooms.get(roomJid);
    const type = el.getAttribute('type') ?? '';
    if (type === 'error') {
      const err = stanzaErrorOf(el);
      const pending = this.joins.get(roomJid);
      if (pending) {
        this.joins.delete(roomJid);
        pending.reject(err);
      }
      this.emit('roomError', { room: roomJid, condition: err.condition, text: err.text, kind: 'presence' });
      return;
    }
    if (!room || !nick) return;
    const { occ, codes, item, xUser } = this.parseOccupant(el, nick);
    // some servers omit 110 on room destruction; it is always about us then
    const isSelf = codes.includes('110') || (type === 'unavailable' && !!child(xUser, 'destroy') && nick === room.nick);
    if (type === 'unavailable') {
      if (codes.includes('303')) {
        const newNick = item?.getAttribute('nick') ?? '';
        const old = room.occupants.get(nick);
        room.occupants.delete(nick);
        if (old && newNick) room.occupants.set(newNick, { ...old, nick: newNick });
        if (isSelf && newNick) room.nick = newNick;
        this.emit('occupant', { room: roomJid, occupant: { ...occ, nick: newNick }, change: 'nick', oldNick: nick, codes });
        return;
      }
      room.occupants.delete(nick);
      this.emit('occupant', { room: roomJid, occupant: occ, change: 'leave', codes });
      if (isSelf) {
        room.joined = false;
        this.rooms.delete(roomJid);
        const destroy = child(xUser, 'destroy');
        this.emit('roomLeft', { room: roomJid, codes, destroyed: !!destroy, reason: childText(destroy, 'reason') ?? childText(item, 'reason') ?? '' });
      }
      return;
    }
    if (type !== '') return;
    const existed = room.occupants.has(nick);
    room.occupants.set(nick, occ);
    if (isSelf) {
      room.affiliation = occ.affiliation;
      room.role = occ.role;
      if (codes.includes('201')) room.created = true;
      if (room.nick !== nick) room.nick = nick;
    }
    this.emit('occupant', { room: roomJid, occupant: occ, change: existed ? 'update' : 'join', codes });
  }

  private parseGroupMessage(el: Element, roomJid: string, archived: boolean): GroupMessage | null {
    const encrypted = (child(el, 'encrypted', OMEMO2_NS) ?? child(el, 'encrypted', OMEMO_NS)) ?? undefined;
    const reactionsTo = parseReactions(el);
    const meta = parseMeta(el);
    let body = childText(el, 'body') ?? ((encrypted && child(encrypted, 'payload')) || reactionsTo || meta.retracted ? '' : null);
    if (body === null) return null;
    if (meta.retract || meta.retracted) body = '';
    else if (!encrypted) body = cutRanges(body, meta.replyCut);
    const from = el.getAttribute('from') ?? '';
    const nick = resourceOf(from);
    const room = this.rooms.get(roomJid);
    const itemJid = child(child(el, 'x', MUC_NS.user), 'item')?.getAttribute('jid');
    const jid = itemJid ? bareJid(itemJid) : room?.occupants.get(nick)?.jid ?? '';
    const sid = childrenOf(el, 'stanza-id', MUC_NS.sid).find((s) => bareJid(s.getAttribute('by') ?? '') === roomJid);
    const delay = childNS(el, NS.delay);
    return {
      room: roomJid,
      nick,
      jid,
      id: el.getAttribute('id') ?? '',
      stanzaId: sid?.getAttribute('id') ?? '',
      body,
      stamp: delay?.getAttribute('stamp') ? new Date(delay.getAttribute('stamp')!) : new Date(),
      delayed: !!delay,
      outgoing: jid ? jid === this.client.bare : nick === room?.nick,
      archived,
      attachment: encrypted ? undefined : parseAttachment(el),
      encrypted,
      reactionsTo,
      meta,
      poll: parsePoll(el),
      thread: threadOf(el),
      bot: child(el, 'bot', 'urn:xmppchat:bot:0')?.getAttribute('name') ?? undefined,
    };
  }

  // ---------- pins and polls ----------

  async pins(roomJid: string): Promise<GroupMessage[]> {
    const res = await this.client.conn.iq('get', bareJid(roomJid), x('pins', { xmlns: PINS_NS }));
    const out: GroupMessage[] = [];
    for (const p of childrenOf(child(res, 'pins', PINS_NS), 'pinned')) {
      const m = child(p, 'message');
      const g = m && this.parseGroupMessage(m, bareJid(roomJid), true);
      if (g) {
        g.stanzaId = p.getAttribute('id') ?? g.stanzaId;
        g.stamp = new Date(p.getAttribute('stamp') ?? Date.now());
        out.push(g);
      }
    }
    return out;
  }

  async pin(roomJid: string, stanzaId: string, on: boolean) {
    await this.client.conn.iq('set', bareJid(roomJid), x(on ? 'pin' : 'unpin', { xmlns: PINS_NS, id: stanzaId }));
  }

  sendPoll(roomJid: string, def: PollDef): string {
    const { body, node } = pollNodes(def);
    return this.send(roomJid, body, { extra: [node] });
  }

  async vote(roomJid: string, poll: string, choices: string[]) {
    await this.client.conn.iq('set', bareJid(roomJid), x('vote', { xmlns: POLL_NS, poll }, ...choices.map((id) => x('choice', { id }))));
  }

  async closePoll(roomJid: string, poll: string) {
    await this.client.conn.iq('set', bareJid(roomJid), x('close', { xmlns: POLL_NS, poll }));
  }

  async pollResults(roomJid: string, poll: string): Promise<PollResults | undefined> {
    const res = await this.client.conn.iq('get', bareJid(roomJid), x('results', { xmlns: POLL_NS, poll }));
    return parseResults(child(res, 'results', POLL_NS));
  }

  /** Retracts one of our messages (XEP-0424; `stanzaId` given by the room). */
  retract(roomJid: string, stanzaId: string) {
    this.client.conn.send(x('message', { to: bareJid(roomJid), type: 'groupchat', id: newId() }, x('body', {}, RETRACT_FALLBACK), ...retractNodes(stanzaId)));
  }

  /** Moderation (XEP-0425): a moderator removes someone's message. */
  async moderate(roomJid: string, stanzaId: string, reason = '') {
    await this.client.conn.iq('set', bareJid(roomJid), x('moderate', { xmlns: EDIT_NS.moderate, id: stanzaId },
      x('retract', { xmlns: EDIT_NS.retract }), reason ? x('reason', {}, reason) : null));
  }

  private onMessage(el: Element) {
    const from = el.getAttribute('from') ?? '';
    // bookmark changes made on another device (XEP-0402 notifications)
    const ev = child(el, 'event', PUBSUB_NS + '#event');
    if (ev && bareJid(from || this.client.bare) === this.client.bare) {
      if (child(ev, 'items')?.getAttribute('node') === BOOKMARKS2_NS) void this.getBookmarks().then((b) => this.emit('bookmarks', b)).catch(() => {});
      return;
    }
    // MAM results
    const result = child(el, 'result', MUC_NS.mam);
    if (result && this.isRoom(from)) {
      this.mamCollectors.get(result.getAttribute('queryid') ?? '')?.(el);
      return;
    }
    // direct invitation (XEP-0249) from a user
    const direct = child(el, 'x', MUC_NS.directInvite);
    if (direct && !this.isRoom(from)) {
      this.emit('invitation', { room: bareJid(direct.getAttribute('jid') ?? ''), from: bareJid(from), reason: direct.getAttribute('reason') ?? '', password: direct.getAttribute('password') ?? undefined });
      return;
    }
    if (!this.isRoom(from)) return;
    const roomJid = bareJid(from);
    const type = el.getAttribute('type') ?? 'normal';
    const xUser = child(el, 'x', MUC_NS.user);
    if (type === 'error') {
      const err = stanzaErrorOf(el);
      this.emit('roomError', { room: roomJid, condition: err.condition, text: err.text, id: el.getAttribute('id') ?? '', kind: 'message' });
      return;
    }
    if (type !== 'groupchat') {
      const inv = child(xUser, 'invite');
      if (inv) {
        this.emit('invitation', { room: roomJid, from: bareJid(inv.getAttribute('from') ?? ''), reason: childText(inv, 'reason') ?? '', password: childText(xUser, 'password') ?? undefined });
        return;
      }
      const dec = child(xUser, 'decline');
      if (dec) {
        this.emit('decline', { room: roomJid, from: bareJid(dec.getAttribute('from') ?? ''), reason: childText(dec, 'reason') ?? '' });
        return;
      }
      const body = childText(el, 'body');
      if (body !== null && resourceOf(from)) {
        this.emit('privateMessage', { room: roomJid, nick: resourceOf(from), body, id: el.getAttribute('id') ?? '' });
      }
      return;
    }
    const room = this.rooms.get(roomJid);
    if (childrenOf(xUser, 'status').some((s) => s.getAttribute('code') === '104')) {
      this.emit('configChanged', { room: roomJid });
      return;
    }
    const subject = child(el, 'subject');
    if (subject && childText(el, 'body') === null) {
      if (room) {
        room.subject = subject.textContent ?? '';
        const pending = this.joins.get(roomJid);
        if (pending) {
          // the subject marks the end of the join sequence
          room.joined = true;
          this.joins.delete(roomJid);
          pending.resolve(room);
          this.emit('roomJoined', room);
        }
      }
      this.emit('subject', { room: roomJid, subject: subject.textContent ?? '', nick: resourceOf(from) });
      return;
    }
    const nick = resourceOf(from);
    const own = !!room && nick === room.nick;
    // announcements of the room itself: pins changed, poll results
    const pinsChanged = child(el, 'pins-changed', PINS_NS);
    if (pinsChanged) {
      this.emit('pinsChanged', { room: roomJid, by: pinsChanged.getAttribute('by') ?? '', action: pinsChanged.getAttribute('action') ?? '', id: pinsChanged.getAttribute('id') ?? '' });
      return;
    }
    const results = parseResults(child(el, 'results', POLL_NS));
    if (results) {
      this.emit('pollResults', { room: roomJid, results });
      return;
    }
    // typing (XEP-0085) and read markers (XEP-0333) of the people in the room
    if (childText(el, 'body') === null && !own && nick) {
      const state = (['composing', 'paused', 'active'] as const).find((s) => child(el, s, CHAT_STATES_NS));
      if (state) this.emit('groupChatState', { room: roomJid, nick, state });
      const shown = child(el, 'displayed', CHAT_MARKERS_NS);
      if (shown?.getAttribute('id')) {
        const real = child(child(el, 'x', MUC_NS.user), 'item')?.getAttribute('jid');
        this.emit('groupDisplayed', { room: roomJid, nick, jid: real ? bareJid(real) : '', id: shown.getAttribute('id')! });
      }
    }
    const m = this.parseGroupMessage(el, roomJid, false);
    if (m) this.emit('groupMessage', m);
  }

  sendChatState(roomJid: string, state: 'composing' | 'paused' | 'active') {
    this.client.conn.send(x('message', { to: bareJid(roomJid), type: 'groupchat', id: newId() }, x(state, { xmlns: CHAT_STATES_NS }), x('no-store', { xmlns: 'urn:xmpp:hints' })));
  }

  /** Read marker: I saw the room up to this message (its stanza-id). */
  sendDisplayed(roomJid: string, stanzaId: string) {
    this.client.conn.send(x('message', { to: bareJid(roomJid), type: 'groupchat', id: newId() }, x('displayed', { xmlns: CHAT_MARKERS_NS, id: stanzaId })));
  }

  /** Where each person stopped reading (server memory). */
  async reads(roomJid: string): Promise<{ jid: string; nick: string; id: string }[]> {
    const res = await this.client.conn.iq('get', bareJid(roomJid), x('reads', { xmlns: 'urn:xmppchat:reads:0' }));
    return childrenOf(child(res, 'reads', 'urn:xmppchat:reads:0'), 'read').map((r) => ({ jid: r.getAttribute('jid') ?? '', nick: r.getAttribute('nick') ?? '', id: r.getAttribute('id') ?? '' }));
  }
}
