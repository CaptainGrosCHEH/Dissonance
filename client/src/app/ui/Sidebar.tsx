import { useState } from 'react';
import { localPart, store } from '../store';
import { Avatar, Icon, showLabel } from './common';
import { PersonAvatar, personHandlers } from './People';
import { AdminNav } from './Admin';
import { t, tn } from '../i18n';
import { ExploreNav, ServerIcon } from './Explore';
import { roomMenuHandlers } from './RoomMenu';

function Rail() {
  const unread = (kind: 'home' | 'channels') =>
    [...store.conversations.values()].filter((c) => {
      const room = c.kind === 'room' ? store.rooms.get(c.jid) : null;
      if (room && store.isRemoteRoom(c.jid)) return false; // counted on the server's own icon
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
      {store.serverIcon ? (
        <button className={'rail-btn server' + (store.section === 'channels' ? ' active' : '')} onClick={() => store.setSection('channels')} onContextMenu={(e: any) => store.openRoomMenu(e, 'server')} title={t("Salons")} aria-label={t("Salons")}>
          <img className="server-icon" src={store.serverIcon} alt="" width={48} height={48} />
          {unread('channels') ? <span className="badge">{unread('channels')}</span> : null}
        </button>
      ) : <span className="rail-wrap" onContextMenu={(e: any) => store.openRoomMenu(e, 'server')}>{item('channels', 'hash', t("Salons"))}</span>}
      {store.remoteServers().map(([service, rooms]) => {
        const n = rooms.filter((r) => (store.conversations.get('room:' + r.jid)?.unread ?? 0) > 0).length;
        const name = store.serverInfo(service).name;
        return (
          <button key={service} className={'rail-btn server' + (store.section === 'remote' && store.remoteService === service ? ' active' : '')} data-server={service}
            onClick={() => (store.remoteService = service, store.setSection('remote'))} title={name} aria-label={t("Serveur {name}", { name })}>
            <ServerIcon service={service} size={48} />
            {n ? <span className="badge">{n}</span> : null}
          </button>
        );
      })}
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
  const person = convKey.startsWith('dm:') ? personHandlers({ jid: avatarId }) : convKey.startsWith('room:') ? roomMenuHandlers(convKey.slice(5)) : {};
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
function VoiceChannel({ jid, name, joined = true }: { jid: string; name: string; joined?: boolean }) {
  const here = store.groupCall?.room === jid;
  const joining = store.joiningVoiceRoom === jid;
  const c = store.conversations.get('room:' + jid);
  return (
    <div className="voice-channel" data-voice={jid}>
      <button className={'conv-item voice-item' + (here ? ' connected' : '') + (store.active === 'room:' + jid ? ' active' : '') + (c?.unread ? ' unread' : '')}
        data-conv={'room:' + jid} {...roomMenuHandlers(jid)} aria-label={t("Salon vocal {name}", { name })} title={here ? t("Vous êtes connecté — cliquer pour afficher") : t("Cliquer pour rejoindre")}
        onClick={async () => {
          if (!joined) await store.enterRoom(jid, name);
          else store.open('room:' + jid);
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
    .filter((j) => store.active === 'dm:' + j || (store.dmShown(j) && !store.isBlocked(j)))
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
            return (
              <div key={j} className="dm-row">
                <ConvItem convKey={'dm:' + j} title={store.displayName(j)} sub={sub} avatarId={j} show={p ? p.show : 'offline'} />
                <button className="conv-close" onClick={() => store.closeDm(j)} aria-label={t("Fermer la conversation avec {name}", { name: store.displayName(j) })} title={t("Fermer la conversation")}><Icon name="x" size={14} /></button>
              </div>
            );
          }) : <p className="empty">{t("Ajoute un contact avec le bouton +")}</p>}
        </section>
      </div>
    </>
  );
}

type CatAction = { label: string; run: () => void; danger?: boolean };
function Category({ id, title, onAdd, addLabel, children, drop, actions }: { id: string; title: string; onAdd?: () => void; addLabel: string; children: any; drop?: (jid: string) => void; actions?: CatAction[] }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const key = 'xmppchat.cat-closed.' + id;
  const [open, setOpenState] = useState(() => { try { return localStorage.getItem(key) !== '1'; } catch { return true; } });
  const setOpen = (v: boolean) => {
    setOpenState(v);
    try { v ? localStorage.removeItem(key) : localStorage.setItem(key, '1'); } catch {}
  };
  const [over, setOver] = useState(false);
  const dnd = drop ? {
    onDragOver: (e: any) => { if (e.dataTransfer.types.includes('application/x-dissonance-room')) { e.preventDefault(); setOver(true); } },
    onDragLeave: () => setOver(false),
    onDrop: (e: any) => { e.preventDefault(); setOver(false); const j = e.dataTransfer.getData('application/x-dissonance-room'); if (j) drop(j); },
  } : {};
  return (
    <section className={'category' + (over ? ' drop-over' : '')} data-category={id} {...dnd}>
      <h3>
        <button className="cat-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={'chevron' + (open ? ' open' : '')}>›</span>{title}
        </button>
        {actions ? <button className="icon-btn small cat-menu" onClick={() => setMenuOpen(!menuOpen)} aria-expanded={menuOpen} aria-label={t("Gérer la catégorie {name}", { name: title })} title={t("Gérer la catégorie")}><Icon name="more" size={16} /></button> : null}
        {onAdd ? <button className="icon-btn small" onClick={onAdd} aria-label={addLabel} title={addLabel}><Icon name="plus" size={16} /></button> : null}
      </h3>
      {menuOpen && actions ? (
        <div className="cat-actions" role="menu" onMouseLeave={() => setMenuOpen(false)}>
          {actions.map((a) => <button key={a.label} role="menuitem" className={a.danger ? 'danger' : ''} onClick={() => (setMenuOpen(false), a.run())}>{a.label}</button>)}
        </div>
      ) : null}
      {open ? children : null}
    </section>
  );
}

type Entry = ReturnType<typeof store.channelEntries>[number];

/** Rooms of this server, grouped by category: every public room, joined or not. */
function ChannelList() {
  const all = store.channelEntries();
  const manage = store.canManageRooms;
  const canCreate = store.canCreateChannels;
  // categories: in the order chosen by the staff, then those only set in a room's settings
  const used = [...new Set(all.map((r) => r.category).filter(Boolean))];
  const categories = [...store.categories, ...used.filter((c) => !store.categories.includes(c)).sort((a, b) => a.localeCompare(b))];
  const plain = all.filter((r) => !r.category);
  const create = (voice: boolean, category = '') => (store.modal = { kind: 'channel', data: (voice ? 'voice' : 'text') + (category ? ':' + category : '') }, store.bump());
  const drag = (r: Entry) => manage ? {
    draggable: true,
    onDragStart: (e: any) => { e.dataTransfer.setData('application/x-dissonance-room', r.jid); e.dataTransfer.effectAllowed = 'move'; },
  } : {};
  const item = (r: Entry) => r.voice ? (
    <div key={r.jid} {...drag(r)} className={r.joined ? '' : 'not-joined'}><VoiceChannel jid={r.jid} name={r.name} joined={r.joined} /></div>
  ) : r.joined ? (
    <div key={r.jid} {...drag(r)}>
      <ConvItem convKey={'room:' + r.jid} title={r.name} avatarId={r.jid} icon="hash" voice={store.roomCalls.has(r.jid)} />
      <VoiceUsers room={r.jid} />
    </div>
  ) : (
    <div key={r.jid} {...drag(r)} className="not-joined">
      <button className="conv-item" onClick={() => void store.enterRoom(r.jid, r.name)} data-conv={'room:' + r.jid} title={t("Rejoindre le salon")} {...roomMenuHandlers(r.jid)}>
        <span className="conv-icon"><Icon name="hash" size={20} /></span>
        <span className="conv-text"><span className="conv-title">{r.name}</span></span>
      </button>
    </div>
  );
  const catActions = (cat: string): CatAction[] => {
    const list = store.categories.includes(cat) ? [...store.categories] : [...store.categories, cat];
    const at = list.indexOf(cat);
    const swap = (j: number) => { const l = [...list]; [l[at], l[j]] = [l[j]!, l[at]!]; void store.setCategories(l); };
    return [
      { label: t("Permissions"), run: () => (store.modal = { kind: 'categoryPerms', data: cat }, store.bump()) },
      { label: t("Renommer"), run: () => { const v = window.prompt(t("Nouveau nom de la catégorie"), cat)?.trim(); if (v && v !== cat) void store.renameCategory(cat, v); } },
      ...(at > 0 ? [{ label: t("Monter"), run: () => swap(at - 1) }] : []),
      ...(at < list.length - 1 ? [{ label: t("Descendre"), run: () => swap(at + 1) }] : []),
      { label: t("Supprimer la catégorie"), danger: true, run: () => { if (confirm(t("Supprimer la catégorie « {name} » ? Ses salons sont gardés, sans catégorie.", { name: cat }))) void store.setCategories(list.filter((c) => c !== cat)); } },
    ];
  };
  const newCategory = () => {
    const name = window.prompt(t("Nom de la nouvelle catégorie"), '')?.trim();
    if (name) void store.setCategories([...categories.filter((c) => store.categories.includes(c)), name]);
  };
  const text = plain.filter((r) => !r.voice), voice = plain.filter((r) => r.voice);
  return (
    <div className="side-scroll">
      {categories.map((cat) => {
        const list = all.filter((r) => r.category === cat);
        return (
          <Category key={cat} id={'cat-' + cat} title={cat} onAdd={canCreate ? () => create(false, cat) : undefined} addLabel={t("Nouveau salon dans {name}", { name: cat })}
            drop={manage ? (j) => void store.moveRoom(j, cat) : undefined} actions={manage ? catActions(cat) : undefined}>
            {list.filter((r) => !r.voice).map(item)}
            {list.filter((r) => r.voice).map(item)}
            {!list.length ? <p className="empty">{manage ? t("Glissez des salons ici.") : t("Aucun salon.")}</p> : null}
          </Category>
        );
      })}
      <Category id="text" title={t("Salons textuels")} onAdd={canCreate ? () => create(false) : undefined} addLabel={t("Nouveau salon textuel")} drop={manage ? (j) => void store.moveRoom(j, '') : undefined}>
        {text.length ? text.map(item) : <p className="empty">{categories.length ? t("Aucun autre salon.") : t("Crée un salon ou explore ceux du serveur.")}</p>}
      </Category>
      <Category id="voice" title={t("Salons vocaux")} onAdd={canCreate ? () => create(true) : undefined} addLabel={t("Nouveau salon vocal")} drop={manage ? (j) => void store.moveRoom(j, '') : undefined}>
        {voice.length ? voice.map(item) : <p className="empty">{canCreate ? t("Aucun salon vocal. Crée-en un avec +.") : t("Aucun salon vocal.")}</p>}
      </Category>
      {manage ? (
        <button className="conv-item new-category" onClick={newCategory}><span className="conv-icon"><Icon name="plus" size={18} /></span><span className="conv-text"><span className="conv-title">{t("Nouvelle catégorie")}</span></span></button>
      ) : null}
      {manage && (categories.length || all.length > 1) ? <p className="muted small hint">{t("Glissez-déposez un salon sur une catégorie pour l’y ranger.")}</p> : null}
    </div>
  );
}

/** Rooms joined on another server (one icon per server in the rail). */
function RemoteServerList() {
  const service = store.remoteService;
  const rooms = (store.remoteServers().find(([s]) => s === service)?.[1] ?? []).sort((a, b) => a.name.localeCompare(b.name));
  const info = store.serverInfo(service);
  return (
    <div className="side-scroll">
      <div className="server-card">
        <ServerIcon service={service} size={40} />
        <span className="conv-text"><span className="conv-title">{info.name}</span><span className="conv-sub">{service}</span></span>
      </div>
      <Category id="remote-rooms" title={t("Salons rejoints")} onAdd={() => store.showExplore(service)} addLabel={t("Explorer les salons de ce serveur")}>
        {rooms.length ? rooms.map((r) => (
          <div key={r.jid} title={r.jid}>
            <ConvItem convKey={'room:' + r.jid} title={r.name || localPart(r.jid)} avatarId={r.jid} icon={r.voice ? 'speaker' : 'hash'} />
          </div>
        )) : <p className="empty">{t("Aucun salon.")}</p>}
      </Category>
      <button className="conv-item" onClick={() => store.showExplore(service)}><span className="conv-icon"><Icon name="compass" size={20} /></span><span className="conv-text"><span className="conv-title">{t("Explorer ce serveur")}</span></span></button>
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
  const titles = { home: t("Messages privés"), channels: store.serverName || t("Salons"), explore: t("Explorer"), admin: t("Administration"), remote: t("Autre serveur") };
  return (
    <>
      <Rail />
      <aside className="sidebar">
        {store.section === 'channels' ? (
          <header className="side-head">
            <button className="server-head" onClick={(e: any) => { const r = e.currentTarget.getBoundingClientRect(); store.openRoomMenu({ clientX: r.left + 8, clientY: r.bottom + 4 }, 'server'); }}
              onContextMenu={(e: any) => store.openRoomMenu(e, 'server')} aria-haspopup="menu" aria-label={t("Menu du serveur {name}", { name: titles.channels })}>
              <span className="server-head-name">{titles.channels}</span><span className="chevron open">›</span>
            </button>
            {store.canInvite ? <button className="icon-btn small" onClick={() => (store.modal = { kind: 'inviteLink', data: '' }, store.bump())} aria-label={t("Inviter des gens")} title={t("Inviter des gens")}><Icon name="userPlus" size={18} /></button> : null}
          </header>
        ) : <header className="side-head">{titles[store.section]}</header>}
        {store.section === 'home' ? <HomeList /> : store.section === 'channels' ? <ChannelList /> : store.section === 'admin' ? <AdminNav /> : store.section === 'remote' ? <RemoteServerList /> : <ExploreNav />}
        <VoicePanel />
        <UserPanel />
      </aside>
    </>
  );
}
