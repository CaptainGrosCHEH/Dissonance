// Server administration (urn:xmppchat:admin:0), for accounts declared administrators.
import type { XmppClient } from './client';
import { child, childText, childrenOf, x } from './xml';

export const ADMIN_NS = 'urn:xmppchat:admin:0';

export interface AdminUser {
  name: string;
  sessions: number;
  admin: boolean;
  disabled: boolean;
  friends: number;
  messages: number;
  uploadBytes: number;
  totp: boolean;
  /** waits for the confirmation of its e-mail address */
  unverified: boolean;
  email: string;
  lastLogin: string;
  lastIp: string;
}
export interface AdminSession { user: string; resource: string; ip: string; kind: 'web' | 'app'; since: string; appPassword: string; waiting: boolean }
export interface AdminReport {
  id: string; stamp: string; reporter: string; reason: string; room: string; nick: string; jid: string; stanzaId: string;
  status: string; handled: string; text: string; body: string;
}
export interface AdminInvite { token: string; created: string; by: string; note: string; uses: number; expires: string; used: string[]; url: string; room: string; unlimited: boolean }
export interface AdminRole { id: string; name: string; color: string; perms: string[]; members: string[] }
export interface AdminUsage { user: string; bytes: number; files: number; quota: number }
export interface AdminFile { id: string; user: string; name: string; type: string; size: number; created: string; url: string }
export interface DailyStat { date: string; messages: number; logins: number; registrations: number }
export interface AdminRoom {
  name: string;
  jid: string;
  title: string;
  public: boolean;
  membersOnly: boolean;
  voice: boolean;
  persistent: boolean;
  occupants: number;
  members: number;
  messages: number;
  owners: string[];
}
export interface AdminSettings {
  registration: string;
  motd: string;
  maxUploadMB: number;
  quotaMB: number;
  admins: string[];
  storage: string;
  /** other settings, by name (see the server: adminSettingDefs) */
  extra: Record<string, string>;
}

export class AdminClient {
  constructor(private client: XmppClient) {}

  /** Does the server let this account administer it? */
  async available(): Promise<boolean> {
    try {
      const res = await this.client.conn.iq('get', this.client.conn.domain, x('query', { xmlns: 'http://jabber.org/protocol/disco#info' }));
      return [...res.getElementsByTagName('feature')].some((f) => f.getAttribute('var') === ADMIN_NS);
    } catch {
      return false;
    }
  }

  private async call(type: 'get' | 'set', name: string, attrs: Record<string, string | number | boolean | undefined> = {}, ...children: any[]) {
    const a: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined) a[k] = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
    const res = await this.client.conn.iq(type, this.client.conn.domain, x(name, { xmlns: ADMIN_NS, ...a }, ...children));
    return child(res, name, ADMIN_NS);
  }

  // ---------- languages of the interface ----------

  async languages(): Promise<{ code: string; name: string; coverage: number; custom: boolean; builtIn: boolean }[]> {
    const el = await this.call('get', 'languages');
    return childrenOf(el, 'language').map((l) => ({
      code: l.getAttribute('code') ?? '', name: l.getAttribute('name') ?? '', coverage: Number(l.getAttribute('coverage') ?? 0),
      custom: l.getAttribute('custom') === '1', builtIn: l.getAttribute('builtin') === '1',
    }));
  }

  /** Adds or replaces a language file (JSON text) for `code`. */
  async uploadLanguage(code: string, json: string) {
    await this.call('set', 'language-upload', { code }, json);
  }

  async deleteLanguage(code: string) {
    await this.call('set', 'language-delete', { code });
  }

  async stats(): Promise<Record<string, string>> {
    const el = await this.call('get', 'stats');
    const out: Record<string, string> = {};
    for (const s of childrenOf(el, 'stat')) out[s.getAttribute('name') ?? ''] = s.textContent ?? '';
    return out;
  }

  async users(q = '', offset = 0, max = 100): Promise<{ total: number; users: AdminUser[] }> {
    const el = await this.call('get', 'users', { q, offset, max });
    const n = (e: Element, k: string) => parseInt(e.getAttribute(k) ?? '0', 10) || 0;
    return {
      total: parseInt(el?.getAttribute('total') ?? '0', 10),
      users: childrenOf(el, 'user').map((u) => ({
        name: u.getAttribute('name') ?? '', sessions: n(u, 'sessions'), admin: u.getAttribute('admin') === '1', disabled: u.getAttribute('disabled') === '1',
        friends: n(u, 'friends'), messages: n(u, 'messages'), uploadBytes: n(u, 'upload-bytes'),
        totp: u.getAttribute('totp') === '1', unverified: u.getAttribute('unverified') === '1', email: u.getAttribute('email') ?? '', lastLogin: u.getAttribute('last-login') ?? '', lastIp: u.getAttribute('last-ip') ?? '',
      })),
    };
  }

  createUser(name: string, password: string, admin = false) {
    return this.call('set', 'create-user', { name, password, admin });
  }
  deleteUser(name: string) {
    return this.call('set', 'delete-user', { name });
  }
  setPassword(name: string, password: string) {
    return this.call('set', 'set-password', { name, password });
  }
  disableUser(name: string, on: boolean) {
    return this.call('set', 'disable-user', { name, on });
  }
  kickUser(name: string) {
    return this.call('set', 'kick-user', { name });
  }
  setAdmin(name: string, on: boolean) {
    return this.call('set', 'set-admin', { name, on });
  }

  async rooms(): Promise<AdminRoom[]> {
    const el = await this.call('get', 'rooms');
    const b = (e: Element, k: string) => e.getAttribute(k) === '1';
    const n = (e: Element, k: string) => parseInt(e.getAttribute(k) ?? '0', 10) || 0;
    return childrenOf(el, 'room').map((r) => ({
      name: r.getAttribute('name') ?? '', jid: r.getAttribute('jid') ?? '', title: r.getAttribute('title') ?? '',
      public: b(r, 'public'), membersOnly: b(r, 'members-only'), voice: b(r, 'voice'), persistent: b(r, 'persistent'),
      occupants: n(r, 'occupants'), members: n(r, 'members'), messages: n(r, 'messages'),
      owners: (r.getAttribute('owners') ?? '').split(' ').filter(Boolean),
    }));
  }
  deleteRoom(name: string) {
    return this.call('set', 'delete-room', { name });
  }
  setRoom(name: string, changes: { title?: string; public?: boolean; voice?: boolean; owner?: string }) {
    return this.call('set', 'set-room', { name, ...changes });
  }

  private parseSettings(el: Element | null): AdminSettings {
    return {
      registration: childText(el, 'registration') ?? 'closed',
      motd: childText(el, 'motd') ?? '',
      maxUploadMB: parseInt(childText(el, 'max-upload-mb') ?? '0', 10),
      quotaMB: parseInt(childText(el, 'quota-mb') ?? '0', 10),
      admins: (childText(el, 'admins') ?? '').split(' ').filter(Boolean),
      storage: childText(el, 'storage') ?? '',
      extra: Object.fromEntries(childrenOf(el, 'setting').map((s) => [s.getAttribute('name') ?? '', s.getAttribute('value') ?? ''])),
    };
  }
  async settings() {
    return this.parseSettings(await this.call('get', 'settings'));
  }
  async saveSettings(s: Partial<AdminSettings>) {
    return this.parseSettings(await this.call('set', 'settings', {
      registration: s.registration, 'max-upload-mb': s.maxUploadMB, 'quota-mb': s.quotaMB,
    }, s.motd !== undefined ? x('motd', {}, s.motd) : null,
    ...Object.entries(s.extra ?? {}).map(([name, value]) => x('setting', { name, value }))));
  }

  /** My rights: administrator (all), or the permissions of my server role. */
  async me(): Promise<{ admin: boolean; role: string; perms: string[] }> {
    const p = child(await this.call('get', 'me'), 'perms', ADMIN_NS);
    return { admin: p?.getAttribute('admin') === '1', role: p?.getAttribute('role') ?? '', perms: (p?.textContent ?? '').split(' ').filter(Boolean) };
  }
  async roles(): Promise<{ roles: AdminRole[]; perms: string[]; community: string[] }> {
    const el = await this.call('get', 'roles');
    return {
      roles: childrenOf(el, 'role').map((r) => ({ id: r.getAttribute('id') ?? '', name: r.getAttribute('name') ?? '', color: r.getAttribute('color') ?? '', perms: (r.getAttribute('perms') ?? '').split(' ').filter(Boolean), members: (r.getAttribute('members') ?? '').split(' ').filter(Boolean) })),
      perms: (childText(el, 'perms') ?? '').split(' ').filter(Boolean),
      community: (childText(el, 'community') ?? '').split(' ').filter(Boolean),
    };
  }
  saveRole(role: { id?: string; name: string; perms: string[]; color?: string }) {
    return this.call('set', 'role-save', { id: role.id || undefined, name: role.name, perms: role.perms.join(' '), color: role.color || undefined });
  }
  moveRole(id: string, dir: 'up' | 'down') {
    return this.call('set', 'role-move', { id, dir });
  }
  deleteRole(id: string) {
    return this.call('set', 'role-delete', { id });
  }
  /** add or remove one group; role '' = no group at all */
  assignRole(name: string, role: string, add = true) {
    return this.call('set', 'role-assign', { name, role, add: add ? '1' : '0' });
  }

  /** Confirms the e-mail address of an account by hand. */
  verifyUser(name: string) {
    return this.call('set', 'verify-user', { name });
  }

  resetTwoFactor(name: string) {
    return this.call('set', 'reset-2fa', { name });
  }
  async sessions(): Promise<AdminSession[]> {
    return childrenOf(await this.call('get', 'sessions'), 'session').map((s) => ({
      user: s.getAttribute('user') ?? '', resource: s.getAttribute('resource') ?? '', ip: s.getAttribute('ip') ?? '',
      kind: s.getAttribute('kind') === 'app' ? 'app' : 'web', since: s.getAttribute('since') ?? '', appPassword: s.getAttribute('app-password') ?? '', waiting: s.getAttribute('waiting') === '1',
    }));
  }
  kickSession(name: string, resource: string) {
    return this.call('set', 'kick-session', { name, resource });
  }
  async reports(): Promise<AdminReport[]> {
    return childrenOf(await this.call('get', 'reports'), 'report').map((r) => {
      const a = (k: string) => r.getAttribute(k) ?? '';
      return { id: a('id'), stamp: a('stamp'), reporter: a('reporter'), reason: a('reason'), room: a('room'), nick: a('nick'), jid: a('jid'), stanzaId: a('stanza-id'),
        status: a('status'), handled: a('handled'), text: childText(r, 'text') ?? '', body: childText(r, 'body') ?? '' };
    });
  }
  closeReport(id: string, action: '' | 'delete-message' = '') {
    return this.call('set', 'report-close', { id, action: action || undefined });
  }
  async invites(): Promise<AdminInvite[]> {
    return childrenOf(await this.call('get', 'invites'), 'invite').map((i) => {
      const a = (k: string) => i.getAttribute(k) ?? '';
      return { token: a('token'), created: a('created'), by: a('by'), note: a('note'), uses: parseInt(a('uses'), 10) || 0, expires: a('expires'), used: a('used').split(' ').filter(Boolean), url: a('url'), room: a('room'), unlimited: a('unlimited') === '1' };
    });
  }
  async createInvite(uses: number, days: number, note: string): Promise<string> {
    const el = await this.call('set', 'invite-create', { uses, days, note });
    return child(el, 'invite', ADMIN_NS)?.getAttribute('url') ?? '';
  }
  deleteInvite(token: string) {
    return this.call('set', 'invite-delete', { token });
  }
  async audit(): Promise<{ stamp: string; admin: string; what: string }[]> {
    return childrenOf(await this.call('get', 'audit'), 'entry').map((e) => ({ stamp: e.getAttribute('stamp') ?? '', admin: e.getAttribute('admin') ?? '', what: e.textContent ?? '' }));
  }
  async daily(days = 30): Promise<DailyStat[]> {
    return childrenOf(await this.call('get', 'daily', { days }), 'day').map((d) => ({
      date: d.getAttribute('date') ?? '', messages: +(d.getAttribute('messages') ?? 0), logins: +(d.getAttribute('logins') ?? 0), registrations: +(d.getAttribute('registrations') ?? 0),
    }));
  }
  async files(user = ''): Promise<{ usage: AdminUsage[]; files: AdminFile[] }> {
    const el = await this.call('get', 'files', { user: user || undefined });
    const a = (e: Element, k: string) => e.getAttribute(k) ?? '';
    return {
      usage: childrenOf(el, 'usage').map((u) => ({ user: a(u, 'user'), bytes: +a(u, 'bytes'), files: +a(u, 'files'), quota: +a(u, 'quota') })),
      files: childrenOf(el, 'file').map((f) => ({ id: a(f, 'id'), user: a(f, 'user'), name: a(f, 'name'), type: a(f, 'type'), size: +a(f, 'size'), created: a(f, 'created'), url: a(f, 'url') })),
    };
  }
  deleteFile(id: string) {
    return this.call('set', 'file-delete', { id });
  }
  /** mb: -1 = default of the server */
  setQuota(name: string, mb: number) {
    return this.call('set', 'set-quota', { name, mb });
  }
  recountFiles() {
    return this.call('set', 'files-recount');
  }
  testMail(to: string) {
    return this.call('set', 'test-mail', { to });
  }

  async announce(text: string): Promise<number> {
    const el = await this.call('set', 'announce', {}, x('text', {}, text));
    return parseInt(childText(el, 'sent') ?? '0', 10);
  }
  /** icon of the server: link of an uploaded picture, or '' to remove it */
  setServerIcon(url: string) {
    return this.call('set', 'server-icon', { url });
  }
  /** anti-raid: suspend sign-ups for some minutes (-1 = until lifted, 0 = reopen) */
  lockdown(minutes: number) {
    return this.call('set', 'lockdown', { minutes });
  }
  deleteUpload(url: string) {
    return this.call('set', 'delete-upload', { url });
  }
  async logs(): Promise<string[]> {
    return childrenOf(await this.call('get', 'logs'), 'line').map((l) => l.textContent ?? '');
  }
  async backupUrl(): Promise<string> {
    return childText(await this.call('get', 'backup-token'), 'url') ?? '';
  }
}
