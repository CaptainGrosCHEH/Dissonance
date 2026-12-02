// Right-click menu of a room in the list (and of the server: its icon in the bar on the left, or
// its name above the list of rooms).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { localPart, store } from '../store';
import { Icon } from './common';
import { t } from '../i18n';

/** Props for any element that opens the room menu (right click, or the keyboard's menu key). */
export function roomMenuHandlers(jid: string) {
  return { onContextMenu: (e: MouseEvent) => store.openRoomMenu(e, 'room', jid) };
}

export function RoomMenu() {
  const m = store.roomMenu;
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(m.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(m.y, window.innerHeight - r.height - 8)) });
  }, [m?.x, m?.y, m?.jid, m?.kind]);
  useEffect(() => {
    if (!m) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      if (e.type === 'mousedown' && ref.current?.contains(e.target as Node)) return;
      store.closeRoomMenu();
    };
    for (const ev of ['mousedown', 'keydown', 'resize', 'blur']) window.addEventListener(ev, close);
    return () => {
      for (const ev of ['mousedown', 'keydown', 'resize', 'blur']) window.removeEventListener(ev, close);
    };
  }, [m]);
  useEffect(() => {
    if (m) (ref.current?.querySelector('button:not([disabled])') as HTMLElement | null)?.focus();
  }, [m?.jid, m?.kind]);
  if (!m) return null;

  const item = (label: string, icon: string, fn: () => void, danger = false) => (
    <button role="menuitem" className={'menu-item' + (danger ? ' danger' : '')} onClick={() => (store.closeRoomMenu(), fn())}>
      <Icon name={icon} size={16} /> {label}
    </button>
  );
  const sep = (k: string) => <div className="menu-sep" key={k} />;
  const modal = (kind: string, data?: any) => ((store.modal = { kind, data }), store.bump());
  // keyboard: up and down move between the entries
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('button.menu-item') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };

  let title = '';
  let body: any[] = [];
  if (m.kind === 'server') {
    title = store.serverName || store.client.conn.domain;
    const unread = [...store.conversations.values()].some((c) => c.kind === 'room' && c.unread && !store.rooms.get(c.jid)?.membersOnly && !store.isRemoteRoom(c.jid));
    body = [
      store.canInvite ? item(t("Inviter des gens"), 'userPlus', () => modal('inviteLink', '')) : null,
      unread ? item(t("Tout marquer comme lu"), 'check', () => store.markServerRead()) : null,
      store.canCreateChannels ? item(t("Créer un salon"), 'plus', () => modal('channel', 'text')) : null,
      store.canManageRooms ? item(t("Créer une catégorie"), 'plus', () => {
        const name = window.prompt(t("Nom de la nouvelle catégorie"), '')?.trim();
        if (name) void store.setCategories([...store.categories, name]);
      }) : null,
      item(t("Explorer les salons"), 'compass', () => store.setSection('explore')),
      store.isAdmin ? sep('s1') : null,
      store.adminPerms.has('*') ? item(t("Identité du serveur (nom, icône, salon d’accueil)"), 'gear', () => store.openAdmin('identity')) : null,
      store.isAdmin ? item(t("Administration du serveur"), 'shield', () => store.setSection('admin')) : null,
    ];
  } else {
    const jid = m.jid;
    const meta = store.rooms.get(jid);
    const key = 'room:' + jid;
    const conv = store.conversations.get(key);
    const entry = store.channelEntries().find((r) => r.jid === jid);
    const name = meta?.name || entry?.name || localPart(jid);
    const joined = !!meta?.joined;
    const voice = !!(meta?.voice || entry?.voice);
    const aff = meta?.affiliation ?? 'none';
    const manager = aff === 'owner' || aff === 'admin';
    const staff = store.canManageRooms && !store.isRemoteRoom(jid);
    const inVoice = store.groupCall?.room === jid;
    const current = entry?.category ?? meta?.category ?? '';
    const categories = [...store.categories, ...(current && !store.categories.includes(current) ? [current] : [])].filter((c) => c !== current);
    const canInvite = store.canInvite && !store.isRemoteRoom(jid) && (!meta?.membersOnly || manager || !!(meta as any)?.allowInvites);
    title = (voice ? '🔊 ' : '#') + name;
    body = [
      conv?.unread ? item(t("Marquer comme lu"), 'check', () => store.clearUnread(key)) : null,
      !joined ? item(t("Rejoindre le salon"), 'plus', () => void store.enterRoom(jid, name)) : item(t("Ouvrir"), 'chat', () => store.open(key)),
      voice && !inVoice ? item(t("Rejoindre le vocal"), 'speaker', async () => {
        if (!joined) await store.enterRoom(jid, name);
        void store.joinVoice(jid);
      }) : null,
      inVoice ? item(t("Quitter le vocal"), 'hangup', () => store.leaveVoice()) : null,
      canInvite ? item(t("Inviter des gens"), 'userPlus', () => modal('inviteLink', jid)) : null,
      item(t("Copier l’adresse du salon"), 'link', () => void store.copy(jid)),
      manager || staff ? sep('s1') : null,
      joined && (manager || staff) ? item(t("Paramètres du salon"), 'gear', () => modal('roomSettings', jid)) : null,
      staff && categories.length ? <div className="menu-label" key="cat">{t("Déplacer vers")}</div> : null,
      ...(staff ? categories.map((c) => <button key={'c-' + c} role="menuitem" className="menu-item sub" onClick={() => (store.closeRoomMenu(), void store.moveRoom(jid, c))}>{c}</button>) : []),
      staff && current ? item(t("Retirer de la catégorie « {name} »", { name: current }), 'x', () => void store.moveRoom(jid, '')) : null,
      joined ? sep('s2') : null,
      joined ? item(t("Quitter le salon"), 'logout', () => void store.leaveRoom(jid), true) : null,
      aff === 'owner' || staff ? item(t("Supprimer le salon"), 'trash', () => {
        if (window.confirm(t("Supprimer définitivement « {name} » et tout son historique ?", { name }))) void store.deleteRoom(jid);
      }, true) : null,
    ];
  }
  return (
    <div className="context-menu room-menu" ref={ref} role="menu" aria-label={t("Actions pour {name}", { name: title })} style={{ left: pos.x || m.x, top: pos.y || m.y }} onKeyDown={onKey}>
      <div className="menu-head">{title}</div>
      {body.filter(Boolean)}
    </div>
  );
}
