// Group calls without the relay ("mesh"): every participant sends its audio/video to every other
// one over WebRTC. Works on any XMPP server and any browser with WebRTC, up to ~6 people.
//
// Who is in the call: an element in the occupant's MUC presence, relayed by every MUC service.
// Negotiation: SDP/ICE in MUC private messages (room/nick), "perfect negotiation" pattern
// (the polite peer yields on glare), so either side may add a camera later.

import { openCamera, openMedia } from './media';
import { discoverIceServers } from './calls';
import { bareJid, resourceOf, type XmppClient } from './client';
import { Emitter } from './emitter';
import { type GroupPeer, type ParticipantInfo, pickScreen } from './groupcall';
import type { MucManager } from './muc';
import { child, x } from './xml';

export const MESH_NS = 'urn:xmppchat:mesh:0';
export const MESH_MAX = 6;

interface MeshPeer extends GroupPeer {
  stream: MediaStream;
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  audioEl: HTMLAudioElement | null;
  /** signals are applied strictly in order (an ICE candidate must follow its description) */
  queue: Promise<void>;
}

type MeshEvents = {
  peerJoined: GroupPeer;
  peerLeft: { id: number; nick: string };
  peerState: GroupPeer;
  speaking: { id: number; nick: string; speaking: boolean };
  ended: { reason: string };
};

export class MeshCall extends Emitter<MeshEvents> {
  readonly mode = 'mesh';
  myId = 0;
  peers = new Map<number, GroupPeer>();
  localStream: MediaStream | null = null;
  localVideo: HTMLVideoElement | null = null;
  audioOn = true;
  videoOn = false;
  ended = false;
  speaking = false;
  level = 0;
  sent = { audio: 0, video: 0, videoDropped: 0 };
  private byNick = new Map<string, MeshPeer>();
  private nextId = 1;
  private ice: RTCIceServer[] = [];
  private offs: (() => void)[] = [];
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private client: XmppClient,
    private muc: MucManager,
    public room: string,
    private opts: { audio?: boolean; video?: boolean; stream?: MediaStream } = {},
    private roster: () => Map<string, ParticipantInfo>,
  ) {
    super();
  }

  get myNick() {
    return this.muc.rooms.get(this.room)?.nick ?? '';
  }

  /** @internal */
  async start() {
    const room = this.muc.rooms.get(this.room);
    if (!room?.joined) throw new Error("Rejoignez d'abord le salon");
    if (this.roster().size >= MESH_MAX) throw new Error(`Appel complet (${MESH_MAX} personnes maximum sans relais)`);
    this.audioOn = this.opts.audio ?? true;
    this.videoOn = !!this.opts.video;
    const o: any = this.opts;
    this.localStream = this.opts.stream ?? (await openMedia(
      { echoCancellation: o.echoCancellation ?? true, noiseSuppression: o.noiseSuppression ?? true, autoGainControl: o.autoGainControl ?? true, ...(o.deviceId ? { deviceId: { exact: o.deviceId } } : {}) },
      this.videoOn,
    ));
    for (const t of this.localStream.getAudioTracks()) t.enabled = this.audioOn;
    this.ice = await discoverIceServers(this.client);
    this.offs.push(this.client.conn.on('message', (el) => this.onSignal(el)));
    this.announce();
    for (const [nick, info] of this.roster()) if (nick !== this.myNick) this.addPeer(nick, info);
    this.statsTimer = setInterval(() => void this.pollStats(), 250);
  }

  /** @internal called by the manager when a room presence changes */
  onParticipant(nick: string, info: ParticipantInfo | null) {
    if (this.ended || nick === this.myNick) return;
    const p = this.byNick.get(nick);
    if (!info) {
      if (p) this.removePeer(p);
      return;
    }
    if (!p) this.addPeer(nick, info);
    else if (p.audio !== info.audio || p.video !== info.video || !!p.screen !== !!info.screen) {
      p.audio = info.audio;
      p.video = info.video;
      p.screen = !!info.screen;
      this.emit('peerState', p);
    }
  }

  /** @internal our room presence was replaced by one without the call marker (a re-join…): announce again */
  reannounce() {
    if (!this.ended) this.announce();
  }

  private announce(inCall = true) {
    const { show, status } = this.client.ownPresence;
    this.client.conn.send(
      x('presence', { to: `${this.room}/${this.myNick}` },
        show !== 'available' ? x('show', {}, show) : null,
        status ? x('status', {}, status) : null,
        inCall ? x('call', { xmlns: MESH_NS, audio: this.audioOn ? '1' : '0', video: this.videoOn ? '1' : '0', screen: this.screenOn ? '1' : undefined }) : null),
    );
  }

  private signal(nick: string, data: object) {
    this.client.conn.send(
      x('message', { to: `${this.room}/${nick}`, type: 'chat' },
        x('signal', { xmlns: MESH_NS }, JSON.stringify(data)),
        x('no-store', { xmlns: 'urn:xmpp:hints' })),
    );
  }

  private addPeer(nick: string, info: ParticipantInfo) {
    const pc = new RTCPeerConnection({ iceServers: this.ice, bundlePolicy: 'max-bundle' });
    const p: MeshPeer = {
      id: this.nextId++, nick, jid: info.jid, audio: info.audio, video: info.video, speaking: false, level: 0,
      canvas: null, audioFrames: 0, videoFrames: 0, waitKey: false, lastKeyReq: 0, quietSince: 0,
      stream: new MediaStream(), pc, polite: this.myNick > nick, makingOffer: false, ignoreOffer: false, audioEl: null, queue: Promise.resolve(),
    };
    this.byNick.set(nick, p);
    this.peers.set(p.id, p);
    for (const t of this.localStream!.getTracks()) if (!(this.screenSrc && t.kind === 'video')) pc.addTrack(t, this.localStream!);
    if (this.screenSrc) pc.addTrack(this.screenSrc, this.localStream!);
    pc.onnegotiationneeded = async () => {
      // the first negotiation always comes from the impolite peer: two crossing initial offers
      // can leave the polite side without ICE candidates after the rollback (seen in Chrome).
      // The polite side's tracks are matched to that offer; later changes renegotiate normally.
      if (p.polite && !pc.remoteDescription) return;
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        this.signal(nick, { description: pc.localDescription });
      } catch (e) {
        console.warn('négociation', e);
      } finally {
        p.makingOffer = false;
      }
    };
    pc.onicecandidate = (e) => e.candidate && this.signal(nick, { candidate: e.candidate });
    pc.ontrack = (e) => {
      p.stream.addTrack(e.track);
      if (e.track.kind === 'audio' && !p.audioEl && typeof document !== 'undefined') {
        // WebRTC audio only plays when attached to a media element
        p.audioEl = document.createElement('audio');
        p.audioEl.autoplay = true;
        p.audioEl.muted = this.deafened;
        p.audioEl.srcObject = p.stream;
        void p.audioEl.play().catch(() => {});
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') pc.restartIce();
    };
    this.emit('peerJoined', p);
  }

  private removePeer(p: MeshPeer) {
    this.byNick.delete(p.nick);
    this.peers.delete(p.id);
    p.pc.close();
    if (p.audioEl) p.audioEl.srcObject = null;
    this.emit('peerLeft', { id: p.id, nick: p.nick });
  }

  private onSignal(el: Element) {
    const sig = child(el, 'signal', MESH_NS);
    const from = el.getAttribute('from') ?? '';
    if (!sig || bareJid(from) !== this.room) return;
    const p = this.byNick.get(resourceOf(from));
    if (!p) return;
    p.queue = p.queue.then(() => this.applySignal(el));
  }

  private async applySignal(el: Element) {
    const sig = child(el, 'signal', MESH_NS);
    const from = el.getAttribute('from') ?? '';
    if (!sig || bareJid(from) !== this.room || el.getAttribute('type') === 'error') return;
    const p = this.byNick.get(resourceOf(from));
    if (!p) return;
    let data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };
    try {
      data = JSON.parse(sig.textContent ?? '');
    } catch {
      return;
    }
    const pc = p.pc;
    try {
      if (data.description) {
        const collision = data.description.type === 'offer' && (p.makingOffer || pc.signalingState !== 'stable');
        p.ignoreOffer = !p.polite && collision;
        if (p.ignoreOffer) return;
        await pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          await pc.setLocalDescription();
          this.signal(p.nick, { description: pc.localDescription });
        }
      } else if (data.candidate) {
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (e) {
          if (!p.ignoreOffer) throw e;
        }
      }
    } catch (e) {
      console.warn('signalisation', e);
    }
  }

  private async pollStats() {
    for (const p of this.byNick.values()) {
      let packets = 0, frames = 0, level = 0;
      try {
        (await p.pc.getStats()).forEach((r: any) => {
          if (r.type !== 'inbound-rtp') return;
          if (r.kind === 'audio') {
            packets += r.packetsReceived ?? 0;
            level = Math.max(level, r.audioLevel ?? 0);
          } else if (r.kind === 'video') frames += r.framesDecoded ?? 0;
        });
      } catch {
        continue;
      }
      p.audioFrames = packets;
      p.videoFrames = frames;
      p.level = level;
      const speaking = p.audio && level > 0.02;
      if (speaking !== p.speaking) {
        if (speaking || performance.now() - p.quietSince > 400) {
          p.speaking = speaking;
          this.emit('speaking', { id: p.id, nick: p.nick, speaking });
        }
      }
      if (speaking) p.quietSince = performance.now();
    }
  }

  canSpeak = true;
  /** Volume of a participant by address or nick (0..1 here: media elements cannot amplify). */
  setPeerVolume(key: string, volume: number) {
    for (const p of this.byNick.values()) if (((p.jid || p.nick) === key || p.nick === key) && p.audioEl) p.audioEl.volume = Math.max(0, Math.min(1, volume));
  }

  /** others are not heard ("deafen") */
  deafened = false;
  setDeafened(on: boolean) {
    this.deafened = on;
    for (const p of this.byNick.values()) if (p.audioEl) p.audioEl.muted = on;
  }

  screenOn = false;
  screenTrack: MediaStream | null = null;
  private screenSrc: MediaStreamTrack | null = null;
  private cameraWasOn = false;

  /** Sends the screen instead of the camera (replaceTrack: no renegotiation when video was on). */
  async shareScreen(on: boolean) {
    if (on === this.screenOn) return;
    const swap = async (track: MediaStreamTrack | null) => {
      for (const p of this.byNick.values()) {
        const sender = p.pc.getSenders().find((s) => s.track?.kind === 'video' || (s.track === null && (s as any)._video));
        if (sender) await sender.replaceTrack(track);
        else if (track) {
          const s = p.pc.addTrack(track, this.localStream!); // renegotiates
          (s as any)._video = true;
        }
      }
    };
    if (on) {
      const track = await pickScreen();
      this.cameraWasOn = this.videoOn;
      this.screenSrc = track;
      this.screenTrack = new MediaStream([track]);
      track.onended = () => void this.shareScreen(false);
      await swap(track);
      this.screenOn = true;
      this.videoOn = true;
    } else {
      const cam = this.localStream?.getVideoTracks()[0] ?? null;
      await swap(this.cameraWasOn ? cam : null);
      this.screenSrc?.stop();
      this.screenSrc = null;
      this.screenTrack = null;
      this.screenOn = false;
      this.videoOn = this.cameraWasOn;
    }
    this.announce();
    this.emit('peerState', null as any);
  }

  /** Another camera chosen in the settings: sent at once to everyone, without renegotiation. */
  async switchCamera() {
    const old = this.localStream?.getVideoTracks()[0];
    if (!old || !this.localStream) return;
    // the old one is closed first: many cameras cannot be opened twice (Windows), or not at another size
    old.stop();
    const track = await openCamera();
    track.enabled = old.enabled;
    for (const p of this.byNick.values()) {
      const sender = p.pc.getSenders().find((x) => x.track === old);
      if (sender && !this.screenOn) await sender.replaceTrack(track);
    }
    this.localStream.removeTrack(old);
    this.localStream.addTrack(track);
    this.emit('peerState', null as any);
  }

  async setMuted(kind: 'audio' | 'video', muted: boolean) {
    if (kind === 'video' && this.screenOn) await this.shareScreen(false);
    if (kind === 'audio') {
      this.audioOn = !muted;
      for (const t of this.localStream?.getAudioTracks() ?? []) t.enabled = !muted;
    } else {
      if (!muted && !this.localStream!.getVideoTracks().length) {
        const v = await openCamera();
        this.localStream!.addTrack(v);
        for (const p of this.byNick.values()) p.pc.addTrack(v, this.localStream!); // renegotiates
      }
      this.videoOn = !muted;
      for (const t of this.localStream?.getVideoTracks() ?? []) t.enabled = !muted;
    }
    this.announce();
  }

  leave() {
    this.finish('left');
  }

  /** @internal */ finish(reason: string) {
    if (this.ended) return;
    this.ended = true;
    if (this.statsTimer) clearInterval(this.statsTimer);
    try {
      if (this.muc.rooms.get(this.room)?.joined) this.announce(false);
    } catch {}
    for (const p of [...this.byNick.values()]) this.removePeer(p);
    for (const off of this.offs) off();
    this.screenSrc?.stop();
    for (const t of this.localStream?.getTracks() ?? []) t.stop();
    this.emit('ended', { reason });
  }
}
