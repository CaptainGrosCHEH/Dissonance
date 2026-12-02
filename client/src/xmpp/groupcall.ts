// Group voice/video rooms through the server relay.
// Audio: microphone -> AudioWorklet (20 ms PCM) -> WebCodecs AudioEncoder (Opus) -> WebSocket.
// Video: camera -> canvas (15 fps, 640 px, or 1280 px in high quality) -> WebCodecs VideoEncoder (VP8) -> WebSocket.
// Playback: per-participant decoders; audio mixed in an AudioWorklet with a small jitter buffer.

import { cameraSendWidth, openCamera, openMedia } from './media';
import { bareJid, resourceOf, type XmppClient } from './client';
import { MeshCall, MESH_NS } from './meshcall';
import { Emitter } from './emitter';
import type { MucManager } from './muc';
import { child, childrenOf, x } from './xml';

export const GROUPCALL_NS = 'urn:xmppchat:groupcall:0';
const MUC_USER_NS = 'http://jabber.org/protocol/muc#user';
const HEADER = 12;
const SAMPLE_RATE = 48000;
const FRAME = 960; // 20 ms at 48 kHz

const captureWorklet = `
class XcCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${FRAME}); this.n = 0; }
  process(inputs, outputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === ${FRAME}) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(${FRAME}); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('xc-capture', XcCapture);`;

const playbackWorklet = `
class XcPlayback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = new Map();
    this.port.onmessage = (e) => {
      const { id, samples, remove, volume } = e.data;
      if (remove) { this.q.delete(id); return; }
      let s = this.q.get(id);
      if (!s) { s = { chunks: [], off: 0, total: 0, started: false, vol: 1 }; this.q.set(id, s); }
      if (volume !== undefined) { s.vol = volume; return; }
      s.chunks.push(samples); s.total += samples.length;
      if (s.total > ${SAMPLE_RATE} * 0.3) {           // more than 300 ms queued: catch up
        while (s.total > ${SAMPLE_RATE} * 0.08 && s.chunks.length) { const c = s.chunks.shift(); s.total -= c.length - s.off; s.off = 0; }
      }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    out.fill(0);
    for (const s of this.q.values()) {
      if (!s.started) { if (s.total >= ${FRAME * 3}) s.started = true; else continue; }   // 60 ms jitter buffer
      let i = 0;
      while (i < out.length && s.chunks.length) {
        const c = s.chunks[0];
        const n = Math.min(out.length - i, c.length - s.off);
        const v = s.vol;
        for (let k = 0; k < n; k++) out[i + k] += c[s.off + k] * v;
        i += n; s.off += n; s.total -= n;
        if (s.off >= c.length) { s.chunks.shift(); s.off = 0; }
      }
      if (!s.chunks.length) s.started = false;           // underrun: rebuffer
    }
    for (let ch = 1; ch < outputs[0].length; ch++) outputs[0][ch].set(out);
    return true;
  }
}
registerProcessor('xc-playback', XcPlayback);`;

export interface ParticipantInfo {
  nick: string;
  jid: string;
  audio: boolean;
  video: boolean;
  /** sharing their screen (the video is the screen) */
  screen?: boolean;
  /** may talk (voice channel permissions, mutes); false: listener */
  canSpeak?: boolean;
}

/** Asks the browser for a screen, window or tab to share. */
export async function pickScreen(withAudio = false): Promise<MediaStreamTrack> {
  return (await pickScreenStream(withAudio)).getVideoTracks()[0];
}

/** Screen with its sound when asked and possible (a browser tab, or the whole screen on Windows). */
export async function pickScreenStream(withAudio = false): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('partage d’écran non pris en charge par ce navigateur');
  const s = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 15, max: 30 } },
    audio: withAudio ? ({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } as any) : false,
  });
  const t = s.getVideoTracks()[0];
  (t as any).contentHint = 'detail'; // text stays sharp
  return s;
}

export interface GroupPeer extends ParticipantInfo {
  id: number;
  speaking: boolean;
  level: number;
  canvas: HTMLCanvasElement | null;
  audioFrames: number;
  videoFrames: number;
  /** @internal */ aDec?: AudioDecoder;
  /** @internal */ vDec?: VideoDecoder;
  /** @internal */ waitKey: boolean;
  /** @internal */ lastKeyReq: number;
  /** @internal */ quietSince: number;
}

type GroupCallEvents = {
  /** the right to talk changed (voice channel permissions, mutes by a moderator) */
  permission: { canSpeak: boolean };
  peerJoined: GroupPeer;
  peerLeft: { id: number; nick: string };
  peerState: GroupPeer;
  speaking: { id: number; nick: string; speaking: boolean };
  ended: { reason: string };
};

export interface GroupCallOptions {
  audio?: boolean; // start unmuted (default true)
  video?: boolean; // start with camera (default false)
  stream?: MediaStream;
  keyframeInterval?: number; // ms, default 4000
  videoBitrate?: number;
  /** microphone processing by the browser (default true each) */
  noiseSuppression?: boolean;
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  /** noise gate: nothing is sent while the microphone level stays under this (0..1, 0 = off) */
  gate?: number;
  /** microphone chosen in the settings */
  deviceId?: string;
}

export class GroupCall extends Emitter<GroupCallEvents> {
  myId = 0;
  peers = new Map<number, GroupPeer>();
  localStream: MediaStream | null = null;
  localVideo: HTMLVideoElement | null = null;
  audioOn = true;
  videoOn = false;
  ended = false;
  /** may talk; false: listener (the relay drops what we send) */
  canSpeak = true;
  /** the shared screen's sound is sent with the voice */
  screenAudio = false;
  speaking = false;
  /** frames actually sent, for diagnostics */
  sent = { audio: 0, video: 0, videoDropped: 0 };

  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private play: AudioWorkletNode | null = null;
  private out: GainNode | null = null;
  /** others are not heard ("deafen") */
  deafened = false;
  private aEnc: AudioEncoder | null = null;
  private vEnc: VideoEncoder | null = null;
  private vTimer: ReturnType<typeof setInterval> | null = null;
  private audioTs = 0;
  private forceKey = true;
  private lastKeyAt = 0;
  /** @internal */ quietSince = 0;
  /** own microphone level (0..1) */
  level = 0;
  private keyInterval: number;

  constructor(public room: string, private opts: GroupCallOptions = {}) {
    super();
    this.keyInterval = opts.keyframeInterval ?? 4000;
  }

  static supported(): boolean {
    return typeof AudioEncoder !== 'undefined' && typeof AudioDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined' &&
      typeof VideoDecoder !== 'undefined' && typeof AudioWorkletNode !== 'undefined';
  }

  /** @internal */
  async start(url: string, token: string) {
    const o = this.opts;
    this.audioOn = o.audio ?? true;
    this.localStream = o.stream ?? (await openMedia(
      { echoCancellation: o.echoCancellation ?? true, noiseSuppression: o.noiseSuppression ?? true, autoGainControl: o.autoGainControl ?? true, ...(o.deviceId ? { deviceId: { exact: o.deviceId } } : {}) },
      !!o.video,
    ));
    try {
      await this.startAudio();
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${url}?token=${encodeURIComponent(token)}`, 'xmppchat-media');
        ws.binaryType = 'arraybuffer';
        this.ws = ws;
        ws.onmessage = (e) => {
          if (typeof e.data === 'string') {
            const m = JSON.parse(e.data);
            if (m.t === 'welcome') resolve();
            if (m.t === 'error') reject(new Error('Appel de groupe : ' + m.reason));
            this.control(m);
          } else this.media(e.data as ArrayBuffer);
        };
        ws.onerror = () => reject(new Error('Connexion au relais impossible'));
        ws.onclose = () => {
          reject(new Error('Connexion au relais fermée'));
          if (!this.ended) this.finish('disconnected');
        };
      });
      this.sendState();
      if (o.video) await this.setMuted('video', false);
    } catch (e) {
      this.finish('error');
      throw e;
    }
  }

  private async startAudio() {
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    this.ctx = ctx;
    await ctx.resume().catch(() => {});
    for (const code of [captureWorklet, playbackWorklet]) {
      const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
    }
    this.play = new AudioWorkletNode(ctx, 'xc-playback', { numberOfInputs: 0, outputChannelCount: [2] });
    this.out = ctx.createGain();
    this.out.gain.value = this.deafened ? 0 : 1;
    this.play.connect(this.out).connect(ctx.destination);

    // microphone (and the shared screen's sound) -> capture: muting the microphone is a gain of 0,
    // so the screen's sound can still be sent
    const cap = new AudioWorkletNode(ctx, 'xc-capture', { numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
    const sink = ctx.createGain();
    sink.gain.value = 0; // keeps the capture node pulled by the graph, silently
    cap.connect(sink).connect(ctx.destination);
    this.mixIn = cap;
    this.micGain = ctx.createGain();
    this.micGain.gain.value = this.audioOn ? 1 : 0;
    this.micGain.connect(cap);
    const track = this.localStream!.getAudioTracks()[0];
    if (track) ctx.createMediaStreamSource(new MediaStream([track])).connect(this.micGain);
    cap.port.onmessage = (e) => this.encodeAudio(e.data as Float32Array);
    this.aEnc = new AudioEncoder({ output: (c) => this.sendChunk(1, c), error: (e) => console.warn('encodeur audio', e) });
    this.aEnc.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: 32000 });
  }

  private micGain: GainNode | null = null;
  private mixIn: AudioNode | null = null;
  private screenAudioSrc: MediaStreamAudioSourceNode | null = null;
  private gateOpenUntil = 0;

  private encodeAudio(samples: Float32Array) {
    const level = rms(samples);
    const sending = this.canSpeak && (this.audioOn || this.screenAudio);
    this.updateSpeaking(this.myId, '', sending ? level : 0, this);
    if (!sending || !this.aEnc || this.aEnc.state !== 'configured' || this.ws?.readyState !== WebSocket.OPEN) return;
    // noise gate: silence (keyboard, fan…) is not sent; stays open 300 ms after the voice
    const gate = this.opts.gate ?? 0;
    if (gate > 0 && !this.screenAudio) {
      const now = performance.now();
      if (level >= gate) this.gateOpenUntil = now + 300;
      else if (now > this.gateOpenUntil) return;
    }
    const data = new AudioData({ format: 'f32-planar', sampleRate: SAMPLE_RATE, numberOfFrames: samples.length, numberOfChannels: 1, timestamp: this.audioTs, data: samples as Float32Array<ArrayBuffer> });
    this.audioTs += (samples.length / SAMPLE_RATE) * 1e6;
    this.aEnc.encode(data);
    data.close();
  }

  /** screen being shared (replaces the camera in the video sent) */
  screenOn = false;
  screenTrack: MediaStream | null = null;
  private screenSrc: MediaStreamTrack | null = null;
  private cameraWasOn = false;

  private stopVideoPipeline() {
    if (this.vTimer) clearInterval(this.vTimer);
    this.vTimer = null;
    try { this.vEnc?.close(); } catch {}
    this.vEnc = null;
    if (this.localVideo) this.localVideo.srcObject = null;
    this.localVideo = null;
  }

  /** Shares the screen (or stops sharing); the camera, if it was on, comes back afterwards. */
  async shareScreen(on: boolean, withAudio = false) {
    if (on === this.screenOn) return;
    if (on && !this.canSpeak) throw new Error('tu n’as pas la parole dans ce salon');
    if (on) {
      const stream = await pickScreenStream(withAudio);
      const track = stream.getVideoTracks()[0];
      const sound = stream.getAudioTracks()[0];
      if (sound && this.ctx && this.mixIn) {
        this.screenAudioSrc = this.ctx.createMediaStreamSource(new MediaStream([sound]));
        this.screenAudioSrc.connect(this.mixIn);
        this.screenAudio = true;
      }
      this.cameraWasOn = this.videoOn;
      this.stopVideoPipeline();
      this.screenSrc = track;
      this.screenTrack = new MediaStream([track]);
      track.onended = () => void this.shareScreen(false);
      this.screenOn = true;
      this.videoOn = true;
      await this.startVideo(track);
      this.forceKey = true;
    } else {
      this.screenOn = false;
      this.stopVideoPipeline();
      try { this.screenAudioSrc?.disconnect(); } catch {}
      for (const t of (this.screenAudioSrc?.mediaStream.getTracks() ?? [])) t.stop();
      this.screenAudioSrc = null;
      this.screenAudio = false;
      this.screenSrc?.stop();
      this.screenSrc = null;
      this.screenTrack = null;
      this.videoOn = false;
      if (this.cameraWasOn) {
        await this.startVideo();
        this.videoOn = true;
        this.forceKey = true;
      }
    }
    this.sendState();
    this.emit('peerState', null as any);
  }

  /** Another camera chosen in the settings: used at once if the camera is on. */
  async switchCamera() {
    const old = this.localStream?.getVideoTracks()[0];
    if (!old || !this.localStream) return;
    // the old one is closed first: many cameras cannot be opened twice (Windows), or not at another size
    old.stop();
    const track = await openCamera();
    track.enabled = old.enabled;
    this.localStream.removeTrack(old);
    this.localStream.addTrack(track);
    if (this.videoOn && !this.screenOn && this.localVideo) {
      this.localVideo.srcObject = new MediaStream([track]);
      await this.localVideo.play().catch(() => {});
      this.forceKey = true;
    }
    this.emit('peerState', null as any);
  }

  private async startVideo(screen?: MediaStreamTrack) {
    let track = screen ?? this.localStream!.getVideoTracks()[0];
    if (!track) {
      track = await openCamera();
      this.localStream!.addTrack(track);
    }
    const st = track.getSettings();
    const w0 = st.width || 640, h0 = st.height || 480;
    // a shared screen needs more pixels than a face to stay readable
    const tw = Math.min(screen ? 1280 : cameraSendWidth(), w0) & ~1;
    const th = Math.round((tw * h0) / w0 / 2) * 2;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    await video.play();
    this.localVideo = video;
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const g = canvas.getContext('2d')!;
    this.vEnc = new VideoEncoder({ output: (c) => this.sendChunk(2, c), error: (e) => console.warn('encodeur vidéo', e) });
    this.vEnc.configure({ codec: 'vp8', width: tw, height: th, bitrate: screen ? 1_500_000 : this.opts.videoBitrate ?? (tw > 640 ? 1_200_000 : 600_000), framerate: 15, latencyMode: 'realtime' });
    this.vTimer = setInterval(() => {
      if (!this.videoOn || !this.vEnc || this.vEnc.state !== 'configured' || this.vEnc.encodeQueueSize > 2) return;
      g.drawImage(video, 0, 0, tw, th);
      const now = performance.now();
      const frame = new VideoFrame(canvas, { timestamp: now * 1000 });
      const key = this.forceKey || now - this.lastKeyAt > this.keyInterval;
      if (key) {
        this.forceKey = false;
        this.lastKeyAt = now;
      }
      this.vEnc.encode(frame, { keyFrame: key });
      frame.close();
    }, 1000 / 15);
  }

  private sendChunk(kind: 1 | 2, chunk: EncodedAudioChunk | EncodedVideoChunk) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (kind === 2 && ws.bufferedAmount > 1_000_000) {
      // our uplink is congested: skip video, restart with a keyframe when it drains
      this.sent.videoDropped++;
      this.forceKey = true;
      return;
    }
    const buf = new ArrayBuffer(HEADER + chunk.byteLength);
    const dv = new DataView(buf);
    dv.setUint8(0, kind);
    dv.setUint8(1, chunk.type === 'key' ? 1 : 0);
    dv.setBigInt64(4, BigInt(Math.round(chunk.timestamp)));
    chunk.copyTo(new Uint8Array(buf, HEADER));
    ws.send(buf);
    if (kind === 1) this.sent.audio++;
    else this.sent.video++;
  }

  private sendControl(m: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private sendState() {
    this.sendControl({ t: 'state', audio: this.audioOn, video: this.videoOn, screen: this.screenOn });
  }

  setDeafened(on: boolean) {
    this.deafened = on;
    if (this.out) this.out.gain.value = on ? 0 : 1;
  }

  /** Volume of one participant for me (0..2, 1 = normal). */
  setVolume(id: number, volume: number) {
    this.play?.port.postMessage({ id, volume: Math.max(0, Math.min(2, volume)) });
  }

  /** Volume of a participant by address or nick (kept by the app). */
  setPeerVolume(key: string, volume: number) {
    for (const p of this.peers.values()) if ((p.jid || p.nick) === key || p.nick === key) this.setVolume(p.id, volume);
  }

  /** Noise gate threshold (0 = off). */
  setGate(level: number) {
    this.opts.gate = level;
  }

  async setMuted(kind: 'audio' | 'video', muted: boolean) {
    if (!muted && !this.canSpeak) return;
    if (kind === 'audio') {
      this.audioOn = !muted;
      if (this.micGain) this.micGain.gain.value = muted ? 0 : 1;
    } else {
      if (this.screenOn) await this.shareScreen(false);
      if (!muted && !this.vEnc) await this.startVideo();
      this.videoOn = !muted;
      for (const t of this.localStream?.getVideoTracks() ?? []) t.enabled = !muted;
      if (!muted) this.forceKey = true;
    }
    this.sendState();
  }

  // ---------- incoming ----------

  private addPeer(p: ParticipantInfo & { id: number }): GroupPeer {
    const peer: GroupPeer = { ...p, jid: bareJid(p.jid), speaking: false, level: 0, canvas: null, audioFrames: 0, videoFrames: 0, waitKey: true, lastKeyReq: 0, quietSince: 0 };
    this.peers.set(p.id, peer);
    return peer;
  }

  private removePeer(id: number) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    try { p.aDec?.close(); } catch {}
    try { p.vDec?.close(); } catch {}
    this.play?.port.postMessage({ id, remove: true });
    this.emit('peerLeft', { id, nick: p.nick });
  }

  private control(m: any) {
    switch (m.t) {
      case 'welcome':
        this.myId = m.id;
        for (const p of m.peers ?? []) this.emit('peerJoined', this.addPeer(p));
        if (m.canSpeak === false) this.applyPermission(false);
        break;
      case 'speak':
        this.applyPermission(!!m.can);
        break;
      case 'join':
        this.emit('peerJoined', this.addPeer(m.peer));
        break;
      case 'leave':
        this.removePeer(m.id);
        break;
      case 'state': {
        const p = this.peers.get(m.id);
        if (!p) break;
        p.audio = !!m.audio;
        if ((p.video && !m.video) || !!p.screen !== !!m.screen) p.waitKey = true;
        p.video = !!m.video;
        p.screen = !!m.screen;
        if (m.canSpeak !== undefined) p.canSpeak = !!m.canSpeak;
        if (!p.audio && p.speaking) this.updateSpeaking(p.id, p.nick, 0, p, true);
        this.emit('peerState', p);
        break;
      }
      case 'keyframe':
        this.forceKey = true;
        break;
    }
  }

  /** Listener: microphone, camera and screen stop; given back: nothing restarts by itself. */
  private applyPermission(can: boolean) {
    this.canSpeak = can;
    if (!can) {
      this.audioOn = false;
      if (this.micGain) this.micGain.gain.value = 0;
      if (this.screenOn) void this.shareScreen(false);
      if (this.videoOn) void this.setMuted('video', true);
      this.sendState();
    }
    this.emit('permission', { canSpeak: can });
  }

  private requestKey(p: GroupPeer) {
    const now = performance.now();
    if (now - p.lastKeyReq < 500) return;
    p.lastKeyReq = now;
    this.sendControl({ t: 'keyframe', from: p.id });
  }

  private media(buf: ArrayBuffer) {
    if (buf.byteLength < HEADER) return;
    const dv = new DataView(buf);
    const kind = dv.getUint8(0);
    const key = (dv.getUint8(1) & 1) === 1;
    const p = this.peers.get(dv.getUint16(2));
    if (!p) return;
    const timestamp = Number(dv.getBigInt64(4));
    const data = new Uint8Array(buf, HEADER);
    if (kind === 1) {
      if (!p.aDec || p.aDec.state === 'closed') {
        p.aDec = new AudioDecoder({
          output: (ad) => {
            const s = new Float32Array(ad.numberOfFrames);
            ad.copyTo(s, { planeIndex: 0, format: 'f32-planar' });
            ad.close();
            p.audioFrames++;
            this.updateSpeaking(p.id, p.nick, rms(s), p);
            this.play?.port.postMessage({ id: p.id, samples: s }, [s.buffer]);
          },
          error: (e) => console.warn('décodeur audio', e),
        });
        p.aDec.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
      }
      p.aDec.decode(new EncodedAudioChunk({ type: 'key', timestamp, data }));
    } else if (kind === 2) {
      if (!p.vDec || p.vDec.state === 'closed') {
        p.waitKey = true;
        p.vDec = new VideoDecoder({
          output: (frame) => {
            const c = (p.canvas ??= document.createElement('canvas'));
            if (c.width !== frame.displayWidth || c.height !== frame.displayHeight) {
              c.width = frame.displayWidth;
              c.height = frame.displayHeight;
            }
            c.getContext('2d')!.drawImage(frame, 0, 0);
            frame.close();
            p.videoFrames++;
          },
          error: (e) => {
            console.warn('décodeur vidéo', e);
            p.waitKey = true;
            this.requestKey(p);
          },
        });
        p.vDec.configure({ codec: 'vp8', optimizeForLatency: true });
      }
      if (p.waitKey) {
        if (!key) return this.requestKey(p);
        p.waitKey = false;
      }
      if (p.vDec.decodeQueueSize > 10) {
        // can't keep up: skip until the next keyframe
        p.waitKey = true;
        return this.requestKey(p);
      }
      p.vDec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data }));
    }
  }

  private updateSpeaking(id: number, nick: string, level: number, target: { speaking: boolean; quietSince: number; level?: number }, force = false) {
    if ('level' in target) target.level = level;
    const now = performance.now();
    if (level > 0.02 && !force) {
      target.quietSince = 0;
      if (!target.speaking) {
        target.speaking = true;
        this.emit('speaking', { id, nick, speaking: true });
      }
    } else if (target.speaking) {
      if (!target.quietSince) target.quietSince = now;
      if (force || now - target.quietSince > 400) {
        target.speaking = false;
        this.emit('speaking', { id, nick, speaking: false });
      }
    }
  }

  leave() {
    this.finish('left');
  }

  private finish(reason: string) {
    if (this.ended) return;
    this.ended = true;
    if (this.vTimer) clearInterval(this.vTimer);
    try { this.ws?.close(); } catch {}
    for (const p of [...this.peers.keys()]) this.removePeer(p);
    for (const c of [this.aEnc, this.vEnc]) try { c?.close(); } catch {}
    void this.ctx?.close().catch(() => {});
    for (const t of this.localStream?.getTracks() ?? []) t.stop();
    this.screenSrc?.stop();
    this.emit('ended', { reason });
  }
}

function rms(s: Float32Array) {
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
  return Math.sqrt(sum / (s.length || 1));
}

type ManagerEvents = { participants: { room: string; participants: ParticipantInfo[] } };

export type RoomCall = GroupCall | MeshCall;
export type GroupCallMode = 'auto' | 'relay' | 'mesh';

/**
 * Joins room calls and tracks who is in the call of each room.
 * Uses the server relay when available (our server + WebCodecs), otherwise the WebRTC mesh,
 * which works with any XMPP server.
 */
export class GroupCallManager extends Emitter<ManagerEvents> {
  current: RoomCall | null = null;
  roomCalls = new Map<string, ParticipantInfo[]>();
  /** stage rooms: raised hands, in order */
  hands = new Map<string, { jid: string; nick: string }[]>();
  /** mesh participants announced in MUC presence, per room */
  private mesh = new Map<string, Map<string, ParticipantInfo>>();
  private relayRooms = new Map<string, boolean>();

  constructor(private client: XmppClient, private muc: MucManager) {
    super();
    client.conn.on('message', (el) => {
      const call = child(el, 'call', GROUPCALL_NS);
      const from = el.getAttribute('from') ?? '';
      if (!call || !this.muc.rooms.has(bareJid(from)) || from.includes('/')) return;
      this.parseHands(bareJid(from), call);
      this.setParticipants(bareJid(from), this.parse(call));
    });
    client.conn.on('presence', (el) => this.onPresence(el));
    muc.on('roomLeft', ({ room }) => {
      this.mesh.delete(room);
      if (this.current?.room === room) this.current.leave();
    });
  }

  private onPresence(el: Element) {
    const from = el.getAttribute('from') ?? '';
    const room = bareJid(from);
    const nick = resourceOf(from);
    if (!nick || !this.muc.rooms.has(room)) return;
    const m = this.mesh.get(room) ?? new Map<string, ParticipantInfo>();
    const call = child(el, 'call', MESH_NS);
    if (!call && el.getAttribute('type') !== 'unavailable' && this.current instanceof MeshCall && this.current.room === room && nick === this.current.myNick) {
      this.current.reannounce(); // our presence went out again without "in the call" (room re-joined): the others would drop us
      return;
    }
    const had = m.has(nick);
    if (call && el.getAttribute('type') !== 'unavailable') {
      const item = child(child(el, 'x', MUC_USER_NS), 'item');
      const info = { nick, jid: bareJid(item?.getAttribute('jid') ?? ''), audio: call.getAttribute('audio') === '1', video: call.getAttribute('video') === '1', screen: call.getAttribute('screen') === '1' };
      m.set(nick, info);
      this.mesh.set(room, m);
      if (this.current instanceof MeshCall && this.current.room === room) this.current.onParticipant(nick, info);
    } else if (had) {
      m.delete(nick);
      if (this.current instanceof MeshCall && this.current.room === room) this.current.onParticipant(nick, null);
    } else return;
    this.setParticipants(room, [...m.values()]);
  }

  private parse(call: Element): ParticipantInfo[] {
    return childrenOf(call, 'participant').map((p) => ({
      nick: p.getAttribute('nick') ?? '',
      jid: p.getAttribute('jid') ?? '',
      audio: p.getAttribute('audio') === '1',
      video: p.getAttribute('video') === '1',
      screen: p.getAttribute('screen') === '1',
      ...(p.hasAttribute('speak') ? { canSpeak: p.getAttribute('speak') === '1' } : {}),
    }));
  }

  private parseHands(room: string, call: Element) {
    const h = childrenOf(call, 'hand').map((e) => ({ jid: e.getAttribute('jid') ?? '', nick: e.getAttribute('nick') ?? '' }));
    if (h.length) this.hands.set(room, h);
    else this.hands.delete(room);
  }

  /** Stage rooms: ask for the floor, or stop asking. */
  async raiseHand(roomJid: string, raised: boolean) {
    await this.client.conn.iq('set', bareJid(roomJid), x('hand', { xmlns: GROUPCALL_NS, raised: raised ? '1' : '0' }));
  }

  /** Stage rooms (moderators): give or take the floor. */
  async setSpeaker(roomJid: string, jid: string, allow: boolean) {
    await this.client.conn.iq('set', bareJid(roomJid), x('speaker', { xmlns: GROUPCALL_NS, jid, allow: allow ? '1' : '0' }));
  }

  private setParticipants(room: string, participants: ParticipantInfo[]) {
    if (participants.length) this.roomCalls.set(room, participants);
    else this.roomCalls.delete(room);
    this.emit('participants', { room, participants });
  }

  /** Is the group-call relay available in this room (our server only)? */
  async available(roomJid: string): Promise<boolean> {
    const room = bareJid(roomJid);
    if (this.relayRooms.has(room)) return this.relayRooms.get(room)!;
    try {
      const res = await this.client.conn.iq('get', room, x('query', { xmlns: 'http://jabber.org/protocol/disco#info' }));
      const ok = childrenOf(child(res, 'query'), 'feature').some((f) => f.getAttribute('var') === GROUPCALL_NS);
      this.relayRooms.set(room, ok);
      return ok;
    } catch {
      return false;
    }
  }

  /** Which mode `join` would use in this room. */
  async modeFor(roomJid: string, mode: GroupCallMode = 'auto'): Promise<'relay' | 'mesh'> {
    if (mode !== 'auto') return mode;
    return GroupCall.supported() && (await this.available(roomJid)) ? 'relay' : 'mesh';
  }

  async participants(roomJid: string): Promise<ParticipantInfo[]> {
    const room = bareJid(roomJid);
    if (!(await this.available(room))) return [...(this.mesh.get(room)?.values() ?? [])];
    const res = await this.client.conn.iq('get', room, x('call', { xmlns: GROUPCALL_NS }));
    const relay = this.parse(child(res, 'call', GROUPCALL_NS)!);
    this.parseHands(room, child(res, 'call', GROUPCALL_NS)!);
    const list = [...relay, ...[...(this.mesh.get(room)?.values() ?? [])].filter((m) => !relay.some((r) => r.nick === m.nick))];
    this.setParticipants(room, list);
    return list;
  }

  /** Join the voice/video call of a room you are in. */
  async join(roomJid: string, opts: GroupCallOptions & { mode?: GroupCallMode } = {}): Promise<RoomCall> {
    const room = bareJid(roomJid);
    this.current?.leave();
    const mode = await this.modeFor(room, opts.mode);
    let call: RoomCall;
    if (mode === 'relay') {
      if (!GroupCall.supported()) throw new Error('Ce navigateur ne prend pas en charge WebCodecs');
      const res = await this.client.conn.iq('get', room, x('token', { xmlns: GROUPCALL_NS }));
      const tok = child(res, 'token', GROUPCALL_NS);
      const g = new GroupCall(room, opts);
      call = g;
      this.track(g);
      await g.start(tok?.getAttribute('url') ?? '', tok?.textContent ?? '');
    } else {
      const m = new MeshCall(this.client, this.muc, room, opts, () => this.mesh.get(room) ?? new Map());
      call = m;
      this.track(m);
      await m.start();
    }
    return call;
  }

  private track(call: RoomCall) {
    this.current = call;
    (call as GroupCall).on('ended', () => {
      if (this.current === call) this.current = null;
    });
  }
}
