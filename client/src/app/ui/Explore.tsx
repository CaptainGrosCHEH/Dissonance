// Room directory in the main area (this server and others), and the servers of the rail.
import { useEffect, useState } from 'react';
import { localPart, store } from '../store';
import { Icon } from './common';
import { t, tn } from '../i18n';

const PAGE = 48;

/** Round icon of a server: its picture (Dissonance servers share one) or its initials. */
export function ServerIcon({ service, size = 48 }: { service: string; size?: number }) {
  const info = store.serverInfo(service);
  const [broken, setBroken] = useState(false);
  const letters = info.name.replace(/^www\./, '').split(/[.\s-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  const hue = [...service].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  return info.icon && !broken ? (
    <img className="server-icon" src={info.icon} alt="" width={size} height={size} onError={() => setBroken(true)} />
  ) : (
    <span className="server-icon letters" style={{ width: size, height: size, background: `hsl(${hue} 45% 38%)`, fontSize: size * 0.36 }} aria-hidden="true">{letters || '?'}</span>
  );
}

/** Sidebar of Explore: this server, the servers joined, the ones looked at, another address. */
export function ExploreNav() {
  const [domain, setDomain] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const local = store.muc.service;
  const joined = store.remoteServers().map(([s]) => s);
  const others = [...new Set([...joined, ...store.exploredServers])].filter((s) => s && s !== local);
  const item = (service: string, label: string, sub?: string) => (
    <button key={service || 'local'} className={'conv-item' + (store.exploreService === (service === local ? '' : service) ? ' active' : '')} onClick={() => store.showExplore(service)} data-explore={service || 'local'}>
      <ServerIcon service={service || local} size={32} />
      <span className="conv-text"><span className="conv-title">{label}</span>{sub ? <span className="conv-sub">{sub}</span> : null}</span>
    </button>
  );
  const go = async (e: Event) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await store.exploreDomain(domain);
      setDomain('');
    } catch (ex: any) {
      setErr(ex?.condition === 'remote-server-not-found' || ex?.condition === 'remote-server-timeout'
        ? t("Serveur injoignable (fédération désactivée ici ou là-bas ?)") : t("Aucun service de salons trouvé sur ce serveur."));
    }
    setBusy(false);
  };
  return (
    <div className="side-scroll">
      <section>
        <h3>{t("Ce serveur")}</h3>
        {item(local, store.serverName || store.client.conn.domain)}
      </section>
      <section>
        <h3>{t("Autres serveurs XMPP")}</h3>
        <form className="remote-explore" onSubmit={go}>
          <input name="server" value={domain} onInput={(e: any) => setDomain(e.target.value)} placeholder={t("jabber.fr, conversations.im…")} aria-label={t("Adresse d’un autre serveur")} />
          <button className="small-btn" disabled={busy || !domain.trim()}>{busy ? '…' : t("Voir")}</button>
        </form>
        {err ? <p className="error small">{err}</p> : null}
        {others.map((s) => item(s, store.serverInfo(s).name, s))}
      </section>
    </div>
  );
}

/** Main area of Explore: the rooms of one server, as cards. */
export function ExploreView() {
  const service = store.exploreService || store.muc.service;
  const local = !store.exploreService;
  const dir = store.directory.get(service);
  const info = store.serverInfo(service);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'name' | 'people'>('people');
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [service, q]);
  useEffect(() => void store.loadDirectory(store.exploreService), [service]);
  const needle = q.trim().toLowerCase();
  let rooms = (dir?.rooms ?? []).filter((r) => {
    if (!needle) return true;
    const c = store.roomCard(r.jid); // searching by description: every card of the server is needed
    return (r.name + ' ' + r.jid + ' ' + (c && c !== 'loading' ? c.desc + ' ' + c.subject : '')).toLowerCase().includes(needle);
  });
  const people = (jid: string) => {
    const c = store.roomCards.get(jid);
    return c && c !== 'loading' ? c.occupants : -1;
  };
  rooms = [...rooms].sort((a, b) => (sort === 'people' ? people(b.jid) - people(a.jid) : 0) || (a.name || a.jid).localeCompare(b.name || b.jid));
  const page = rooms.slice(0, shown);
  return (
    <main className="chat explore-view" aria-label={t("Explorer les salons")}>
      <header className="chat-head">
        <button className="icon-btn mobile-only" onClick={() => (store.mobileChat = false, store.bump())} aria-label={t("Retour")}><Icon name="back" /></button>
        <Icon name="compass" />
        <h2 className="chat-title">{t("Explorer")}</h2>
        <span className="chat-topic">{local ? t("Salons publics de ce serveur") : service}</span>
      </header>
      <div className="explore-body">
        <div className="explore-hero">
          <ServerIcon service={service} size={64} />
          <div>
            <h1>{local ? store.serverName || store.client.conn.domain : info.name}</h1>
            <p className="muted">{info.description || (local ? t("Les salons ouverts à tous sur ce serveur.") : t("Salons publics de {service}", { service }))}</p>
            {dir?.state === 'ok' ? <p className="muted small">{tn("{n} salon", "{n} salons", { n: dir.rooms.length })}{!local && info.dissonance ? ' · ' + t("serveur Dissonance") : ''}</p> : null}
          </div>
        </div>
        <div className="explore-tools">
          <input type="search" name="explore-search" value={q} onInput={(e: any) => setQ(e.target.value)} placeholder={t("Rechercher un salon (nom, description)")} aria-label={t("Rechercher un salon")} />
          <select value={sort} onChange={(e: any) => setSort(e.target.value)} aria-label={t("Trier")}>
            <option value="people">{t("Les plus fréquentés")}</option>
            <option value="name">{t("Par nom")}</option>
          </select>
          <button className="icon-btn" onClick={() => void store.loadDirectory(store.exploreService, true)} title={t("Actualiser")} aria-label={t("Actualiser")}><Icon name="refresh" /></button>
        </div>
        {!dir || dir.state === 'loading' ? <p className="muted">{t("Chargement…")}</p> : null}
        {dir?.state === 'error' ? <p className="error">{dir.error}</p> : null}
        {dir?.state === 'ok' && !rooms.length ? <p className="empty">{needle ? t("Aucun salon ne correspond.") : t("Aucun salon public pour l’instant.")}</p> : null}
        <div className="room-cards">
          {page.map((r) => <RoomCardView key={r.jid} jid={r.jid} name={r.name} />)}
        </div>
        {rooms.length > shown ? (
          <div className="explore-more">
            <button className="secondary" onClick={() => setShown(shown + PAGE)}>{t("Afficher plus ({n} restants)", { n: rooms.length - shown })}</button>
          </div>
        ) : null}
        {sort === 'people' && rooms.length > shown ? <p className="muted small center">{t("Le tri par fréquentation porte sur les salons déjà affichés.")}</p> : null}
      </div>
    </main>
  );
}

function RoomCardView({ jid, name }: { jid: string; name: string }) {
  const card = store.roomCard(jid);
  const c = card && card !== 'loading' ? card : null;
  const joined = store.rooms.get(jid)?.joined;
  const title = c?.name || name || localPart(jid);
  return (
    <article className="room-card" data-room={jid}>
      <div className="room-card-head">
        <span className="room-card-icon"><Icon name={c?.voice ? 'speaker' : 'hash'} size={22} /></span>
        <div className="room-card-title">
          <h3 title={title}>{title}</h3>
          <span className="muted small" title={jid}>{jid}</span>
        </div>
      </div>
      <p className="room-card-desc">{card === 'loading' ? <span className="muted">…</span> : c?.desc || c?.subject || <span className="muted">{t("Pas de description.")}</span>}</p>
      <div className="room-card-foot">
        <span className="room-card-tags">
          {c ? <span className="tag" title={t("Personnes présentes")}><Icon name="users" size={14} />{" "}{c.occupants}</span> : null}
          {c?.voice ? <span className="tag">{t("vocal")}</span> : null}
          {c?.lang ? <span className="tag">{c.lang.toUpperCase()}</span> : null}
          {c?.password ? <span className="tag">🔒 {t("mot de passe")}</span> : null}
          {c?.membersOnly ? <span className="tag">{t("sur invitation")}</span> : null}
          {c?.category ? <span className="tag">{c.category}</span> : null}
        </span>
        <button className={joined ? 'small-btn ghost' : 'small-btn'} onClick={() => void store.enterRoom(jid, title)}>{joined ? t("Ouvrir") : t("Rejoindre")}</button>
      </div>
    </article>
  );
}
