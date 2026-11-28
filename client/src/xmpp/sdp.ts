// SDP <-> Jingle translation for WebRTC calls.
// XEP-0166 (Jingle), XEP-0167 (RTP), XEP-0176 (ICE-UDP), XEP-0320 (DTLS), XEP-0293 (rtcp-fb),
// XEP-0294 (rtp-hdrext), XEP-0338 (grouping/BUNDLE), XEP-0339 (sources).

import { XNode, child, childrenOf, x } from './xml';

export const JINGLE_NS = {
  jingle: 'urn:xmpp:jingle:1',
  errors: 'urn:xmpp:jingle:errors:1',
  rtp: 'urn:xmpp:jingle:apps:rtp:1',
  info: 'urn:xmpp:jingle:apps:rtp:info:1',
  ice: 'urn:xmpp:jingle:transports:ice-udp:1',
  dtls: 'urn:xmpp:jingle:apps:dtls:0',
  rtcpFb: 'urn:xmpp:jingle:apps:rtp:rtcp-fb:0',
  hdrext: 'urn:xmpp:jingle:apps:rtp:rtp-hdrext:0',
  group: 'urn:xmpp:jingle:apps:grouping:0',
  ssma: 'urn:xmpp:jingle:apps:rtp:ssma:0',
  jmi: 'urn:xmpp:jingle-message:0',
} as const;

export type JingleRole = 'initiator' | 'responder';
type Direction = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive';

export interface Candidate {
  foundation: string;
  component: string;
  protocol: string;
  priority: string;
  ip: string;
  port: string;
  type: string;
  relAddr?: string;
  relPort?: string;
  generation: string;
  id: string;
}

interface Payload {
  id: string;
  name: string;
  clockrate: string;
  channels?: string;
  params: [string, string][];
  feedback: { type: string; subtype?: string }[];
}

export interface Media {
  media: string;
  mid: string;
  port: string;
  proto: string;
  direction: Direction;
  payloads: Payload[];
  hdrexts: { id: string; uri: string; senders?: string }[];
  ssrcs: { ssrc: string; params: [string, string][] }[];
  ssrcGroups: { semantics: string; ssrcs: string[] }[];
  msid?: string;
  ufrag?: string;
  pwd?: string;
  fingerprint?: { hash: string; value: string; setup: string };
  candidates: Candidate[];
  rtcpMux: boolean;
  rtcpRsize: boolean;
}

export interface Session {
  groups: { semantics: string; mids: string[] }[];
  media: Media[];
}

// ---------- SDP parsing ----------

export function parseCandidate(line: string): Candidate | null {
  const s = line.replace(/^a=/, '').replace(/^candidate:/, '').trim().split(/\s+/);
  if (s.length < 8 || s[6] !== 'typ') return null;
  const c: Candidate = {
    foundation: s[0], component: s[1], protocol: s[2].toLowerCase(), priority: s[3], ip: s[4], port: s[5], type: s[7],
    generation: '0', id: Math.random().toString(36).slice(2, 12),
  };
  for (let i = 8; i + 1 < s.length; i += 2) {
    if (s[i] === 'raddr') c.relAddr = s[i + 1];
    else if (s[i] === 'rport') c.relPort = s[i + 1];
    else if (s[i] === 'generation') c.generation = s[i + 1];
  }
  return c;
}

export function candidateToSdp(c: Candidate): string {
  let s = `candidate:${c.foundation} ${c.component} ${c.protocol} ${c.priority} ${c.ip} ${c.port} typ ${c.type}`;
  if (c.relAddr && c.relPort) s += ` raddr ${c.relAddr} rport ${c.relPort}`;
  return s + ` generation ${c.generation || '0'}`;
}

export function parseSdp(sdp: string): Session {
  const session: Session = { groups: [], media: [] };
  let sessUfrag: string | undefined, sessPwd: string | undefined, sessFp: Media['fingerprint'];
  let sessSetup = '';
  let m: Media | null = null;
  const pt = (id: string) => m!.payloads.find((p) => p.id === id);
  const wildcardFb: { type: string; subtype?: string }[] = [];
  const finish = () => {
    if (!m) return;
    if (wildcardFb.length) for (const p of m.payloads) p.feedback.push(...wildcardFb);
    wildcardFb.length = 0;
  };
  for (const raw of sdp.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('m=')) {
      finish();
      const [media, port, proto, ...fmts] = line.slice(2).split(' ');
      m = {
        media, port, proto, mid: String(session.media.length), direction: 'sendrecv',
        payloads: fmts.map((id) => ({ id, name: '', clockrate: '', params: [], feedback: [] })),
        hdrexts: [], ssrcs: [], ssrcGroups: [], candidates: [], rtcpMux: false, rtcpRsize: false,
        ufrag: sessUfrag, pwd: sessPwd, fingerprint: sessFp ? { ...sessFp } : undefined,
      };
      session.media.push(m);
      continue;
    }
    if (!line.startsWith('a=')) continue;
    const a = line.slice(2);
    const colon = a.indexOf(':');
    const key = colon < 0 ? a : a.slice(0, colon);
    const val = colon < 0 ? '' : a.slice(colon + 1);
    if (!m) {
      if (key === 'group') {
        const [semantics, ...mids] = val.split(' ');
        session.groups.push({ semantics, mids });
      } else if (key === 'ice-ufrag') sessUfrag = val;
      else if (key === 'ice-pwd') sessPwd = val;
      else if (key === 'fingerprint') {
        const [hash, value] = val.split(' ');
        sessFp = { hash, value, setup: sessSetup };
      } else if (key === 'setup') {
        sessSetup = val;
        if (sessFp) sessFp.setup = val;
      }
      continue;
    }
    switch (key) {
      case 'mid': m.mid = val; break;
      case 'sendrecv': case 'sendonly': case 'recvonly': case 'inactive': m.direction = key; break;
      case 'rtcp-mux': m.rtcpMux = true; break;
      case 'rtcp-rsize': m.rtcpRsize = true; break;
      case 'ice-ufrag': m.ufrag = val; break;
      case 'ice-pwd': m.pwd = val; break;
      case 'fingerprint': {
        const [hash, value] = val.split(' ');
        m.fingerprint = { hash, value, setup: m.fingerprint?.setup || sessSetup };
        break;
      }
      case 'setup':
        m.fingerprint = { hash: m.fingerprint?.hash ?? '', value: m.fingerprint?.value ?? '', setup: val };
        break;
      case 'msid': m.msid = val; break;
      case 'rtpmap': {
        const [id, enc] = val.split(' ');
        const [name, clockrate, channels] = enc.split('/');
        const p = pt(id);
        if (p) Object.assign(p, { name, clockrate, channels });
        break;
      }
      case 'fmtp': {
        const sp = val.indexOf(' ');
        const p = pt(val.slice(0, sp));
        if (p) {
          for (const kv of val.slice(sp + 1).split(';')) {
            const t = kv.trim();
            if (!t) continue;
            const eq = t.indexOf('=');
            p.params.push(eq < 0 ? ['', t] : [t.slice(0, eq), t.slice(eq + 1)]);
          }
        }
        break;
      }
      case 'rtcp-fb': {
        const [id, type, subtype] = val.split(' ');
        const fb = { type, subtype };
        if (id === '*') wildcardFb.push(fb);
        else pt(id)?.feedback.push(fb);
        break;
      }
      case 'extmap': {
        const [idDir, uri] = val.split(' ');
        const [id, dir] = idDir.split('/');
        m.hdrexts.push({ id, uri, senders: dir });
        break;
      }
      case 'ssrc': {
        const sp = val.indexOf(' ');
        const ssrc = val.slice(0, sp);
        const attr = val.slice(sp + 1);
        const c2 = attr.indexOf(':');
        const name = c2 < 0 ? attr : attr.slice(0, c2);
        const value = c2 < 0 ? '' : attr.slice(c2 + 1);
        let s = m.ssrcs.find((x) => x.ssrc === ssrc);
        if (!s) m.ssrcs.push((s = { ssrc, params: [] }));
        s.params.push([name, value]);
        break;
      }
      case 'ssrc-group': {
        const [semantics, ...ssrcs] = val.split(' ');
        m.ssrcGroups.push({ semantics, ssrcs });
        break;
      }
      case 'candidate': {
        const c = parseCandidate(val);
        if (c && c.protocol === 'udp') m.candidates.push(c);
        break;
      }
    }
  }
  finish();
  return session;
}

// ---------- Session -> SDP ----------

export function toSdp(s: Session): string {
  const L = ['v=0', `o=- ${Date.now()} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0'];
  for (const g of s.groups) L.push(`a=group:${g.semantics} ${g.mids.join(' ')}`);
  L.push('a=msid-semantic: WMS *');
  for (const m of s.media) {
    const port = m.payloads.length ? m.port || '9' : '0';
    L.push(`m=${m.media} ${port} ${m.proto || 'UDP/TLS/RTP/SAVPF'} ${m.payloads.map((p) => p.id).join(' ') || '0'}`);
    L.push('c=IN IP4 0.0.0.0', 'a=rtcp:9 IN IP4 0.0.0.0');
    if (m.ufrag) L.push(`a=ice-ufrag:${m.ufrag}`);
    if (m.pwd) L.push(`a=ice-pwd:${m.pwd}`);
    if (m.fingerprint?.value) L.push(`a=fingerprint:${m.fingerprint.hash} ${m.fingerprint.value}`);
    if (m.fingerprint?.setup) L.push(`a=setup:${m.fingerprint.setup}`);
    L.push(`a=mid:${m.mid}`);
    for (const h of m.hdrexts) L.push(`a=extmap:${h.id}${h.senders && h.senders !== 'sendrecv' ? '/' + h.senders : ''} ${h.uri}`);
    L.push(`a=${m.direction}`);
    if (m.msid) L.push(`a=msid:${m.msid}`);
    if (m.rtcpMux) L.push('a=rtcp-mux');
    if (m.rtcpRsize) L.push('a=rtcp-rsize');
    for (const p of m.payloads) {
      L.push(`a=rtpmap:${p.id} ${p.name}/${p.clockrate}${p.channels && p.channels !== '1' ? '/' + p.channels : ''}`);
      for (const fb of p.feedback) L.push(`a=rtcp-fb:${p.id} ${fb.type}${fb.subtype ? ' ' + fb.subtype : ''}`);
      if (p.params.length) L.push(`a=fmtp:${p.id} ${p.params.map(([k, v]) => (k ? `${k}=${v}` : v)).join(';')}`);
    }
    for (const g of m.ssrcGroups) L.push(`a=ssrc-group:${g.semantics} ${g.ssrcs.join(' ')}`);
    for (const ss of m.ssrcs) for (const [k, v] of ss.params) L.push(`a=ssrc:${ss.ssrc} ${k}${v ? ':' + v : ''}`);
    for (const c of m.candidates) L.push('a=' + candidateToSdp(c));
  }
  return L.join('\r\n') + '\r\n';
}

// ---------- Session <-> Jingle ----------

const other = (r: JingleRole): JingleRole => (r === 'initiator' ? 'responder' : 'initiator');

function sendersFromDirection(d: Direction, author: JingleRole): string {
  switch (d) {
    case 'sendrecv': return 'both';
    case 'sendonly': return author;
    case 'recvonly': return other(author);
    default: return 'none';
  }
}

function directionFromSenders(senders: string | null, author: JingleRole): Direction {
  switch (senders ?? 'both') {
    case 'both': return 'sendrecv';
    case 'none': return 'inactive';
    default: return senders === author ? 'sendonly' : 'recvonly';
  }
}

export function candidateNode(c: Candidate): XNode {
  return x('candidate', {
    component: c.component, foundation: c.foundation, generation: c.generation || '0', id: c.id, ip: c.ip,
    port: c.port, priority: c.priority, protocol: c.protocol, type: c.type,
    'rel-addr': c.relAddr, 'rel-port': c.relPort, network: '0',
  });
}

export function transportNode(m: Pick<Media, 'ufrag' | 'pwd' | 'fingerprint' | 'candidates'>, withFingerprint = true): XNode {
  return x('transport', { xmlns: JINGLE_NS.ice, ufrag: m.ufrag, pwd: m.pwd },
    withFingerprint && m.fingerprint?.value
      ? x('fingerprint', { xmlns: JINGLE_NS.dtls, hash: m.fingerprint.hash, setup: m.fingerprint.setup }, m.fingerprint.value)
      : null,
    ...m.candidates.map(candidateNode));
}

/** Content and group elements for a jingle element built from our local description. */
export function sessionToJingle(s: Session, author: JingleRole, creator: JingleRole = 'initiator'): XNode[] {
  const nodes: XNode[] = s.media.map((m) =>
    x('content', { creator, name: m.mid, senders: sendersFromDirection(m.direction, author) },
      x('description', { xmlns: JINGLE_NS.rtp, media: m.media },
        ...m.payloads.map((p) =>
          x('payload-type', { id: p.id, name: p.name, clockrate: p.clockrate, channels: p.channels },
            ...p.params.map(([name, value]) => x('parameter', { name, value })),
            ...p.feedback.map((fb) => x('rtcp-fb', { xmlns: JINGLE_NS.rtcpFb, type: fb.type, subtype: fb.subtype })))),
        ...m.hdrexts.map((h) => x('rtp-hdrext', { xmlns: JINGLE_NS.hdrext, id: h.id, uri: h.uri })),
        ...m.ssrcs.map((ss) => x('source', { xmlns: JINGLE_NS.ssma, ssrc: ss.ssrc },
          ...ss.params.map(([name, value]) => x('parameter', { name, value })),
          // keep the track/stream association even for receivers that only read a=msid
          !ss.params.some(([k]) => k === 'msid') && m.msid ? x('parameter', { name: 'msid', value: m.msid }) : null)),
        ...m.ssrcGroups.map((g) => x('ssrc-group', { xmlns: JINGLE_NS.ssma, semantics: g.semantics }, ...g.ssrcs.map((ssrc) => x('source', { ssrc })))),
        m.rtcpMux ? x('rtcp-mux') : null,
        m.rtcpRsize ? x('rtcp-rsize') : null),
      transportNode(m)),
  );
  for (const g of s.groups) nodes.push(x('group', { xmlns: JINGLE_NS.group, semantics: g.semantics }, ...g.mids.map((name) => x('content', { name }))));
  return nodes;
}

export function parseJingleCandidate(el: Element): Candidate {
  const a = (n: string) => el.getAttribute(n) ?? '';
  return {
    foundation: a('foundation'), component: a('component') || '1', protocol: (a('protocol') || 'udp').toLowerCase(), priority: a('priority'),
    ip: a('ip'), port: a('port'), type: a('type') || 'host', relAddr: a('rel-addr') || undefined, relPort: a('rel-port') || undefined,
    generation: a('generation') || '0', id: a('id'),
  };
}

/** Builds a Session from a jingle element written by `author`. */
export function jingleToSession(jingle: Element, author: JingleRole): Session {
  const s: Session = { groups: [], media: [] };
  for (const g of childrenOf(jingle, 'group', JINGLE_NS.group)) {
    s.groups.push({ semantics: g.getAttribute('semantics') ?? 'BUNDLE', mids: childrenOf(g, 'content').map((c) => c.getAttribute('name') ?? '') });
  }
  for (const c of childrenOf(jingle, 'content', JINGLE_NS.jingle)) {
    const desc = child(c, 'description', JINGLE_NS.rtp);
    const tr = child(c, 'transport', JINGLE_NS.ice);
    if (!desc) continue;
    const fp = child(tr, 'fingerprint', JINGLE_NS.dtls);
    const m: Media = {
      media: desc.getAttribute('media') ?? 'audio',
      mid: c.getAttribute('name') ?? String(s.media.length),
      port: '9',
      proto: 'UDP/TLS/RTP/SAVPF',
      direction: directionFromSenders(c.getAttribute('senders'), author),
      payloads: childrenOf(desc, 'payload-type').map((p) => ({
        id: p.getAttribute('id') ?? '',
        name: p.getAttribute('name') ?? '',
        clockrate: p.getAttribute('clockrate') ?? '',
        channels: p.getAttribute('channels') ?? undefined,
        params: childrenOf(p, 'parameter').map((pa) => [pa.getAttribute('name') ?? '', pa.getAttribute('value') ?? ''] as [string, string]),
        feedback: childrenOf(p, 'rtcp-fb', JINGLE_NS.rtcpFb).map((f) => ({ type: f.getAttribute('type') ?? '', subtype: f.getAttribute('subtype') ?? undefined })),
      })),
      hdrexts: childrenOf(desc, 'rtp-hdrext', JINGLE_NS.hdrext).map((h) => ({ id: h.getAttribute('id') ?? '', uri: h.getAttribute('uri') ?? '' })),
      ssrcs: childrenOf(desc, 'source', JINGLE_NS.ssma).map((so) => ({
        ssrc: so.getAttribute('ssrc') ?? '',
        params: childrenOf(so, 'parameter').map((pa) => [pa.getAttribute('name') ?? '', pa.getAttribute('value') ?? ''] as [string, string]),
      })),
      ssrcGroups: childrenOf(desc, 'ssrc-group', JINGLE_NS.ssma).map((g) => ({
        semantics: g.getAttribute('semantics') ?? '',
        ssrcs: childrenOf(g, 'source').map((so) => so.getAttribute('ssrc') ?? ''),
      })),
      ufrag: tr?.getAttribute('ufrag') ?? undefined,
      pwd: tr?.getAttribute('pwd') ?? undefined,
      fingerprint: fp ? { hash: fp.getAttribute('hash') ?? 'sha-256', value: fp.textContent?.trim() ?? '', setup: fp.getAttribute('setup') ?? 'actpass' } : undefined,
      candidates: childrenOf(tr, 'candidate').map(parseJingleCandidate).filter((cd) => cd.protocol === 'udp'),
      rtcpMux: !!child(desc, 'rtcp-mux'),
      rtcpRsize: !!child(desc, 'rtcp-rsize'),
    };
    const msid = m.ssrcs.flatMap((ss) => ss.params).find(([k]) => k === 'msid');
    if (msid) m.msid = msid[1];
    // senders="none" or no payloads = rejected/disabled content
    s.media.push(m);
  }
  // Many clients (Conversations, Dino) always use BUNDLE + rtcp-mux; WebRTC requires rtcp-mux.
  if (!s.groups.length && s.media.length > 1) s.groups.push({ semantics: 'BUNDLE', mids: s.media.map((m) => m.mid) });
  for (const m of s.media) m.rtcpMux = true;
  return s;
}
