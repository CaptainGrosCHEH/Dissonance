// The user's own account (urn:xmppchat:account:0): two-factor authentication, application
// passwords for native apps, e-mail address, password, personal data export.
import type { XmppClient } from './client';
import { child, childText, childrenOf, x } from './xml';

export const ACCOUNT_NS = 'urn:xmppchat:account:0';

export interface AccountSecurity {
  email: string;
  totpEnabled: boolean;
  /** off, optional, admins, required */
  totpPolicy: string;
  totpRequired: boolean;
  recoveryLeft: number;
  mailConfigured: boolean;
  /** this session was opened with an application password */
  sessionAppPassword: string;
  trustedDevices: number;
  apps: { id: string; name: string; created: string; lastUsed: string }[];
}

export class AccountClient {
  constructor(private client: XmppClient) {}

  private async call(type: 'get' | 'set', name: string, attrs: Record<string, string | undefined> = {}, ...children: any[]) {
    const a: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined) a[k] = v;
    const res = await this.client.conn.iq(type, this.client.conn.domain, x(name, { xmlns: ACCOUNT_NS, ...a }, ...children));
    return child(res, name, ACCOUNT_NS);
  }

  async security(): Promise<AccountSecurity> {
    const el = await this.call('get', 'security');
    const t = child(el, 'totp', ACCOUNT_NS);
    return {
      email: childText(el, 'email') ?? '',
      totpEnabled: t?.getAttribute('enabled') === '1',
      totpPolicy: t?.getAttribute('policy') ?? 'optional',
      totpRequired: t?.getAttribute('required') === '1',
      recoveryLeft: parseInt(t?.getAttribute('recovery-left') ?? '0', 10),
      mailConfigured: child(el, 'mail', ACCOUNT_NS)?.getAttribute('configured') === '1',
      sessionAppPassword: child(el, 'session', ACCOUNT_NS)?.getAttribute('app-password') ?? '',
      trustedDevices: parseInt(child(el, 'trusted', ACCOUNT_NS)?.getAttribute('count') ?? '0', 10),
      apps: childrenOf(el, 'app').map((a) => ({ id: a.getAttribute('id') ?? '', name: a.getAttribute('name') ?? '', created: a.getAttribute('created') ?? '', lastUsed: a.getAttribute('last-used') ?? '' })),
    };
  }
  async totpBegin(): Promise<{ secret: string; uri: string }> {
    const el = await this.call('set', 'totp-begin');
    return { secret: childText(el, 'secret') ?? '', uri: childText(el, 'uri') ?? '' };
  }
  /** Returns the recovery codes (shown once). */
  async totpEnable(code: string): Promise<string[]> {
    return childrenOf(await this.call('set', 'totp-enable', { code }), 'code').map((c) => c.textContent ?? '');
  }
  async totpDisable(code: string) {
    await this.call('set', 'totp-disable', { code });
  }
  /** Returns the generated password (shown once). */
  async createAppPassword(name: string): Promise<string> {
    return childText(await this.call('set', 'app-password-create', { name }), 'password') ?? '';
  }
  async deleteAppPassword(id: string) {
    await this.call('set', 'app-password-delete', { id });
  }
  /** The current password is required: the address receives the password reset links. */
  async setEmail(email: string, password: string) {
    await this.call('set', 'email', { password }, email);
  }
  async changePassword(old: string, next: string) {
    await this.call('set', 'change-password', { old, new: next });
  }
  async forgetDevices() {
    await this.call('set', 'forget-devices');
  }
  async exportUrl(): Promise<string> {
    return childText(await this.call('get', 'export-token'), 'url') ?? '';
  }
}
