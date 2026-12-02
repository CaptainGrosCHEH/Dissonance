// 1:1 audio/video calls: Jingle (XEP-0166/0167/0176/0320) over WebRTC,
// with ringing on all devices via Jingle Message Initiation (XEP-0353),
// STUN/TURN discovery via XEP-0215. Interoperable with Conversations, Dino, Movim, Monal.

import { openMedia, openCamera } from './media';
import { bareJid, type XmppClient } from './client';
import { newId } from './connection';
import { Emitter } from './emitter';
import { JINGLE_NS, type JingleRole, candidateNode, candidateToSdp, jingleToSession, parseCandidate, parseJingleCandidate, parseSdp, sessionToJingle, toSdp } from './sdp';
import { NS, child, childrenOf, x } from './xml';

export type CallState = 'proposing' | 'ringing' | 'connecting' | 'active' | 'ended';
export type MediaKind = 'audio' | 'video';
export type EndReason =
  | 'success' | 'decline' | 'busy' | 'cancel' | 'timeout' | 'connectivity-error' | 'failed-application'
  | 'answered-elsewhere' | 'rejected-elsewhere' | 'media-error' | 'general-error' | 'gone';

const EXTDISCO_NS = 'urn:xmpp:extdisco:2';
const HINTS_NS = 'urn:xmpp:hints';
const RING_TIMEOUT = 45000;

type CallEvents = {
  state: CallState;
  remoteTrack: MediaStreamTrack;
  remoteMute: { kind: MediaKind; muted: boolean };
  ended: { reason: EndReason };
};

export class Call extends Emitter<CallEvents> {
  state: CallState;
  pc: RTCPeerConnection | null = null;
  localStream: MediaStream | null = null;
  remoteStream = new MediaStream();
  endReason: EndReason | null = null;
  /** true if the call started with XEP-0353 ringing (false: plain Jingle session-initiate) */
  usedJmi = true;
  /** @internal */ pendingInitiate: Element | null = null;
  /** @internal */ canTrickle = false;
  /** @internal */ queuedLocal: RTCIceCandidate[] = [];
  /** @internal */ queuedRemote: RTCIceCandidateInit[] = [];
  /** @internal */ sentCandidates = new Set<string>();
  /** @internal */ timer: ReturnType<typeof setTimeout> | null = null;
  readonly startedAt = new Date();
  connectedAt: Date | null = null;

  constructor(
    private mgr: CallManager,
    public sid: string,
    public peer: string, // full JID once known, bare JID while proposing
    public direction: 'outgoing' | 'incoming',
    public media: MediaKind[],
  ) {
    super();
    this.state = direction === 'outgoing' ? 'proposing' : 'ringing';
  }

  get role(): JingleRole {
    return this.direction === 'outgoing' ? 'initiator' : 'responder';
  }
  get peerBare() {
    return bareJid(this.peer);
  }
  get video() {
    return this.media.includes('video');
  }

  /** @internal */ setState(s: CallState) {
    if (this.state === s || this.state === 'ended') return;
    this.state = s;
    if (s === 'active') this.connectedAt = new Date();
    this.emit('state', s);
  }

  accept(opts: { stream?: MediaStream; video?: boolean } = {}) {
    return this.mgr.accept(this, opts);
  }
  reject() {
    this.mgr.reject(this);
  }
  hangup(reason: EndReason = 'success') {
    this.mgr.hangup(this, reason);
  }
  setMuted(kind: MediaKind, muted: boolean) {
    this.mgr.setMuted(this, kind, muted);
  }
  isMuted(kind: MediaKind) {
    const t = this.localStream?.getTracks().find((t) => t.kind === kind);
    return t ? !t.enabled : true;
  }

  /** screen sent instead of the camera (video calls: same video stream, no renegotiation) */
  screenOn = false;
  screenTrack: MediaStream | null = null;
  private screenSrc: MediaStreamTrack | null = null;

  async shareScreen(on: boolean) {
    if (on === this.screenOn) return;
    const sender = this.pc?.getSenders().find((s) => s.track?.kind === 'video' || s === (this as any)._videoSender);
    if (!sender) throw new Error('partage d’écran possible pendant un appel vidéo');
    (this as any)._videoSender = sender;
    if (on) {
      const { pickScreen } = await import('./groupcall');
      const track = await pickScreen();
      await sender.replaceTrack(track);
      track.onended = () => void this.shareScreen(false);
      this.screenSrc = track;
      this.screenTrack = new MediaStream([track]);
      this.screenOn = true;
    } else {
      await sender.replaceTrack(this.localStream?.getVideoTracks()[0] ?? null);
      this.screenSrc?.stop();
      this.screenSrc = null;
      this.screenTrack = null;
      this.screenOn = false;
    }
    this.emit('state', this.state);
  }

  /** Another camera chosen in the settings: replaces the picture sent, without renegotiation. */
  async switchCamera() {
    const old = this.localStream?.getVideoTracks()[0];
    if (!old || !this.localStream) return;
    // the old one is closed first: many cameras cannot be opened twice (Windows), or not at another size
    old.stop();
    const track = await openCamera();
    track.enabled = old.enabled;
    const sender = this.pc?.getSenders().find((s) => s.track === old) ?? (this as any)._videoSender;
    if (sender && !this.screenOn) await sender.replaceTrack(track);
    this.localStream.removeTrack(old);
    this.localStream.addTrack(track);
    this.emit('state', this.state);
  }

  /** @internal */ stopScreen() {
    this.screenSrc?.stop();
  }

  async stats() {
    const out = { audio: { sent: 0, received: 0 }, video: { sent: 0, received: 0, framesDecoded: 0 } };
    if (!this.pc) return out;
    (await this.pc.getStats()).forEach((r: any) => {
      const k = r.kind as MediaKind;
      if (!out[k]) return;
      if (r.type === 'inbound-rtp') {
        out[k].received += r.bytesReceived ?? 0;
        if (k === 'video') out.video.framesDecoded += r.framesDecoded ?? 0;
      }
      if (r.type === 'outbound-rtp') out[k].sent += r.bytesSent ?? 0;
    });
    return out;
  }
}


/** STUN/TURN servers announced by the user's server (XEP-0215). */
export async function discoverIceServers(client: XmppClient): Promise<RTCIceServer[]> {
  const out: RTCIceServer[] = [];
    try {
      const res = await client.conn.iq('get', client.conn.domain, x('services', { xmlns: EXTDISCO_NS }));
      for (const s of childrenOf(child(res, 'services', EXTDISCO_NS), 'service')) {
        const type = s.getAttribute('type');
        const host = s.getAttribute('host');
        const port = s.getAttribute('port') || '3478';
        if (!host || (type !== 'stun' && type !== 'turn' && type !== 'turns')) continue;
        const h = host.includes(':') ? `[${host}]` : host;
        const transport = s.getAttribute('transport');
        const url = `${type}:${h}:${port}${type !== 'stun' && transport ? `?transport=${transport}` : ''}`;
        out.push(type === 'stun' ? { urls: url } : { urls: url, username: s.getAttribute('username') ?? '', credential: s.getAttribute('password') ?? '' });
      }
    } catch {
      /* server without XEP-0215 */
    }
    return out;
}

type ManagerEvents = { incoming: Call; call: Call };

export class CallManager extends Emitter<ManagerEvents> {
  calls = new Map<string, Call>();
  /** extra ICE servers always used (e.g. a public STUN) */
  defaultIceServers: RTCIceServer[] = [];

  constructor(private client: XmppClient) {
    super();
    client.conn.on('message', (el) => this.onMessage(el));
    client.conn.handleIq((iq) => this.onIq(iq));
    client.conn.on('disconnected', () => {
      for (const c of [...this.calls.values()]) this.end(c, 'gone');
    });
    // the peer's device went offline: end at once instead of waiting for ICE to time out
    client.on('presence', ({ jid, resource, presence }) => {
      if (presence) return;
      for (const c of [...this.calls.values()]) {
        if (c.peer === `${jid}/${resource}` && c.state !== 'proposing') this.end(c, 'gone');
      }
    });
  }

  get active(): Call | undefined {
    return [...this.calls.values()].find((c) => c.state !== 'ended');
  }

  // ---------- ICE servers (XEP-0215) ----------

  async iceServers(): Promise<RTCIceServer[]> {
    return [...this.defaultIceServers, ...(await discoverIceServers(this.client))];
  }

  // ---------- outgoing ----------

  /**
   * Call a contact. `to` is a bare JID (rings all their devices, XEP-0353)
   * or a full JID with `direct: true` (plain Jingle, for clients without XEP-0353).
   */
  async call(to: string, opts: { video?: boolean; stream?: MediaStream; direct?: boolean } = {}): Promise<Call> {
    if (this.active) throw new Error('Un appel est déjà en cours');
    const media: MediaKind[] = opts.video ? ['audio', 'video'] : ['audio'];
    const sid = newId();
    const call = new Call(this, sid, opts.direct ? to : bareJid(to), 'outgoing', media);
    this.calls.set(sid, call);
    this.emit('call', call);
    try {
      call.localStream = opts.stream ?? (await openMedia(true, !!opts.video));
    } catch (e) {
      this.end(call, 'media-error');
      throw e;
    }
    if (call.state === 'ended') return call;
    if (opts.direct) {
      call.usedJmi = false;
      void this.initiate(call);
      return call;
    }
    this.client.conn.send(
      x('message', { to: call.peerBare, type: 'chat', id: newId() },
        x('propose', { xmlns: JINGLE_NS.jmi, id: sid }, ...media.map((m) => x('description', { xmlns: JINGLE_NS.rtp, media: m }))),
        x('store', { xmlns: HINTS_NS })),
    );
    call.timer = setTimeout(() => {
      if (call.state === 'proposing') this.hangup(call, 'timeout');
    }, RING_TIMEOUT);
    return call;
  }

  private createPeerConnection(call: Call, iceServers: RTCIceServer[]) {
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
    call.pc = pc;
    for (const t of call.localStream?.getTracks() ?? []) pc.addTrack(t, call.localStream!);
    pc.onicecandidate = (e) => {
      if (!e.candidate || !e.candidate.candidate) return;
      if (call.canTrickle) this.sendCandidate(call, e.candidate);
      else call.queuedLocal.push(e.candidate);
    };
    pc.ontrack = (e) => {
      call.remoteStream.addTrack(e.track);
      call.emit('remoteTrack', e.track);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') call.setState('active');
      else if (pc.connectionState === 'failed' && call.state !== 'ended') this.hangup(call, 'connectivity-error');
    };
    return pc;
  }

  private waitGathering(pc: RTCPeerConnection, ms = 1500) {
    return new Promise<void>((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        pc.removeEventListener('icegatheringstatechange', check);
        resolve();
      }
      function check() {
        if (pc.iceGatheringState === 'complete') done();
      }
      pc.addEventListener('icegatheringstatechange', check);
    });
  }

  private jingle(call: Call, action: string, ...children: Parameters<typeof x>[2][]) {
    return x('jingle', { xmlns: JINGLE_NS.jingle, action, sid: call.sid, initiator: action === 'session-initiate' ? this.client.jid : undefined,
      responder: action === 'session-accept' ? this.client.jid : undefined }, ...children);
  }

  private async sendJingle(call: Call, action: string, ...children: Parameters<typeof x>[2][]) {
    return this.client.conn.iq('set', call.peer, this.jingle(call, action, ...children));
  }

  private localJingle(call: Call) {
    const session = parseSdp(call.pc!.localDescription!.sdp);
    for (const m of session.media) for (const c of m.candidates) call.sentCandidates.add(`${m.mid}|${candidateToSdp(c)}`);
    return sessionToJingle(session, call.role);
  }

  private flushLocal(call: Call) {
    call.canTrickle = true;
    for (const c of call.queuedLocal.splice(0)) this.sendCandidate(call, c);
  }

  private sendCandidate(call: Call, cand: RTCIceCandidate) {
    const parsed = parseCandidate(cand.candidate);
    if (!parsed || parsed.protocol !== 'udp' || call.state === 'ended') return;
    const mid = cand.sdpMid ?? '0';
    const key = `${mid}|${candidateToSdp(parsed)}`;
    if (call.sentCandidates.has(key)) return;
    call.sentCandidates.add(key);
    const local = parseSdp(call.pc!.localDescription?.sdp ?? '').media.find((m) => m.mid === mid);
    this.sendJingle(call, 'transport-info',
      x('content', { creator: 'initiator', name: mid },
        x('transport', { xmlns: JINGLE_NS.ice, ufrag: cand.usernameFragment ?? local?.ufrag, pwd: local?.pwd }, candidateNode(parsed)))).catch(() => {});
  }

  private async initiate(call: Call) {
    call.setState('connecting');
    try {
      const pc = this.createPeerConnection(call, await this.iceServers());
      await pc.setLocalDescription(await pc.createOffer());
      await this.waitGathering(pc);
      if (call.state === 'ended') return;
      await this.sendJingle(call, 'session-initiate', ...this.localJingle(call));
      this.flushLocal(call);
    } catch (e) {
      console.warn('session-initiate a échoué', e);
      if (call.state !== 'ended') this.end(call, 'failed-application');
    }
  }

  // ---------- incoming ----------

  async accept(call: Call, opts: { stream?: MediaStream; video?: boolean }) {
    if (call.direction !== 'incoming' || call.state !== 'ringing') return;
    try {
      const video = opts.video ?? call.video;
      call.localStream = opts.stream ?? (await openMedia(true, video));
    } catch (e) {
      this.reject(call);
      throw e;
    }
    if (call.state !== 'ringing') return; // cancelled meanwhile
    call.setState('connecting');
    if (call.usedJmi) {
      // stop my other devices ringing, then tell the caller to start the Jingle session
      this.client.conn.send(x('message', { to: this.client.bare, type: 'chat', id: newId() }, x('accept', { xmlns: JINGLE_NS.jmi, id: call.sid }), x('store', { xmlns: HINTS_NS })));
      this.client.conn.send(x('message', { to: call.peer, type: 'chat', id: newId() }, x('proceed', { xmlns: JINGLE_NS.jmi, id: call.sid }), x('store', { xmlns: HINTS_NS })));
      call.timer = setTimeout(() => {
        if (call.state === 'connecting' && !call.pc) this.end(call, 'timeout');
      }, 20000);
    }
    if (call.pendingInitiate) await this.answer(call, call.pendingInitiate);
  }

  private async answer(call: Call, jingle: Element) {
    call.pendingInitiate = null;
    try {
      const pc = this.createPeerConnection(call, await this.iceServers());
      await pc.setRemoteDescription({ type: 'offer', sdp: toSdp(jingleToSession(jingle, 'initiator')) });
      for (const c of call.queuedRemote.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      await pc.setLocalDescription(await pc.createAnswer());
      await this.waitGathering(pc);
      if (call.state === 'ended') return;
      await this.sendJingle(call, 'session-accept', ...this.localJingle(call));
      this.flushLocal(call);
    } catch (e) {
      console.warn('session-accept a échoué', e);
      if (call.state !== 'ended') this.hangup(call, 'failed-application');
    }
  }

  reject(call: Call) {
    if (call.state === 'ended') return;
    if (call.usedJmi && call.state === 'ringing') {
      this.client.conn.send(x('message', { to: call.peer, type: 'chat', id: newId() }, x('reject', { xmlns: JINGLE_NS.jmi, id: call.sid }), x('store', { xmlns: HINTS_NS })));
      this.client.conn.send(x('message', { to: this.client.bare, type: 'chat', id: newId() }, x('reject', { xmlns: JINGLE_NS.jmi, id: call.sid }), x('store', { xmlns: HINTS_NS })));
      this.end(call, 'decline');
    } else {
      this.hangup(call, 'decline');
    }
  }

  hangup(call: Call, reason: EndReason = 'success') {
    if (call.state === 'ended') return;
    if (call.state === 'proposing') {
      this.client.conn.send(x('message', { to: call.peerBare, type: 'chat', id: newId() },
        x('retract', { xmlns: JINGLE_NS.jmi, id: call.sid }, x('reason', { xmlns: JINGLE_NS.jingle }, x(reason === 'timeout' ? 'timeout' : 'cancel'))),
        x('store', { xmlns: HINTS_NS })));
      this.end(call, reason === 'success' ? 'cancel' : reason);
      return;
    }
    if (call.state === 'ringing' && call.usedJmi) return this.reject(call);
    const wire = reason === 'answered-elsewhere' || reason === 'rejected-elsewhere' || reason === 'media-error' || reason === 'gone' ? 'general-error' : reason;
    if (call.pc || call.direction === 'outgoing' || call.pendingInitiate) {
      this.sendJingle(call, 'session-terminate', x('reason', {}, x(wire))).catch(() => {});
    }
    this.end(call, reason);
  }

  setMuted(call: Call, kind: MediaKind, muted: boolean) {
    for (const t of call.localStream?.getTracks() ?? []) if (t.kind === kind) t.enabled = !muted;
    if (!call.pc || call.state === 'ended') return;
    const mid = parseSdp(call.pc.localDescription?.sdp ?? '').media.find((m) => m.media === kind)?.mid;
    this.sendJingle(call, 'session-info', x(muted ? 'mute' : 'unmute', { xmlns: JINGLE_NS.info, creator: 'initiator', name: mid })).catch(() => {});
  }

  /** @internal */ end(call: Call, reason: EndReason) {
    if (call.state === 'ended') return;
    if (call.timer) clearTimeout(call.timer);
    call.endReason = reason;
    try {
      call.pc?.close();
    } catch {}
    for (const t of call.localStream?.getTracks() ?? []) t.stop();
    call.stopScreen();
    call.setState('ended');
    call.emit('ended', { reason });
    this.calls.delete(call.sid);
  }

  // ---------- stanza handling ----------

  private onMessage(el: Element) {
    const from = el.getAttribute('from') ?? '';
    const jmi = Array.from(el.children).find((c) => c.namespaceURI === JINGLE_NS.jmi);
    if (!jmi || el.getAttribute('type') === 'error') return;
    const sid = jmi.getAttribute('id') ?? '';
    const fromBare = bareJid(from);
    const fromSelf = fromBare === this.client.bare;
    const call = this.calls.get(sid);
    switch (jmi.localName) {
      case 'propose': {
        if (fromSelf || call) return;
        const media = childrenOf(jmi, 'description', JINGLE_NS.rtp).map((d) => d.getAttribute('media') as MediaKind).filter((m) => m === 'audio' || m === 'video');
        if (this.active) {
          this.client.conn.send(x('message', { to: from, type: 'chat', id: newId() },
            x('reject', { xmlns: JINGLE_NS.jmi, id: sid }, x('reason', { xmlns: JINGLE_NS.jingle }, x('busy'))), x('store', { xmlns: HINTS_NS })));
          return;
        }
        const c = new Call(this, sid, from, 'incoming', media.length ? media : ['audio']);
        this.calls.set(sid, c);
        c.timer = setTimeout(() => c.state === 'ringing' && this.end(c, 'timeout'), RING_TIMEOUT + 5000);
        this.emit('call', c);
        this.emit('incoming', c);
        return;
      }
      case 'retract':
        if (call && call.direction === 'incoming' && fromBare === call.peerBare && call.state !== 'ended') this.end(call, 'cancel');
        return;
      case 'proceed':
        if (call && call.state === 'proposing' && fromBare === call.peerBare) {
          if (call.timer) clearTimeout(call.timer);
          call.peer = from; // the device that answered
          void this.initiate(call);
        }
        return;
      case 'reject':
        if (!call) return;
        if (call.direction === 'outgoing' && call.state === 'proposing' && fromBare === call.peerBare) {
          this.end(call, child(child(jmi, 'reason'), 'busy') ? 'busy' : 'decline');
        } else if (call.direction === 'incoming' && fromSelf && from !== this.client.jid && call.state === 'ringing') {
          this.end(call, 'rejected-elsewhere');
        }
        return;
      case 'accept':
        if (call && call.direction === 'incoming' && fromSelf && from !== this.client.jid && call.state === 'ringing') {
          this.end(call, 'answered-elsewhere');
        }
        return;
    }
  }

  private onIq(iq: Element): boolean {
    const jingle = child(iq, 'jingle', JINGLE_NS.jingle);
    if (!jingle || iq.getAttribute('type') !== 'set') return false;
    const from = iq.getAttribute('from') ?? '';
    const id = iq.getAttribute('id') ?? '';
    const action = jingle.getAttribute('action') ?? '';
    const sid = jingle.getAttribute('sid') ?? '';
    const ack = () => this.client.conn.send(x('iq', { type: 'result', id, to: from }));
    const error = (type: string, cond: string, jingleCond?: string) =>
      this.client.conn.send(x('iq', { type: 'error', id, to: from },
        x('error', { type }, x(cond, { xmlns: NS.stanzas }), jingleCond ? x(jingleCond, { xmlns: JINGLE_NS.errors }) : null)));
    let call = this.calls.get(sid);

    if (action === 'session-initiate') {
      if (call) {
        // after XEP-0353: the caller we told to proceed
        if (call.direction !== 'incoming' || call.peer !== from || call.pc) {
          error('cancel', 'conflict');
          return true;
        }
        ack();
        if (call.timer) clearTimeout(call.timer);
        call.pendingInitiate = jingle;
        if (call.state === 'connecting') void this.answer(call, jingle);
        return true;
      }
      // plain Jingle call (no XEP-0353)
      ack();
      if (this.active) {
        this.client.conn.iq('set', from, x('jingle', { xmlns: JINGLE_NS.jingle, action: 'session-terminate', sid }, x('reason', {}, x('busy')))).catch(() => {});
        return true;
      }
      const media = childrenOf(jingle, 'content', JINGLE_NS.jingle)
        .map((c) => child(c, 'description', JINGLE_NS.rtp)?.getAttribute('media') as MediaKind)
        .filter((m) => m === 'audio' || m === 'video');
      call = new Call(this, sid, from, 'incoming', media.length ? [...new Set(media)] : ['audio']);
      call.usedJmi = false;
      call.pendingInitiate = jingle;
      this.calls.set(sid, call);
      call.timer = setTimeout(() => call!.state === 'ringing' && this.hangup(call!, 'timeout'), RING_TIMEOUT);
      this.emit('call', call);
      this.emit('incoming', call);
      return true;
    }

    if (!call || call.peer !== from) {
      error('cancel', 'item-not-found', 'unknown-session');
      return true;
    }
    ack();
    switch (action) {
      case 'session-accept':
        if (call.direction === 'outgoing' && call.pc) {
          void (async () => {
            try {
              await call!.pc!.setRemoteDescription({ type: 'answer', sdp: toSdp(jingleToSession(jingle, 'responder')) });
              for (const c of call!.queuedRemote.splice(0)) await call!.pc!.addIceCandidate(c).catch(() => {});
            } catch (e) {
              console.warn('réponse invalide', e);
              this.hangup(call!, 'failed-application');
            }
          })();
        }
        break;
      case 'transport-info':
        for (const content of childrenOf(jingle, 'content', JINGLE_NS.jingle)) {
          const tr = child(content, 'transport', JINGLE_NS.ice);
          for (const c of childrenOf(tr, 'candidate')) {
            const cand = parseJingleCandidate(c);
            if (cand.protocol !== 'udp') continue;
            const init: RTCIceCandidateInit = { candidate: candidateToSdp(cand), sdpMid: content.getAttribute('name') ?? '0', usernameFragment: tr?.getAttribute('ufrag') ?? undefined };
            if (call.pc?.remoteDescription) call.pc.addIceCandidate(init).catch(() => {});
            else call.queuedRemote.push(init);
          }
        }
        break;
      case 'session-info': {
        const info = Array.from(jingle.children).find((c) => c.namespaceURI === JINGLE_NS.info);
        if (info && (info.localName === 'mute' || info.localName === 'unmute')) {
          const name = info.getAttribute('name');
          const media = name ? parseSdp(call.pc?.remoteDescription?.sdp ?? '').media.find((m) => m.mid === name)?.media : undefined;
          call.emit('remoteMute', { kind: (media as MediaKind) ?? 'audio', muted: info.localName === 'mute' });
        }
        break;
      }
      case 'session-terminate': {
        const reason = child(jingle, 'reason')?.firstElementChild?.localName as EndReason | undefined;
        this.end(call, reason ?? 'success');
        break;
      }
      default:
        // content-add, transport-replace… not supported yet: the session continues unchanged
        break;
    }
    return true;
  }
}
