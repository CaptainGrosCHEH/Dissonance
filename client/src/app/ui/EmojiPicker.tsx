// Emoji picker (composer and reactions): search, recent, categories.
import { useEffect, useRef, useState } from 'react';
import { EMOJI_CATEGORIES, emojisOf, recentEmoji, rememberEmoji, searchEmoji } from '../emoji';
import { store } from '../store';
import { t } from '../i18n';

export function EmojiPicker({ onPick, onClose, className = '' }: { onPick: (e: string) => void; onClose: () => void; className?: string }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState(recentEmoji().length ? 'recent' : 'smileys');
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => document.addEventListener('mousedown', down), 0);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, []);
  const pick = (e: string) => {
    rememberEmoji(e);
    onPick(e);
  };
  const recent = recentEmoji();
  const custom = store.customEmojis;
  const customList = (q ? custom.filter((e) => e.name.includes(q.toLowerCase().replace(/:/g, ''))) : cat === 'server' ? custom : []);
  const list = q ? searchEmoji(q) : cat === 'recent' ? recent : cat === 'server' ? [] : emojisOf(EMOJI_CATEGORIES.find((c) => c.id === cat)?.list ?? '');
  return (
    <div className={'emoji-picker ' + className} ref={ref} role="dialog" aria-label={t("Émojis")} onClick={(e: any) => e.stopPropagation()}>
      <input className="emoji-search" placeholder={t("Rechercher (rire, coeur, pouce…)")} value={q} onInput={(e: any) => setQ(e.target.value)} autoFocus aria-label={t("Rechercher un émoji")} />
      <div className="emoji-cats">
        {recent.length ? <button className={cat === 'recent' && !q ? 'on' : ''} onClick={() => (setCat('recent'), setQ(''))} title={t("Récents")} aria-label={t("Récents")}>🕘</button> : null}
        {custom.length ? <button className={cat === 'server' && !q ? 'on' : ''} onClick={() => (setCat('server'), setQ(''))} title={t("Émojis du serveur")} aria-label={t("Émojis du serveur")}><img src={custom[0].url} alt="" className="custom-emoji" /></button> : null}
        {EMOJI_CATEGORIES.map((c) => (
          <button key={c.id} className={cat === c.id && !q ? 'on' : ''} onClick={() => (setCat(c.id), setQ(''))} title={t(c.label)} aria-label={t(c.label)}>{c.icon}</button>
        ))}
      </div>
      <div className="emoji-grid">
        {customList.map((e) => <button key={':' + e.name} className="emoji-cell custom" onClick={() => onPick(`:${e.name}:`)} aria-label={`:${e.name}:`} title={`:${e.name}:`}><img src={e.url} alt="" /></button>)}
        {list.map((e) => <button key={e} className="emoji-cell" onClick={() => pick(e)} aria-label={e}>{e}</button>)}
        {!list.length && !customList.length ? <p className="muted small">{t("Aucun émoji trouvé.")}</p> : null}
      </div>
    </div>
  );
}
