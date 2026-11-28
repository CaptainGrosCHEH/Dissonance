// GIF search (through the server, Tenor) and sticker packs of the server.
import { useEffect, useRef, useState } from 'react';
import { store } from '../store';
import { t } from '../i18n';

function usePopup(onClose: () => void) {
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
  return ref;
}

interface Gif { id: string; title: string; preview: string; url: string; width: number; height: number }

export function GifPicker({ onPick, onClose }: { onPick: (g: Gif) => void; onClose: () => void }) {
  const ref = usePopup(onClose);
  const [q, setQ] = useState('');
  const [res, setRes] = useState<Gif[]>([]);
  const [state, setState] = useState(t("Chargement…"));
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      setState(t("Chargement…"));
      try {
        const r = await fetch('/gif/search?q=' + encodeURIComponent(q.trim()));
        if (!r.ok) throw new Error((await r.text()).trim());
        const d = await r.json();
        if (live) (setRes(d.results ?? []), setState(d.results?.length ? '' : t("Aucun GIF trouvé.")));
      } catch (e: any) {
        if (live) setState(t("Recherche impossible : ") + (e?.message ?? e));
      }
    }, q ? 350 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  return (
    <div className="emoji-picker pictures-picker" ref={ref} role="dialog" aria-label="GIF">
      <input className="emoji-search" placeholder={t("Rechercher un GIF")} value={q} onInput={(e: any) => setQ(e.target.value)} autoFocus aria-label={t("Rechercher un GIF")} />
      <div className="gif-grid">
        {res.map((g) => (
          <button key={g.id} className="gif-cell" onClick={() => onPick(g)} title={g.title} aria-label={g.title || 'GIF'}>
            <img src={g.preview} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {state ? <p className="muted small">{state}</p> : null}
      <p className="muted small powered">{t("Recherche via Tenor")}</p>
    </div>
  );
}

export function StickerPicker({ onPick, onClose }: { onPick: (url: string, name: string) => void; onClose: () => void }) {
  const ref = usePopup(onClose);
  const packs = store.stickerPacks.filter((p) => p.items.length);
  const [pack, setPack] = useState(packs[0]?.id ?? '');
  const cur = packs.find((p) => p.id === pack) ?? packs[0];
  return (
    <div className="emoji-picker pictures-picker" ref={ref} role="dialog" aria-label={t("Autocollants")}>
      <div className="emoji-cats">
        {packs.map((p) => (
          <button key={p.id} className={cur?.id === p.id ? 'on' : ''} onClick={() => setPack(p.id)} title={p.name} aria-label={p.name}><img src={p.items[0].url} alt="" className="custom-emoji" /></button>
        ))}
      </div>
      <div className="sticker-grid">
        {cur?.items.map((s) => (
          <button key={s.id} className="sticker-cell" onClick={() => onPick(s.url, s.name || 'autocollant')} title={s.name} aria-label={s.name || 'autocollant'}><img src={s.url} alt="" loading="lazy" /></button>
        ))}
      </div>
      {!packs.length ? <p className="muted small">{t("Aucun autocollant sur ce serveur.")}</p> : null}
    </div>
  );
}
