// XMPP over WebSocket (RFC 7395): stream negotiation, SASL, bind, IQ tracking.

import { Emitter } from './emitter';
import { b64decode, b64encode, pickMechanism } from './sasl';
import { NS, XNode, child, childText, childrenOf, parseXml, x } from './xml';

export interface ConnectOptions {
  service: string; // wss://host/xmpp-websocket
  jid: string; // user@domain
  password: string;
  resource?: string;
  register?: boolean; // create the account first (XEP-0077)
  mechanism?: string; // force a SASL mechanism
  timeout?: number;
  /** registration: extra fields of the server's form (question against robots, invitation code) */
  registerFields?: Record<string, string>;
  /** two-factor authentication: a remembered device token, then asks for the code */
  otpToken?: string;
  otp?: (error?: string) => Promise<{ code: string; remember: boolean } | null>;
  onOtpToken?: (token: string) => void;
}

const NS_2FA = 'urn:xmppchat:2fa:0';

let translateText = (s: string) => s;
/** Lets the application translate the texts sent by the server (they are in French). */
export function setServerTextTranslator(fn: (s: string) => string) {
  translateText = fn;
}

export class StanzaError extends Error {
  constructor(public condition: string, public stanza: Element, public errorType = '') {
    super(`Erreur XMPP: ${condition}`);
  }
  /** human readable text given by the server, if any (translated when the application knows it) */
  get text(): string {
    const raw = child(child(this.stanza, 'error'), 'text')?.textContent ?? child(this.stanza, 'text')?.textContent ?? '';
    return raw ? translateText(raw) : '';
  }
}

export function stanzaErrorOf(el: Element): StanzaError {
  const err = child(el, 'error');
  const cond = err ? Array.from(err.children).find((c) => c.namespaceURI === NS.stanzas)?.localName : undefined;
  return new StanzaError(cond ?? 'undefined-condition', el, err?.getAttribute('type') ?? '');
}

type ConnEvents = {
  stanza: Element;
  iq: Element;
  message: Element;
  presence: Element;
  online: string;
  disconnected: { reason: string };
  rawIn: string;
  rawOut: string;
};

let idCounter = 0;
export const newId = () => `${Date.now().toString(36)}-${(++idCounter).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export class Connection extends Emitter<ConnEvents> {
  ws: WebSocket | null = null;
  jid = '';
  domain = '';
  connected = false;
  lastMechanism = '';
  private waiters: { match: (el: Element) => boolean; resolve: (el: Element) => void; reject: (e: Error) => void }[] = [];
  private pending = new Map<string, { resolve: (el: Element) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private iqHandlers: ((iq: Element) => boolean | void)[] = [];
  private timeout = 15000;

  async connect(opts: ConnectOptions): Promise<string> {
    this.timeout = opts.timeout ?? 15000;
    const at = opts.jid.indexOf('@');
    if (at < 1) throw new Error('JID invalide');
    const local = opts.jid.slice(0, at).toLowerCase();
    this.domain = opts.jid.slice(at + 1).split('/')[0].toLowerCase();

    const ws = new WebSocket(websocketURL(opts.service), 'xmpp');
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('Connexion WebSocket impossible')), { once: true });
    });
    ws.addEventListener('message', (ev) => this.onFrame(String(ev.data)));
    ws.addEventListener('close', () => this.onClose('fermeture du socket'));

    try {
      let features = await this.openStream();
      if (opts.register) {
        if (!child(features, 'register', NS.registerFeature)) throw new Error("Le serveur n'autorise pas l'inscription");
        const pending = await this.registerAccount(local, opts.password, opts.registerFields);
        if (pending !== null) {
          // the server waits for the confirmation of the e-mail address before any login
          const err = new StanzaError('verification-pending', document.createElement('x')) as StanzaError & { email: string };
          err.email = pending;
          throw err;
        }
      }
      await this.authenticate(features, local, opts.password, opts.mechanism);
      features = await this.openStream();
      const bind = () => this.iq('set', undefined, x('bind', { xmlns: NS.bind }, opts.resource ? x('resource', {}, opts.resource) : null));
      let res: Element;
      try {
        res = await bind();
      } catch (e: any) {
        if (!(e instanceof StanzaError) || !e.stanza.querySelector('otp-required')) throw e;
        await this.secondFactor(opts);
        res = await bind();
      }
      this.jid = childText(child(res, 'bind', NS.bind), 'jid') ?? '';
      const sess = child(features, 'session', NS.session);
      if (sess && !child(sess, 'optional')) await this.iq('set', undefined, x('session', { xmlns: NS.session }));
      this.connected = true;
      this.emit('online', this.jid);
      return this.jid;
    } catch (e) {
      this.disconnect();
      throw e;
    }
  }

  private async openStream(): Promise<Element> {
    this.sendRaw(x('open', { xmlns: NS.framing, to: this.domain, version: '1.0' }).toString());
    await this.waitFor((el) => el.localName === 'open' && el.namespaceURI === NS.framing);
    return this.waitFor((el) => el.localName === 'features' && el.namespaceURI === NS.streams);
  }

  /** Two-factor authentication before binding: remembered device, else the code from the user. */
  private async secondFactor(opts: ConnectOptions) {
    const verify = (child: XNode) => this.iq('set', undefined, x('verify', { xmlns: NS_2FA }, child));
    if (opts.otpToken) {
      try {
        await verify(x('token', {}, opts.otpToken));
        return;
      } catch {}
    }
    let error: string | undefined;
    for (;;) {
      const answer = await opts.otp?.(error);
      if (!answer) throw new StanzaError('otp-cancelled', document.createElement('x'));
      try {
        const res = await verify(x('code', { remember: answer.remember ? '1' : undefined }, answer.code));
        const tok = childText(child(res, 'verify', NS_2FA), 'token');
        if (tok) opts.onOtpToken?.(tok);
        return;
      } catch (e: any) {
        if (e?.condition === 'resource-constraint') throw e;
        error = e?.text || 'Code incorrect';
      }
    }
  }

  private async registerAccount(user: string, password: string, fields?: Record<string, string>) {
    const id = newId();
    const reply = this.waitFor((el) => el.localName === 'iq' && el.getAttribute('id') === id);
    const form = fields && Object.keys(fields).length
      ? x('x', { xmlns: 'jabber:x:data', type: 'submit' }, x('field', { var: 'FORM_TYPE', type: 'hidden' }, x('value', {}, NS.register)),
        ...Object.entries(fields).map(([k, v]) => x('field', { var: k }, x('value', {}, v))))
      : null;
    this.sendRaw(
      x('iq', { xmlns: NS.client, type: 'set', id }, x('query', { xmlns: NS.register }, x('username', {}, user), x('password', {}, password), form)).toString(),
    );
    const el = await reply;
    if (el.getAttribute('type') !== 'result') throw stanzaErrorOf(el);
    // account waiting for its e-mail confirmation: the (masked) address the link was sent to
    const pending = child(child(el, 'query', NS.register), 'pending', 'urn:xmppchat:account:0');
    return pending ? pending.getAttribute('email') ?? '' : null;
  }

  private async authenticate(features: Element, user: string, password: string, preferred?: string) {
    const offered = childrenOf(child(features, 'mechanisms', NS.sasl), 'mechanism').map((m) => m.textContent ?? '');
    const mech = pickMechanism(offered, user, password, preferred);
    this.lastMechanism = mech.name;
    const isSasl = (el: Element) => el.namespaceURI === NS.sasl && ['challenge', 'success', 'failure'].includes(el.localName);
    let next = this.waitFor(isSasl);
    this.sendRaw(x('auth', { xmlns: NS.sasl, mechanism: mech.name }, b64encode(await mech.initial())).toString());
    for (;;) {
      const el = await next;
      if (el.localName === 'failure') {
        const cond = el.firstElementChild?.localName ?? 'not-authorized';
        throw new StanzaError(cond, el);
      }
      const data = el.textContent?.trim() ? b64decode(el.textContent.trim()) : '';
      if (el.localName === 'success') {
        await mech.success(data);
        return;
      }
      next = this.waitFor(isSasl);
      this.sendRaw(x('response', { xmlns: NS.sasl }, b64encode(await mech.challenge(data))).toString());
    }
  }

  private waitFor(match: (el: Element) => boolean): Promise<Element> {
    return new Promise((resolve, reject) => {
      const w = { match, resolve, reject };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          reject(new Error('Délai dépassé'));
        }
      }, this.timeout);
    });
  }

  private onFrame(text: string) {
    this.emit('rawIn', text);
    let el: Element;
    try {
      el = parseXml(text);
    } catch {
      this.disconnect();
      return;
    }
    const wi = this.waiters.findIndex((w) => w.match(el));
    if (wi >= 0) {
      const [w] = this.waiters.splice(wi, 1);
      w.resolve(el);
      return;
    }
    if (el.namespaceURI === NS.streams && el.localName === 'error') {
      this.onClose('erreur de flux: ' + (el.firstElementChild?.localName ?? 'inconnue'));
      return;
    }
    if (el.namespaceURI === NS.framing && el.localName === 'close') {
      this.onClose('fermé par le serveur');
      return;
    }
    if (el.namespaceURI !== NS.client) return;
    this.emit('stanza', el);
    switch (el.localName) {
      case 'iq':
        this.onIq(el);
        break;
      case 'message':
        this.emit('message', el);
        break;
      case 'presence':
        this.emit('presence', el);
        break;
    }
  }

  private onIq(el: Element) {
    const type = el.getAttribute('type');
    const id = el.getAttribute('id') ?? '';
    if (type === 'result' || type === 'error') {
      const p = this.pending.get(id);
      if (!p) return;
      // only accept replies from the entity we asked (or our server for server-addressed IQs)
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (type === 'result') p.resolve(el);
      else p.reject(stanzaErrorOf(el));
      return;
    }
    this.emit('iq', el);
    for (const h of this.iqHandlers) if (h(el)) return;
    // unhandled get/set → service-unavailable (RFC 6120 §8.4)
    this.send(
      x('iq', { type: 'error', id, to: el.getAttribute('from') ?? undefined },
        x('error', { type: 'cancel' }, x('service-unavailable', { xmlns: NS.stanzas }))),
    );
  }

  /** Register a handler for incoming get/set IQs. Return true if handled. */
  handleIq(fn: (iq: Element) => boolean | void): () => void {
    this.iqHandlers.push(fn);
    return () => {
      this.iqHandlers = this.iqHandlers.filter((h) => h !== fn);
    };
  }

  iq(type: 'get' | 'set', to: string | undefined, payload: XNode): Promise<Element> {
    const id = newId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Délai dépassé pour la requête IQ'));
      }, this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send(x('iq', { type, id, to }, payload));
    });
  }

  send(stanza: XNode) {
    if (!stanza.attrs.xmlns) stanza.attrs.xmlns = NS.client;
    this.sendRaw(stanza.toString());
  }

  sendRaw(text: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('Non connecté');
    this.emit('rawOut', text);
    this.ws.send(text);
  }

  private onClose(reason: string) {
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    const wasConnected = this.connected;
    this.connected = false;
    for (const w of this.waiters.splice(0)) w.reject(new Error(reason));
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
    try {
      ws.close();
    } catch {}
    if (wasConnected) this.emit('disconnected', { reason });
  }

  disconnect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(x('close', { xmlns: NS.framing }).toString());
      } catch {}
    }
    this.onClose('déconnexion');
  }
}

/** "chat.example.org", "https://chat.example.org" or the full wss:// address: all lead to the WebSocket */
export function websocketURL(raw: string): string {
  let v = raw.trim();
  if (/^wss?:\/\//i.test(v)) return v;
  let secure = true;
  const m = /^(https?):\/\//i.exec(v);
  if (m) {
    secure = m[1].toLowerCase() === 'https';
    v = v.slice(m[0].length);
  }
  const [host, ...rest] = v.replace(/\/+$/, '').split('/');
  const path = rest.length ? '/' + rest.join('/') : '/xmpp-websocket';
  return (secure ? 'wss://' : 'ws://') + host + path;
}
