// Application state: wraps the XMPP library and exposes a snapshot for the React UI.

import {
  type Attachment, type Bookmark, type Call, CallManager, type ChatMessage, FileUploader, type GroupMessage,
  AccountClient, AdminClient, type PollDef, type PollResults, type CustomEmoji, EmojiClient, GroupCallManager, type StickerPack, type KV, MucManager, type Occupant, OmemoManager, type ParticipantInfo, ProfileManager, type RoomCall, type Show, XmppClient,
  accountStorage, bareJid, child, childrenOf, childText, x, correctionNode, cutRanges, encryptFile, guessType, isAesgcmUrl, type MessageMeta, newId, replyParts, type XNode,
} from '../xmpp';

import { setMediaPrefs, type CameraQuality } from '../xmpp/media';
import { convertEmoticons } from './emoji';
import { customEmojiMap } from './ui/common';
import type { AdminPage } from './ui/Admin';
import { N_, t, type LanguageInfo, listLanguages, setLanguage, tr } from './i18n';
import type { PasswordPolicy } from './ui/PasswordHint';

/** Shown by clients without OMEMO instead of an encrypted message. */
const OMEMO_FALLBACK = N_("Ce message est chiffré de bout en bout avec OMEMO, que votre application ne prend pas en charge.");

/** Storage that becomes available once the account is known (OMEMO listens before login completes). */
class LazyKV implements KV {
  private kv: Promise<KV>;
  resolve!: (kv: KV) => void;
  constructor() {
    this.kv = new Promise((r) => (this.resolve = r));
  }
  async get<T>(k: string) {
    return (await this.kv).get<T>(k);
  }
  async set(k: string, v: unknown) {
    return (await this.kv).set(k, v);
  }
  async del(k: string) {
    return (await this.kv).del(k);
  }
  async keys(p: string) {
    return (await this.kv).keys(p);
  }
}

export type Section = 'home' | 'channels' | 'explore' | 'admin' | 'remote';

export interface VoicePrefs {
  /** voice activity, or push-to-talk */
  mode: 'voice' | 'ptt';
  /** KeyboardEvent.code of the push-to-talk key */
  pttKey: string;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  /** noise gate threshold (0 = off) */
  gate: number;
  /** send the shared screen's sound */
  screenAudio: boolean;
  deviceId: string;
  /** camera chosen in "Voix et vidéo" ('' = the default one) */
  cameraId: string;
  cameraQuality: CameraQuality;
  /** my own picture shown as in a mirror (what the others see is never flipped) */
  mirror: boolean;
}

function loadJSON<T>(key: string, def: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? { ...def, ...JSON.parse(v) } : def;
  } catch {
    return def;
  }
}
function saveJSON(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
}
function loadVoicePrefs(): VoicePrefs {
  return loadJSON<VoicePrefs>('xmppchat.voice', { mode: 'voice', pttKey: 'KeyV', noiseSuppression: true, echoCancellation: true, autoGainControl: true, gate: 0, screenAudio: true, deviceId: '', cameraId: '', cameraQuality: 'medium', mirror: true });
}
const INVITE_NS = 'urn:xmppchat:invite:0';
export interface InviteInfo { valid: boolean; server?: string; serverIcon?: string; by?: string; expires?: string; room?: string; roomName?: string; roomDescription?: string; group?: boolean; registration?: boolean }
export interface MyInvite { token: string; url: string; by: string; created: string; expires: string; uses: number; used: number; unlimited: boolean; room: string; roomName: string }
function parseInvite(e: Element): MyInvite {
  const a = (k: string) => e.getAttribute(k) ?? '';
  return { token: a('token'), url: a('url'), by: a('by'), created: a('created'), expires: a('expires'), uses: +a('uses') || 0, used: +a('used') || 0, unlimited: a('unlimited') === '1', room: a('room'), roomName: a('room-name') };
}
export type ConvKind = 'dm' | 'room';

export interface UIMessage {
  key: string;
  id: string;
  stanzaId?: string;
  author: string;
  authorJid: string;
  body: string;
  stamp: Date;
  outgoing: boolean;
  attachment?: Attachment;
  pending?: boolean;
  delivered?: boolean;
  system?: boolean;
  /** end-to-end encrypted (OMEMO); `trust` of the sending device */
  encrypted?: boolean;
  trust?: string;
  /** could not be decrypted, or encryption failed when sending */
  failed?: boolean;
  /** reactions (XEP-0444): emoji → who reacted (bare JID, or nick in anonymous rooms) */
  reactions?: Record<string, string[]>;
  /** corrected (XEP-0308); editStamp: time of the correction shown */
  edited?: boolean;
  editStamp?: Date;
  /** retracted by its author or a moderator (XEP-0424/0425) */
  retracted?: { by?: string; reason?: string };
  /** answer to a message (XEP-0461): 1:1 its id, rooms its stanza-id */
  reply?: { id: string; to: string };
  /** mentions me (@nick) */
  mention?: boolean;
  /** poll carried by this message (rooms) */
  poll?: PollDef;
  /** thread: id of its first message (rooms: stanza-id, 1:1: id) */
  thread?: string;
  /** rooms: posted by a webhook or bot (its name) */
  bot?: string;
}

type Content = Pick<UIMessage, 'body' | 'attachment' | 'encrypted' | 'trust' | 'failed'>;

/** A correction or retraction whose message is not loaded yet. */
interface PendingEdit {
  kind: 'retract' | 'replace';
  target: string;
  jid: string;
  nick: string;
  moderated?: boolean;
  by?: string;
  reason?: string;
  content?: Content;
  stamp: Date;
}

const BOT_NS = 'urn:xmppchat:bot:0';
export interface RoomCard { jid: string; name: string; desc: string; subject: string; occupants: number; voice: boolean; membersOnly: boolean; password: boolean; lang: string; category: string }
export interface ServerInfo { service: string; name: string; icon: string; description: string; web?: string; loaded: boolean; dissonance?: boolean }
/** a picture of another server through this server's signed relay (link previews), or null */
async function proxiedImage(url: string): Promise<string | null> {
  try {
    const res = await store.client.conn.iq('get', store.client.conn.domain, x('preview', { xmlns: 'urn:xmppchat:preview:0', url }));
    return child(res, 'preview', 'urn:xmppchat:preview:0')?.getAttribute('image') ?? null;
  } catch {
    return null;
  }
}
export interface BotInfo { id: string; kind: 'hook' | 'command'; name: string; room: string; trigger?: string; url?: string; description?: string; secret?: string; hookUrl?: string; by: string; created: string; uses: number; last?: string }
function parseBot(e: Element): BotInfo {
  const a = (k: string) => e.getAttribute(k) ?? undefined;
  return { id: a('id') ?? '', kind: (a('kind') as BotInfo['kind']) ?? 'hook', name: a('name') ?? '', room: a('room') ?? '', trigger: a('trigger'), url: a('url'), description: a('description'),
    secret: a('secret'), hookUrl: a('hook-url'), by: a('by') ?? '', created: a('created') ?? '', uses: +(a('uses') ?? 0), last: a('last') };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does the text mention this nick (@nick, any case)? */
export function mentions(text: string, nick: string): boolean {
  if (!nick) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}_])@${escapeRe(nick)}(?![\\p{L}\\p{N}_])`, 'iu').test(text);
}

export interface Conversation {
  key: string;
  kind: ConvKind;
  jid: string;
  messages: UIMessage[];
  unread: number;
  historyLoaded: boolean;
  complete: boolean;
  oldest: string;
  loading: boolean;
  /** reactions to messages not loaded yet: target id → reactor → emojis */
  pendingReactions?: Record<string, Record<string, string[]>>;
  /** corrections and retractions of messages not loaded yet, by target id */
  pendingEdits?: Record<string, PendingEdit[]>;
  /** unread messages mentioning me */
  mentions?: number;
  /** people typing: name -> until (ms) */
  typing?: Map<string, number>;
  /** 1:1: last of my messages the other person saw (id) */
  peerRead?: string;
  /** rooms: last message seen by each person (jid or nick -> stanza-id, nick) */
  readBy?: Record<string, { id: string; nick: string; jid: string }>;
  /** last read marker sent */
  displayedSent?: string;
  /** pinned messages (rooms), loaded with the panel */
  pins?: UIMessage[];
}

export interface RoomMeta {
  jid: string;
  name: string;
  desc: string;
  membersOnly: boolean;
  public: boolean;
  joined: boolean;
  nick: string;
  subject: string;
  occupants: Occupant[];
  affiliation: string;
  members?: { jid: string; affiliation: string; nick?: string; last?: string }[];
  /** my rights in this room (Dissonance); undefined = unknown, everything allowed */
  perms?: string[];
  membersAt?: number;
  /** voice channel: listed under "Salons vocaux", a click joins the voice */
  voice?: boolean;
  /** moderation settings (this server) */
  moderated?: boolean;
  category?: string;
  voiceSpeak?: string;
  slowMode?: number;
}

/** History search (in the server archive; encrypted messages are searched in this browser). */
export interface SearchState {
  key: string;
  text: string;
  /** room: a nick or a JID */
  who: string;
  /** yyyy-mm-dd */
  start: string;
  end: string;
  results: UIMessage[];
  count: number;
  first: string;
  complete: boolean;
  loading: boolean;
  ran: boolean;
  error?: string;
}

export const foldText = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export interface Upload {
  id: string;
  conv: string;
  name: string;
  sent: number;
  total: number;
  abort: AbortController;
  error?: string;
}

export interface Account {
  jid: string;
  password: string;
  service: string;
}

const STORAGE_KEY = 'xmppchat.account';
const DM = (jid: string) => 'dm:' + bareJid(jid);
const ROOM = (jid: string) => 'room:' + bareJid(jid);

export function defaultService(): string {
  if (typeof location === 'undefined') return '';
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/xmpp-websocket`;
}

export function localPart(jid: string) {
  const b = bareJid(jid);
  return b.includes('@') ? b.slice(0, b.indexOf('@')) : b;
}

let seq = 0;
const uid = () => `u${Date.now().toString(36)}${(++seq).toString(36)}`;

export class AppStore {
  version = 0;
  private listeners = new Set<() => void>();

  client!: XmppClient;
  muc!: MucManager;
  uploader!: FileUploader;
  calls!: CallManager;
  group!: GroupCallManager;
  profiles!: ProfileManager;
  admin!: AdminClient;
  emojiClient!: EmojiClient;
  /** custom emojis and sticker packs of the server */
  customEmojis: CustomEmoji[] = [];
  stickerPacks: StickerPack[] = [];
  accountClient!: AccountClient;
  /** this account can administer the server */
  /** administration section shown (administrator, or a server role) */
  isAdmin = false;
  /** rights in the administration: '*' (administrator) or the permissions of a server role */
  adminPerms = new Set<string>();
  adminRole = '';
  can(perm: string) {
    return this.adminPerms.has('*') || (perm === 'any' ? this.adminPerms.size > 0 : this.adminPerms.has(perm));
  }
  adminPage: AdminPage = 'dashboard';
  openAdmin(page: AdminPage) {
    this.adminPage = page;
    this.setSection('admin');
  }
  /** server announcements and message of the day, shown in a banner until closed */
  announcements: { id: string; title: string; text: string }[] = [];
  omemo!: OmemoManager;
  private omemoKV!: LazyKV;
  omemoState: 'off' | 'starting' | 'ready' | 'error' = 'off';
  /** per conversation: OMEMO on/off chosen by the user (absent = automatic) */
  encPref: Record<string, boolean> = {};
  /** per conversation: every recipient has OMEMO devices */
  encSupport = new Map<string, boolean>();

  /** right-click menu on a person */
  menu: { x: number; y: number; jid: string; nick?: string; room?: string } | null = null;
  /** text to insert in the composer (mentions) */
  draft: { conv: string; text: string; replace?: boolean } | null = null;
  /** composer: answering or correcting a message */
  replying: { key: string; msg: UIMessage } | null = null;
  editing: { key: string; msg: UIMessage } | null = null;
  private profileRequested = new Set<string>();

  status: 'login' | 'connecting' | 'online' | 'reconnecting' = 'login';
  error = '';
  account: Account | null = null;
  section: Section = 'home';
  active: string | null = null; // conversation key
  showMembers = true;
  mobileChat = false;
  modal: { kind: string; data?: any } | null = null;
  toasts: { id: string; text: string }[] = [];

  conversations = new Map<string, Conversation>();
  rooms = new Map<string, RoomMeta>();
  bookmarks: Bookmark[] = [];
  requests = new Set<string>();
  invitations: { room: string; from: string; reason: string }[] = [];
  incoming: Call | null = null;
  call: Call | null = null;
  groupCall: RoomCall | null = null;
  roomCalls = new Map<string, ParticipantInfo[]>();
  uploads: Upload[] = [];
  publicRooms: { jid: string; name: string }[] = [];
  myShow: Show = 'available';
  /** XMPP domain hosted by the server that serves this page (from /config.json) */
  serverDomain = '';
  registration = true;
  /** open, captcha (a question), invite (code required), closed */
  registrationMode = 'open';
  /** the server can send a password reset link by e-mail */
  passwordReset = false;
  /** identity of this server (Administration → Paramètres généraux) */
  serverName = '';
  serverIcon = '';
  /** where first logins arrive (Administration → Identité du serveur), '' = the first text room */
  welcomeRoom = '';
  /** who may create public rooms: everyone, or administrators and moderators */
  roomCreation: 'all' | 'staff' = 'all';
  get canCreateChannels() {
    return this.myPerms.has('create_rooms') || this.can('rooms');
  }
  /** invitation links (the group right "invite", or the administration's "invites") */
  get canInvite() {
    return this.myPerms.has('invite') || this.can('invites');
  }
  get canCreateGroups() {
    return this.myPerms.has('create_groups') || this.can('rooms');
  }
  /** rights of the community given by my groups (server/roles.go): create_rooms, create_groups… */
  myPerms = new Set<string>(['view', 'send', 'attach', 'voice', 'speak', 'create_rooms', 'create_groups']);
  async loadMyPerms() {
    try {
      const res = await this.client.conn.iq('get', this.client.conn.domain, x('query', { xmlns: 'http://jabber.org/protocol/disco#info' }));
      for (const form of res.getElementsByTagNameNS('jabber:x:data', 'x')) {
        const f: Record<string, string> = {};
        for (const fl of childrenOf(form, 'field')) f[fl.getAttribute('var') ?? ''] = childText(fl, 'value') ?? '';
        if (f.FORM_TYPE === 'urn:xmppchat:my-perms:0') {
          this.myPerms = new Set(f.perms.split(' ').filter(Boolean));
          this.bump();
        }
      }
    } catch {}
  }
  /** a right of mine in a room (view, send, attach, voice, speak) */
  roomCan(room: string, perm: string) {
    const p = this.rooms.get(room)?.perms;
    return !p || p.includes(perm);
  }

  // ---------- servers and room directory (Explore) ----------

  /** server shown in the rail / Explore: MUC service domain ('' = this server) */
  remoteService = '';
  exploreService = '';
  directory = new Map<string, { state: 'loading' | 'ok' | 'error'; error?: string; rooms: { jid: string; name: string }[] }>();
  roomCards = new Map<string, RoomCard | 'loading' | null>();
  servers = new Map<string, ServerInfo>();
  /** servers looked at in Explore (kept on this device) */
  exploredServers: string[] = (() => { try { return JSON.parse(localStorage.getItem('xmppchat.explored') || '[]'); } catch { return []; } })();

  /** MUC services of the rooms joined on other servers, with their rooms */
  remoteServers() {
    const by = new Map<string, RoomMeta[]>();
    for (const r of this.rooms.values()) {
      if (!this.isRemoteRoom(r.jid)) continue;
      const svc = r.jid.split('@')[1];
      by.set(svc, [...(by.get(svc) ?? []), r]);
    }
    return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }

  /** Reads again the name, icon and rules of this server (after a change in the administration). */
  async refreshServerConfig() {
    try {
      const c = await (await fetch('/config.json', { cache: 'no-store' })).json();
      this.serverName = c.serverName || '';
      this.serverIcon = c.serverIcon || '';
      this.welcomeRoom = c.welcomeRoom || '';
      this.roomCreation = c.roomCreation === 'staff' ? 'staff' : 'all';
      this.servers.delete(this.muc.service);
      this.bump();
    } catch {}
  }

  /** Name and icon of a server (Dissonance servers share them; others: their domain). */
  serverInfo(service: string): ServerInfo {
    const known = this.servers.get(service);
    if (known) return known;
    const guess: ServerInfo = { service, name: service.replace(/^(conference|muc|chat|rooms|salons?|groupchat|chatrooms)\./, ''), icon: '', description: '', loaded: false };
    this.servers.set(service, guess);
    void this.loadServerInfo(service);
    return guess;
  }

  private async loadServerInfo(service: string) {
    const parent = service.split('.').slice(1).join('.');
    const read = async (jid: string) => {
      const res = await this.client.conn.iq('get', jid, x('query', { xmlns: 'http://jabber.org/protocol/disco#info' }));
      const q = child(res, 'query', 'http://jabber.org/protocol/disco#info');
      for (const form of childrenOf(q, 'x')) {
        const f: Record<string, string> = {};
        for (const fl of childrenOf(form, 'field')) f[fl.getAttribute('var') ?? ''] = childText(fl, 'value') ?? '';
        if (f.FORM_TYPE === 'urn:xmppchat:server-info:0') return f;
      }
      return null;
    };
    let info: Record<string, string> | null = null;
    try { info = await read(service); } catch {}
    if (!info && parent.includes('.')) try { info = await read(parent); } catch {}
    const cur = this.servers.get(service)!;
    const next: ServerInfo = { ...cur, loaded: true, dissonance: !!info };
    if (info) {
      next.name = info.name || cur.name;
      next.description = info.description || '';
      next.web = info.web || '';
      if (info.icon) {
        // the picture goes through this server (signed relay of the link previews): no direct contact with the other server
        const local = service === this.muc.service;
        next.icon = local ? info.icon : (await proxiedImage(info.icon)) ?? '';
      }
    }
    this.servers.set(service, next);
    this.bump();
  }

  /** Room list of a server ('' = this one), loaded once (reload = true to refresh). */
  async loadDirectory(service: string, reload = false) {
    const key = service || this.muc.service;
    const have = this.directory.get(key);
    if (have && !reload && have.state !== 'error') return;
    this.directory.set(key, { state: 'loading', rooms: have?.rooms ?? [] });
    this.bump();
    try {
      const rooms = await this.muc.listPublicRooms(key);
      this.directory.set(key, { state: 'ok', rooms });
      if (key === this.muc.service) this.publicRooms = rooms;
    } catch (err: any) {
      this.directory.set(key, { state: 'error', rooms: [], error: err?.condition === 'remote-server-not-found' || err?.condition === 'remote-server-timeout'
        ? t("Serveur injoignable (fédération désactivée ici ou là-bas ?)") : t("Impossible : ") + (err?.condition ?? err?.message ?? err) });
    }
    this.bump();
  }

  /** Look at another server in Explore: finds its rooms service (jabber.fr → chat.jabberfr.org). */
  async exploreDomain(domain: string) {
    domain = domain.trim().toLowerCase().replace(/^.*@/, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!domain) return;
    const service = await this.muc.findService(domain);
    this.exploredServers = [service, ...this.exploredServers.filter((s) => s !== service)].slice(0, 12);
    try { localStorage.setItem('xmppchat.explored', JSON.stringify(this.exploredServers)); } catch {}
    this.showExplore(service);
  }

  showExplore(service = '') {
    this.exploreService = service === this.muc.service ? '' : service;
    this.section = 'explore';
    this.mobileChat = true;
    void this.loadDirectory(this.exploreService);
    this.bump();
  }

  private cardQueue: string[] = [];
  private cardRunning = 0;
  /** Details of a room of the directory (description, people…), fetched a few at a time. */
  roomCard(jid: string) {
    const c = this.roomCards.get(jid);
    if (c !== undefined) return c;
    this.roomCards.set(jid, 'loading');
    this.cardQueue.push(jid);
    this.pumpCards();
    return 'loading' as const;
  }
  /** fetch every known card again, keeping the current one on screen until the new one arrives */
  refreshCards() {
    for (const [jid, c] of this.roomCards) {
      if (c === null) this.roomCards.delete(jid); // failed before: tried again when shown
      else if (c !== 'loading' && !this.cardQueue.includes(jid)) this.cardQueue.push(jid);
    }
    this.pumpCards();
  }
  private pumpCards() {
    while (this.cardRunning < 6 && this.cardQueue.length) {
      const jid = this.cardQueue.shift()!;
      this.cardRunning++;
      void this.muc.roomInfo(jid)
        .then((i) => this.roomCards.set(jid, { jid, name: i.name, desc: i.desc, subject: i.subject, occupants: i.occupants, voice: i.voice, membersOnly: i.membersOnly, password: i.password, lang: i.lang, category: i.category }))
        .catch(() => this.roomCards.set(jid, null))
        .finally(() => {
          this.cardRunning--;
          this.pumpCards();
          this.bumpSoon();
        });
    }
  }
  private bumpTimer = 0;
  private bumpSoon() {
    if (this.bumpTimer) return;
    this.bumpTimer = window.setTimeout(() => ((this.bumpTimer = 0), this.bump()), 120);
  }

  /** Join (or open) a room from the directory. */
  async enterRoom(jid: string, name?: string) {
    try {
      if (!this.rooms.get(jid)?.joined) await this.joinRoom(jid, name);
      const remote = this.isRemoteRoom(jid);
      this.section = remote ? 'remote' : 'channels';
      if (remote) this.remoteService = jid.split('@')[1];
      this.open('room:' + jid);
    } catch (e: any) {
      this.toast(t("Impossible de rejoindre : ") + (e?.condition ?? e?.message));
    }
  }

  /** link previews: allowed by the server / wanted on this device */
  linkPreviews = true;
  showPreviews = (() => { try { return localStorage.getItem('xmppchat.previews') !== '0'; } catch { return true; } })();
  setShowPreviews(on: boolean) {
    this.showPreviews = on;
    try {
      localStorage.setItem('xmppchat.previews', on ? '1' : '0');
    } catch {}
    this.bump();
  }
  /** new server: the first-run assistant replaces the login page */
  setupPending = false;
  /** rules for new passwords (Administration → Sécurité) */
  passwordPolicy: PasswordPolicy = { min: 8, classes: 0, common: true, breached: false };
  /** sign-up needs an e-mail address, confirmed by a link (administration) */
  emailVerification = false;
  /** information shown on the login page (account created, waiting for its confirmation…) */
  notice = '';
  /** account refused at login because its e-mail address is not confirmed yet */
  unverifiedUser = '';
  /** languages offered by the server, and its default language (see i18n.ts) */
  languages: LanguageInfo[] = [];
  defaultLanguage = 'fr';
  /** version of the server and address of its source code (AGPL-3.0) */
  serverVersion = '';
  sourceUrl = '';
  gifEnabled = false;
  /** two-factor authentication: waiting for the code typed by the user */
  otpPrompt: { error?: string; resolve: (v: { code: string; remember: boolean } | null) => void } | null = null;
  vapidKey = '';
  pushState: 'unsupported' | 'off' | 'on' | 'denied' = 'off';
  pushPreview = true;
  myStatus = '';

  private manualLogout = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.applyMediaPrefs();
    this.setupClient();
  }

  // ---------- subscription for React ----------

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  bump() {
    this.version++;
    for (const l of this.listeners) l();
  }

  toast(text: string) {
    const id = uid();
    this.toasts.push({ id, text });
    this.bump();
    setTimeout(() => {
      this.toasts = this.toasts.filter((t) => t.id !== id);
      this.bump();
    }, 5000);
  }

  // ---------- wiring ----------

  private setupClient() {
    const client = new XmppClient();
    this.client = client;
    this.muc = new MucManager(client);
    this.uploader = new FileUploader(client);
    this.calls = new CallManager(client);
    this.group = new GroupCallManager(client, this.muc);
    this.profiles = new ProfileManager(client);
    this.admin = new AdminClient(client);
    this.accountClient = new AccountClient(client);
    this.emojiClient = new EmojiClient(client);
    client.conn.on('message', (el) => {
      if (el.getAttribute('from') !== client.conn.domain || el.getAttribute('type') !== 'headline') return;
      const body = el.getElementsByTagName('body')[0]?.textContent?.trim();
      if (!body) return;
      const title = el.getElementsByTagName('subject')[0]?.textContent?.trim() || t("Annonce");
      this.announcements = [...this.announcements.filter((a) => a.text !== body), { id: uid(), title, text: body }].slice(-3);
      this.notify(title, body, 'announce');
      this.bump();
    });
    this.profiles.on('profile', () => this.bump());
    this.profileRequested = new Set();
    this.omemoKV = new LazyKV();
    this.omemo = new OmemoManager(client, this.omemoKV);
    this.omemo.on('devices', ({ jid }) => {
      for (const c of this.conversations.values()) if (c.jid === jid || c.kind === 'room') void this.refreshEncSupport(c.key);
      this.bump();
    });
    this.omemo.on('trust', () => this.bump());

    client.on('roster', () => this.bump());
    client.on('rosterItem', () => this.bump());
    client.on('blocklist', () => this.bump());
    client.on('presence', () => this.bump());
    client.on('subscriptionRequest', ({ from }) => {
      this.requests.add(from);
      this.notify(t("Demande de contact"), t("{from} souhaite vous ajouter", { from }), 'req:' + from);
      this.bump();
    });
    client.on('message', (m) => this.onChat(m));
    client.on('receipt', ({ id, from }) => {
      const c = this.conversations.get(DM(from));
      const msg = c?.messages.find((x) => x.id === id);
      if (msg) {
        msg.delivered = true;
        this.bump();
      }
    });
    client.on('disconnected', ({ reason }) => this.onDisconnected(reason));

    const muc = this.muc;
    muc.on('groupMessage', (m) => this.onGroup(m));
    // our server announces changes of the public room directory: show new channels at once
    let roomsTimer: ReturnType<typeof setTimeout> | null = null;
    client.conn.on('message', (el) => {
      if (el.getAttribute('from') !== muc.service || !el.getElementsByTagNameNS('urn:xmppchat:rooms', 'rooms').length) return;
      if (roomsTimer) clearTimeout(roomsTimer);
      roomsTimer = setTimeout(() => {
        void this.syncPublicRooms();
        void this.loadMyPerms(); // groups or rules may have changed
        // names and categories may have changed: cards fetched again, the old ones kept meanwhile
        // (clearing them would make cards found by their description vanish from a search in Explore)
        this.refreshCards();
        for (const r of this.rooms.values()) if (!this.isRemoteRoom(r.jid) && !r.membersOnly && r.joined) void this.refreshRoomInfo(r.jid);
      }, 300);
    });
    muc.on('occupant', ({ room, occupant, change, codes }) => {
      // kicked or banned: the server forgot this person, so the cached participant list must too
      if (change === 'leave' && (codes.includes('307') || codes.includes('301'))) {
        const meta = this.rooms.get(room);
        const bare = occupant.jid ? bareJid(occupant.jid) : '';
        if (meta?.members) meta.members = meta.members.filter((p) => (bare ? p.jid !== bare : p.nick !== occupant.nick));
      }
      this.syncRoom(room);
    });
    muc.on('roomJoined', (r) => {
      this.syncRoom(r.jid);
      void this.refreshRoomInfo(r.jid);
    });
    muc.on('subject', ({ room }) => this.syncRoom(room));
    muc.on('configChanged', ({ room }) => void this.refreshRoomInfo(room));
    // typing and read markers
    client.on('chatState', ({ from, state }) => this.setTyping(this.conv(DM(from), 'dm'), this.displayName(from), state === 'composing'));
    client.on('displayed', ({ peer, id, mine }) => {
      const c = this.conversations.get(DM(peer));
      if (!c) return;
      if (mine) {
        c.unread = 0; // read on another of my devices
        c.mentions = 0;
      } else c.peerRead = id;
      this.bump();
    });
    muc.on('pinsChanged', ({ room, by, action }) => {
      const c = this.conversations.get(ROOM(room));
      if (!c) return;
      if (c.pins || this.pinsView === c.key) void this.loadPins(c.key);
      else void this.loadPins(c.key);
      if (by && by !== this.rooms.get(room)?.nick) this.toast((action === 'pin' ? t("{by} a épinglé un message", { by }) : t("{by} a désépinglé un message", { by })));
    });
    muc.on('pollResults', ({ results }) => {
      this.pollResults.set(results.poll, results);
      this.bump();
    });
    muc.on('groupChatState', ({ room, nick, state }) => this.setTyping(this.conv(ROOM(room), 'room'), nick, state === 'composing'));
    muc.on('groupDisplayed', ({ room, nick, jid, id }) => {
      const c = this.conversations.get(ROOM(room));
      if (!c) return;
      if (jid === this.me) {
        c.unread = 0;
        c.mentions = 0;
      } else (c.readBy ??= {})[jid || nick] = { id, nick, jid };
      this.bump();
    });
    // a message refused by the room (no voice, slow mode…): marked and explained
    muc.on('roomError', ({ room, condition, text, id, kind }) => {
      if (kind !== 'message') return;
      const c = this.conversations.get(ROOM(room));
      const m = id ? c?.messages.find((x) => x.id === id && x.outgoing) : undefined;
      if (m) Object.assign(m, { pending: false, failed: true });
      this.toast(text || (condition === 'forbidden' ? t("Message refusé : tu n’as pas la parole dans ce salon.") : t("Message refusé ({condition}).", { condition })));
      this.bump();
    });
    muc.on('roomLeft', ({ room, codes, destroyed, reason }) => {
      const meta = this.rooms.get(room);
      if (meta) meta.joined = false;
      if (destroyed) {
        this.toast(t("Le salon « {0} » a été supprimé{1}", { 0: meta?.name ?? room, 1: reason ? ' : ' + reason : '' }));
        this.forgetRoom(room);
      } else if (codes.includes('307')) this.toast(t("Vous avez été exclu de « {0} »{1}", { 0: meta?.name ?? room, 1: reason ? ' : ' + reason : '' }));
      else if (codes.includes('301')) {
        this.toast(t("Vous avez été banni de « {0} »", { 0: meta?.name ?? room }));
        this.forgetRoom(room);
      } else if (codes.includes('321')) {
        this.toast(t("Vous n'êtes plus membre de « {0} »", { 0: meta?.name ?? room }));
        this.forgetRoom(room);
      }
      this.bump();
    });
    muc.on('invitation', (inv) => {
      if (this.rooms.get(inv.room)?.joined || this.invitations.some((i) => i.room === inv.room)) return;
      this.invitations.push(inv);
      this.notify(t("Invitation"), t("{from} vous invite dans un groupe", { from: inv.from }), 'inv:' + inv.room);
      this.bump();
    });
    muc.on('bookmarks', (b) => {
      this.bookmarks = b;
      for (const bm of b) this.ensureRoom(bm.jid, bm.name);
      this.bump();
    });

    this.calls.on('incoming', (c) => {
      this.incoming = c;
      this.notify(t("Appel entrant"), t("{0} vous appelle", { 0: this.displayName(c.peerBare) }), 'call');
      c.on('ended', () => {
        if (this.incoming === c) this.incoming = null;
        this.bump();
      });
      this.bump();
    });
    this.group.on('participants', ({ room, participants }) => {
      if (participants.length) this.roomCalls.set(room, participants);
      else this.roomCalls.delete(room);
      this.bump();
    });
  }

  // ---------- session ----------

  async loadConfig() {
    try {
      const r = await fetch('/config.json', { cache: 'no-store' });
      if (r.ok) {
        const c = await r.json();
        this.serverDomain = c.domain ?? '';
        this.registration = c.registration !== false;
        this.registrationMode = c.registrationMode ?? (this.registration ? 'open' : 'closed');
        this.emailVerification = !!c.emailVerification;
        if (c.passwordPolicy) this.passwordPolicy = c.passwordPolicy;
        this.setupPending = !!c.setup;
        this.linkPreviews = c.linkPreviews !== false;
        this.serverName = c.serverName || '';
        this.serverIcon = c.serverIcon || '';
        this.welcomeRoom = c.welcomeRoom || '';
        this.roomCreation = c.roomCreation === 'staff' ? 'staff' : 'all';
        this.passwordReset = !!c.passwordReset;
        this.gifEnabled = !!c.gif;
        this.vapidKey = c.vapidPublicKey ?? '';
        this.serverVersion = c.version ?? '';
        this.defaultLanguage = c.defaultLanguage ?? 'fr';
        this.sourceUrl = /^https?:\/\//.test(c.source ?? '') ? c.source : '';
        this.bump();
      }
    } catch {
      /* page not served by our server: the user types a full address */
    }
  }

  /** Changes the language of the interface on this device. */
  async chooseLanguage(code: string) {
    await setLanguage(code, true);
    this.bump();
  }

  /** Asks for a new confirmation link. */
  async resendVerification(user: string) {
    const r = await fetch('/account/verify-resend', { method: 'POST', body: new URLSearchParams({ user }) });
    this.notice = r.ok ? tr((await r.json()).message) : tr((await r.text()).trim());
    this.error = '';
    this.bump();
  }

  async refreshLanguages() {
    this.languages = await listLanguages();
    this.bump();
  }

  savedAccount(): Account | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Account) : null;
    } catch {
      return null;
    }
  }

  private otpOptions(jid: string) {
    const key = 'xmppchat.otp.' + bareJid(jid);
    let otpToken: string | undefined;
    try {
      otpToken = localStorage.getItem(key) ?? undefined;
    } catch {}
    return {
      otpToken,
      otp: (error?: string) => new Promise<{ code: string; remember: boolean } | null>((resolve) => {
        this.otpPrompt = { error, resolve: (v) => (this.otpPrompt = null, this.bump(), resolve(v)) };
        this.status = 'login';
        this.bump();
      }),
      onOtpToken: (t: string) => {
        try {
          localStorage.setItem(key, t);
        } catch {}
      },
    };
  }

  async login(opts: { jid: string; password: string; service?: string; register?: boolean; remember?: boolean; registerFields?: Record<string, string> }) {
    this.error = '';
    this.notice = '';
    this.unverifiedUser = '';
    this.status = 'connecting';
    this.manualLogout = false;
    this.bump();
    const service = opts.service || defaultService();
    try {
      await this.client.connect({ service, jid: opts.jid, password: opts.password, register: opts.register, registerFields: opts.registerFields, resource: this.resourceName(), ...this.otpOptions(opts.jid) });
      this.account = { jid: bareJid(opts.jid), password: opts.password, service };
      this.openOmemoStorage();
      if (opts.remember !== false) {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.account));
        } catch {}
      }
      this.retry = 0;
      this.status = 'online';
      this.bump();
      await this.afterLogin();
    } catch (e: any) {
      this.status = 'login';
      const cond = e?.condition;
      if (cond === 'verification-pending') {
        // account created: it opens with the link sent by e-mail
        this.notice = t("Compte créé ! Un lien de confirmation a été envoyé à {email} : ouvre-le, puis connecte-toi.", { email: e.email || t("ton adresse") });
        this.bump();
        throw e;
      }
      if (cond === 'account-disabled' && e?.text === t("Adresse e-mail non confirmée : ouvrez le lien reçu par e-mail (ou demandez un nouvel envoi).")) {
        this.unverifiedUser = bareJid(opts.jid).split('@')[0];
      }
      this.error =
        cond === 'not-authorized' ? e?.text || t("Identifiant ou mot de passe incorrect")
        : cond === 'account-disabled' ? e?.text || t("Ce compte a été suspendu par un administrateur")
        : cond === 'not-allowed' ? t("Les inscriptions sont fermées sur ce serveur")
        : cond === 'conflict' ? t("Ce nom de compte est déjà pris")
        : cond === 'not-acceptable' ? e?.text || t("Identifiant invalide ou mot de passe trop court (6 caractères minimum)")
        : cond === 'temporary-auth-failure' ? t("Trop d’essais : réessaie dans quelques minutes")
        : cond === 'resource-constraint' ? e?.text || t("Trop d’essais : réessaie plus tard")
        : cond === 'otp-cancelled' ? ''
        : cond === 'forbidden' ? t("Inscription refusée depuis cette adresse")
        : e?.text || e?.message || t("Connexion impossible");
      this.bump();
      throw e;
    }
  }

  private resourceName() {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const kind = /Android/i.test(ua) ? 'android' : /iPhone|iPad/i.test(ua) ? 'ios' : /Windows/i.test(ua) ? 'windows' : /Linux/i.test(ua) ? 'linux' : 'web';
    return `${kind}-${Math.random().toString(36).slice(2, 6)}`;
  }

  private openOmemoStorage() {
    this.omemoKV.resolve(accountStorage(this.client.bare));
    try {
      this.encPref = JSON.parse(localStorage.getItem('xmppchat.omemo.' + this.client.bare) ?? '{}');
    } catch {
      this.encPref = {};
    }
  }

  private async startOmemo() {
    this.omemoState = 'starting';
    this.bump();
    try {
      await this.omemo.start();
      this.omemoState = 'ready';
      for (const c of this.conversations.values()) void this.refreshEncSupport(c.key);
    } catch (e: any) {
      this.omemoState = 'error';
      console.warn('OMEMO indisponible', e);
    }
    this.bump();
  }

  /** Custom emojis and stickers of the server (absolute URLs: they travel in messages). */
  async loadEmojis() {
    try {
      const { emojis, packs } = await this.emojiClient.list();
      const abs = (u: string) => new URL(u, location.origin).href;
      this.customEmojis = emojis.map((e) => ({ ...e, url: abs(e.url) }));
      this.stickerPacks = packs.map((p) => ({ ...p, items: p.items.map((s) => ({ ...s, url: abs(s.url) })) }));
      customEmojiMap.clear();
      for (const e of this.customEmojis) customEmojiMap.set(e.name, e.url);
      this.bump();
    } catch {}
  }

  /** A sticker or a GIF: a picture sent by its link (shown as a picture by every app). */
  sendPicture(key: string, url: string, name: string, size?: { width?: number; height?: number }) {
    const ext = (url.split('?')[0].split('.').pop() ?? '').toLowerCase();
    const mediaType = ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
    this.send(key, '', { url, name, size: 0, mediaType, width: size?.width, height: size?.height });
  }

  private async afterLogin() {
    void this.startOmemo();
    void this.loadEmojis();
    // two-factor authentication required by the administration and not set up yet
    void this.accountClient.security().then((sec) => {
      if (sec.totpRequired && !sec.totpEnabled && !sec.sessionAppPassword) {
        this.modal = { kind: 'security', data: { forced: true } };
        this.bump();
      }
    }).catch(() => {});
    void this.loadMyPerms();
    void this.admin.available().then(async (ok) => {
      this.isAdmin = ok;
      if (ok) {
        try {
          const me = await this.admin.me();
          this.adminPerms = new Set(me.admin ? ['*'] : me.perms);
          this.adminRole = me.role;
        } catch {
          this.adminPerms = new Set(['*']);
        }
      }
      if (!ok && this.section === 'admin') this.section = 'home';
      this.bump();
    });
    await this.muc.ready;
    this.client.setPresence({ show: this.myShow, status: this.myStatus });
    try {
      this.bookmarks = await this.muc.getBookmarks();
    } catch {
      this.bookmarks = [];
    }
    const nick = this.myNick();
    await Promise.all(
      this.bookmarks.map(async (b) => {
        this.ensureRoom(b.jid, b.name);
        if (!b.autojoin) return;
        try {
          await this.muc.join(b.jid, b.nick || nick, { history: 30 });
        } catch {
          /* room gone or access lost */
        }
      }),
    );
    void this.uploader.discover().catch(() => {});
    void this.syncPush();
    // opened from a notification: /#dm:jid or /#room:jid
    const target = typeof location !== 'undefined' ? decodeURIComponent(location.hash.slice(1)) : '';
    const firstTime = !this.startApplied;
    this.startApplied = true;
    if (/^(dm|room):[^@\s]+@/.test(target)) {
      history.replaceState(null, '', location.pathname);
      this.section = target.startsWith('room:') && !this.rooms.get(target.slice(5))?.membersOnly ? 'channels' : 'home';
      this.open(target);
    } else if (this.pendingInvite) {
      void this.redeemInvite(this.pendingInvite);
    } else if (firstTime) {
      void this.applyStartPage();
    }
    for (const room of this.rooms.keys()) void this.group.participants(room).catch(() => {});
    this.loadHiddenRooms();
    void this.syncPublicRooms();
    if (this.publicTimer) clearInterval(this.publicTimer);
    this.publicTimer = setInterval(() => void this.syncPublicRooms(), 15000);
    this.bump();
  }

  // ---------- every public room of the server, shown automatically ----------

  /** public rooms the user left on purpose: not joined again automatically */
  private hiddenRooms = new Set<string>();
  private publicJoining = new Set<string>();
  private publicTimer: ReturnType<typeof setInterval> | null = null;

  private loadHiddenRooms() {
    try {
      this.hiddenRooms = new Set(JSON.parse(localStorage.getItem('xmppchat.hiddenRooms.' + this.me) ?? '[]'));
    } catch {
      this.hiddenRooms = new Set();
    }
  }

  private saveHiddenRooms() {
    try {
      localStorage.setItem('xmppchat.hiddenRooms.' + this.me, JSON.stringify([...this.hiddenRooms]));
    } catch {}
  }

  /**
   * Joins every public room of the server (text and voice channels), so that they all show in the
   * channel list with their unread messages and the people in their voice channel. New rooms
   * appear within 15 s (and at once when the Salons section is opened).
   */
  async syncPublicRooms() {
    if (this.status !== 'online') return;
    let list: { jid: string; name: string }[];
    try {
      list = await this.muc.listPublicRooms();
    } catch {
      return;
    }
    this.publicRooms = list;
    void this.loadCategories();
    const nick = this.myNick();
    await Promise.all(list.map(async (r) => {
      const jid = bareJid(r.jid);
      if (this.hiddenRooms.has(jid) || this.muc.rooms.get(jid)?.joined || this.publicJoining.has(jid)) return;
      this.publicJoining.add(jid);
      this.ensureRoom(jid, r.name);
      try {
        try {
          await this.muc.join(jid, nick, { history: 30 });
        } catch (e: any) {
          if (e?.condition === 'conflict') await this.muc.join(jid, `${nick}-${Math.random().toString(36).slice(2, 5)}`, { history: 30 });
          else throw e;
        }
        await this.refreshRoomInfo(jid);
        this.syncRoom(jid);
        void this.group.participants(jid).catch(() => {});
      } catch {
        /* banned, members only… */
      } finally {
        this.publicJoining.delete(jid);
      }
    }));
    this.bump();
  }

  private onDisconnected(reason: string) {
    if (this.publicTimer) clearInterval(this.publicTimer);
    this.publicTimer = null;
    for (const r of this.rooms.values()) r.joined = false;
    this.groupCall = null;
    this.call = null;
    this.incoming = null;
    if (this.manualLogout || !this.account) {
      this.status = 'login';
      this.bump();
      return;
    }
    this.status = 'reconnecting';
    this.error = reason;
    this.bump();
    const delay = Math.min(30000, 1000 * 2 ** this.retry++);
    this.retryTimer = setTimeout(() => void this.reconnect(), delay);
  }

  private async reconnect() {
    const acc = this.account;
    if (!acc || this.manualLogout) return;
    try {
      this.setupClient(); // fresh connection objects, same UI state
      await this.client.connect({ service: acc.service, jid: acc.jid, password: acc.password, resource: this.resourceName(), ...this.otpOptions(acc.jid) });
      this.openOmemoStorage();
      this.status = 'online';
      this.retry = 0;
      this.bump();
      await this.afterLogin();
      for (const c of this.conversations.values()) c.historyLoaded = c.kind === 'room' ? c.historyLoaded : false;
      if (this.active) void this.loadHistory(this.active);
    } catch {
      this.onDisconnected(t("reconnexion impossible"));
    }
  }

  // ---------- push notifications ----------

  private pushSupported() {
    return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof PushManager !== 'undefined' && !!this.vapidKey;
  }

  /** Re-registers an existing subscription after login (endpoints can change). */
  async syncPush() {
    if (!this.pushSupported()) {
      this.pushState = 'unsupported';
      return this.bump();
    }
    if (Notification.permission === 'denied') {
      this.pushState = 'denied';
      return this.bump();
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub && Notification.permission === 'granted') {
        try {
          this.pushPreview = localStorage.getItem('xmppchat.pushPreview') !== '0';
        } catch {}
        await this.registerPush(sub);
        this.pushState = 'on';
      } else this.pushState = 'off';
    } catch {
      this.pushState = 'off';
    }
    this.bump();
  }

  private async registerPush(sub: PushSubscription) {
    const k = (name: PushEncryptionKeyName) => {
      const b = new Uint8Array(sub.getKey(name)!);
      let s = '';
      for (const c of b) s += String.fromCharCode(c);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
    const { x } = await import('../xmpp');
    await this.client.conn.iq('set', undefined, x('enable', { xmlns: 'urn:xmppchat:webpush:0', endpoint: sub.endpoint, p256dh: k('p256dh'), auth: k('auth'), preview: this.pushPreview ? '1' : '0' }));
  }

  async enablePush(preview = this.pushPreview) {
    if (!this.pushSupported()) {
      this.toast(t("Notifications push non disponibles ici (HTTPS et navigateur compatible requis)"));
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      this.pushState = perm === 'denied' ? 'denied' : 'off';
      return this.bump();
    }
    try {
      this.pushPreview = preview;
      try {
        localStorage.setItem('xmppchat.pushPreview', preview ? '1' : '0');
      } catch {}
      const reg = await navigator.serviceWorker.ready;
      const key = Uint8Array.from(atob(this.vapidKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
      await this.registerPush(sub);
      this.pushState = 'on';
      this.toast(t("Notifications activées sur cet appareil"));
    } catch (e: any) {
      this.toast(t("Activation impossible : ") + (e?.message ?? e));
    }
    this.bump();
  }

  async disablePush() {
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        const { x } = await import('../xmpp');
        await this.client.conn.iq('set', undefined, x('disable', { xmlns: 'urn:xmppchat:webpush:0', endpoint: sub.endpoint })).catch(() => {});
        await sub.unsubscribe();
      }
    } catch {}
    this.pushState = 'off';
    this.bump();
  }

  logout() {
    this.startApplied = false;
    if (this.pushState === 'on') void this.disablePush();
    this.manualLogout = true;
    if (this.publicTimer) clearInterval(this.publicTimer);
    this.publicTimer = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.groupCall?.leave();
    this.call?.hangup();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
    this.client.disconnect();
    this.account = null;
    this.conversations.clear();
    this.rooms.clear();
    this.bookmarks = [];
    this.requests.clear();
    this.invitations = [];
    this.active = null;
    this.status = 'login';
    this.setupClient();
    this.bump();
  }

  // ---------- helpers ----------

  get me() {
    return this.client.bare;
  }

  myNick() {
    return localPart(this.me) || 'moi';
  }

  displayName(jid: string) {
    const b = bareJid(jid);
    if (b === this.me) return this.profiles.peek(b)?.nick || this.myNick();
    return this.client.roster.get(b)?.name || this.profileOf(b)?.nick || localPart(b);
  }

  /** Cached profile; fetched in the background the first time it is needed. */
  profileOf(jid: string) {
    const b = bareJid(jid);
    if (!b || !b.includes('@') || this.status !== 'online') return undefined;
    const p = this.profiles.peek(b);
    if (!p && !this.profileRequested.has(b)) {
      this.profileRequested.add(b);
      void this.profiles.get(b).catch(() => {});
    }
    return p;
  }

  avatarOf(jid: string): string | null {
    return jid ? this.profileOf(jid)?.avatar ?? null : null;
  }

  // ---------- people actions (context menu, profile card) ----------

  openMenu(e: MouseEvent, target: { jid: string; nick?: string; room?: string }) {
    e.preventDefault();
    e.stopPropagation();
    this.menu = { x: e.clientX, y: e.clientY, ...target, jid: target.jid ? bareJid(target.jid) : '' };
    this.bump();
  }

  closeMenu() {
    if (!this.menu) return;
    this.menu = null;
    this.bump();
  }

  showProfile(target: { jid: string; nick?: string; room?: string }) {
    this.menu = null;
    this.modal = { kind: 'profile', data: { ...target, jid: target.jid ? bareJid(target.jid) : '' } };
    if (target.jid) void this.profiles.get(target.jid, true).catch(() => {});
    this.bump();
  }

  // ---------- blocking (XEP-0191) and closed conversations ----------

  isBlocked(jid: string) {
    return !!jid && this.client.isBlocked(jid);
  }
  async setBlocked(jid: string, on: boolean) {
    try {
      await this.client.setBlocked(bareJid(jid), on);
      this.toast(on ? t("{name} est bloqué : vous ne recevrez plus ses messages ni ses appels.", { name: this.displayName(jid) }) : t("{name} est débloqué.", { name: this.displayName(jid) }));
    } catch (e: any) {
      this.toast(t("Action refusée : ") + (e?.text || e?.condition || e?.message));
    }
    this.bump();
  }

  private closedKey() {
    return 'xmppchat.closed:' + this.me;
  }
  private closedCache: { me: string; map: Record<string, number> } | null = null;
  /** private conversations closed by the user (on this device): jid → when */
  get closedDms(): Record<string, number> {
    if (this.closedCache?.me !== this.me) {
      let map = {};
      try { map = JSON.parse(localStorage.getItem(this.closedKey()) || '{}'); } catch {}
      this.closedCache = { me: this.me, map };
    }
    return this.closedCache.map;
  }
  private saveClosed() {
    try { localStorage.setItem(this.closedKey(), JSON.stringify(this.closedDms)); } catch {}
  }
  /** Removes a private conversation from the list (its messages are kept; it comes back with the next message). */
  closeDm(jid: string) {
    this.closedDms[jid] = Date.now();
    this.saveClosed();
    if (this.active === DM(jid)) {
      this.active = null;
      this.mobileChat = false;
    }
    this.menu = null;
    this.bump();
  }
  /** Is this private conversation shown in the list? (closed, and no message since) */
  dmShown(jid: string) {
    const closed = this.closedDms[jid];
    if (!closed) return true;
    if (this.active === DM(jid)) return true;
    const msgs = this.conversations.get(DM(jid))?.messages ?? [];
    const last = msgs[msgs.length - 1];
    if (last && last.stamp.getTime() > closed) {
      delete this.closedDms[jid];
      this.saveClosed();
      return true;
    }
    return false;
  }

  messageUser(jid: string) {
    if (this.closedDms[jid]) {
      delete this.closedDms[jid];
      this.saveClosed();
    }
    this.menu = null;
    this.modal = null;
    this.section = 'home';
    this.open(DM(jid));
  }

  mention(room: string, nick: string) {
    this.menu = null;
    this.draft = { conv: ROOM(room), text: `@${nick} ` };
    this.open(ROOM(room));
  }

  async removeContact(jid: string) {
    try {
      await this.client.removeContact(jid);
      this.toast(t("{0} a été retiré de vos amis", { 0: this.displayName(jid) }));
    } catch (e: any) {
      this.toast(t("Impossible : ") + (e?.condition ?? e?.message));
    }
  }

  async moderate(room: string, action: 'kick' | 'ban' | 'admin' | 'member' | 'remove' | 'mute' | 'unmute', target: { jid?: string; nick?: string }, opts: { reason?: string; seconds?: number } = {}) {
    this.menu = null;
    try {
      if (action === 'kick') await this.muc.kick(room, target.nick!, opts.reason);
      else if (action === 'ban') await this.muc.ban(room, target.jid!, opts.reason);
      else if (action === 'mute') await this.muc.mute(room, target.nick ? { nick: target.nick } : { jid: target.jid }, opts.seconds ?? 0, opts.reason);
      else if (action === 'unmute') await this.muc.unmute(room, target.nick ? { nick: target.nick } : { jid: target.jid });
      else if (action === 'admin') await this.muc.setAffiliation(room, target.jid!, 'admin');
      else if (action === 'member') await this.muc.setAffiliation(room, target.jid!, 'member');
      else await this.muc.setAffiliation(room, target.jid!, 'none');
      await this.refreshRoomInfo(room);
    } catch (e: any) {
      this.toast(t("Action refusée : ") + (e?.text || e?.condition || e?.message));
      throw e;
    }
    this.bump();
  }

  /** My role in a room (visitor: no voice). */
  myRole(room: string) {
    const meta = this.rooms.get(room);
    return meta?.occupants.find((o) => o.nick === meta.nick)?.role ?? 'participant';
  }

  async copy(text: string) {
    this.menu = null;
    try {
      await navigator.clipboard.writeText(text);
      this.toast(t("Adresse copiée"));
    } catch {
      this.toast(text);
    }
  }

  presence(jid: string) {
    return this.client.presenceOf(jid);
  }

  conv(key: string, kind?: ConvKind): Conversation {
    let c = this.conversations.get(key);
    if (!c) {
      c = { key, kind: kind ?? (key.startsWith('room:') ? 'room' : 'dm'), jid: key.slice(key.indexOf(':') + 1), messages: [], unread: 0, historyLoaded: false, complete: false, oldest: '', loading: false };
      this.conversations.set(key, c);
    }
    return c;
  }

  private insert(c: Conversation, m: UIMessage) {
    const dup = c.messages.find((x) => (m.stanzaId && x.stanzaId === m.stanzaId) || (m.id && x.id === m.id && x.authorJid === m.authorJid));
    if (dup) {
      if (dup.pending && !m.pending) Object.assign(dup, m, { key: dup.key, pending: false }); // server echo confirms our message
      else if (dup.failed && !m.failed && !m.pending) Object.assign(dup, m, { key: dup.key }); // decrypted by another path
      return false;
    }
    // keep chronological order (history may arrive after live messages)
    let i = c.messages.length;
    while (i > 0 && c.messages[i - 1].stamp > m.stamp) i--;
    c.messages.splice(i, 0, m);
    for (const id of [m.id, m.stanzaId]) {
      const pend = id ? c.pendingReactions?.[id] : undefined;
      if (pend) {
        delete c.pendingReactions![id!];
        for (const [who, emojis] of Object.entries(pend)) this.setReactions(m, who, emojis);
      }
      const edits = id ? c.pendingEdits?.[id] : undefined;
      if (edits) {
        const left = edits.filter((e) => !(this.editMatches(c, m, e) && (this.doEdit(m, e), true)));
        if (left.length) c.pendingEdits![id!] = left;
        else delete c.pendingEdits![id!];
      }
    }
    return true;
  }

  // ---------- corrections, retractions, replies, mentions ----------

  /** Adds a received or archived message, or applies it when it corrects/retracts another one. */
  private receive(c: Conversation, m: UIMessage, meta: MessageMeta, stamp = m.stamp): boolean {
    if (meta.retract || meta.replace) {
      const e: PendingEdit = {
        kind: meta.retract ? 'retract' : 'replace', target: (meta.retract ?? meta.replace)!, jid: m.authorJid, nick: m.author,
        moderated: meta.moderatedBy !== undefined, by: meta.moderatedBy, reason: meta.reason, stamp,
        content: meta.replace ? { body: m.body, attachment: m.attachment, encrypted: m.encrypted, trust: m.trust, failed: m.failed } : undefined,
      };
      if (e.moderated && c.kind === 'room' && m.author) return false; // only the room itself announces moderation
      const t = c.messages.find((x) => this.editMatches(c, x, e));
      if (t) this.doEdit(t, e);
      else ((c.pendingEdits ??= {})[e.target] ??= []).push(e);
      return false;
    }
    if (meta.retracted) Object.assign(m, { retracted: { by: meta.moderatedBy, reason: meta.reason }, body: '', attachment: undefined });
    if (meta.reply) m.reply = meta.reply;
    if (m.encrypted && meta.replyCut) m.body = cutRanges(m.body, meta.replyCut);
    if (c.kind === 'room' && !m.outgoing && !m.retracted) m.mention = mentions(m.body, this.rooms.get(c.jid)?.nick ?? '');
    return this.insert(c, m);
  }

  private editMatches(c: Conversation, m: UIMessage, e: PendingEdit) {
    const idOk = e.kind === 'retract' && c.kind === 'room' ? m.stanzaId === e.target : m.id === e.target;
    if (!idOk) return false;
    if (e.moderated) return true;
    return e.jid && m.authorJid ? bareJid(m.authorJid) === bareJid(e.jid) : m.author === e.nick;
  }

  private doEdit(m: UIMessage, e: PendingEdit) {
    if (e.kind === 'retract') {
      Object.assign(m, { retracted: { by: e.moderated ? e.by || t("modération") : undefined, reason: e.reason }, body: '', attachment: undefined, reactions: undefined, edited: false });
    } else if (!m.retracted && (!m.editStamp || e.stamp >= m.editStamp)) {
      Object.assign(m, e.content, { edited: true, editStamp: e.stamp });
    }
  }

  /** Reply target in the conversation (rooms: stanza-id; 1:1: message id). */
  findReplied(c: Conversation, ref: { id: string }) {
    return c.messages.find((m) => (c.kind === 'room' ? m.stanzaId === ref.id : m.id === ref.id));
  }

  startReply(key: string, msg: UIMessage) {
    this.editing = null;
    this.replying = { key, msg };
    this.draft = { conv: key, text: '' };
    this.bump();
  }

  startEdit(key: string, msg: UIMessage) {
    this.replying = null;
    this.editing = { key, msg };
    this.draft = { conv: key, text: msg.body, replace: true };
    this.bump();
  }

  cancelCompose() {
    if (this.editing) this.draft = { conv: this.editing.key, text: '', replace: true };
    this.replying = this.editing = null;
    this.bump();
  }

  /** Last message I can correct (↑ in an empty composer). */
  editLast(key: string) {
    const c = this.conv(key);
    const m = [...c.messages].reverse().find((x) => x.outgoing && !x.retracted && !x.failed && !x.system);
    if (m && this.canEdit(c, m)) this.startEdit(key, m);
  }

  canEdit(c: Conversation, m: UIMessage) {
    return m.outgoing && !m.retracted && !m.failed && !m.pending && !!m.id && !(m.attachment && m.body.trim() === m.attachment.url.trim()) && !!c;
  }

  canDelete(c: Conversation, m: UIMessage) {
    if (m.retracted || m.pending) return false;
    if (c.kind === 'dm') return m.outgoing && !!m.id;
    if (!m.stanzaId) return false;
    const aff = this.rooms.get(c.jid)?.affiliation;
    return m.outgoing || aff === 'owner' || aff === 'admin' || this.isModerator(c.jid);
  }

  // ---------- webhooks and bots (server/bots.go) ----------

  private roomCommands = new Map<string, { trigger: string; name: string; description: string }[]>();
  /** Commands usable in a room (loaded once, then cached). */
  commandsFor(room: string) {
    const have = this.roomCommands.get(room);
    if (have) return have;
    this.roomCommands.set(room, []);
    void this.client.conn.iq('get', this.client.conn.domain, x('commands', { xmlns: BOT_NS, room }))
      .then((res: Element) => {
        this.roomCommands.set(room, childrenOf(child(res, 'commands', BOT_NS), 'command').map((e) => ({
          trigger: e.getAttribute('trigger') ?? '', name: e.getAttribute('name') ?? '', description: e.getAttribute('description') ?? '' })));
        this.bump();
      })
      .catch(() => {});
    return [];
  }
  /** Webhooks of a room (its owners and admins), or every bot (server administrators). */
  async listBots(room?: string): Promise<BotInfo[]> {
    const res = await this.client.conn.iq('get', this.client.conn.domain, x('list', { xmlns: BOT_NS, ...(room ? { room } : {}) }));
    return childrenOf(child(res, 'list', BOT_NS), 'bot').map(parseBot);
  }
  async createBot(attrs: Record<string, string>): Promise<BotInfo> {
    const res = await this.client.conn.iq('set', this.client.conn.domain, x('create', { xmlns: BOT_NS, ...attrs }));
    this.roomCommands.clear();
    return parseBot(child(res, 'bot', BOT_NS)!);
  }
  async deleteBot(id: string) {
    await this.client.conn.iq('set', this.client.conn.domain, x('delete', { xmlns: BOT_NS, id }));
    this.roomCommands.clear();
  }

  /** Stage room: my hand is up */
  handRaised(room: string) {
    return (this.group.hands.get(room) ?? []).some((h) => h.jid === this.me);
  }
  async raiseHand(room: string, up: boolean) {
    try {
      await this.group.raiseHand(room, up);
      if (up) this.toast(t("Main levée : un modérateur peut vous donner la parole."));
    } catch (e) {
      this.toast(t("Action refusée : ") + ((e as any)?.text || (e as any)?.condition || (e as any)?.message));
    }
  }
  async setSpeaker(room: string, jid: string, allow: boolean) {
    try {
      await this.group.setSpeaker(room, jid, allow);
    } catch (e) {
      this.toast(t("Action refusée : ") + ((e as any)?.text || (e as any)?.condition || (e as any)?.message));
    }
  }

  isModerator(room: string) {
    const meta = this.rooms.get(room);
    return meta?.occupants.find((o) => o.nick === meta.nick)?.role === 'moderator';
  }

  /** Retracts my message, or removes someone's as a moderator (with a reason). */
  async deleteMessage(key: string, m: UIMessage, reason = '') {
    const c = this.conv(key);
    try {
      if (c.kind === 'dm') this.client.retract(c.jid, m.id);
      else if (m.outgoing) this.muc.retract(c.jid, m.stanzaId!);
      else await this.muc.moderate(c.jid, m.stanzaId!, reason);
      this.doEdit(m, { kind: 'retract', target: m.id, jid: this.me, nick: '', moderated: !m.outgoing, by: m.outgoing ? undefined : this.rooms.get(c.jid)?.nick, reason, stamp: new Date() });
    } catch (e: any) {
      this.toast(t("Suppression impossible : ") + (e?.condition === 'forbidden' ? t("non autorisé") : e?.condition ?? e?.message ?? e));
    }
    this.bump();
  }

  /** Reports a message to the server administrators (abuse, spam…). */
  async report(key: string, m: UIMessage, reason: string, text: string) {
    const c = this.conv(key);
    await this.client.conn.iq('set', this.client.conn.domain, x('report', {
      xmlns: 'urn:xmppchat:report:0', reason, jid: m.authorJid || '', nick: c.kind === 'room' ? m.author : '',
      room: c.kind === 'room' ? c.jid : '', 'stanza-id': m.stanzaId ?? '', id: m.id,
    }, x('text', {}, text), x('body', {}, m.body.slice(0, 2000))));
  }

  private sendCorrection(c: Conversation, target: UIMessage, body: string) {
    if (body === target.body) return;
    const nodes = [correctionNode(target.id)];
    if (target.encrypted || this.encryptionOn(c.key)) {
      void this.sendEncrypted(c, body, undefined, { nodes, correct: target });
      return;
    }
    if (c.kind === 'dm') this.client.sendMessage(c.jid, body, { extra: nodes, noReceipt: true });
    else this.muc.send(c.jid, body, { extra: nodes });
    Object.assign(target, { body, edited: true, editStamp: new Date() });
    this.bump();
  }

  // ---------- reactions (XEP-0444) ----------

  private setReactions(m: UIMessage, who: string, emojis: string[]) {
    const r = { ...(m.reactions ?? {}) };
    for (const e of Object.keys(r)) {
      r[e] = r[e].filter((w) => w !== who);
      if (!r[e].length) delete r[e];
    }
    for (const e of emojis) r[e] = [...(r[e] ?? []), who];
    m.reactions = r;
  }

  /** Applies the reactions of `who` to the message `target` (id in 1:1 chats, stanza-id in rooms). */
  private applyReactions(c: Conversation, target: string, who: string, emojis: string[]) {
    const m = c.messages.find((x) => (c.kind === 'room' ? x.stanzaId === target || (!x.stanzaId && x.id === target) : x.id === target));
    if (m) this.setReactions(m, who, emojis);
    else ((c.pendingReactions ??= {})[target] ??= {})[who] = emojis;
    this.bump();
  }

  /** Who "I" am in a conversation's reactions. */
  myReactionKey(c: Conversation) {
    if (c.kind !== 'room') return this.me;
    const meta = this.rooms.get(c.jid);
    const self = meta?.occupants.find((o) => o.nick === meta.nick);
    return self?.jid ? bareJid(self.jid) : meta?.nick || this.me; // anonymous rooms identify people by nick
  }

  /** Adds or removes one of my reactions on a message. */
  toggleReaction(key: string, m: UIMessage, emoji: string) {
    const c = this.conv(key);
    const me = this.myReactionKey(c);
    const mine = Object.entries(m.reactions ?? {}).filter(([, who]) => who.includes(me)).map(([e]) => e);
    const next = mine.includes(emoji) ? mine.filter((e) => e !== emoji) : [...mine, emoji];
    const target = c.kind === 'room' ? m.stanzaId || m.id : m.id;
    if (!target) return;
    if (c.kind === 'room') this.muc.react(c.jid, target, next);
    else {
      this.client.react(c.jid, target, next);
      this.setReactions(m, me, next); // rooms echo our reaction; 1:1 chats do not
    }
    this.bump();
  }

  // ---------- typing and read markers (can be turned off in the settings) ----------

  privacy = loadJSON('xmppchat.privacy', { typing: true, readReceipts: true });

  savePrivacy(p: Partial<{ typing: boolean; readReceipts: boolean }>) {
    this.privacy = { ...this.privacy, ...p };
    saveJSON('xmppchat.privacy', this.privacy);
    this.bump();
  }

  private typingTimer: any = null;

  setTyping(c: Conversation, name: string, on: boolean) {
    const t = (c.typing ??= new Map());
    if (on) t.set(name, Date.now() + 8000);
    else t.delete(name);
    if (!this.typingTimer && t.size) {
      this.typingTimer = setInterval(() => {
        let any = false;
        for (const conv of this.conversations.values()) {
          for (const [n, until] of conv.typing ?? []) {
            if (until < Date.now()) conv.typing!.delete(n);
            else any = true;
          }
        }
        if (!any) {
          clearInterval(this.typingTimer);
          this.typingTimer = null;
        }
        this.bump();
      }, 2000);
    }
    this.bump();
  }

  private composingSent = new Map<string, number>();
  private pausedTimers = new Map<string, any>();

  /** The composer changed: "composing" at most every 4 s, "paused" after 5 s without typing. */
  typingInput(key: string, empty: boolean) {
    if (!this.privacy.typing || this.status !== 'online') return;
    const c = this.conv(key);
    const send = (state: 'composing' | 'paused' | 'active') => (c.kind === 'dm' ? this.client.sendChatState(c.jid, state) : this.muc.sendChatState(c.jid, state));
    clearTimeout(this.pausedTimers.get(key));
    if (empty) {
      if (this.composingSent.has(key)) send('active');
      this.composingSent.delete(key);
      return;
    }
    if (Date.now() - (this.composingSent.get(key) ?? 0) > 4000) {
      send('composing');
      this.composingSent.set(key, Date.now());
    }
    this.pausedTimers.set(key, setTimeout(() => {
      if (this.composingSent.delete(key)) send('paused');
    }, 5000));
  }

  /** Message sent: the others stop showing "is typing" (the message says it). */
  private typingDone(key: string) {
    clearTimeout(this.pausedTimers.get(key));
    this.composingSent.delete(key);
  }

  // ---------- pinned messages, polls, threads ----------

  pollResults = new Map<string, PollResults>();
  /** thread shown beside the conversation */
  threadView: { key: string; root: string } | null = null;
  /** pinned messages panel */
  pinsView: string | null = null;

  async loadPins(key: string) {
    const c = this.conv(key);
    try {
      const list = await this.muc.pins(c.jid);
      c.pins = list.map((m) => ({ key: uid(), id: m.id, stanzaId: m.stanzaId, author: m.nick, authorJid: m.jid, stamp: m.stamp, outgoing: m.jid === this.me, body: m.encrypted ? t("🔒 message chiffré") : m.body, attachment: m.attachment }));
    } catch {
      c.pins = [];
    }
    this.bump();
  }

  async pinMessage(key: string, m: UIMessage, on: boolean) {
    try {
      await this.muc.pin(this.conv(key).jid, m.stanzaId!, on);
      this.toast(on ? t("Message épinglé") : t("Message désépinglé"));
    } catch (e: any) {
      this.toast(t("Impossible : ") + (e?.text || e?.condition || e?.message));
    }
  }

  isPinned(c: Conversation, m: UIMessage) {
    return !!m.stanzaId && !!c.pins?.some((p) => p.stanzaId === m.stanzaId);
  }

  togglePins(key: string) {
    this.pinsView = this.pinsView === key ? null : key;
    if (this.pinsView) {
      this.search = null;
      this.threadView = null;
      void this.loadPins(key);
    }
    this.bump();
  }

  createPoll(key: string, def: PollDef) {
    const c = this.conv(key);
    const id = this.muc.sendPoll(c.jid, def);
    this.insert(c, { key: uid(), id, author: this.rooms.get(c.jid)?.nick ?? this.myNick(), authorJid: this.me, body: '', stamp: new Date(), outgoing: true, pending: true, poll: def });
    this.bump();
  }

  async loadPollResults(key: string, m: UIMessage) {
    if (!m.stanzaId || this.pollResults.has(m.stanzaId)) return;
    this.pollResults.set(m.stanzaId, { poll: m.stanzaId, closed: false, voters: 0, options: [] });
    try {
      const r = await this.muc.pollResults(this.conv(key).jid, m.stanzaId);
      if (r) this.pollResults.set(m.stanzaId, r);
    } catch {}
    this.bump();
  }

  async vote(key: string, m: UIMessage, choices: string[]) {
    try {
      await this.muc.vote(this.conv(key).jid, m.stanzaId!, choices);
    } catch (e: any) {
      this.toast(t("Vote refusé : ") + (e?.text || e?.condition || e?.message));
    }
  }

  async closePoll(key: string, m: UIMessage) {
    try {
      await this.muc.closePoll(this.conv(key).jid, m.stanzaId!);
    } catch (e: any) {
      this.toast(t("Impossible : ") + (e?.text || e?.condition || e?.message));
    }
  }

  /** The id a thread is known by: its first message (rooms: stanza-id). */
  threadId(c: Conversation, m: UIMessage) {
    return c.kind === 'room' ? m.stanzaId : m.id;
  }

  openThread(key: string, root: UIMessage) {
    const c = this.conv(key);
    const id = this.threadId(c, root);
    if (!id) return;
    this.threadView = { key, root: id };
    this.search = null;
    this.pinsView = null;
    this.bump();
  }

  closeThread() {
    this.threadView = null;
    this.bump();
  }

  /** Tells the others I read the conversation (last message of someone else). */
  markRead(key: string) {
    if (!this.privacy.readReceipts || this.status !== 'online' || !this.isVisible(key)) return;
    const c = this.conversations.get(key);
    if (!c) return;
    const last = [...c.messages].reverse().find((m) => !m.outgoing && !m.system && (c.kind === 'dm' ? m.id : m.stanzaId));
    const id = last && (c.kind === 'dm' ? last.id : last.stanzaId);
    if (!id || id === c.displayedSent) return;
    c.displayedSent = id;
    if (c.kind === 'dm') this.client.sendDisplayed(c.jid, id);
    else this.muc.sendDisplayed(c.jid, id);
  }

  /** Where the people of a room stopped reading (asked when the room is opened). */
  private async loadReads(c: Conversation) {
    try {
      for (const r of await this.muc.reads(c.jid)) if (r.jid !== this.me) (c.readBy ??= {})[r.jid || r.nick] = r;
      this.bump();
    } catch {}
  }

  private isVisible(key: string) {
    return this.active === key && (typeof document === 'undefined' || !document.hidden);
  }

  private notify(title: string, body: string, tag: string) {
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      if (!document.hidden && document.hasFocus()) return;
      const n = new Notification(title, { body, tag, icon: '/icons/icon-192.png' });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      /* not supported */
    }
  }

  async askNotifications() {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
    this.bump();
  }

  // ---------- incoming messages ----------

  /** Decrypted content of an OMEMO message (null: nothing to show, e.g. a key transport message). */
  private async decrypted(enc: Element, sender: string): Promise<Pick<UIMessage, 'body' | 'attachment' | 'encrypted' | 'trust' | 'failed'> | null> {
    try {
      const d = await this.omemo.decrypt(enc, sender);
      if (d.text === null) return null;
      return { body: d.text, attachment: this.aesgcmAttachment(d.text), encrypted: true, trust: d.trust };
    } catch (e: any) {
      const why = e?.code === 'not-for-us' ? t("non chiffré pour cet appareil (ajouté après l’envoi ?)") : e?.message ?? String(e);
      return { body: t("🔒 Message chiffré illisible : ") + why, encrypted: true, failed: true };
    }
  }

  private aesgcmAttachment(text: string): Attachment | undefined {
    const t = text.trim();
    if (/^https:\/\/\S+\.(gif|png|jpe?g|webp)(\?\S*)?$/i.test(t) && !/\s/.test(t)) {
      // a picture sent by its link (sticker, GIF) inside an encrypted message
      const name = decodeURIComponent(t.split('?')[0].split('/').pop() || 'image');
      return { url: t, name, size: 0, mediaType: guessType(name) };
    }
    if (!isAesgcmUrl(text)) return undefined;
    let name = 'fichier';
    try {
      name = decodeURIComponent(text.split('#')[0].split('/').pop() || name);
    } catch {}
    return { url: text.trim(), name, size: 0, mediaType: guessType(name) };
  }

  private async onChat(m: ChatMessage) {
    const c = this.conv(DM(m.peer), 'dm');
    if (m.reactionsTo) return this.applyReactions(c, m.reactionsTo.id, bareJid(m.from), m.reactionsTo.emojis);
    let content: Content | null = { body: m.body, attachment: m.attachment };
    if (m.encrypted) content = await this.decrypted(m.encrypted, m.from);
    if (!content) return;
    if (m.encrypted && !m.outgoing && this.encPref[c.key] === undefined) this.encSupport.set(c.key, true); // they use OMEMO: answer encrypted
    const added = this.receive(c, {
      key: uid(), id: m.id, author: this.displayName(m.from), authorJid: m.from, stamp: m.stamp,
      outgoing: m.outgoing, delivered: m.outgoing ? false : undefined, thread: m.thread, ...content,
    }, m.meta);
    if (!m.outgoing) {
      c.typing?.delete(this.displayName(m.from));
      if (added) setTimeout(() => this.markRead(c.key), 0);
    }
    if (added && !m.outgoing && !this.isVisible(c.key)) {
      c.unread++;
      this.notify(this.displayName(m.from), content.attachment ? `📎 ${content.attachment.name}` : content.body, c.key);
    }
    this.bump();
  }

  private async onGroup(m: GroupMessage) {
    const c = this.conv(ROOM(m.room), 'room');
    if (m.reactionsTo) return this.applyReactions(c, m.reactionsTo.id, m.jid || m.nick, m.reactionsTo.emojis);
    let content: Content | null = { body: m.body, attachment: m.attachment };
    if (m.encrypted) content = m.jid ? await this.decrypted(m.encrypted, m.jid) : { body: t("🔒 Message chiffré illisible : auteur inconnu"), encrypted: true, failed: true };
    if (!content) return;
    const msg: UIMessage = { key: uid(), id: m.id, stanzaId: m.stanzaId, author: m.nick, authorJid: m.jid, stamp: m.stamp, outgoing: m.outgoing, poll: m.poll, thread: m.thread, bot: m.bot, ...content };
    const added = this.receive(c, msg, m.meta);
    if (!c.oldest && m.stanzaId) c.oldest = m.stanzaId;
    if (!m.outgoing) {
      c.typing?.delete(m.nick);
      if (added) setTimeout(() => this.markRead(c.key), 0);
    }
    if (added && !m.outgoing && !m.delayed && !this.isVisible(c.key)) {
      c.unread++;
      if (msg.mention) c.mentions = (c.mentions ?? 0) + 1;
      if (msg.mention || this.rooms.get(m.room)?.membersOnly) this.notify(`${msg.mention ? '@ ' : ''}${m.nick} — ${this.rooms.get(m.room)?.name ?? ''}`, msg.body, c.key);
    }
    this.bump();
  }

  // ---------- rooms ----------

  ensureRoom(jid: string, name = ''): RoomMeta {
    jid = bareJid(jid);
    let r = this.rooms.get(jid);
    if (!r) {
      r = { jid, name: name || localPart(jid), desc: '', membersOnly: false, public: false, joined: false, nick: '', subject: '', occupants: [], affiliation: 'none' };
      this.rooms.set(jid, r);
      void this.refreshRoomInfo(jid);
    }
    return r;
  }

  private syncRoom(jid: string) {
    const room = this.muc.rooms.get(jid);
    if (!this.rooms.has(jid) && (!room?.joined || this.hiddenRooms.has(jid))) return; // a room we just left: do not bring it back
    const meta = this.ensureRoom(jid);
    if (room) {
      meta.joined = room.joined;
      meta.nick = room.nick;
      meta.subject = room.subject;
      meta.occupants = [...room.occupants.values()].sort((a, b) => a.nick.localeCompare(b.nick));
      meta.affiliation = room.affiliation;
    }
    this.bump();
  }

  async refreshRoomInfo(jid: string) {
    try {
      const info = await this.muc.roomInfo(jid);
      if (!this.rooms.has(jid) && (!this.muc.rooms.get(jid)?.joined || this.hiddenRooms.has(jid))) return; // left meanwhile
      const meta = this.ensureRoom(jid);
      Object.assign(meta, { name: info.name || meta.name, desc: info.desc, membersOnly: info.membersOnly, public: info.public, voice: info.voice,
        moderated: info.moderated, category: info.category, voiceSpeak: info.voiceSpeak, slowMode: info.slowMode, perms: info.perms ?? undefined });
      if (meta.membersOnly && meta.joined) meta.members = await this.muc.getMembers(jid).catch(() => meta.members);
      else if (meta.joined) await this.loadParticipants(jid, true);
      this.bump();
    } catch {
      /* not reachable */
    }
  }

  forgetRoom(jid: string) {
    this.rooms.delete(jid);
    this.bookmarks = this.bookmarks.filter((b) => b.jid !== jid);
    void this.muc.removeBookmark(jid).catch(() => {});
    if (this.active === ROOM(jid)) this.active = null;
  }

  async joinRoom(jid: string, name = '') {
    jid = bareJid(jid);
    if (this.hiddenRooms.delete(jid)) this.saveHiddenRooms();
    const nick = this.myNick();
    const meta = this.ensureRoom(jid, name);
    let room;
    try {
      room = await this.muc.join(jid, nick, { history: 30 });
    } catch (e: any) {
      if (e?.condition === 'conflict') room = await this.muc.join(jid, `${nick}-${Math.random().toString(36).slice(2, 5)}`, { history: 30 });
      else throw e;
    }
    meta.joined = true;
    await this.muc.addBookmark({ jid, name: name || meta.name, nick: room.nick, autojoin: true }).catch(() => {});
    this.bookmarks = await this.muc.getBookmarks().catch(() => this.bookmarks);
    await this.refreshRoomInfo(jid);
    this.syncRoom(jid);
    return jid;
  }

  async createChannel(name: string, desc: string, voice = false, category = '') {
    const room = await this.muc.createChannel(name, this.myNick(), desc, voice);
    if (category) await this.muc.setConfig(room.jid, { category }).catch(() => {});
    await this.muc.addBookmark({ jid: room.jid, name, nick: room.nick, autojoin: true });
    this.ensureRoom(room.jid, name);
    await this.refreshRoomInfo(room.jid);
    this.syncRoom(room.jid);
    this.open(ROOM(room.jid));
    return room.jid;
  }

  async createGroup(name: string, members: string[]) {
    const room = await this.muc.createGroup(name, this.myNick(), members);
    await this.muc.addBookmark({ jid: room.jid, name, nick: room.nick, autojoin: true });
    this.ensureRoom(room.jid, name);
    await this.refreshRoomInfo(room.jid);
    this.syncRoom(room.jid);
    this.section = 'home';
    this.open(ROOM(room.jid));
    return room.jid;
  }

  async acceptInvitation(room: string) {
    this.invitations = this.invitations.filter((i) => i.room !== room);
    try {
      await this.joinRoom(room);
      this.open(ROOM(room));
    } catch (e: any) {
      this.toast(t("Impossible de rejoindre : ") + (e?.condition ?? e?.message));
    }
    this.bump();
  }

  declineInvitation(room: string) {
    const inv = this.invitations.find((i) => i.room === room);
    this.invitations = this.invitations.filter((i) => i.room !== room);
    if (inv) this.muc.decline(room, inv.from);
    this.bump();
  }

  // ---------- groups of rooms (categories, server/categories.go) ----------

  categories: string[] = [];
  canManageRooms = false;
  async loadCategories() {
    try {
      const res = await this.client.conn.iq('get', this.muc.service, x('categories', { xmlns: 'urn:xmppchat:rooms' }));
      const q = child(res, 'categories', 'urn:xmppchat:rooms');
      const list = childrenOf(q, 'item').map((i) => i.getAttribute('name') ?? '').filter(Boolean);
      const manage = q?.getAttribute('manage') === '1';
      if (list.join('\n') !== this.categories.join('\n') || manage !== this.canManageRooms) {
        this.categories = list;
        this.canManageRooms = manage;
        this.bump();
      }
    } catch {
      /* older server */
    }
  }
  private async roomsIQ(el: any) {
    try {
      await this.client.conn.iq('set', this.muc.service, el);
      await this.loadCategories();
      await this.syncPublicRooms();
      for (const r of this.rooms.values()) if (!this.isRemoteRoom(r.jid) && !r.membersOnly) void this.refreshRoomInfo(r.jid);
      this.refreshCards();
    } catch (e: any) {
      this.toast(t("Action refusée : ") + (e?.text || e?.condition || e?.message));
    }
    this.bump();
  }
  setCategories(list: string[]) {
    return this.roomsIQ(x('categories', { xmlns: 'urn:xmppchat:rooms' }, ...list.map((name) => x('item', { name }))));
  }
  renameCategory(from: string, to: string) {
    return this.roomsIQ(x('rename', { xmlns: 'urn:xmppchat:rooms', from, to }));
  }
  /** Moves a room into a category ('' = none). */
  moveRoom(room: string, category: string) {
    const meta = this.rooms.get(room);
    if (meta) meta.category = category; // at once in the list
    return this.roomsIQ(x('move', { xmlns: 'urn:xmppchat:rooms', room, category }));
  }

  /** Every public room of this server, joined or not, for the channel list. */
  channelEntries() {
    const out = new Map<string, { jid: string; name: string; voice: boolean; category: string; joined: boolean }>();
    const listed = new Set(this.publicRooms.map((p) => bareJid(p.jid)));
    for (const r of this.rooms.values()) {
      if (r.membersOnly || this.isRemoteRoom(r.jid)) continue;
      if (!r.joined && !listed.has(r.jid)) continue; // deleted, or no longer visible to me
      if (r.perms && !r.perms.includes('view')) continue;
      out.set(r.jid, { jid: r.jid, name: r.name || localPart(r.jid), voice: !!r.voice, category: r.category?.trim() ?? '', joined: !!r.joined });
    }
    for (const p of this.publicRooms) {
      const jid = bareJid(p.jid);
      if (out.has(jid) || this.isRemoteRoom(jid)) continue;
      const card = this.roomCard(jid);
      const c = card && card !== 'loading' ? card : null;
      out.set(jid, { jid, name: c?.name || p.name || localPart(jid), voice: !!c?.voice, category: c?.category?.trim() ?? '', joined: false });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Public rooms: the people who took part (offline ones shown in the member list); every minute at most. */
  async loadParticipants(jid: string, force = false) {
    const meta = this.rooms.get(jid);
    if (!meta || meta.membersOnly || this.isRemoteRoom(jid)) return;
    if (!force && meta.membersAt && Date.now() - meta.membersAt < 60000) return;
    meta.membersAt = Date.now();
    try {
      const list = await this.muc.getParticipants(jid);
      meta.members = list.map((p) => ({ jid: p.jid, affiliation: 'none', nick: p.nick, last: p.last }));
      this.bump();
    } catch {
      /* older server, or another XMPP server: only the people present */
    }
  }

  async leaveRoom(jid: string) {
    if (this.groupCall?.room === jid) this.groupCall.leave();
    if (!this.rooms.get(jid)?.membersOnly) await this.muc.forgetMe(jid).catch(() => {});
    if (this.rooms.get(jid) && !this.rooms.get(jid)!.membersOnly) {
      this.hiddenRooms.add(jid); // left on purpose: not joined again automatically (Explorer brings it back)
      this.saveHiddenRooms();
    }
    this.muc.leave(jid);
    this.forgetRoom(jid);
    this.bump();
  }

  /** Public rooms of another XMPP server (federation). */
  async exploreServer(domain: string): Promise<{ service: string; rooms: { jid: string; name: string }[] }> {
    domain = domain.trim().toLowerCase().replace(/^.*@/, '');
    const service = await this.muc.findService(domain);
    const rooms = await this.muc.listPublicRooms(service);
    return { service, rooms };
  }

  /** Is this room hosted by another server? */
  isRemoteRoom(jid: string) {
    return !!this.muc.service && bareJid(jid).split('@')[1] !== this.muc.service;
  }

  async loadPublicRooms() {
    try {
      this.publicRooms = await this.muc.listPublicRooms();
    } catch {
      this.publicRooms = [];
    }
    this.bump();
  }

  // ---------- navigation ----------

  open(key: string | null) {
    if (key?.startsWith('dm:') && this.closedDms[key.slice(3)]) {
      delete this.closedDms[key.slice(3)];
      this.saveClosed();
    }
    this.active = key;
    this.mobileChat = !!key;
    this.saveLastPlace();
    if (key) {
      const c = this.conv(key);
      c.unread = 0;
      c.mentions = 0;
      if (!c.historyLoaded) void this.loadHistory(key).then(() => this.markRead(key));
      else setTimeout(() => this.markRead(key), 0);
      if (c.kind === 'room' && !c.readBy) void this.loadReads(c);
      if (c.kind === 'room' && !c.pins) void this.loadPins(key);
      void this.refreshEncSupport(key);
      if (c.kind === 'room') {
        const meta = this.rooms.get(c.jid);
        if (meta && !meta.joined) void this.joinRoom(c.jid, meta.name).catch((e) => this.toast(t("Salon inaccessible : ") + (e?.condition ?? e?.message)));
      }
    }
    this.bump();
  }

  /** "Amis" page (home section without an open conversation) */
  showFriends() {
    this.section = 'home';
    this.active = null;
    this.mobileChat = true;
    this.bump();
  }

  // ---------- right-click menus of rooms and of the server ----------

  roomMenu: { x: number; y: number; kind: 'room' | 'server'; jid: string } | null = null;

  openRoomMenu(e: MouseEvent | { clientX: number; clientY: number; preventDefault?: () => void }, kind: 'room' | 'server', jid = '') {
    e.preventDefault?.();
    this.menu = null;
    this.roomMenu = { x: e.clientX, y: e.clientY, kind, jid };
    this.bump();
  }

  closeRoomMenu() {
    if (!this.roomMenu) return;
    this.roomMenu = null;
    this.bump();
  }

  /** "Marquer comme lu": the badge goes away (and the others see where we stopped reading). */
  clearUnread(key: string) {
    const c = this.conversations.get(key);
    if (!c) return;
    c.unread = 0;
    c.mentions = 0;
    this.markRead(key);
    this.bump();
  }

  /** every room of this server (the private messages and groups stay as they are) */
  markServerRead() {
    for (const c of this.conversations.values()) {
      const room = c.kind === 'room' ? this.rooms.get(c.jid) : null;
      if (room && !room.membersOnly && !this.isRemoteRoom(c.jid) && c.unread) this.clearUnread('room:' + c.jid);
    }
  }

  /** Delete a room: its owner destroys it, administrators and moderators go through the administration. */
  async deleteRoom(jid: string) {
    const owner = this.rooms.get(jid)?.affiliation === 'owner';
    try {
      await (owner ? this.muc.destroy(jid) : this.admin.deleteRoom(jid.split('@')[0]!));
      this.forgetRoom(jid);
      void this.syncPublicRooms();
    } catch (e: any) {
      this.toast(t("Suppression impossible : ") + (e?.text ?? e?.condition ?? e));
    }
  }

  // ---------- where the application opens ----------

  /** "À l'ouverture" (Paramètres): the last place, the rooms of the server, or private messages */
  startPage: 'last' | 'channels' | 'home' = ((): any => {
    try {
      const v = localStorage.getItem('xmppchat.startPage');
      return v === 'channels' || v === 'home' ? v : 'last';
    } catch {
      return 'last';
    }
  })();
  private startApplied = false;

  setStartPage(v: 'last' | 'channels' | 'home') {
    this.startPage = v;
    try {
      localStorage.setItem('xmppchat.startPage', v);
    } catch {}
    this.bump();
  }

  private saveLastPlace() {
    if (!this.startApplied || this.status !== 'online' || !this.me) return;
    if (this.section !== 'home' && this.section !== 'channels') return; // explore, admin…: not a place to come back to
    try {
      localStorage.setItem('xmppchat.lastPlace.' + this.me, JSON.stringify({ section: this.section, active: this.active }));
    } catch {}
  }

  /** First login of the session: back where one was, or the rooms of the server (welcome room). */
  async applyStartPage() {
    let last: { section?: string; active?: string | null } | null = null;
    try {
      last = JSON.parse(localStorage.getItem('xmppchat.lastPlace.' + this.me) ?? 'null');
    } catch {}
    if (this.startPage === 'home') {
      this.section = 'home';
      this.bump();
      return;
    }
    if (this.startPage === 'last' && last?.section === 'home') {
      this.section = 'home';
      if (last.active?.startsWith('dm:') || (last.active?.startsWith('room:') && this.rooms.has(last.active.slice(5)))) this.open(last.active);
      else this.bump();
      return;
    }
    this.section = 'channels';
    this.bump();
    await this.syncPublicRooms(); // every public room joined: the list is complete
    if (this.section !== 'channels' || this.active) return; // the person already went somewhere
    const usable = (key?: string | null) => !!key && key.startsWith('room:') && !!this.rooms.get(key.slice(5))?.joined && !this.rooms.get(key.slice(5))?.voice;
    const welcome = this.welcomeRoom ? 'room:' + this.welcomeRoom : '';
    const first = this.channelEntries().find((r) => !r.voice && r.joined);
    const key = this.startPage === 'last' && last?.section === 'channels' && usable(last.active) ? last.active!
      : usable(welcome) ? welcome : first ? 'room:' + first.jid : null;
    if (key) this.open(key);
  }

  // ---------- invitation links (invitelinks.go) ----------

  /** code of a link followed (/invite/CODE), kept until it is used after logging in */
  pendingInvite = ((): string => {
    if (typeof location === 'undefined') return '';
    const v = new URLSearchParams(location.search).get('invite') ?? '';
    try {
      if (v) sessionStorage.setItem('xmppchat.invite', v);
      return v || sessionStorage.getItem('xmppchat.invite') || '';
    } catch {
      return v;
    }
  })();

  private clearPendingInvite() {
    this.pendingInvite = '';
    try {
      sessionStorage.removeItem('xmppchat.invite');
    } catch {}
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('invite')) history.replaceState(null, '', location.pathname);
  }

  /** What the login page says about the link: server, room, who invites. */
  async inviteInfo(code: string): Promise<InviteInfo> {
    try {
      const r = await fetch('/invite-info?code=' + encodeURIComponent(code), { cache: 'no-store' });
      return r.ok ? await r.json() : { valid: false };
    } catch {
      return { valid: false };
    }
  }

  /** A link followed with an account: the room opens (a private group adds us as member). */
  async redeemInvite(code: string) {
    this.clearPendingInvite();
    try {
      const res = await this.client.conn.iq('set', this.client.conn.domain, x('redeem', { xmlns: INVITE_NS, token: code }));
      const r = res.getElementsByTagNameNS(INVITE_NS, 'redeemed')[0];
      const room = r?.getAttribute('room') ?? '';
      if (!room) {
        this.setSection('channels');
        return;
      }
      const name = r?.getAttribute('name') || localPart(room);
      const group = r?.getAttribute('group') === '1';
      this.hiddenRooms.delete(room);
      this.saveHiddenRooms();
      if (group && !this.bookmarks.some((b) => b.jid === room)) await this.muc.addBookmark({ jid: room, name, nick: this.myNick(), autojoin: true }).catch(() => {});
      await this.enterRoom(room, name);
      this.section = group ? 'home' : 'channels';
      this.open('room:' + room);
      this.toast(t("Bienvenue dans « {name} »", { name }));
    } catch (e: any) {
      this.toast(t("Invitation : ") + (e?.text || e?.condition || e?.message || e));
      void this.applyStartPage();
    }
  }

  /** minutes: 0 = never expires; uses: 0 = no limit */
  async createInvite(room: string, minutes: number, uses: number): Promise<MyInvite> {
    const res = await this.client.conn.iq('set', this.client.conn.domain, x('create', { xmlns: INVITE_NS, room: room || undefined, minutes, uses }));
    return parseInvite(res.getElementsByTagNameNS(INVITE_NS, 'invite')[0]!);
  }

  async myInvites(): Promise<MyInvite[]> {
    const res = await this.client.conn.iq('get', this.client.conn.domain, x('list', { xmlns: INVITE_NS }));
    return [...res.getElementsByTagNameNS(INVITE_NS, 'invite')].map(parseInvite);
  }

  async deleteInvite(token: string) {
    await this.client.conn.iq('set', this.client.conn.domain, x('delete', { xmlns: INVITE_NS, token }));
  }

  setSection(s: Section) {
    this.section = s;
    this.saveLastPlace();
    if (s === 'admin') this.mobileChat = true;
    if (s === 'explore') this.showExplore(this.exploreService);
    if (s === 'channels') void this.syncPublicRooms();
    this.bump();
  }

  // ---------- history search ----------

  search: SearchState | null = null;
  /** message to scroll to and highlight (UIMessage key) */
  flash = '';

  openSearch(key: string) {
    this.search = { key, text: '', who: '', start: '', end: '', results: [], count: 0, first: '', complete: true, loading: false, ran: false };
    this.showMembers = false;
    this.bump();
  }

  closeSearch() {
    this.search = null;
    this.bump();
  }

  async runSearch(more = false) {
    const st = this.search;
    if (!st || st.loading) return;
    if (!st.text.trim() && !st.who.trim() && !st.start && !st.end) {
      Object.assign(st, { results: [], count: 0, ran: false, error: undefined });
      return this.bump();
    }
    const c = this.conv(st.key);
    const start = st.start ? new Date(st.start + 'T00:00:00') : undefined;
    const end = st.end ? new Date(st.end + 'T23:59:59.999') : undefined;
    let withJid: string | undefined;
    const who = st.who.trim();
    if (c.kind === 'room' && who) {
      const occ = this.rooms.get(c.jid)?.occupants.find((o) => o.nick.toLowerCase() === who.toLowerCase() || o.jid === who);
      withJid = who.includes('@') ? bareJid(who) : occ?.jid || `${c.jid}/${occ?.nick ?? who}`;
    }
    st.loading = true;
    st.error = undefined;
    if (!more) st.results = [];
    this.bump();
    const found: UIMessage[] = [];
    try {
      const filter = { text: st.text, start, end, with: withJid };
      if (c.kind === 'dm') {
        const res = await this.client.history(c.jid, { max: 30, before: more ? st.first : '', filter });
        for (const m of res.messages) {
          if (m.reactionsTo || m.encrypted || m.meta.retract || m.meta.retracted) continue;
          // a correction leads to the corrected message
          found.push({ key: uid(), id: m.meta.replace ?? m.id, stanzaId: m.meta.replace ? undefined : m.archiveId, author: this.displayName(m.from), authorJid: m.from, body: m.body, attachment: m.attachment, stamp: m.stamp, outgoing: m.outgoing, edited: !!m.meta.replace });
        }
        Object.assign(st, { first: res.first || st.first, complete: res.complete, count: res.count });
      } else {
        const res = await this.muc.history(c.jid, { max: 30, before: more ? st.first : '', filter });
        for (const m of res.messages) {
          if (m.reactionsTo || m.encrypted || m.meta.retract || m.meta.retracted) continue;
          found.push({ key: uid(), id: m.meta.replace ?? m.id, stanzaId: m.meta.replace ? undefined : m.stanzaId, author: m.nick, authorJid: m.jid, body: m.body, attachment: m.attachment, stamp: m.stamp, outgoing: m.jid === this.me, edited: !!m.meta.replace });
        }
        Object.assign(st, { first: res.first || st.first, complete: res.complete, count: res.count });
      }
      if (!more) {
        // encrypted messages: the server cannot read them, search the decrypted ones loaded here
        const terms = foldText(st.text).split(/\s+/).filter(Boolean);
        for (const m of c.messages) {
          if (!m.encrypted || m.failed || m.system || m.retracted) continue;
          if (start && m.stamp < start) continue;
          if (end && m.stamp > end) continue;
          if (who && c.kind === 'room' && m.author.toLowerCase() !== who.toLowerCase() && m.authorJid !== withJid) continue;
          const body = foldText(m.body);
          if (terms.every((t) => body.includes(t))) found.push({ ...m });
        }
        st.count += found.filter((m) => m.encrypted).length;
      }
    } catch (e: any) {
      st.error = e?.condition === 'feature-not-implemented' || e?.condition === 'service-unavailable' ? t("Ce serveur ne permet pas la recherche dans l’historique.") : t("Recherche impossible : ") + (e?.text || e?.condition || e?.message || e);
      st.complete = true;
    }
    if (this.search !== st) return;
    st.results = [...st.results, ...found].sort((a, b) => b.stamp.getTime() - a.stamp.getTime());
    st.loading = false;
    st.ran = true;
    this.bump();
  }

  /** Shows a message of the conversation (loading older history until it is there). */
  async jumpTo(key: string, target: UIMessage) {
    const c = this.conv(key);
    const find = () => c.messages.find((m) => (target.stanzaId && m.stanzaId === target.stanzaId) || (target.id && m.id === target.id && m.authorJid === target.authorJid) || m.key === target.key);
    let m = find();
    for (let i = 0; !m && i < 25 && !c.complete; i++) {
      while (c.loading) await new Promise((r) => setTimeout(r, 100));
      await this.loadHistory(key, true);
      m = find();
    }
    if (!m) return this.toast(t("Message trop ancien pour être affiché ici."));
    this.flash = m.key;
    this.bump();
    setTimeout(() => {
      if (this.flash === m!.key) {
        this.flash = '';
        this.bump();
      }
    }, 2500);
  }

  async loadHistory(key: string, older = false) {
    const c = this.conv(key);
    if (c.loading || (older && c.complete)) return;
    c.loading = true;
    this.bump();
    try {
      if (c.kind === 'dm') {
        const res = await this.client.history(c.jid, { max: 40, before: older ? c.oldest : undefined });
        for (const m of res.messages) {
          if (m.reactionsTo) {
            this.applyReactions(c, m.reactionsTo.id, bareJid(m.from), m.reactionsTo.emojis);
            continue;
          }
          const content = m.encrypted ? await this.decrypted(m.encrypted, m.from) : { body: m.body, attachment: m.attachment };
          if (!content) continue;
          this.receive(c, { key: uid(), id: m.id, stanzaId: m.archiveId, author: this.displayName(m.from), authorJid: m.from, stamp: m.stamp, outgoing: m.outgoing, delivered: m.outgoing ? true : undefined, thread: m.thread, ...content }, m.meta);
        }
        c.oldest = res.first || c.oldest;
        c.complete = res.complete;
      } else {
        const before = older ? c.oldest : c.messages.find((m) => m.stanzaId)?.stanzaId ?? '';
        const res = await this.muc.history(c.jid, { max: 40, before });
        for (const m of res.messages) {
          if (m.reactionsTo) {
            this.applyReactions(c, m.reactionsTo.id, m.jid || m.nick, m.reactionsTo.emojis);
            continue;
          }
          const content = !m.encrypted ? { body: m.body, attachment: m.attachment }
            : m.jid ? await this.decrypted(m.encrypted, m.jid) : { body: t("🔒 Message chiffré illisible : auteur inconnu"), encrypted: true, failed: true };
          if (!content) continue;
          this.receive(c, { key: uid(), id: m.id, stanzaId: m.stanzaId, author: m.nick, authorJid: m.jid, stamp: m.stamp, outgoing: m.jid === this.me, poll: m.poll, thread: m.thread, bot: m.bot, ...content }, m.meta);
        }
        c.oldest = res.first || c.oldest;
        c.complete = res.complete;
      }
    } catch {
      c.complete = true; // no archive on this server
    } finally {
      c.historyLoaded = true;
      c.loading = false;
      this.bump();
    }
  }

  // ---------- sending ----------

  // ---------- end-to-end encryption (OMEMO) ----------

  /** Recipients of an encrypted message in this conversation (bare JIDs, without us). */
  encRecipients(key: string): string[] {
    const c = this.conv(key);
    if (c.kind === 'dm') return [c.jid];
    const meta = this.rooms.get(c.jid);
    const jids = new Set<string>([...(meta?.members ?? []).map((m) => m.jid), ...(meta?.occupants ?? []).map((o) => o.jid)]);
    jids.delete(this.me);
    jids.delete('');
    return [...jids].map(bareJid);
  }

  /** OMEMO is possible here: a 1:1 chat, or a private group whose members are known. */
  encPossible(key: string) {
    const c = this.conv(key);
    if (this.omemoState !== 'ready') return false;
    if (c.kind === 'dm') return true;
    const meta = this.rooms.get(c.jid);
    return !!meta?.membersOnly && this.encRecipients(key).length > 0;
  }

  /** Messages sent in this conversation are encrypted. */
  encryptionOn(key: string) {
    if (!this.encPossible(key)) return false;
    return this.encPref[key] ?? this.encSupport.get(key) ?? false;
  }

  async refreshEncSupport(key: string) {
    if (this.omemoState !== 'ready') return;
    const c = this.conv(key);
    if (c.kind === 'room' && !this.rooms.get(c.jid)?.membersOnly) return;
    const recipients = this.encRecipients(key);
    if (!recipients.length) return;
    try {
      const ok = (await Promise.all(recipients.map((j) => this.omemo.supports(j)))).every(Boolean);
      if (this.encSupport.get(key) !== ok) {
        this.encSupport.set(key, ok);
        this.bump();
      }
    } catch {}
  }

  async toggleEncryption(key: string) {
    const on = !this.encryptionOn(key);
    if (on) {
      const recipients = this.encRecipients(key);
      const missing: string[] = [];
      for (const j of recipients) if (!(await this.omemo.supports(j, true))) missing.push(j);
      if (missing.length) {
        this.toast(t("Chiffrement impossible : {0} n’utilise pas OMEMO (Conversations, Dino, Gajim, Monal… ou cette application)", { 0: missing.map((j) => this.displayName(j)).join(', ') }));
        return;
      }
    }
    this.encPref[key] = on;
    try {
      localStorage.setItem('xmppchat.omemo.' + this.me, JSON.stringify(this.encPref));
    } catch {}
    this.toast(on ? t("Messages chiffrés de bout en bout (OMEMO)") : t("Chiffrement désactivé : les messages suivants partiront en clair"));
    this.bump();
  }

  /**
   * Sends an OMEMO message. opts.nodes: unencrypted elements (reply, correction); opts.display: the
   * text shown here (without the reply quote); opts.correct: the message this one corrects.
   */
  private async sendEncrypted(c: Conversation, text: string, attachment?: Attachment, opts: { nodes?: XNode[]; display?: string; reply?: UIMessage['reply']; correct?: UIMessage; thread?: string } = {}) {
    const id = newId();
    let msg: UIMessage | null = null;
    if (!opts.correct) {
      msg = {
        key: uid(), id, author: c.kind === 'room' ? this.rooms.get(c.jid)?.nick ?? this.myNick() : this.myNick(), authorJid: this.me,
        body: opts.display ?? text, stamp: new Date(), outgoing: true, attachment, pending: true, encrypted: true, delivered: c.kind === 'dm' ? false : undefined, reply: opts.reply, thread: opts.thread,
      };
      this.insert(c, msg);
      this.bump();
    }
    try {
      const extra = [...(opts.nodes ?? []), ...(await this.omemo.messageNodes(this.encRecipients(c.key), text))];
      if (c.kind === 'dm') {
        this.client.sendMessage(c.jid, text, { id, extra, fallback: t(OMEMO_FALLBACK), noReceipt: !!opts.correct });
        if (msg) msg.pending = false;
      } else this.muc.send(c.jid, text, { id, extra, fallback: t(OMEMO_FALLBACK) });
      if (opts.correct) Object.assign(opts.correct, { body: text, edited: true, editStamp: new Date() });
    } catch (e: any) {
      if (msg) {
        msg.pending = false;
        msg.failed = true;
      }
      this.toast(t("Message non envoyé : ") + (e?.message ?? e));
    }
    this.bump();
  }

  send(key: string, body: string, attachment?: Attachment, opts: { thread?: string } = {}) {
    const c = this.conv(key);
    body = convertEmoticons(body.trim());
    if (!body && !attachment) return;
    this.typingDone(key);
    const editing = this.editing?.key === key ? this.editing.msg : null;
    const replying = !attachment && this.replying?.key === key ? this.replying.msg : null;
    if (editing || replying) this.editing = this.replying = null;
    if (editing) return this.sendCorrection(c, editing, body);
    // reply (XEP-0461): the quote is a fallback for other clients
    let full = body;
    let nodes: XNode[] = [];
    let reply: UIMessage['reply'];
    if (replying && (c.kind === 'dm' ? replying.id : replying.stanzaId)) {
      reply = c.kind === 'dm' ? { id: replying.id, to: replying.authorJid } : { id: replying.stanzaId!, to: `${c.jid}/${replying.author}` };
      const author = c.kind === 'dm' ? this.displayName(replying.authorJid) : replying.author;
      const quoted = replying.retracted ? t("(message supprimé)") : replying.attachment && replying.body.trim() === replying.attachment.url.trim() ? '📎 ' + replying.attachment.name : replying.body;
      const parts = replyParts({ ...reply, author, text: quoted }, body);
      full = parts.body;
      nodes = parts.nodes;
    }
    const thread = opts.thread;
    if (thread) nodes = [...nodes, x('thread', {}, thread)];
    if (this.encryptionOn(key)) {
      // OMEMO carries text only: a file is sent as its aesgcm:// link (like Conversations)
      if (attachment && body) {
        void this.sendEncrypted(c, body, undefined, { nodes: thread ? [x('thread', {}, thread)] : [], thread });
        body = '';
      }
      void this.sendEncrypted(c, body ? full : attachment!.url, attachment, { nodes, display: body || undefined, reply, thread });
      return;
    }
    if (c.kind === 'dm') {
      const m = this.client.sendMessage(c.jid, full, { attachment, extra: nodes });
      this.insert(c, { key: uid(), id: m.id, author: this.myNick(), authorJid: this.me, body: attachment && !body ? m.body : body, stamp: new Date(), outgoing: true, attachment, delivered: false, reply, thread });
    } else {
      const id = this.muc.send(c.jid, full, { attachment, extra: nodes });
      this.insert(c, { key: uid(), id, author: this.rooms.get(c.jid)?.nick ?? this.myNick(), authorJid: this.me, body: body || attachment?.url || '', stamp: new Date(), outgoing: true, attachment, pending: true, reply, thread });
    }
    this.bump();
  }

  async sendFiles(key: string, files: File[]) {
    for (const file of files) {
      const up: Upload = { id: uid(), conv: key, name: file.name, sent: 0, total: file.size, abort: new AbortController() };
      this.uploads.push(up);
      this.bump();
      try {
        // encrypted conversation: the file is encrypted before upload (XEP-0454)
        const sealed = this.encryptionOn(key) ? await encryptFile(file) : null;
        const uploaded = await this.uploader.upload(sealed?.file ?? file, {
          signal: up.abort.signal,
          onProgress: (s, t) => {
            up.sent = s;
            up.total = t;
            this.bump();
          },
        });
        const att = sealed ? { ...uploaded, url: sealed.toAesgcm(uploaded.url), mediaType: file.type || uploaded.mediaType, size: file.size } : uploaded;
        this.send(key, '', att);
      } catch (e: any) {
        if (e?.name !== 'AbortError') this.toast(t("Envoi de « {name} » impossible : {1}", { name: file.name, 1: e?.message ?? e }));
      } finally {
        this.uploads = this.uploads.filter((u) => u !== up);
        this.bump();
      }
    }
  }

  // ---------- contacts & presence ----------

  async addContact(jid: string, name: string) {
    jid = bareJid(jid.includes('@') ? jid : `${jid}@${this.client.conn.domain}`);
    await this.client.addContact(jid, name);
    this.toast(t("Demande envoyée à {jid}", { jid }));
    this.open(DM(jid));
  }

  approve(jid: string) {
    this.client.approveSubscription(jid);
    this.requests.delete(jid);
    this.bump();
  }

  deny(jid: string) {
    this.client.denySubscription(jid);
    this.requests.delete(jid);
    this.bump();
  }

  setMyPresence(show: Show, status: string) {
    this.myShow = show;
    this.myStatus = status;
    this.client.setPresence({ show, status });
    this.bump();
  }

  // ---------- calls ----------

  async startCall(jid: string, video: boolean) {
    try {
      const call = await this.calls.call(jid, { video });
      this.trackCall(call);
    } catch (e: any) {
      this.toast(t("Appel impossible : ") + (e?.message ?? e));
    }
  }

  async acceptCall(video?: boolean) {
    const c = this.incoming;
    if (!c) return;
    this.incoming = null;
    this.trackCall(c);
    try {
      await c.accept({ video: video ?? c.video });
      this.open(DM(c.peerBare));
    } catch (e: any) {
      this.toast(t("Micro ou caméra inaccessible : ") + (e?.message ?? e));
    }
  }

  rejectCall() {
    this.incoming?.reject();
    this.incoming = null;
    this.bump();
  }

  private trackCall(call: Call) {
    this.call = call;
    call.on('state', () => this.bump());
    call.on('remoteTrack', () => this.bump());
    call.on('remoteMute', () => this.bump());
    call.on('ended', ({ reason }) => {
      if (this.call === call) this.call = null;
      const msg: Record<string, string> = {
        decline: t("Appel refusé"), busy: t("Correspondant occupé"), timeout: t("Pas de réponse"), 'connectivity-error': t("Connexion perdue"),
        'media-error': t("Micro ou caméra inaccessible"), gone: t("Le correspondant s’est déconnecté"), 'failed-application': t("Échec de l’appel"),
      };
      if (msg[reason]) this.toast(msg[reason]);
      this.bump();
    });
    this.bump();
  }

  // ---------- voice comfort: push-to-talk, microphone processing, volumes ----------

  voicePrefs: VoicePrefs = loadVoicePrefs();
  /** volume of each person for me (bare JID or nick → 0..2) */
  volumes: Record<string, number> = loadJSON('xmppchat.volumes', {});
  /** push-to-talk key held (or the on-screen button) */
  pttDown = false;

  /** devices and quality used by every kind of call */
  applyMediaPrefs() {
    const v = this.voicePrefs;
    setMediaPrefs({ cameraId: v.cameraId, quality: v.cameraQuality, micId: v.deviceId });
  }

  saveVoicePrefs(p: Partial<VoicePrefs>) {
    this.voicePrefs = { ...this.voicePrefs, ...p };
    saveJSON('xmppchat.voice', this.voicePrefs);
    this.applyMediaPrefs();
    if ('cameraId' in p || 'cameraQuality' in p) {
      // camera on during a call: the new one is used at once
      const calls: any[] = [this.groupCall, this.call].filter(Boolean);
      for (const c of calls) void c.switchCamera?.().catch((e: any) => this.toast(t("Caméra : ") + (e?.message ?? e)));
    }
    const gc: any = this.groupCall;
    if (gc?.setGate) gc.setGate(this.voicePrefs.gate);
    if (gc) void gc.setMuted('audio', this.micShouldBeOff());
    this.bump();
  }

  setVolume(key: string, v: number) {
    this.volumes = { ...this.volumes, [key]: v };
    saveJSON('xmppchat.volumes', this.volumes);
    (this.groupCall as any)?.setPeerVolume?.(key, v);
    this.bump();
  }

  private micShouldBeOff() {
    return this.selfMute || (this.voicePrefs.mode === 'ptt' && !this.pttDown);
  }

  /** Push-to-talk: key or button pressed/released. */
  setPtt(down: boolean) {
    if (this.voicePrefs.mode !== 'ptt' || down === this.pttDown) return;
    this.pttDown = down;
    void this.groupCall?.setMuted('audio', this.micShouldBeOff());
    this.bump();
  }

  /** microphone and sound cut by the user (kept between voice channels) */
  selfMute = false;
  /** text chat shown beside a voice channel */
  voiceChat = false;
  selfDeaf = false;
  private muteBeforeDeaf = false;
  private joiningVoice = '';

  async joinVoice(room: string, video = false) {
    if (this.groupCall?.room === room || this.joiningVoice === room) return;
    const meta = this.rooms.get(room);
    if (meta && !meta.voice && !meta.membersOnly) {
      this.toast(t("Pas de vocal dans un salon textuel : utilisez un salon vocal."));
      return;
    }
    if (!this.roomCan(room, 'voice')) {
      this.toast(t("Vous n’avez pas la permission de rejoindre ce vocal."));
      return;
    }
    if (this.groupCall) this.leaveVoice(); // one voice channel at a time: switching moves you
    this.joiningVoice = room;
    this.bump();
    try {
      const vp = this.voicePrefs;
      const call = await this.group.join(room, {
        video, audio: !this.micShouldBeOff(), noiseSuppression: vp.noiseSuppression, echoCancellation: vp.echoCancellation, autoGainControl: vp.autoGainControl,
        gate: vp.gate, deviceId: vp.deviceId || undefined,
      });
      if (this.joiningVoice !== room) {
        call.leave(); // another channel was clicked meanwhile
        return;
      }
      call.setDeafened(this.selfDeaf);
      this.groupCall = call;
      for (const ev of ['peerJoined', 'peerLeft', 'peerState', 'speaking'] as const) (call as any).on(ev, () => this.bump());
      // volumes chosen for these people
      const applyVolumes = () => {
        for (const [k, v] of Object.entries(this.volumes)) (call as any).setPeerVolume?.(k, v);
      };
      applyVolumes();
      (call as any).on('peerJoined', () => setTimeout(applyVolumes, 0));
      (call as any).on('permission', ({ canSpeak }: { canSpeak: boolean }) => {
        this.toast(canSpeak ? t("Tu peux de nouveau parler dans ce salon.") : t("Tu écoutes seulement : pas de parole dans ce salon vocal."));
        this.bump();
      });
      (call as any).on('ended', () => {
        if (this.groupCall === call) this.groupCall = null;
        this.bump();
      });
      this.bump();
    } catch (e: any) {
      this.toast(t("Vocal indisponible : ") + (e?.condition ?? e?.message ?? e));
    } finally {
      if (this.joiningVoice === room) this.joiningVoice = '';
      this.bump();
    }
  }

  get joiningVoiceRoom() {
    return this.joiningVoice;
  }

  /** Starts or stops sharing the screen, in the voice channel or in the 1:1 video call. */
  async toggleScreen(target: 'voice' | 'call' = 'voice') {
    const c: any = target === 'call' ? this.call : this.groupCall;
    if (!c) return;
    try {
      await c.shareScreen(!c.screenOn, this.voicePrefs.screenAudio);
    } catch (e: any) {
      if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError') this.toast(t("Partage d’écran impossible : ") + (e?.message ?? e));
    }
    this.bump();
  }

  /** microphone button: works in and out of a voice channel. */
  async toggleMute() {
    this.selfMute = !this.selfMute;
    if (!this.selfMute && this.selfDeaf) {
      this.selfDeaf = false; // speaking again also brings the sound back
      this.groupCall?.setDeafened(false);
    }
    await this.groupCall?.setMuted('audio', this.micShouldBeOff());
    this.bump();
  }

  /** headphones button: others are not heard and the microphone is cut. */
  async toggleDeafen() {
    this.selfDeaf = !this.selfDeaf;
    if (this.selfDeaf) {
      this.muteBeforeDeaf = this.selfMute;
      this.selfMute = true;
    } else this.selfMute = this.muteBeforeDeaf;
    this.groupCall?.setDeafened(this.selfDeaf);
    await this.groupCall?.setMuted('audio', this.micShouldBeOff());
    this.bump();
  }

  leaveVoice() {
    this.joiningVoice = '';
    this.groupCall?.leave();
    this.groupCall = null;
    this.bump();
  }
}

export const store = new AppStore();
(globalThis as any).xmppChatStore = store; // handy for debugging and end-to-end tests
