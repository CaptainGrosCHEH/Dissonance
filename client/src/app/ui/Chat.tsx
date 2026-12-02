import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FriendsView } from './Friends';
import { AdminView } from './Admin';
import { EmojiPicker } from './EmojiPicker';
import { QUICK_REACTIONS, isEmojiOnly } from '../emoji';
import { type Attachment, decryptAesgcmUrl, isAesgcmUrl } from '../../xmpp';
import { type Conversation, type UIMessage, localPart, store } from '../store';
import { Avatar, Icon, NodeSlot, RichText, StreamVideo, formatSize, formatTime, isCustomEmojiOnly, showLabel } from './common';
import { PersonAvatar, personHandlers } from './People';
import { pttKeyLabel } from './VoiceSettings';
import { GifPicker, StickerPicker } from './Pictures';
import { locale, t, tn } from '../i18n';
import { LinkPreview, previewableLink } from './LinkPreview';
import { ExploreView } from './Explore';

const decryptedUrls = new Map<string, Promise<string>>();

/** Nicks that can be mentioned in a room (highlighted in messages). */
function mentionNicks(room: string): string[] {
  const meta = store.rooms.get(room);
  return [...new Set([...(meta?.occupants ?? []).map((o) => o.nick), ...(meta?.members ?? []).map((m) => localPart(m.jid))])];
}

/** aesgcm:// links (encrypted files): downloaded, decrypted and shown from memory. */
function useFileUrl(a: Attachment): { url: string | null; error: string } {
  const enc = isAesgcmUrl(a.url);
  const [state, setState] = useState<{ url: string | null; error: string }>({ url: enc ? null : a.url, error: '' });
  useEffect(() => {
    if (!enc) return setState({ url: a.url, error: '' });
    let p = decryptedUrls.get(a.url);
    if (!p) {
      p = decryptAesgcmUrl(a.url, a.mediaType).then((b) => URL.createObjectURL(b));
      decryptedUrls.set(a.url, p);
      p.catch(() => decryptedUrls.delete(a.url));
    }
    let live = true;
    p.then((url) => live && setState({ url, error: '' }), (e) => live && setState({ url: null, error: String(e?.message ?? e) }));
    return () => {
      live = false;
    };
  }, [a.url]);
  return state;
}

function AttachmentView({ a }: { a: Attachment }) {
  const { url, error } = useFileUrl(a);
  if (!url) {
    return (
      <span className="att-file">
        <Icon name="lock" size={24} />
        <span className="conv-text"><span className="conv-title">{a.name}</span><span className="conv-sub">{error ? t("Fichier chiffré illisible : ") + error : t("Déchiffrement…")}</span></span>
      </span>
    );
  }
  a = { ...a, url };
  const mt = a.mediaType;
  if (typeof location !== 'undefined' && a.url.startsWith(location.origin + '/emojis/')) {
    return <img className="sticker" src={a.url} alt={a.name} title={a.name} loading="lazy" />;
  }
  if (mt.startsWith('image/') && mt !== 'image/svg+xml') {
    const w = a.width && a.height ? Math.min(400, a.width) : undefined;
    const h = w && a.width && a.height ? Math.round((w * a.height) / a.width) : undefined;
    return (
      <a href={a.url} target="_blank" rel="noopener noreferrer" className="att-image">
        <img src={a.url} alt={a.name} loading="lazy" width={w} height={h} />
      </a>
    );
  }
  if (mt.startsWith('video/')) return <video className="att-video" src={a.url} controls preload="metadata" />;
  if (mt.startsWith('audio/')) return <audio className="att-audio" src={a.url} controls preload="metadata" />;
  return (
    <a className="att-file" href={a.url} target="_blank" rel="noopener noreferrer" download={a.name}>
      <Icon name="file" size={32} />
      <span className="conv-text"><span className="conv-title">{a.name}</span><span className="conv-sub">{a.size ? formatSize(a.size) : ''}</span></span>
      <Icon name="download" />
    </a>
  );
}

function Reactions({ c, m }: { c: Conversation; m: UIMessage }) {
  const entries = Object.entries(m.reactions ?? {}).filter(([, who]) => who.length);
  if (!entries.length) return null;
  const me = store.myReactionKey(c);
  const names = (who: string[]) => who.map((w) => (w.includes('@') ? store.displayName(w) : w)).join(', ');
  return (
    <div className="reactions">
      {entries.map(([e, who]) => (
        <button key={e} className={'reaction' + (who.includes(me) ? ' mine' : '')} onClick={() => store.toggleReaction(c.key, m, e)}
          title={(who.length > 1 ? t("{names} ont réagi avec {e}", { names: names(who), e }) : t("{names} a réagi avec {e}", { names: names(who), e }))} aria-label={t("Réaction {e}, {length}", { e, length: who.length })} aria-pressed={who.includes(me)}>
          <span className="reaction-emoji">{e}</span><span className="reaction-count">{who.length}</span>
        </button>
      ))}
    </div>
  );
}

/** Hover toolbar of a message: quick reactions, the full picker, reply, edit, delete. */
function MessageTools({ c, m }: { c: Conversation; m: UIMessage }) {
  const [open, setOpen] = useState(false);
  if (m.pending || m.retracted || (c.kind === 'room' ? !m.stanzaId && !m.id : !m.id)) return null;
  const canReply = c.kind === 'room' ? !!m.stanzaId : !!m.id;
  const del = () => {
    store.modal = { kind: 'deleteMessage', data: { key: c.key, msg: m } };
    store.bump();
  };
  return (
    <div className={'msg-tools' + (open ? ' open' : '')}>
      {QUICK_REACTIONS.slice(0, 4).map((e) => (
        <button key={e} className="tool-emoji" onClick={() => store.toggleReaction(c.key, m, e)} aria-label={t("Réagir avec {e}", { e })} title={t("Réagir avec {e}", { e })}>{e}</button>
      ))}
      <button className="icon-btn small" onClick={() => setOpen(!open)} aria-label={t("Ajouter une réaction")} title={t("Ajouter une réaction")}><Icon name="smile" size={18} /></button>
      {canReply ? <button className="icon-btn small" onClick={() => store.startReply(c.key, m)} aria-label={t("Répondre")} title={t("Répondre")}><Icon name="reply" size={18} /></button> : null}
      {store.threadId(c, m) && !m.thread && !m.poll ? <button className="icon-btn small" onClick={() => store.openThread(c.key, m)} aria-label={t("Répondre dans un fil")} title={t("Répondre dans un fil")}><Icon name="chat" size={18} /></button> : null}
      {c.kind === 'room' && m.stanzaId && store.isModerator(c.jid) || (c.kind === 'room' && m.stanzaId && ['owner', 'admin'].includes(store.rooms.get(c.jid)?.affiliation ?? '')) ? (
        <button className="icon-btn small" onClick={() => void store.pinMessage(c.key, m, !store.isPinned(c, m))} aria-label={store.isPinned(c, m) ? t("Désépingler") : t("Épingler")} title={store.isPinned(c, m) ? t("Désépingler") : t("Épingler")}><Icon name="pin" size={18} /></button>
      ) : null}
      {store.canEdit(c, m) ? <button className="icon-btn small" onClick={() => store.startEdit(c.key, m)} aria-label={t("Modifier")} title={t("Modifier")}><Icon name="edit" size={18} /></button> : null}
      {store.canDelete(c, m) ? <button className="icon-btn small danger" onClick={del} aria-label={t("Supprimer")} title={m.outgoing ? t("Supprimer") : t("Supprimer (modération)")}><Icon name="trash" size={18} /></button> : null}
      {c.kind === 'room' && !m.outgoing && m.stanzaId ? <button className="icon-btn small" onClick={() => (store.modal = { kind: 'report', data: { key: c.key, msg: m } }, store.bump())} aria-label={t("Signaler")} title={t("Signaler aux administrateurs")}><Icon name="flag" size={18} /></button> : null}
      {open ? <EmojiPicker className="for-reaction" onPick={(e) => (store.toggleReaction(c.key, m, e), setOpen(false))} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** Quote of the message this one answers (click: show it). */
function ReplyQuote({ c, m }: { c: Conversation; m: UIMessage }) {
  if (!m.reply) return null;
  const target = store.findReplied(c, m.reply);
  const author = target ? (c.kind === 'room' ? target.author : store.displayName(target.authorJid)) : c.kind === 'room' ? m.reply.to.split('/').slice(1).join('/') : store.displayName(m.reply.to);
  const text = !target ? t("Message d’origine non chargé") : target.retracted ? t("Message supprimé") : target.attachment && target.body.trim() === target.attachment.url.trim() ? '📎 ' + target.attachment.name : target.body;
  return (
    <button className="reply-quote" onClick={() => target && void store.jumpTo(c.key, target)} title={t("Voir le message")}>
      <Icon name="reply" size={14} /><b>{author}</b><span>{text}</span>
    </button>
  );
}

function MessageList({ c, thread }: { c: Conversation; thread?: string }) {
  const room = c.kind === 'room' ? c.jid : undefined;
  // 1:1: "Lu" on my last message the other person saw; rooms: who stopped reading where
  let lastReadOut = '';
  if (c.kind === 'dm' && c.peerRead) {
    const i = c.messages.findIndex((m) => m.id === c.peerRead);
    for (let k = i; k >= 0; k--) if (c.messages[k].outgoing) {
      lastReadOut = c.messages[k].key;
      break;
    }
    // a later message of mine not read yet: "Lu" stays on the read one only
  }
  const seenBy = new Map<string, { nick: string; jid: string }[]>();
  for (const r of Object.values(c.readBy ?? {})) {
    if (r.jid === store.me) continue;
    seenBy.set(r.id, [...(seenBy.get(r.id) ?? []), r]);
  }
  const ref = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const prevHeight = useRef(0);
  // rooms: messages of blocked people are folded (one click shows them)
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const prevFirst = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = c.messages[0]?.key;
    if (prevFirst.current && first !== prevFirst.current && !stick.current) {
      el.scrollTop += el.scrollHeight - prevHeight.current; // older messages prepended: keep position
    } else if (stick.current) el.scrollTop = el.scrollHeight;
    prevFirst.current = first;
    prevHeight.current = el.scrollHeight;
  });
  useEffect(() => {
    stick.current = true;
    prevFirst.current = undefined;
  }, [c.key]);
  useEffect(() => {
    if (!store.flash) return;
    const el = ref.current?.querySelector(`[data-key="${store.flash}"]`);
    if (el) {
      stick.current = false;
      el.scrollIntoView({ block: 'center' });
    }
  }, [store.flash]);

  const onScroll = () => {
    const el = ref.current!;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    if (!thread && el.scrollTop < 80 && !c.complete && !c.loading) void store.loadHistory(c.key, true);
  };

  // threads: in the conversation, the answers are shown under their first message;
  // in the thread panel, only the first message and its answers
  const roots = new Set(c.messages.map((m) => store.threadId(c, m)).filter(Boolean) as string[]);
  const answers = new Map<string, UIMessage[]>();
  for (const m of c.messages) if (m.thread && roots.has(m.thread)) answers.set(m.thread, [...(answers.get(m.thread) ?? []), m]);
  const shown = thread ? c.messages.filter((m) => m.thread === thread || store.threadId(c, m) === thread) : c.messages.filter((m) => !(m.thread && roots.has(m.thread)));
  const rows: any[] = [];
  let prev: UIMessage | null = null;
  for (const m of shown) {
    const newDay = !prev || prev.stamp.toDateString() !== m.stamp.toDateString();
    if (newDay) rows.push(<div key={'d' + m.key} className="day-sep"><span>{m.stamp.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span></div>);
    const grouped = !!prev && !newDay && prev.authorJid === m.authorJid && prev.author === m.author && m.stamp.getTime() - prev.stamp.getTime() < 5 * 60000;
    const onlyLink = m.attachment && m.body.trim() === m.attachment.url.trim();
    if (room && m.authorJid && !m.outgoing && store.isBlocked(m.authorJid) && !revealed.has(m.key)) {
      rows.push(
        <div key={m.key} className="msg blocked-msg" data-key={m.key}>
          <Icon name="ban" size={14} />{" "}{t("Message d’une personne bloquée")}{" "}
          <button className="link" onClick={() => setRevealed(new Set([...revealed, m.key]))}>{t("Afficher")}</button>
        </div>,
      );
      prev = null;
      continue;
    }
    rows.push(
      <div key={m.key} className={'msg' + (grouped ? ' grouped' : '') + (m.pending ? ' pending' : '') + (m.failed ? ' failed' : '') + (store.flash === m.key ? ' flash' : '') + (m.mention ? ' mention' : '') + (store.editing?.msg === m ? ' editing' : '')} data-key={m.key} data-id={m.id} data-encrypted={m.encrypted ? '1' : undefined}>
        {grouped ? <span className="msg-time-side">{m.stamp.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>
          : <span className="msg-avatar" {...personHandlers({ jid: m.authorJid, nick: room ? m.author : undefined, room }, true)}><PersonAvatar jid={m.authorJid} name={m.author} size={40} /></span>}
        <div className="msg-body">
          {!grouped ? (
            <div className="msg-head">
              {store.isPinned(c, m) ? <span className="pin-mark" title={t("Épinglé")}><Icon name="pin" size={12} /></span> : null}
              <span className="msg-author" role="button" tabIndex={0} {...personHandlers({ jid: m.authorJid, nick: room ? m.author : undefined, room }, true)}>
                {room ? m.author : store.displayName(m.authorJid)}
              </span>
              {room && m.bot ? <span className="bot-tag" title={t("Message d’un bot ou d’un webhook : {name}", { name: m.bot })}>{t("BOT")}</span> : null}
              <span className="msg-time">{formatTime(m.stamp)}</span>
              {m.encrypted ? <span className={'msg-lock' + (m.trust === 'undecided' || m.trust === 'untrusted' ? ' warn' : '')} title={m.trust === 'undecided' || m.trust === 'untrusted' ? t("Chiffré, appareil non approuvé") : t("Chiffré de bout en bout (OMEMO)")}><Icon name="lock" size={12} /></span> : null}
            </div>
          ) : null}
          {grouped && m.encrypted && (m.trust === 'undecided' || m.trust === 'untrusted') ? <span className="msg-lock warn" title={t("Chiffré, appareil non approuvé")}><Icon name="lock" size={12} /></span> : null}
          <ReplyQuote c={c} m={m} />
          {m.retracted ? <div className="msg-text retracted"><Icon name="trash" size={14} /> {m.retracted.by ? t("Message supprimé par la modération{0}", { 0: m.retracted.reason ? ' : ' + m.retracted.reason : '' }) : t("Message supprimé")}</div> : null}
          {m.poll ? <PollView c={c} m={m} /> : null}
          {m.body && !onlyLink && !m.poll ? <div className={'msg-text' + (isEmojiOnly(m.body) || isCustomEmojiOnly(m.body) ? ' jumbo' : '')}><RichText text={m.body} mentions={room ? mentionNicks(room) : undefined} />{m.edited ? <span className="edited" title={m.editStamp ? t("Modifié le ") + m.editStamp.toLocaleString(locale()) : t("Modifié")}>{" "}{t("(modifié)")}</span> : null}</div> : null}
          {m.attachment ? <AttachmentView a={m.attachment} /> : null}
          {previewableLink(m) ? <LinkPreview url={previewableLink(m)} /> : null}
          <Reactions c={c} m={m} />
          {!thread && answers.get(store.threadId(c, m) ?? '')?.length ? (() => {
            const list = answers.get(store.threadId(c, m)!)!;
            return (
              <button className="thread-summary" onClick={() => store.openThread(c.key, m)}>
                <Icon name="chat" size={14} />{" "}{tn("{n} réponse", "{n} réponses", { n: list.length })}
                <span className="muted small">{" "}{t("· dernière {0}", { 0: formatTime(list[list.length - 1].stamp) })}</span>
              </button>
            );
          })() : null}
          {m.outgoing && c.kind === 'dm' && m.key === lastReadOut ? <span className="read-mark" title={t("Lu")}>{t("Lu")}</span>
            : m.outgoing && c.kind === 'dm' && m.delivered ? <span className="delivered" title={t("Reçu")}><Icon name="check" size={12} /></span> : null}
        </div>
        {!m.failed ? <MessageTools c={c} m={m} /> : null}
        {room && m.stanzaId && seenBy.get(m.stanzaId)?.length ? (
          <div className="seen-by" title={t("Vu par ") + seenBy.get(m.stanzaId)!.map((r) => r.nick || r.jid.split('@')[0]).join(', ')}>
            {seenBy.get(m.stanzaId)!.slice(0, 8).map((r) => <PersonAvatar key={r.jid || r.nick} jid={r.jid} name={r.nick || r.jid.split('@')[0]} size={16} />)}
            {seenBy.get(m.stanzaId)!.length > 8 ? <span className="small muted">+{seenBy.get(m.stanzaId)!.length - 8}</span> : null}
          </div>
        ) : null}
      </div>,
    );
    prev = m;
  }

  return (
    <div className="messages" ref={ref} onScroll={onScroll} aria-live="polite">
      {c.loading ? <div className="loading">{t("Chargement de l’historique…")}</div> : null}
      {c.complete && c.historyLoaded ? <div className="conv-start">{t("C’est le début de la conversation.")}</div> : null}
      {rows}
    </div>
  );
}

/** Poll: options with their votes; click to vote (again to withdraw). */
function PollView({ c, m }: { c: Conversation; m: UIMessage }) {
  const p = m.poll!;
  useEffect(() => {
    if (m.stanzaId) void store.loadPollResults(c.key, m);
  }, [m.stanzaId]);
  const r = m.stanzaId ? store.pollResults.get(m.stanzaId) : undefined;
  const meKey = store.me;
  const mine = new Set(r?.options.filter((o) => o.voters.some((v) => v.jid === meKey)).map((o) => o.id) ?? []);
  const total = Math.max(1, r?.options.reduce((a, o) => a + o.count, 0) ?? 0);
  const canClose = !r?.closed && (m.outgoing || ['owner', 'admin'].includes(store.rooms.get(c.jid)?.affiliation ?? ''));
  const pick = (id: string) => {
    if (!m.stanzaId || r?.closed) return;
    let next = new Set(mine);
    if (p.multiple) next.has(id) ? next.delete(id) : next.add(id);
    else next = next.has(id) ? new Set() : new Set([id]);
    void store.vote(c.key, m, [...next]);
  };
  return (
    <div className="poll" role="group" aria-label={t("Sondage : ") + p.question}>
      <div className="poll-q"><Icon name="signal" size={16} /> <b>{p.question}</b></div>
      <div className="poll-sub muted small">{p.multiple ? t("Plusieurs choix possibles") : t("Un seul choix")}{p.anonymous ? t(" · votes anonymes") : ''}{r?.closed ? t(" · sondage clos") : ''} · {tn("{n} votant", "{n} votants", { n: r?.voters ?? 0 })}</div>
      {p.options.map((o) => {
        const res = r?.options.find((x) => x.id === o.id);
        const n = res?.count ?? 0;
        return (
          <button key={o.id} className={'poll-opt' + (mine.has(o.id) ? ' mine' : '')} disabled={!m.stanzaId || r?.closed} onClick={() => pick(o.id)}
            aria-pressed={mine.has(o.id)} title={res?.voters.length ? res.voters.map((v) => v.nick || v.jid.split('@')[0]).join(', ') : undefined}>
            <span className="poll-fill" style={{ width: `${(n / total) * 100}%` }} />
            <span className="poll-label">{mine.has(o.id) ? <Icon name="check" size={14} /> : null} {o.text}</span>
            <span className="poll-count">{n} · {Math.round((n / total) * 100)} %</span>
          </button>
        );
      })}
      {canClose && m.stanzaId ? <button className="small-btn" onClick={() => void store.closePoll(c.key, m)}>{t("Clore le sondage")}</button> : null}
    </div>
  );
}

/** Thread beside the conversation: its first message, the answers, and a composer. */
export function ThreadPanel() {
  const th = store.threadView;
  if (!th || th.key !== store.active) return null;
  const c = store.conv(th.key);
  return (
    <aside className="search-panel thread-panel" aria-label={t("Fil de discussion")}>
      <div className="search-head">
        <h3>{t("Fil de discussion")}</h3>
        <button className="icon-btn small" onClick={() => store.closeThread()} aria-label={t("Fermer le fil")}><Icon name="x" size={16} /></button>
      </div>
      <MessageList c={c} thread={th.root} />
      <Composer c={c} placeholder={t("Répondre dans le fil")} thread={th.root} />
    </aside>
  );
}

/** Pinned messages of a room. */
export function PinsPanel() {
  const key = store.pinsView;
  if (!key || key !== store.active) return null;
  const c = store.conv(key);
  const mod = store.isModerator(c.jid) || ['owner', 'admin'].includes(store.rooms.get(c.jid)?.affiliation ?? '');
  return (
    <aside className="search-panel" aria-label={t("Messages épinglés")}>
      <div className="search-head">
        <h3>{t("Messages épinglés")}</h3>
        <button className="icon-btn small" onClick={() => store.togglePins(key)} aria-label={t("Fermer")}><Icon name="x" size={16} /></button>
      </div>
      <div className="search-results">
        {(c.pins ?? []).map((m) => (
          <div key={m.key} className="search-result pinned" role="listitem">
            <button className="pin-open" onClick={() => void store.jumpTo(key, m)}>
              <span className="search-meta"><b>{m.author}</b> · {m.stamp.toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              <span className="search-text">{m.attachment && !m.body.trim() ? '📎 ' + m.attachment.name : m.body}</span>
            </button>
            {mod ? <button className="small-btn" onClick={() => void store.pinMessage(key, m, false)}>{t("Désépingler")}</button> : null}
          </div>
        ))}
        {c.pins && !c.pins.length ? <p className="muted">{t("Aucun message épinglé.")}{mod ? t(" Survole un message et clique sur l’épingle.") : ''}</p> : null}
      </div>
    </aside>
  );
}

/** "alice écrit…" under the messages. */
function TypingLine({ c }: { c: Conversation }) {
  const names = [...(c.typing?.entries() ?? [])].filter(([, until]) => until > Date.now()).map(([n]) => n);
  if (!names.length) return <div className="typing-line" aria-hidden="true" />;
  const text = names.length === 1 ? t("{0} écrit…", { 0: names[0] }) : names.length <= 3 ? t("{0} et {1} écrivent…", { 0: names.slice(0, -1).join(', '), 1: names[names.length - 1] }) : t("Plusieurs personnes écrivent…");
  return <div className="typing-line" role="status"><span className="typing-dots"><i /><i /><i /></span> {text}</div>;
}

function Composer({ c, placeholder, thread }: { c: Conversation; placeholder: string; thread?: string }) {
  const [text, setText] = useState('');
  const [emoji, setEmoji] = useState(false);
  const [pics, setPics] = useState<'' | 'gif' | 'sticker'>('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const uploads = store.uploads.filter((u) => u.conv === c.key);
  useEffect(() => {
    setText('');
    area.current?.focus();
  }, [c.key]);
  const [mention, setMention] = useState<{ start: number; query: string; index: number } | null>(null);
  useEffect(() => {
    const d = store.draft;
    if (d && d.conv === c.key) {
      store.draft = null;
      setText((t: string) => (d.replace ? d.text : (t ? t.replace(/\s*$/, ' ') : '') + d.text));
      setTimeout(() => {
        const ta = area.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
        ta.style.height = 'auto';
        ta.style.height = Math.min(200, ta.scrollHeight) + 'px';
      }, 0);
    }
  });
  const send = () => {
    if (!text.trim()) return;
    store.send(c.key, text, undefined, { thread });
    setText('');
    setMention(null);
    if (area.current) area.current.style.height = 'auto';
  };
  // @mentions: suggestions while typing "@ni…" in a room
  const candidates = (() => {
    if (!mention || c.kind !== 'room') return [];
    const q = mention.query.toLowerCase();
    return mentionNicks(c.jid).filter((n) => n !== store.rooms.get(c.jid)?.nick && n.toLowerCase().startsWith(q)).sort().slice(0, 8);
  })();
  const updateMention = (value: string, caret: number) => {
    if (c.kind !== 'room') return;
    const m = /(^|\s)@([\p{L}\p{N}_.\-]*)$/u.exec(value.slice(0, caret));
    setMention(m ? { start: caret - m[2].length - 1, query: m[2], index: 0 } : null);
  };
  const pickMention = (nick: string) => {
    if (!mention) return;
    const caret = mention.start + 1 + mention.query.length;
    const next = text.slice(0, mention.start) + '@' + nick + ' ' + text.slice(caret);
    setText(next);
    setMention(null);
    const pos = mention.start + nick.length + 2;
    setTimeout(() => (area.current?.focus(), area.current?.setSelectionRange(pos, pos)), 0);
  };
  // "/commande": the bots of the server usable in this room
  const commands = c.kind === 'room' && /^\/[a-z0-9_-]*$/i.test(text) && !store.encryptionOn(c.key)
    ? store.commandsFor(c.jid).filter((k) => k.trigger.startsWith(text.slice(1).toLowerCase())).slice(0, 8) : [];
  const visitor = c.kind === 'room' && store.myRole(c.jid) === 'visitor';
  const replying = !thread && store.replying?.key === c.key ? store.replying.msg : null;
  const editing = !thread && store.editing?.key === c.key ? store.editing.msg : null;
  const onPaste = (e: ClipboardEvent) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      void store.sendFiles(c.key, files);
    }
  };
  if (c.kind === 'room' && !store.roomCan(c.jid, 'send')) {
    return (
      <div className="composer-wrap">
        <div className="composer readonly" role="status"><Icon name="ban" size={18} /> {t("Vous n’avez pas la permission d’écrire dans ce salon.")}</div>
      </div>
    );
  }
  if (visitor) {
    const meta = store.rooms.get(c.jid);
    return (
      <div className="composer-wrap">
        <div className="composer readonly" role="status"><Icon name="micOff" size={18} /> {meta?.moderated && meta.affiliation === 'none' ? t("Seuls les membres écrivent dans ce salon : demande à un modérateur.") : t("Un modérateur t’a retiré la parole dans ce salon.")}</div>
      </div>
    );
  }
  return (
    <div className="composer-wrap">
      {uploads.map((u) => (
        <div key={u.id} className="upload-row">
          <Icon name="file" size={18} />
          <span className="upload-name">{u.name}</span>
          <progress value={u.sent} max={u.total || 1} />
          <span className="muted small">{Math.round((u.sent / (u.total || 1)) * 100)} %</span>
          <button className="icon-btn small" onClick={() => u.abort.abort()} aria-label={t("Annuler l’envoi")}><Icon name="x" size={16} /></button>
        </div>
      ))}
      {replying || editing ? (
        <div className="compose-bar" role="status">
          <Icon name={editing ? 'edit' : 'reply'} size={16} />
          {editing ? <span>{t("Modification du message")}</span>
            : <span>{t("Réponse à")}{" "}<b>{c.kind === 'room' ? replying!.author : store.displayName(replying!.authorJid)}</b> : <span className="muted">{replying!.retracted ? t("message supprimé") : replying!.body.slice(0, 120)}</span></span>}
          <span className="muted small">{t("Échap pour annuler")}</span>
          <button className="icon-btn small" onClick={() => store.cancelCompose()} aria-label={editing ? t("Annuler la modification") : t("Annuler la réponse")}><Icon name="x" size={16} /></button>
        </div>
      ) : null}
      {commands.length && !candidates.length ? (
        <div className="mention-list" role="listbox" aria-label={t("Commandes")}>
          {commands.map((k) => (
            <button key={k.trigger} role="option" aria-selected={false} onMouseDown={(e: any) => (e.preventDefault(), setText('/' + k.trigger + ' '), area.current?.focus())}>
              <b>/{k.trigger}</b>{" "}<span className="muted small">{k.description || k.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      {candidates.length ? (
        <div className="mention-list" role="listbox" aria-label={t("Mentionner")}>
          {candidates.map((n, i) => (
            <button key={n} role="option" aria-selected={i === mention!.index} className={i === mention!.index ? 'on' : ''} onMouseDown={(e: any) => (e.preventDefault(), pickMention(n))}>
              <PersonAvatar jid={store.rooms.get(c.jid)?.occupants.find((o) => o.nick === n)?.jid ?? ''} name={n} size={20} /> @{n}
            </button>
          ))}
        </div>
      ) : null}
      <div className="composer">
        {c.kind !== 'room' || store.roomCan(c.jid, 'attach') ? <button className="icon-btn" onClick={() => fileRef.current?.click()} aria-label={t("Joindre un fichier")} title={t("Joindre un fichier")}><Icon name="clip" /></button> : null}
        <input ref={fileRef} type="file" multiple hidden onChange={(e: any) => {
          void store.sendFiles(c.key, [...e.target.files]);
          e.target.value = '';
        }} />
        <textarea ref={area} rows={1} value={text} placeholder={placeholder} aria-label={t("Message")}
          onInput={(e: any) => {
            setText(e.target.value);
            store.typingInput(c.key, !e.target.value.trim());
            updateMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
            e.target.style.height = 'auto';
            e.target.style.height = Math.min(200, e.target.scrollHeight) + 'px';
          }}
          onBlur={() => setTimeout(() => setMention(null), 150)}
          onPaste={onPaste}
          onKeyDown={(e: KeyboardEvent) => {
            if (candidates.length && mention) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const d = e.key === 'ArrowDown' ? 1 : -1;
                setMention({ ...mention, index: (mention.index + d + candidates.length) % candidates.length });
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                pickMention(candidates[mention.index] ?? candidates[0]);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setMention(null);
                return;
              }
            }
            if (e.key === 'Escape' && (store.replying || store.editing)) {
              e.preventDefault();
              store.cancelCompose();
              return;
            }
            if (e.key === 'ArrowUp' && !text) {
              e.preventDefault();
              store.editLast(c.key);
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !(e as any).isComposing) {
              e.preventDefault();
              send();
            }
          }} />
        {c.kind === 'room' && !thread ? (
          <button className="icon-btn" onClick={() => (store.modal = { kind: 'poll', data: c.key }, store.bump())} aria-label={t("Créer un sondage")} title={t("Créer un sondage")}><Icon name="signal" /></button>
        ) : null}
        {store.gifEnabled ? (
          <span className="emoji-anchor">
            <button className={'icon-btn' + (pics === 'gif' ? ' on' : '')} onClick={() => setPics(pics === 'gif' ? '' : 'gif')} aria-label="GIF" title="GIF"><Icon name="gif" /></button>
            {pics === 'gif' ? <GifPicker onClose={() => setPics('')} onPick={(g) => (store.sendPicture(c.key, g.url, (g.title || 'GIF') + '.gif', g), setPics(''))} /> : null}
          </span>
        ) : null}
        {store.stickerPacks.some((p) => p.items.length) ? (
          <span className="emoji-anchor">
            <button className={'icon-btn' + (pics === 'sticker' ? ' on' : '')} onClick={() => setPics(pics === 'sticker' ? '' : 'sticker')} aria-label={t("Autocollants")} title={t("Autocollants")}><Icon name="sticker" /></button>
            {pics === 'sticker' ? <StickerPicker onClose={() => setPics('')} onPick={(url, name) => (store.sendPicture(c.key, url, name), setPics(''))} /> : null}
          </span>
        ) : null}
        <span className="emoji-anchor">
          <button className={'icon-btn' + (emoji ? ' on' : '')} onClick={() => setEmoji(!emoji)} aria-label={t("Émojis")} title={t("Émojis")}><Icon name="smile" /></button>
          {emoji ? <EmojiPicker className="for-composer" onClose={() => setEmoji(false)} onPick={(e) => {
            const ta = area.current;
            const at = ta ? ta.selectionStart ?? text.length : text.length;
            setText(text.slice(0, at) + e + text.slice(at));
            setTimeout(() => {
              ta?.focus();
              ta?.setSelectionRange(at + e.length, at + e.length);
            }, 0);
          }} /> : null}
        </span>
        <button className="icon-btn send" onClick={send} disabled={!text.trim()} aria-label={editing ? t("Enregistrer la modification") : t("Envoyer")}><Icon name={editing ? 'check' : 'send'} /></button>
      </div>
    </div>
  );
}

function CallView() {
  const call = store.call!;
  const remoteVideo = call.remoteStream.getVideoTracks().length > 0;
  const name = store.displayName(call.peerBare);
  const stateLabel: Record<string, string> = { proposing: t("Appel en cours…"), ringing: t("Sonnerie…"), connecting: t("Connexion…"), active: t("En communication"), ended: t("Terminé") };
  return (
    <div className={'call-view' + (call.video ? ' with-video' : '')}>
      <div className="call-stage">
        {remoteVideo ? <StreamVideo stream={call.remoteStream} className="remote-video" /> : (
          <div className="call-avatar">
            <Avatar name={name} id={call.peerBare} size={96} />
            <StreamVideo stream={call.remoteStream} className="hidden-media" />
          </div>
        )}
        {call.screenOn && call.screenTrack ? <StreamVideo stream={call.screenTrack} muted className="local-video" />
          : call.localStream?.getVideoTracks().length ? <StreamVideo stream={call.localStream} muted mirror={store.voicePrefs.mirror} className="local-video" /> : null}
        <div className="call-state">{name} — {stateLabel[call.state]}</div>
      </div>
      <div className="call-ctrls">
        <button className={'round-btn' + (call.isMuted('audio') ? ' danger' : '')} onClick={() => (call.setMuted('audio', !call.isMuted('audio')), store.bump())} aria-label={t("Micro")}>
          <Icon name={call.isMuted('audio') ? 'micOff' : 'mic'} />
        </button>
        {call.video ? (
          <button className={'round-btn' + (call.isMuted('video') ? ' danger' : '')} onClick={() => (call.setMuted('video', !call.isMuted('video')), store.bump())} aria-label={t("Caméra")}>
            <Icon name={call.isMuted('video') ? 'videoOff' : 'video'} />
          </button>
        ) : null}
        {call.video ? (
          <button className={'round-btn' + (call.screenOn ? ' on' : '')} onClick={() => void store.toggleScreen('call')} aria-label={call.screenOn ? t("Arrêter le partage d’écran") : t("Partager l’écran")} title={call.screenOn ? t("Arrêter le partage d’écran") : t("Partager l’écran")}>
            <Icon name="screen" />
          </button>
        ) : null}
        <button className="round-btn" onClick={() => (store.modal = { kind: 'voice' }, store.bump())} aria-label={t("Voix et vidéo")} title={t("Voix et vidéo")}><Icon name="gear" /></button>
        <button className="round-btn hang" onClick={() => call.hangup()} aria-label={t("Raccrocher")}><Icon name="hangup" /></button>
      </div>
    </div>
  );
}

function VoiceGrid({ room, big }: { room: string; big?: boolean }) {
  const gc = store.groupCall;
  if (!gc || gc.room !== room) return null;
  const peers = [...gc.peers.values()];
  const meta = store.rooms.get(room);
  return (
    <div className={'voice-grid' + (big ? ' big' : '')} data-count={peers.length + 1}>
      <div className={'tile' + (gc.speaking ? ' speaking' : '') + ((gc as any).screenOn ? ' screen' : '')}>
        {(gc as any).screenOn && (gc as any).screenTrack ? <StreamVideo stream={(gc as any).screenTrack} muted className="tile-video contain" />
          : gc.videoOn && gc.localStream ? <StreamVideo stream={gc.localStream} muted mirror={store.voicePrefs.mirror} className="tile-video" /> : <PersonAvatar jid={store.me} name={meta?.nick ?? store.myNick()} size={64} />}
        <span className="tile-name">{t("{nick} (vous)", { nick: meta?.nick ?? store.myNick() })}{(gc as any).screenOn ? t(" — partage d’écran") : ''}{!gc.audioOn ? ' 🔇' : ''}</span>
      </div>
      {peers.map((p) => (
        <div key={p.id} className={'tile' + (p.speaking ? ' speaking' : '') + (p.screen ? ' screen' : '')} data-nick={p.nick} {...personHandlers({ jid: p.jid, nick: p.nick, room })}>
          {p.video && p.canvas ? <NodeSlot node={p.canvas} className="tile-canvas" />
            : p.video && (p as any).stream ? <StreamVideo stream={(p as any).stream} className="tile-video" />
            : <PersonAvatar jid={p.jid} name={p.nick} size={64} />}
          <span className="tile-name">{(store.group.hands.get(room) ?? []).some((h) => h.jid === p.jid) ? '✋ ' : ''}{p.nick}{p.screen ? t(" — partage d’écran") : ''}{!p.audio ? ' 🔇' : ''}{p.canSpeak === false ? t(" · auditeur") : ''}{store.volumes[p.jid || p.nick] !== undefined && store.volumes[p.jid || p.nick] !== 1 ? ` · ${Math.round(store.volumes[p.jid || p.nick] * 100)} %` : ''}</span>
          {p.screen ? <span className="live-tag tile-live">{t("EN DIRECT")}</span> : null}
        </div>
      ))}
    </div>
  );
}

/** Stage rooms, for moderators: raised hands, and the people who have been given the floor. */
function StageQueue({ room }: { room: string }) {
  const hands = store.group.hands.get(room) ?? [];
  const inside = store.roomCalls.get(room) ?? [];
  const meta = store.rooms.get(room);
  const staff = (jid: string) => meta?.occupants.some((o) => o.jid === jid && o.role === 'moderator');
  const speakers = inside.filter((p) => p.canSpeak && p.jid && p.jid !== store.me && !staff(p.jid));
  return (
    <div className="stage-queue" aria-label={t("Demandes de parole")}>
      <h3>{tn("{n} main levée", "{n} mains levées", { n: hands.length })}</h3>
      {hands.map((h) => (
        <div key={h.jid} className="stage-row" data-jid={h.jid}>
          <span>✋ {h.nick}</span>
          <button className="small-btn primary" onClick={() => void store.setSpeaker(room, h.jid, true)}>{t("Donner la parole")}</button>
          <button className="small-btn" onClick={() => void store.setSpeaker(room, h.jid, false)}>{t("Refuser")}</button>
        </div>
      ))}
      {speakers.length ? <h3>{t("Ont la parole")}</h3> : null}
      {speakers.map((p) => (
        <div key={p.jid} className="stage-row" data-jid={p.jid}>
          <span>🎙️ {p.nick}</span>
          <button className="small-btn" onClick={() => void store.setSpeaker(room, p.jid, false)}>{t("Retirer la parole")}</button>
        </div>
      ))}
    </div>
  );
}

/** Main area of a voice channel, the participants, and a button to join. */
function VoiceChannelView({ c, title }: { c: Conversation; title: string }) {
  const room = store.rooms.get(c.jid);
  const gc = store.groupCall?.room === c.jid ? store.groupCall : null;
  const joining = store.joiningVoiceRoom === c.jid;
  const inside = store.roomCalls.get(c.jid) ?? [];
  return (
    <main className={'chat voice-view' + (store.voiceChat ? ' with-chat' : '')} aria-label={title}>
      <header className="chat-head">
        <button className="icon-btn mobile-only" onClick={() => (store.mobileChat = false, store.bump())} aria-label={t("Retour")}><Icon name="back" /></button>
        <Icon name="speaker" />
        <h2 className="chat-title">{title}</h2>
        <span className="chat-topic">{room?.subject || room?.desc}</span>
        <div className="chat-actions">
          <button className={'icon-btn' + (store.voiceChat ? ' on' : '')} onClick={() => (store.voiceChat = !store.voiceChat, store.bump())} aria-pressed={store.voiceChat}
            title={t("Discussion du salon")} aria-label={t("Afficher la discussion")}><Icon name="chat" />{c.unread ? <span className="badge">{c.unread}</span> : null}</button>
          <button className="icon-btn" onClick={() => (store.modal = { kind: 'roomSettings', data: c.jid }, store.bump())} title={t("Paramètres du salon")} aria-label={t("Paramètres du salon")}><Icon name="gear" /></button>
        </div>
      </header>
      <div className="voice-body">
        <section className="voice-stage">
          {gc ? (
            <>
              <VoiceGrid room={c.jid} big />
              {(gc as any).canSpeak === false && room?.voiceSpeak === 'stage' ? (
                <p className="listener-note" role="status"><Icon name="micOff" size={16} />{" "}{store.handRaised(c.jid) ? t("Main levée : attendez qu’un modérateur vous donne la parole.") : t("Salon de conférence : levez la main pour demander la parole.")}{" "}
                  <button className="small-btn" name="raise-hand" aria-pressed={store.handRaised(c.jid)} onClick={() => void store.raiseHand(c.jid, !store.handRaised(c.jid))}>✋ {store.handRaised(c.jid) ? t("Baisser la main") : t("Lever la main")}</button>
                </p>
              ) : (gc as any).canSpeak === false ? <p className="listener-note" role="status"><Icon name="micOff" size={16} />{" "}{t("Tu écoutes : la parole est réservée")}{" "}{room?.voiceSpeak === 'members' ? t("aux membres du salon") : t("aux personnes non muettes")}.</p> : null}
              {room?.voiceSpeak === 'stage' && (store.isModerator(c.jid) || room.affiliation === 'owner' || room.affiliation === 'admin') ? <StageQueue room={c.jid} /> : null}
              {store.voicePrefs.mode === 'ptt' && (gc as any).canSpeak !== false ? (
                <button className={'ptt-btn' + (store.pttDown ? ' on' : '')} onPointerDown={(e: any) => (e.currentTarget.setPointerCapture?.(e.pointerId), store.setPtt(true))}
                  onPointerUp={() => store.setPtt(false)} onPointerCancel={() => store.setPtt(false)} aria-pressed={store.pttDown}>
                  <Icon name="ptt" size={18} /> {store.pttDown ? t("Tu parles…") : t("Maintenir pour parler (ou la touche {0})", { 0: pttKeyLabel() })}
                </button>
              ) : null}
              <div className="stage-ctrls">
                <button disabled={(gc as any).canSpeak === false} className={'round-btn' + (!gc.audioOn && store.voicePrefs.mode !== 'ptt' ? ' danger' : '')} onClick={() => void store.toggleMute()} aria-label={gc.audioOn ? t("Couper le micro") : t("Rétablir le micro")} title={gc.audioOn ? t("Couper le micro") : t("Rétablir le micro")}>
                  <Icon name={gc.audioOn ? 'mic' : 'micOff'} />
                </button>
                <button className={'round-btn' + (gc.videoOn && !(gc as any).screenOn ? ' on' : '')} onClick={() => void gc.setMuted('video', gc.videoOn && !(gc as any).screenOn).then(() => store.bump())} aria-label={gc.videoOn && !(gc as any).screenOn ? t("Couper la caméra") : t("Activer la caméra")} title={t("Caméra")}>
                  <Icon name={gc.videoOn && !(gc as any).screenOn ? 'video' : 'videoOff'} />
                </button>
                <button className="round-btn" onClick={() => (store.modal = { kind: 'voice' }, store.bump())} aria-label={t("Voix et vidéo")} title={t("Voix et vidéo")}><Icon name="gear" /></button>
                <button disabled={(gc as any).canSpeak === false} className={'round-btn' + ((gc as any).screenOn ? ' on' : '')} onClick={() => void store.toggleScreen()} aria-label={(gc as any).screenOn ? t("Arrêter le partage d’écran") : t("Partager l’écran")} title={(gc as any).screenOn ? t("Arrêter le partage d’écran") : t("Partager l’écran")}>
                  <Icon name="screen" />
                </button>
                <button className={'round-btn' + (store.selfDeaf ? ' danger' : '')} onClick={() => void store.toggleDeafen()} aria-label={store.selfDeaf ? t("Rétablir le son") : t("Mettre en sourdine")} title={t("Sourdine")}>
                  <Icon name={store.selfDeaf ? 'headphonesOff' : 'headphones'} />
                </button>
                <button className="round-btn hang" onClick={() => store.leaveVoice()} aria-label={t("Quitter le vocal")} title={t("Se déconnecter")}><Icon name="hangup" /></button>
              </div>
            </>
          ) : (
            <div className="voice-lobby">
              <div className="lobby-avatars">
                {inside.slice(0, 8).map((p) => <PersonAvatar key={p.nick} jid={p.jid} name={p.nick} size={72} />)}
                {!inside.length ? <span className="lobby-icon"><Icon name="speaker" size={48} /></span> : null}
              </div>
              <h2>{title}</h2>
              <p className="muted">
                {inside.length ? (() => {
                  const names = inside.map((p) => p.nick).slice(0, 4).join(', ');
                  if (inside.length > 4) return t("{names} et {n} autres sont dans le salon.", { names, n: inside.length - 4 });
                  return inside.length > 1 ? t("{names} sont dans le salon.", { names }) : t("{names} est dans le salon.", { names });
                })() : t("Personne n’est dans le salon pour l’instant.")}
              </p>
              <button className="primary big-btn" disabled={joining} onClick={() => void store.joinVoice(c.jid)}>{joining ? t("Connexion…") : t("Rejoindre le vocal")}</button>
            </div>
          )}
        </section>
        {store.voiceChat ? (
          <aside className="voice-chat" aria-label={t("Discussion de {title}", { title })}>
            <MessageList c={c} />
            <TypingLine c={c} />
            <Composer c={c} placeholder={t("Message dans {title}", { title })} />
          </aside>
        ) : null}
      </div>
    </main>
  );
}

export function Chat() {
  if (store.section === 'admin' && store.isAdmin) return <AdminView />;
  if (store.section === 'explore') return <ExploreView />;
  const key = store.active;
  if (!key && store.section === 'home') return <FriendsView />;
  if (!key) {
    return (
      <main className="chat empty-chat">
        <div className="welcome">
          <img src="/icons/icon-192.png" alt="" width={80} height={80} />
          <h2>{t("Bienvenue, {0} !", { 0: store.myNick() })}</h2>
          <p className="muted">{t("Choisis une conversation, ajoute un contact ou rejoins un salon.")}</p>
          <div className="welcome-actions">
            <button className="primary" onClick={() => (store.modal = { kind: 'contact' }, store.bump())}>{t("Ajouter un contact")}</button>
            <button className="secondary" onClick={() => store.showExplore()}>{t("Explorer les salons")}</button>
          </div>
        </div>
      </main>
    );
  }
  const c = store.conv(key);
  const isRoom = c.kind === 'room';
  const room = isRoom ? store.rooms.get(c.jid) : undefined;
  const title = isRoom ? room?.name ?? localPart(c.jid) : store.displayName(c.jid);
  const pres = !isRoom ? store.presence(c.jid) : null;
  if (room?.voice) return <VoiceChannelView c={c} title={title} />;
  const inCallHere = store.call && store.call.peerBare === c.jid;
  const inVoiceHere = store.groupCall?.room === c.jid;
  const encPossible = store.encPossible(c.key);
  const encOn = store.encryptionOn(c.key);
  const encButtons = encPossible ? (
    <>
      <button className={'icon-btn' + (encOn ? ' on enc-on' : '')} onClick={() => void store.toggleEncryption(c.key)} data-testid="enc-toggle"
        title={encOn ? t("Chiffrement de bout en bout activé (OMEMO) — cliquer pour envoyer en clair") : t("Messages non chiffrés — cliquer pour chiffrer (OMEMO)")}
        aria-label={encOn ? t("Désactiver le chiffrement") : t("Activer le chiffrement")} aria-pressed={encOn}><Icon name={encOn ? 'lock' : 'unlock'} /></button>
      <button className="icon-btn" onClick={() => (store.modal = { kind: 'omemo', data: c.key }, store.bump())} title={t("Appareils et empreintes")} aria-label={t("Appareils et empreintes")}><Icon name="shield" /></button>
    </>
  ) : null;
  return (
    <main className="chat" aria-label={title}>
      <header className="chat-head">
        <button className="icon-btn mobile-only" onClick={() => (store.mobileChat = false, store.bump())} aria-label={t("Retour")}><Icon name="back" /></button>
        {isRoom ? <Icon name={room?.membersOnly ? 'users' : 'hash'} /> : <span {...personHandlers({ jid: c.jid }, true)} className="head-avatar"><PersonAvatar jid={c.jid} name={title} size={28} show={pres ? pres.show : 'offline'} /></span>}
        <h2 className="chat-title">{title}</h2>
        <span className="chat-topic">{isRoom ? room?.subject || room?.desc : pres ? pres.status || t(showLabel[pres.show]) : t("Hors ligne")}</span>
        <div className="chat-actions">
          {isRoom ? <button className={'icon-btn' + (store.pinsView === c.key ? ' on' : '')} onClick={() => store.togglePins(c.key)} title={t("Messages épinglés")} aria-label={t("Messages épinglés")}><Icon name="pin" />{c.pins?.length ? <span className="badge subtle">{c.pins.length}</span> : null}</button> : null}
          <button className={'icon-btn' + (store.search?.key === c.key ? ' on' : '')} onClick={() => (store.search?.key === c.key ? store.closeSearch() : store.openSearch(c.key), store.pinsView = null, store.threadView = null)} title={t("Rechercher dans l’historique")} aria-label={t("Rechercher dans l’historique")}><Icon name="search" /></button>
          {encButtons}
          {isRoom ? (
            <>
              {/* voice only in private groups: a public text room stays text (voice rooms are separate) */}
              {room?.membersOnly ? <button className={'icon-btn' + (inVoiceHere ? ' on' : '')} onClick={() => (inVoiceHere ? store.leaveVoice() : void store.joinVoice(c.jid))} title={inVoiceHere ? t("Quitter le vocal") : t("Rejoindre le vocal")} aria-label={inVoiceHere ? t("Quitter le vocal") : t("Rejoindre le vocal")}><Icon name="speaker" /></button> : null}
              {store.canInvite && !store.isRemoteRoom(c.jid) && (!room?.membersOnly || room.affiliation === 'owner' || room.affiliation === 'admin') ? <button className="icon-btn" onClick={() => (store.modal = { kind: 'inviteLink', data: c.jid }, store.bump())} title={t("Inviter des gens")} aria-label={t("Inviter des gens")}><Icon name="userPlus" /></button> : null}
              <button className="icon-btn" onClick={() => (store.modal = { kind: 'roomSettings', data: c.jid }, store.bump())} title={t("Paramètres du salon")} aria-label={t("Paramètres du salon")}><Icon name="gear" /></button>
              <button className={'icon-btn' + (store.showMembers ? ' on' : '')} onClick={() => (store.search = null, store.showMembers = !store.showMembers, store.bump())} title={t("Membres")} aria-label={t("Afficher les membres")}><Icon name="users" /></button>
            </>
          ) : (
            <>
              <button className="icon-btn" disabled={!!store.call || store.isBlocked(c.jid)} onClick={() => void store.startCall(c.jid, false)} title={t("Appel vocal")} aria-label={t("Appel vocal")}><Icon name="phone" /></button>
              <button className="icon-btn" disabled={!!store.call || store.isBlocked(c.jid)} onClick={() => void store.startCall(c.jid, true)} title={t("Appel vidéo")} aria-label={t("Appel vidéo")}><Icon name="video" /></button>
            </>
          )}
        </div>
      </header>
      {inCallHere ? <CallView /> : null}
      {isRoom ? <VoiceGrid room={c.jid} /> : null}
      <MessageList c={c} />
      <TypingLine c={c} />
      {!isRoom && store.isBlocked(c.jid) ? (
        <div className="blocked-bar" role="status">
          <Icon name="ban" size={16} />{" "}{t("Vous avez bloqué {name} : vous ne recevez plus ses messages ni ses appels.", { name: title })}
          <button className="small-btn ghost" onClick={() => void store.setBlocked(c.jid, false)}>{t("Débloquer")}</button>
        </div>
      ) : <Composer c={c} placeholder={(() => {
        const where = isRoom ? (room?.membersOnly ? '' : '#') + title : '@' + title;
        if (isRoom) return encOn ? t("Envoyer un message chiffré dans {where}", { where }) : t("Envoyer un message dans {where}", { where });
        return encOn ? t("Envoyer un message chiffré à {where}", { where }) : t("Envoyer un message à {where}", { where });
      })()} />}
    </main>
  );
}
