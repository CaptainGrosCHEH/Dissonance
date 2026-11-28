import { useEffect, useRef } from 'react';
import { foldText, store, type UIMessage } from '../store';
import { Icon } from './common';
import { locale, t } from '../i18n';

/** Highlights the searched words in a result. */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const folded = foldText(text);
  const marks: [number, number][] = [];
  for (const t of terms) {
    let i = folded.indexOf(t);
    while (i >= 0 && marks.length < 50) {
      marks.push([i, i + t.length]);
      i = folded.indexOf(t, i + t.length);
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  const out: any[] = [];
  let pos = 0;
  for (const [a, b] of marks) {
    if (a < pos) continue;
    out.push(text.slice(pos, a), <mark key={a}>{text.slice(a, b)}</mark>);
    pos = b;
  }
  out.push(text.slice(pos));
  return <>{out}</>;
}

export function SearchPanel() {
  const st = store.search;
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => input.current?.focus(), [st?.key]);
  if (!st || st.key !== store.active) return null;
  const c = store.conv(st.key);
  const isRoom = c.kind === 'room';
  const terms = foldText(st.text).split(/\s+/).filter(Boolean);
  const set = (k: 'text' | 'who' | 'start' | 'end', v: string) => {
    st[k] = v;
    store.bump();
  };
  const submit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    void store.runSearch();
  };
  const people = isRoom ? [...new Set((store.rooms.get(c.jid)?.occupants ?? []).map((o) => o.nick))].sort() : [];
  return (
    <aside className="search-panel" aria-label={t("Recherche dans l’historique")}>
      <div className="search-head">
        <h3>{t("Rechercher")}</h3>
        <button className="icon-btn small" onClick={() => store.closeSearch()} aria-label={t("Fermer la recherche")}><Icon name="x" size={16} /></button>
      </div>
      <form className="search-form" onSubmit={submit}>
        <input ref={input} type="search" placeholder={t("Mots à chercher…")} value={st.text} onChange={(e: any) => set('text', e.target.value)} aria-label={t("Mots à chercher")} />
        {isRoom ? (
          <>
            <input list="search-people" placeholder={t("De (pseudo)")} value={st.who} onChange={(e: any) => set('who', e.target.value)} aria-label={t("Auteur")} />
            <datalist id="search-people">{people.map((p) => <option key={p} value={p} />)}</datalist>
          </>
        ) : null}
        <div className="search-dates">
          <label>{t("Du")}{" "}<input type="date" value={st.start} onChange={(e: any) => set('start', e.target.value)} /></label>
          <label>{t("au")} <input type="date" value={st.end} onChange={(e: any) => set('end', e.target.value)} /></label>
        </div>
        <button className="primary" type="submit" disabled={st.loading}>{t("Rechercher")}</button>
      </form>
      <div className="search-results" role="list">
        {st.error ? <p className="error">{st.error}</p> : null}
        {st.ran && !st.error ? <p className="muted search-count">{st.count === 0 ? t("Aucun résultat") : st.count === 1 ? t("1 résultat") : t("{count} résultats", { count: st.count })}</p> : null}
        {st.results.map((m: UIMessage) => (
          <button key={m.key} role="listitem" className="search-result" onClick={() => void store.jumpTo(st.key, m)}>
            <span className="search-meta"><b>{m.author}</b> · {m.stamp.toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}{m.encrypted ? <Icon name="lock" size={11} /> : null}</span>
            <span className="search-text"><Highlight text={m.attachment ? '📎 ' + m.attachment.name : m.body} terms={terms} /></span>
          </button>
        ))}
        {st.loading ? <p className="muted">{t("Recherche…")}</p> : null}
        {st.ran && !st.complete && !st.loading ? <button className="secondary" onClick={() => void store.runSearch(true)}>{t("Résultats plus anciens")}</button> : null}
      </div>
    </aside>
  );
}
