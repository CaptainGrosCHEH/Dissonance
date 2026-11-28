import { useState } from 'react';
import { localPart, store } from '../store';
import { Avatar, Icon, showLabel } from './common';
import { PersonAvatar, personHandlers } from './People';
import { AdminNav } from './Admin';
import { t, tn } from '../i18n';

function Rail() {
  const unread = (kind: 'home' | 'channels') =>
    [...store.conversations.values()].filter((c) => {
      const room = c.kind === 'room' ? store.rooms.get(c.jid) : null;
      const inHome = c.kind === 'dm' || !!room?.membersOnly;
      return c.unread > 0 && (kind === 'home' ? inHome : !inHome);
    }).length + (kind === 'home' ? store.requests.size + store.invitations.length : 0);
  const item = (s: 'home' | 'channels' | 'explore', icon: string, label: string) => {
    const n = s === 'explore' ? 0 : unread(s);
    return (
      <button className={'rail-btn' + (store.section === s ? ' active' : '')} onClick={() => store.setSection(s)} title={label} aria-label={label}>
        <Icon name={icon} size={24} />
        {n ? <span className="badge">{n}</span> : null}
      </button>
    );
  };
  return (
    <nav className="rail" aria-label={t("Sections")}>
      {item('home', 'home', t("Messages privés et groupes"))}
      <div className="rail-sep" />
      {item('channels', 'hash', t("Salons"))}
      {item('explore', 'compass', t("Explorer les salons publics"))}
      <button className="rail-btn add" onClick={() => (store.modal = { kind: 'create' }, store.bump())} title={t("Créer ou rejoindre")} aria-label={t("Créer ou rejoindre")}>
        <Icon name="plus" size={24} />
      </button>
      {store.isAdmin ? (
        <>
          <div className="rail-sep" />
          <button className={'rail-btn' + (store.section === 'admin' ? ' active' : '')} onClick={() => store.setSection('admin')} title={t("Administration du serveur")} aria-label={t("Administration du serveur")}>
            <Icon name="shield" size={24} />
          </button>
        </>
      ) : null}
    </nav>
  );
}

function ConvItem({ convKey, title, sub, avatarId, show, icon, voice }: { convKey: string; title: string; sub?: string; avatarId: string; show?: any; icon?: string; voice?: boolean }) {
  const c = store.conversations.get(convKey);
  const active = store.active === convKey;
  const person = convKey.startsWith('dm:') ? personHandlers({ jid: avatarId }) : {};
  return (
    <button className={'conv-item' + (active ? ' active' : '') + (c?.unread ? ' unread' : '')} onClick={() => store.open(convKey)} data-conv={convKey} {...person}>
      {icon ? <span className="conv-icon"><Icon name={icon} size={20} /></span> : <PersonAvatar jid={avatarId} name={title} size={32} show={show} />}
      <span className="conv-text">
        <span className="conv-title">{title}</span>
        {sub ? <span className="conv-sub">{sub}</span> : null}
      </span>
      {voice ? <span className="voice-live" title={t("Appel en cours")}><Icon name="speaker" size={14} /></span> : null}
      {c?.mentions ? <span className="badge mention-badge" title={t("Vous êtes mentionné")}>@{c.mentions > 1 ? c.mentions : ''}</span> : null}
      {c?.unread ? <span className="badge">{c.unread > 99 ? '99+' : c.unread}</span> : null}
    </button>
  );
}

function VoiceUsers({ room }: { room: string }) {
  const gc = store.groupCall?.room === room ? store.groupCall : null;
  const myNick = store.rooms.get(room)?.nick;
  let list = store.roomCalls.get(room) ?? [];
  // show ourselves at once (the server's list follows a moment later)
  if (gc && myNick && !list.some((p) => p.nick === myNick)) list = [...list, { nick: myNick, jid: store.me, audio: gc.audioOn, video: gc.videoOn, screen: (gc as any).screenOn } as any];
  if (!list.length) return null;
  return (
    <div className="voice-users">
      {list.map((p) => {
        const me = !!gc && p.nick === myNick;
        const peer = gc && !me ? [...gc.peers.values()].find((x) => x.nick === p.nick) : null;
        const speaking = me ? gc!.speaking && gc!.audioOn : peer ? peer.speaking : false;
        const muted = me ? !gc!.audioOn : !p.audio;
        return (
          <div key={p.nick} className={'voice-user' + (speaking ? ' speaking' : '')} data-nick={p.nick} {...personHandlers({ jid: p.jid, nick: p.nick, room }, true)}>
            <PersonAvatar jid={p.jid} name={p.nick} size={24} speaking={!!speaking} />
            <span className="voice-user-name">{p.nick}</span>
            {(me ? (gc as any).screenOn : p.screen) ? <span className="live-tag" title={t("Partage son écran")}>{t("EN DIRECT")}</span> : p.video ? <span className="cam-tag" title={t("Caméra allumée")}><Icon name="video" size={14} /></span> : null}
            {me && store.selfDeaf ? <Icon name="headphonesOff" size={14} /> : muted ? <Icon name="micOff" size={14} /> : null}
          </div>
        );
      })}
    </div>
  );
}

/** A voice channel, one click joins it (and leaves the previous one). */
function VoiceChannel({ jid, name }: { jid: string; name: string }) {
  const here = store.groupCall?.room === jid;
  const joining = store.joiningVoiceRoom === jid;
  const c = store.conversations.get('room:' + jid);
  return (
    <div className="voice-channel" data-voice={jid}>
      <button className={'conv-item voice-item' + (here ? ' connected' : '') + (store.active === 'room:' + jid ? ' active' : '') + (c?.unread ? ' unread' : '')}
        data-conv={'room:' + jid} aria-label={t("Salon vocal {name}", { name })} title={here ? t("Vous êtes connecté — cliquer pour afficher") : t("Cliquer pour rejoindre")}
        onClick={() => {
          store.open('room:' + jid);
          if (!here) void store.joinVoice(jid);
        }}>
        <span className="conv-icon"><Icon name="speaker" size={20} /></span>
        <span className="conv-text"><span className="conv-title">{name}</span></span>
        {joining ? <span className="muted small">{t("connexion…")}</span> : null}
        {c?.unread ? <span className="badge">{c.unread > 99 ? '99+' : c.unread}</span> : null}
      </button>
      <VoiceUsers room={jid} />
    </div>
  );
}

function HomeList() {
  const [filter, setFilter] = useState('');
  const contacts = [...store.client.roster.values()];
  const dmKeys = new Set([...store.conversations.values()].filter((c) => c.kind === 'dm').map((c) => c.jid));
  const people = [...new Set([...contacts.map((c) => c.jid), ...dmKeys])]
    .filter((j) => !filter || j.includes(filter.toLowerCase()) || store.displayName(j).toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => {
      const pa = store.presence(a) ? 0 : 1, pb = store.presence(b) ? 0 : 1;
      return pa - pb || store.displayName(a).localeCompare(store.displayName(b));
    });
  const groups = [...store.rooms.values()].filter((r) => r.membersOnly);
  return (
    <>
      <div className="side-search">
        <input placeholder={t("Rechercher")} value={filter} onInput={(e: any) => setFilter(e.target.value)} aria-label={t("Rechercher un contact")} />
      </div>
      <div className="side-scroll">
        <button className={'conv-item friends-nav' + (!store.active ? ' active' : '')} onClick={() => store.showFriends()} aria-label={t("Amis")}>
          <span className="conv-icon"><Icon name="users" size={20} /></span>
          <span className="conv-text"><span className="conv-title">{t("Amis")}</span></span>
          {store.requests.size ? <span className="badge">{store.requests.size}</span> : null}
        </button>
        {store.requests.size || store.invitations.length ? (
          <section>
            <h3>{t("En attente")}</h3>
            {[...store.requests].map((j) => (
              <div key={j} className="pending" {...personHandlers({ jid: j })}>
                <PersonAvatar jid={j} name={localPart(j)} size={32} />
                <span className="conv-text"><span className="conv-title">{localPart(j)}</span><span className="conv-sub">{t("veut vous ajouter")}</span></span>
                <button className="icon-btn ok" onClick={() => store.approve(j)} aria-label={t("Accepter {j}", { j })}><Icon name="check" size={18} /></button>
                <button className="icon-btn no" onClick={() => store.deny(j)} aria-label={t("Refuser {j}", { j })}><Icon name="x" size={18} /></button>
              </div>
            ))}
            {store.invitations.map((i) => (
              <div key={i.room} className="pending">
                <span className="conv-icon"><Icon name="users" size={20} /></span>
                <span className="conv-text"><span className="conv-title">{store.rooms.get(i.room)?.name ?? localPart(i.room)}</span><span className="conv-sub">{t("invitation de {0}", { 0: localPart(i.from) })}</span></span>
                <button className="icon-btn ok" onClick={() => void store.acceptInvitation(i.room)} aria-label={t("Accepter l’invitation")}><Icon name="check" size={18} /></button>
                <button className="icon-btn no" onClick={() => store.declineInvitation(i.room)} aria-label={t("Refuser l’invitation")}><Icon name="x" size={18} /></button>
              </div>
            ))}
          </section>
        ) : null}
        <section>
          <h3>{t("Groupes")}<button className="icon-btn small" onClick={() => (store.modal = { kind: 'group' }, store.bump())} aria-label={t("Nouveau groupe")} title={t("Nouveau groupe")}><Icon name="plus" size={16} /></button>
          </h3>
          {groups.length ? groups.map((g) => (
            <div key={g.jid}>
              <ConvItem convKey={'room:' + g.jid} title={g.name} sub={tn("{n} membre", "{n} membres", { n: g.members?.length ?? g.occupants.length })} avatarId={g.jid} icon="users" voice={store.roomCalls.has(g.jid)} />
              <VoiceUsers room={g.jid} />
            </div>
          )) : <p className="empty">{t("Aucun groupe")}</p>}
        </section>
        <section>
          <h3>{t("Messages privés")}<button className="icon-btn small" onClick={() => (store.modal = { kind: 'contact' }, store.bump())} aria-label={t("Ajouter un contact")} title={t("Ajouter un contact")}><Icon name="plus" size={16} /></button>
          </h3>
          {people.length ? people.map((j) => {
            const p = store.presence(j);
            const it = store.client.roster.get(j);
            const sub = it?.ask && it.subscription === 'none' ? t("demande envoyée") : p?.status || (p ? t(showLabel[p.show]) : '');
            return <ConvItem key={j} convKey={'dm:' + j} title={store.displayName(j)} sub={sub} avatarId={j} show={p ? p.show : 'offline'} />;
          }) : <p className="empty">{t("Ajoute un contact avec le bouton +")}</p>}
        </section>
      </div>
    </>
  );
}

function Category({ id, title, onAdd, addLabel, children }: { id: string; title: string; onAdd: () => void; addLabel: string; children: any }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="category" data-category={id}>
      <h3>
        <button className="cat-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={'chevron' + (open ? ' open' : '')}>›</span>{title}
        </button>
        <button className="icon-btn small" onClick={onAdd} aria-label={addLabel} title={addLabel}><Icon name="plus" size={16} /></button>
      </h3>
      {open ? children : null}
    </section>
  );
}

function ChannelList() {
  const rooms = [...store.rooms.values()].filter((r) => !r.membersOnly).sort((a, b) => a.name.localeCompare(b.name));
  const all = rooms.filter((r) => !store.isRemoteRoom(r.jid));
  const remote = rooms.filter((r) => store.isRemoteRoom(r.jid));
  // channels with a category (set by their owner) are grouped under it, text then voice
  const categories = [...new Set(all.map((r) => r.category?.trim()).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b));
  const plain = all.filter((r) => !r.category?.trim());
  const text = plain.filter((r) => !r.voice), voice = plain.filter((r) => r.voice);
  const create = (voice: boolean) => (store.modal = { kind: 'channel', data: voice ? 'voice' : 'text' }, store.bump());
  const textItem = (r: (typeof all)[0]) => (
    <div key={r.jid}>
      <ConvItem convKey={'room:' + r.jid} title={r.name} avatarId={r.jid} icon="hash" voice={store.roomCalls.has(r.jid)} />
      <VoiceUsers room={r.jid} />
    </div>
  );
  return (
    <div className="side-scroll">
      {categories.map((cat) => {
        const list = all.filter((r) => r.category?.trim() === cat);
        return (
          <Category key={cat} id={'cat-' + cat} title={cat} onAdd={() => create(false)} addLabel={t("Nouveau salon")}>
            {list.filter((r) => !r.voice).map(textItem)}
            {list.filter((r) => r.voice).map((r) => <VoiceChannel key={r.jid} jid={r.jid} name={r.name} />)}
          </Category>
        );
      })}
      <Category id="text" title={t("Salons textuels")} onAdd={() => create(false)} addLabel={t("Nouveau salon textuel")}>
        {text.length ? text.map(textItem) : <p className="empty">{categories.length ? t("Aucun autre salon.") : t("Crée un salon ou explore ceux du serveur.")}</p>}
      </Category>
      <Category id="voice" title={t("Salons vocaux")} onAdd={() => create(true)} addLabel={t("Nouveau salon vocal")}>
        {voice.length ? voice.map((r) => <VoiceChannel key={r.jid} jid={r.jid} name={r.name} />) : <p className="empty">{t("Aucun salon vocal. Crée-en un avec +.")}</p>}
      </Category>
      {remote.length ? (
        <Category id="remote" title={t("Autres serveurs")} onAdd={() => store.setSection('explore')} addLabel={t("Rejoindre un salon d’un autre serveur")}>
          {remote.map((r) => (
            <div key={r.jid} title={r.jid}>
              <ConvItem convKey={'room:' + r.jid} title={r.name || localPart(r.jid)} sub={r.jid.split('@')[1]} avatarId={r.jid} icon="compass" />
            </div>
          ))}
        </Category>
      ) : null}
    </div>
  );
}

function RemoteExplore() {
  const [domain, setDomain] = useState('');
  const [res, setRes] = useState<{ service: string; rooms: { jid: string; name: string }[] } | null>(null);
  const [state, setState] = useState<'' | 'loading' | string>('');
  const search = async (e: Event) => {
    e.preventDefault();
    if (!domain.trim()) return;
    setState('loading');
    setRes(null);
    try {
      setRes(await store.exploreServer(domain));
      setState('');
    } catch (err: any) {
      setState(err?.condition === 'remote-server-not-found' || err?.condition === 'remote-server-timeout'
        ? t("Serveur injoignable (fédération désactivée ici ou là-bas ?)") : t("Impossible : ") + (err?.condition ?? err?.message ?? err));
    }
  };
  return (
    <section>
      <h3>{t("Autres serveurs XMPP")}</h3>
      <form className="remote-explore" onSubmit={search}>
        <input name="server" value={domain} onInput={(e: any) => setDomain(e.target.value)} placeholder={t("jabber.fr, conversations.im…")} aria-label={t("Adresse d’un autre serveur")} />
        <button className="small-btn" disabled={state === 'loading'}>{state === 'loading' ? '…' : t("Voir")}</button>
      </form>
      {state && state !== 'loading' ? <p className="error small">{state}</p> : null}
      {res ? (
        <>
          <p className="muted small">{tn("{n} salon sur {service}", "{n} salons sur {service}", { n: res.rooms.length, service: res.service })}</p>
          {res.rooms.map((r) => {
            const joined = store.rooms.get(r.jid)?.joined;
            return (
              <div key={r.jid} className="explore-item" data-remote-room={r.jid}>
                <span className="conv-icon"><Icon name="hash" size={18} /></span>
                <span className="conv-text"><span className="conv-title">{r.name || localPart(r.jid)}</span><span className="conv-sub">{r.jid}</span></span>
                <button className="small-btn" onClick={async () => {
                  try {
                    if (!joined) await store.joinRoom(r.jid, r.name);
                    store.section = 'channels';
                    store.open('room:' + r.jid);
                  } catch (e: any) {
                    store.toast(t("Impossible de rejoindre : ") + (e?.condition ?? e?.message));
                  }
                }}>{joined ? t("Ouvrir") : t("Rejoindre")}</button>
              </div>
            );
          })}
        </>
      ) : null}
    </section>
  );
}

function ExploreList() {
  return (
    <div className="side-scroll">
      <RemoteExplore />
      <section>
        <h3>{t("Salons publics")}</h3>
        {store.publicRooms.length ? store.publicRooms.map((r) => {
          const joined = store.rooms.get(r.jid)?.joined;
          return (
            <div key={r.jid} className="explore-item">
              <span className="conv-icon"><Icon name="hash" size={18} /></span>
              <span className="conv-text"><span className="conv-title">{r.name || localPart(r.jid)}</span></span>
              <button className="small-btn" onClick={async () => {
                try {
                  if (!joined) await store.joinRoom(r.jid, r.name);
                  store.section = 'channels';
                  store.open('room:' + r.jid);
                } catch (e: any) {
                  store.toast(t("Impossible de rejoindre : ") + (e?.condition ?? e?.message));
                }
              }}>{joined ? t("Ouvrir") : t("Rejoindre")}</button>
            </div>
          );
        }) : <p className="empty">{t("Aucun salon public pour l’instant.")}</p>}
      </section>
    </div>
  );
}

function VoicePanel() {
  const gc = store.groupCall;
  if (!gc) return null;
  const room = store.rooms.get(gc.room);
  return (
    <div className="voice-panel">
      <div className="voice-status">
        <span className="ok-text"><Icon name="signal" size={14} />{" "}{t("Vocal connecté")}</span>
        <button className="link" onClick={() => store.open('room:' + gc.room)} title={t("Afficher le salon vocal")}>
          {room?.voice ? '' : '#'}{room?.name ?? gc.room} <span className="muted">· {(gc as any).mode === 'mesh' ? t("pair à pair") : t("via le serveur")}</span>
        </button>
      </div>
      <div className="voice-ctrls">
        <button className={'icon-btn' + ((gc as any).screenOn ? ' on' : '')} onClick={() => void store.toggleScreen()} aria-label={(gc as any).screenOn ? t("Arrêter le partage d’écran") : t("Partager l’écran")} title={(gc as any).screenOn ? t("Arrêter le partage d’écran") : t("Partager l’écran")}>
          <Icon name="screen" />
        </button>
        <button className={'icon-btn' + (gc.videoOn && !(gc as any).screenOn ? ' on' : '')} onClick={() => void gc.setMuted('video', gc.videoOn).then(() => store.bump())} aria-label={gc.videoOn ? t("Couper la caméra") : t("Activer la caméra")} title={t("Caméra")}>
          <Icon name={gc.videoOn ? 'video' : 'videoOff'} />
        </button>
        <button className="icon-btn danger" onClick={() => store.leaveVoice()} aria-label={t("Quitter le vocal")} title={t("Se déconnecter")}><Icon name="hangup" /></button>
      </div>
    </div>
  );
}

function UserPanel() {
  return (
    <div className="user-panel">
      <button className="user-btn" onClick={() => store.showProfile({ jid: store.me })} title={t("Mon profil")} aria-label={t("Mon profil")}>
        <PersonAvatar jid={store.me} name={store.displayName(store.me)} size={32} show={store.myShow} />
        <span className="conv-text">
          <span className="conv-title">{store.displayName(store.me)}</span>
          <span className="conv-sub">{store.myStatus || t(showLabel[store.myShow])}</span>
        </span>
      </button>
      <button className={'icon-btn' + (store.selfMute ? ' danger' : '')} onClick={() => void store.toggleMute()} aria-pressed={store.selfMute}
        aria-label={store.selfMute ? t("Rétablir le micro") : t("Couper le micro")} title={store.selfMute ? t("Rétablir le micro") : t("Couper le micro")}><Icon name={store.selfMute ? 'micOff' : 'mic'} /></button>
      <button className={'icon-btn' + (store.selfDeaf ? ' danger' : '')} onClick={() => void store.toggleDeafen()} aria-pressed={store.selfDeaf}
        aria-label={store.selfDeaf ? t("Rétablir le son") : t("Mettre en sourdine")} title={store.selfDeaf ? t("Rétablir le son") : t("Mettre en sourdine (ne plus entendre)")}><Icon name={store.selfDeaf ? 'headphonesOff' : 'headphones'} /></button>
      <button className="icon-btn" onClick={() => (store.modal = { kind: 'settings' }, store.bump())} aria-label={t("Paramètres")} title={t("Statut et paramètres")}><Icon name="gear" /></button>
    </div>
  );
}

export function Sidebar() {
  const titles = { home: t("Messages privés"), channels: t("Salons"), explore: t("Explorer"), admin: t("Administration") };
  return (
    <>
      <Rail />
      <aside className="sidebar">
        <header className="side-head">{titles[store.section]}</header>
        {store.section === 'home' ? <HomeList /> : store.section === 'channels' ? <ChannelList /> : store.section === 'admin' ? <AdminNav /> : <ExploreList />}
        <VoicePanel />
        <UserPanel />
      </aside>
    </>
  );
}
