import { useEffect, useRef } from 'react';
import type { Show } from '../../xmpp';
import { locale, N_, t } from '../i18n';

const paths: Record<string, string> = {
  home: 'M12 3 2 12h3v8h5v-5h4v5h5v-8h3z',
  hash: 'M10 3 8 21M16 3l-2 18M4 8h17M3 16h17',
  more: 'M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  refresh: 'M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.75 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4z',
  compass: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4 6-2.5 5.5L8 16l2.5-5.5z',
  plus: 'M12 5v14M5 12h14',
  userPlus: 'M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-4 0-8 2-8 5v2h12.5a6 6 0 0 1-.5-2.4c0-1.6.6-3 1.6-4.1-1.6-.4-3.4-.5-5.6-.5zm9 1v-3h-2v3h-3v2h3v3h2v-3h3v-2z',
  link: 'M10.6 13.4a1 1 0 0 1 0-1.4l3.5-3.5a1 1 0 1 1 1.4 1.4l-3.5 3.5a1 1 0 0 1-1.4 0zM8.5 19.6a4.1 4.1 0 0 1-5.8-5.8l2.8-2.9a1 1 0 0 1 1.4 1.4l-2.8 2.9a2.1 2.1 0 1 0 2.9 2.9l2.9-2.8a1 1 0 0 1 1.4 1.4zm9.4-6.4a1 1 0 0 1-1.4-1.4l2.8-2.9a2.1 2.1 0 1 0-2.9-2.9l-2.9 2.8a1 1 0 0 1-1.4-1.4l2.9-2.8a4.1 4.1 0 0 1 5.8 5.8z',
  users: 'M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 2c-3 0-6 1.5-6 4v2h12v-2c0-2.5-3-4-6-4zm8 0c-.5 0-1 0-1.5.1 1.5 1 2.5 2.3 2.5 3.9v2h5v-2c0-2.5-3-4-6-4z',
  mic: 'M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1a7 7 0 0 0 6-6.9z',
  micOff: 'M19 11a7 7 0 0 1-1.2 3.9l-1.4-1.4A5 5 0 0 0 17 11zM12 2a3 3 0 0 1 3 3v6l-6-6a3 3 0 0 1 3-3zM3 4.3 4.3 3 21 19.7 19.7 21l-4.2-4.2A7 7 0 0 1 13 17.9V21h-2v-3.1A7 7 0 0 1 5 11h2a5 5 0 0 0 7.3 4.4L9 10.2V11a3 3 0 0 0 4.4 2.6z',
  video: 'M15 8a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-2.5l5 3.5V7l-5 3.5z',
  videoOff: 'M3.3 2 2 3.3 4.7 6H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h9c.4 0 .8-.1 1.1-.3l3.6 3.6 1.3-1.3zM22 7l-5 3.5V8a2 2 0 0 0-2-2H9.8L22 18.2z',
  phone: 'M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.3c1.1.4 2.3.6 3.6.6a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.3.2 2.5.6 3.6a1 1 0 0 1-.3 1z',
  hangup: 'M12 9c-1.6 0-3.2.3-4.6.7v3.1a1 1 0 0 1-.6.9c-1 .5-1.9 1.1-2.7 1.8a1 1 0 0 1-1.4 0L.3 13.1a1 1 0 0 1 0-1.4C3.4 8.8 7.5 7 12 7s8.6 1.8 11.7 4.7a1 1 0 0 1 0 1.4l-2.4 2.4a1 1 0 0 1-1.4 0c-.8-.7-1.7-1.3-2.7-1.8a1 1 0 0 1-.6-.9V9.7C15.2 9.3 13.6 9 12 9z',
  speaker: 'M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z',
  headphones: 'M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h2v-8H5v-1a7 7 0 0 1 14 0v1h-2v8h2a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z',
  headphonesOff: 'M12 3a9 9 0 0 0-7.6 13.8L3 18.2 4.4 19.6 19.6 4.4 18.2 3l-1.6 1.6A9 9 0 0 0 12 3zm0 2a7 7 0 0 1 3.2.8L6 15V12a7 7 0 0 1 6-7zm9 7c0-.9-.1-1.7-.4-2.5L19 11.1V13h-2v8h2a2 2 0 0 0 2-2zM7 19v-2.3L4.7 19A2 2 0 0 0 5 21h2z',
  smile: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm-3.5-9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm7 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM12 17.5c2.3 0 4.3-1.4 5.1-3.5H6.9c.8 2.1 2.8 3.5 5.1 3.5z',
  screen: 'M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7v2h3v2H7v-2h3v-2H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm1 2v9h16V6zm8 1.5 3.5 3.5H13v3h-2v-3H8.5z',
  chat: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2z',
  signal: 'M3 18h3v3H3zm5-4h3v7H8zm5-4h3v11h-3zm5-5h3v16h-3z',
  clip: 'M16.5 6v11.5a4 4 0 0 1-8 0V5a2.5 2.5 0 0 1 5 0v10.5a1 1 0 0 1-2 0V6H10v9.5a2.5 2.5 0 0 0 5 0V5a4 4 0 0 0-8 0v12.5a5.5 5.5 0 0 0 11 0V6z',
  send: 'M2 21 23 12 2 3v7l15 2-15 2z',
  gear: 'M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.7c-.6.3-1.2.6-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1c.5.4 1.1.7 1.7 1L11 21h4l.4-2.7c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z',
  x: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5 8 12l7 7',
  check: 'M5 13l4 4L19 7',
  logout: 'M16 17l5-5-5-5M21 12H9M12 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7',
  lock: 'M17 10V8A5 5 0 0 0 7 8v2H5v11h14V10zm-8 0V8a3 3 0 0 1 6 0v2z',
  unlock: 'M15 10V8a3 3 0 0 0-5.8-1.1L7.3 6.2A5 5 0 0 1 17 8v2h2v11H5V10z',
  shield: 'M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5zm-1 14-4-4 1.4-1.4 2.6 2.6 5.6-5.6L18 9z',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 2 4 4h-4z',
  download: 'M12 3v12m0 0-5-5m5 5 5-5M4 21h16',
  bell: 'M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11a6 6 0 0 0-5-5.9V4h-2v1.1A6 6 0 0 0 6 11v5l-2 2v1h16v-1z',
  install: 'M12 3v10m0 0-4-4m4 4 4-4M5 15v4h14v-4',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8',
  reply: 'M10 8 5 12l5 4M5 12h9a5 5 0 0 1 5 5v1',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  at: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm0 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
  ban: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 4v5l3 2',
  key: 'M14.5 3a6.5 6.5 0 0 0-6.2 8.5L3 16.8V21h4.2v-2.2h2.2v-2.2h2.2l1.3-1.3A6.5 6.5 0 1 0 14.5 3zm2 6a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z',
  gif: 'M3 6h18v12H3zM10 10H8v4h2v-1.5M13 10v4M16 14v-4h2.5M16 12h2',
  sticker: 'M14 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h7l8-8V6a3 3 0 0 0-3-3zM13 21v-5a3 3 0 0 1 3-3h5',
  ptt: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M8 21h8',
  pin: 'M15 3l6 6-3 1-4 4 1 5-2 2-4-4-5 5M9 15l-4-4 2-2 5 1 4-4 1-3',
};

const stroked = new Set(['plus', 'x', 'back', 'check', 'logout', 'download', 'hash', 'install', 'search', 'reply', 'edit', 'trash', 'flag', 'at', 'ban', 'clock', 'gif', 'sticker', 'ptt', 'pin']);

export function Icon({ name, size = 20, title }: { name: string; size?: number; title?: string }) {
  const s = stroked.has(name);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}
      fill={s ? 'none' : 'currentColor'} stroke={s ? 'currentColor' : 'none'} strokeWidth={s ? 2.2 : 0} strokeLinecap="round" strokeLinejoin="round">
      {title ? <title>{title}</title> : null}
      <path d={paths[name] ?? ''} />
    </svg>
  );
}

const palette = ['#17a58c', '#3f7fd6', '#e0913a', '#d65252', '#b55fc4', '#2fae5f', '#c9a227', '#4aa3b8'];
export function colorFor(s: string) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}

export function Avatar({ name, id, size = 40, show, speaking, src }: { name: string; id: string; size?: number; show?: Show | null | 'offline'; speaking?: boolean; src?: string | null }) {
  const initials = (name || '?').replace(/[^\p{L}\p{N}]/gu, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return (
    <span className={'avatar' + (speaking ? ' speaking' : '')} style={{ width: size, height: size, background: src ? 'transparent' : colorFor(id), fontSize: size * 0.4 }}>
      {src ? <img src={src} alt="" width={size} height={size} /> : initials}
      {show !== undefined ? <span className={'status-dot ' + (show ?? 'offline')} /> : null}
    </span>
  );
}

export const showLabel: Record<string, string> = {
  available: N_("En ligne"), chat: N_("Disponible"), away: N_("Absent"), xa: N_("Absent (longtemps)"), dnd: N_("Ne pas déranger"), offline: N_("Hors ligne"),
};

export function formatTime(d: Date) {
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now.getTime() - 86400000).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return t("Aujourd’hui à {time}", { time });
  if (yesterday) return t("Hier à {time}", { time });
  return `${d.toLocaleDateString(locale())} ${time}`;
}

export function formatSize(n: number) {
  const num = (x: number) => x.toLocaleString(locale(), { maximumFractionDigits: 1 });
  if (n < 1024) return t("{n} o", { n: num(n) });
  if (n < 1048576) return t("{n} Ko", { n: num(n / 1024) });
  if (n < 1073741824) return t("{n} Mo", { n: num(n / 1048576) });
  return t("{n} Go", { n: num(n / 1073741824) });
}

/** Text with clickable links; never injects HTML. */
/** Custom emojis of the server (":nom:" → image), set by the app. */
export const customEmojiMap = new Map<string, string>();

function withCustomEmojis(text: string, key: string | number): any {
  if (!customEmojiMap.size || !text.includes(':')) return text;
  const out: any[] = [];
  let last = 0;
  for (const m of text.matchAll(/:([a-z0-9_]{2,32}):/g)) {
    const url = customEmojiMap.get(m[1]);
    if (!url) continue;
    out.push(text.slice(last, m.index), <img key={`${key}-${m.index}`} className="custom-emoji" src={url} alt={m[0]} title={m[0]} loading="lazy" />);
    last = m.index! + m[0].length;
  }
  if (!out.length) return text;
  out.push(text.slice(last));
  return out;
}

/** Only custom emojis (and spaces): shown big. */
export function isCustomEmojiOnly(text: string) {
  const t = text.trim();
  return !!t && t.length < 120 && /^(:[a-z0-9_]{2,32}:\s*)+$/.test(t) && [...t.matchAll(/:([a-z0-9_]{2,32}):/g)].every((m) => customEmojiMap.has(m[1]));
}

/** Text with links, custom emojis, and @mentions of these nicks highlighted. */
export function RichText({ text, mentions }: { text: string; mentions?: string[] }) {
  const parts = text.split(/(https?:\/\/[^\s<>"]+)/g);
  const nicks = (mentions ?? []).filter(Boolean).sort((a, b) => b.length - a.length);
  const re = nicks.length ? new RegExp(`(@(?:${nicks.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}))(?![\\p{L}\\p{N}_])`, 'giu') : null;
  return (
    <>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a>
        ) : re ? (
          <span key={i}>{p.split(re).map((q, j) => (j % 2 ? <span key={j} className="mention-tag">{q}</span> : withCustomEmojis(q, `${i}-${j}`)))}</span>
        ) : (
          <span key={i}>{withCustomEmojis(p, i)}</span>
        ),
      )}
    </>
  );
}

/** Attaches an existing DOM node (relay video canvas) inside React. */
export function NodeSlot({ node, className }: { node: HTMLElement | null; className?: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host || !node) return;
    host.appendChild(node);
    return () => {
      if (node.parentNode === host) host.removeChild(node);
    };
  }, [node]);
  return <div ref={ref} className={className} />;
}

/** <video> bound to a MediaStream. */
export function StreamVideo({ stream, muted = false, mirror = false, className }: { stream: MediaStream | null; muted?: boolean; mirror?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const trackId = useRef('');
  useEffect(() => {
    const v = ref.current;
    const id = stream?.getVideoTracks()[0]?.id ?? '';
    // another camera chosen during the call: same stream, new track
    if (v && (v.srcObject !== stream || trackId.current !== id)) {
      trackId.current = id;
      v.srcObject = null;
      v.srcObject = stream;
      void v.play().catch(() => {});
    }
  });
  return <video ref={ref} className={className + (mirror ? ' mirror' : '')} autoPlay playsInline muted={muted} />;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: any; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e: MouseEvent) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t("Fermer")}><Icon name="x" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

