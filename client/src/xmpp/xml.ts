// Minimal XML builder/parser for XMPP stanzas (browser DOM, no dependencies).

/** MAM (XEP-0313) query form: filters by peer, dates and text (full-text search, urn:xmpp:fulltext:0). */
export interface ArchiveFilter {
  /** user archive: the peer; room archive: an author's bare JID or room@service/nick */
  with?: string;
  start?: Date;
  end?: Date;
  text?: string;
}

export function mamQueryForm(f: ArchiveFilter): XNode | null {
  const fields: XNode[] = [];
  const add = (v: string, value: string) => fields.push(x('field', { var: v }, x('value', {}, value)));
  if (f.with) add('with', f.with);
  if (f.start) add('start', f.start.toISOString());
  if (f.end) add('end', f.end.toISOString());
  if (f.text?.trim()) add('{urn:xmpp:fulltext:0}fulltext', f.text.trim());
  if (!fields.length) return null;
  return x('x', { xmlns: 'jabber:x:data', type: 'submit' },
    x('field', { var: 'FORM_TYPE', type: 'hidden' }, x('value', {}, 'urn:xmpp:mam:2')), ...fields);
}

export const NS = {
  client: 'jabber:client',
  framing: 'urn:ietf:params:xml:ns:xmpp-framing',
  streams: 'http://etherx.jabber.org/streams',
  sasl: 'urn:ietf:params:xml:ns:xmpp-sasl',
  bind: 'urn:ietf:params:xml:ns:xmpp-bind',
  session: 'urn:ietf:params:xml:ns:xmpp-session',
  stanzas: 'urn:ietf:params:xml:ns:xmpp-stanzas',
  roster: 'jabber:iq:roster',
  register: 'jabber:iq:register',
  registerFeature: 'http://jabber.org/features/iq-register',
  discoInfo: 'http://jabber.org/protocol/disco#info',
  discoItems: 'http://jabber.org/protocol/disco#items',
  ping: 'urn:xmpp:ping',
  carbons: 'urn:xmpp:carbons:2',
  forward: 'urn:xmpp:forward:0',
  delay: 'urn:xmpp:delay',
  receipts: 'urn:xmpp:receipts',
} as const;

export type Child = XNode | string | number | null | undefined | false;

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export class XNode {
  constructor(
    public name: string,
    public attrs: Record<string, string | number | undefined | null> = {},
    public children: Child[] = [],
  ) {}
  toString(): string {
    let s = '<' + this.name;
    for (const [k, v] of Object.entries(this.attrs)) {
      if (v !== undefined && v !== null && v !== '') s += ` ${k}="${escAttr(String(v))}"`;
    }
    const kids = this.children.filter((c) => c !== null && c !== undefined && c !== false && c !== '');
    if (!kids.length) return s + '/>';
    s += '>';
    for (const c of kids) s += c instanceof XNode ? c.toString() : escText(String(c));
    return s + '</' + this.name + '>';
  }
}

export function x(name: string, attrs: XNode['attrs'] = {}, ...children: Child[]): XNode {
  return new XNode(name, attrs, children.flat() as Child[]);
}

const parser = typeof DOMParser !== 'undefined' ? new DOMParser() : null;

export function parseXml(text: string): Element {
  if (!parser) throw new Error('DOMParser indisponible');
  const doc = parser.parseFromString(text, 'text/xml');
  const err = doc.getElementsByTagName('parsererror')[0];
  if (err) throw new Error('XML invalide: ' + err.textContent);
  return doc.documentElement;
}

export function child(el: Element | null | undefined, name: string, ns?: string): Element | null {
  if (!el) return null;
  for (const c of Array.from(el.children)) {
    if (c.localName === name && (!ns || c.namespaceURI === ns)) return c;
  }
  return null;
}

export function childrenOf(el: Element | null | undefined, name?: string, ns?: string): Element[] {
  if (!el) return [];
  return Array.from(el.children).filter((c) => (!name || c.localName === name) && (!ns || c.namespaceURI === ns));
}

export function childNS(el: Element | null | undefined, ns: string): Element | null {
  if (!el) return null;
  return Array.from(el.children).find((c) => c.namespaceURI === ns) ?? null;
}

export function childText(el: Element | null | undefined, name: string, ns?: string): string | null {
  const c = child(el, name, ns);
  return c ? c.textContent ?? '' : null;
}

export function serialize(el: Element): string {
  return new XMLSerializer().serializeToString(el);
}
