// Right-click menu and profile card for any person (contact list, room members, messages, voice).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { makeAvatar } from '../../xmpp';
import { store } from '../store';
import { Avatar, Icon, Modal, showLabel } from './common';
import { t } from '../i18n';

/** Props to make any element open the person menu (right click / long press) and the profile (click). */
export function personHandlers(target: { jid: string; nick?: string; room?: string }, clickOpensProfile = false) {
  return {
    onContextMenu: (e: MouseEvent) => store.openMenu(e, target),
    ...(clickOpensProfile ? { onClick: (e: MouseEvent) => (e.stopPropagation(), store.showProfile(target)) } : {}),
    'data-person': target.jid || target.nick,
  };
}

/** Avatar using the person's published picture when there is one. */
export function PersonAvatar({ jid, name, size = 40, show, speaking }: { jid: string; name: string; size?: number; show?: any; speaking?: boolean }) {
  return <Avatar name={name} id={jid || name} size={size} show={show} speaking={speaking} src={store.avatarOf(jid)} />;
}

function relation(jid: string) {
  const it = store.client.roster.get(jid);
  if (!it) return 'none';
  if (it.subscription === 'both') return 'friend';
  if (it.ask || it.subscription === 'to') return it.subscription === 'to' ? 'following' : 'asked';
  return 'none';
}

export function ContextMenu() {
  const m = store.menu;
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(m.x, window.innerWidth - r.width - 8), y: Math.min(m.y, window.innerHeight - r.height - 8) });
  }, [m?.x, m?.y, m?.jid, m?.nick]);
  useEffect(() => {
    if (!m) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      if (e.type === 'mousedown' && ref.current?.contains(e.target as Node)) return;
      store.closeMenu();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [m]);
  if (!m) return null;

  const me = m.jid === store.me;
  const room = m.room ? store.rooms.get(m.room) : undefined;
  const myAff = room?.affiliation ?? 'none';
  const occ = room && m.nick ? room.occupants.find((o) => o.nick === m.nick) : undefined;
  const theirAff = occ?.affiliation ?? room?.members?.find((x) => x.jid === m.jid)?.affiliation ?? 'none';
  const canMod = !!room && !me && (myAff === 'owner' || (myAff === 'admin' && theirAff !== 'owner' && theirAff !== 'admin'));
  const rel = m.jid ? relation(m.jid) : 'none';
  const name = m.jid ? store.displayName(m.jid) : m.nick ?? '';
  const gcPeers: any[] = store.groupCall ? [...((store.groupCall as any).peers?.values?.() ?? [])] : [];
  const inMyCall = gcPeers.some((p) => (m.jid && p.jid === m.jid) || (m.nick && p.nick === m.nick));
  const volKey = m.jid || m.nick || '';
  const modAction = (action: 'mute' | 'kick' | 'ban') => {
    store.modal = { kind: 'modAction', data: { room: m.room, action, nick: m.nick, jid: m.jid, name } };
    store.bump();
  };
  const item = (label: string, icon: string, fn: () => void, danger = false, disabled = false) => (
    <button role="menuitem" className={'menu-item' + (danger ? ' danger' : '')} disabled={disabled} onClick={() => (store.closeMenu(), fn())}>
      <Icon name={icon} size={16} /> {label}
    </button>
  );
  return (
    <div className="context-menu" ref={ref} role="menu" aria-label={t("Actions pour {name}", { name })} style={{ left: pos.x || m.x, top: pos.y || m.y }}>
      <div className="menu-head">{name}{m.nick && m.nick !== name ? <span className="muted"> ({m.nick})</span> : null}</div>
      {item(t("Profil"), 'users', () => store.showProfile(m))}
      {!me && m.jid ? item(t("Envoyer un message"), 'send', () => store.messageUser(m.jid)) : null}
      {!me && m.room && m.nick ? item(t("Mentionner"), 'hash', () => store.mention(m.room!, m.nick!)) : null}
      {!me && m.jid && rel === 'friend' ? item(t("Appel vocal"), 'phone', () => (store.messageUser(m.jid), void store.startCall(m.jid, false)), false, !!store.call) : null}
      {!me && m.jid && rel === 'friend' ? item(t("Appel vidéo"), 'video', () => (store.messageUser(m.jid), void store.startCall(m.jid, true)), false, !!store.call) : null}
      {!me && m.jid && rel === 'none' ? item(t("Ajouter en ami"), 'plus', () => void store.addContact(m.jid, '')) : null}
      {!me && m.jid && rel === 'asked' ? item(t("Demande envoyée"), 'check', () => {}, false, true) : null}
      {!me && m.jid && (rel === 'friend' || rel === 'following') ? item(t("Retirer des amis"), 'x', () => void store.removeContact(m.jid), true) : null}
      {m.jid ? item(t("Copier l’adresse"), 'file', () => void store.copy(m.jid)) : null}
      {!me && m.jid && !m.room && store.conversations.has('dm:' + m.jid) && store.dmShown(m.jid) ? item(t("Fermer la conversation"), 'x', () => store.closeDm(m.jid)) : null}
      {!me && m.jid ? <div className="menu-sep" /> : null}
      {!me && m.jid && !store.isBlocked(m.jid) ? item(t("Bloquer"), 'ban', () => {
        if (confirm(t("Bloquer {name} ? Vous ne recevrez plus ses messages, ses appels ni ses demandes d’ami, et il ne verra plus si vous êtes en ligne. Dans les salons, ses messages seront masqués.", { name }))) void store.setBlocked(m.jid, true);
      }, true) : null}
      {!me && m.jid && store.isBlocked(m.jid) ? item(t("Débloquer"), 'ban', () => void store.setBlocked(m.jid, false)) : null}
      {!me && inMyCall ? (
        <label className="menu-volume" onMouseDown={(e: any) => e.stopPropagation()}>
          <Icon name="speaker" size={16} />{" "}{t("Volume")}<input type="range" min={0} max={200} step={5} value={Math.round((store.volumes[volKey] ?? 1) * 100)} aria-label={t("Volume de {name}", { name })}
            onInput={(e: any) => store.setVolume(volKey, +e.target.value / 100)} />
          <span className="small">{Math.round((store.volumes[volKey] ?? 1) * 100)} %</span>
        </label>
      ) : null}
      {canMod ? <div className="menu-sep" /> : null}
      {canMod && occ && occ.role !== 'visitor' ? item(t("Rendre muet…"), 'micOff', () => modAction('mute')) : null}
      {canMod && occ?.role === 'visitor' ? item(t("Rendre la parole"), 'mic', () => void store.moderate(m.room!, 'unmute', { nick: m.nick }).catch(() => {})) : null}
      {canMod && m.jid && room?.moderated && !room.membersOnly && theirAff === 'none' ? item(t("Autoriser à écrire (membre)"), 'check', () => void store.moderate(m.room!, 'member', { jid: m.jid }).catch(() => {})) : null}
      {canMod && occ ? item(t("Exclure du salon…"), 'logout', () => modAction('kick'), true) : null}
      {canMod && m.jid && room?.membersOnly ? item(t("Retirer du groupe"), 'x', () => void store.moderate(m.room!, 'remove', { jid: m.jid }).catch(() => {}), true) : null}
      {canMod && m.jid ? item(t("Bannir…"), 'ban', () => modAction('ban'), true) : null}
      {canMod && m.jid && myAff === 'owner' && theirAff !== 'admin' ? item(t("Nommer modérateur (admin)"), 'gear', () => void store.moderate(m.room!, 'admin', { jid: m.jid }).catch(() => {})) : null}
      {canMod && m.jid && myAff === 'owner' && theirAff === 'admin' ? item(t("Retirer modérateur"), 'gear', () => void store.moderate(m.room!, 'member', { jid: m.jid }).catch(() => {})) : null}
    </div>
  );
}

export function ProfileCard({ jid, nick, room }: { jid: string; nick?: string; room?: string }) {
  const me = jid === store.me;
  const p = jid ? store.profiles.peek(jid) : undefined;
  const pres = jid ? (me ? { show: store.myShow, status: store.myStatus, priority: 0 } : store.presence(jid)) : null;
  const name = jid ? store.displayName(jid) : nick ?? '';
  const rel = jid ? relation(jid) : 'none';
  const shared = jid ? [...store.rooms.values()].filter((r) => r.occupants.some((o) => o.jid === jid) || r.members?.some((m) => m.jid === jid)) : [];
  const [editNick, setEditNick] = useState(p?.nick ?? store.myNick());
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const close = () => ((store.modal = null), store.bump());
  const upload = async (f: File) => {
    setBusy(true);
    try {
      await makeAvatar(f); // validates it is an image
      await store.profiles.setAvatar(f);
      store.toast(t("Avatar mis à jour"));
    } catch (e: any) {
      store.toast(t("Image invalide : ") + (e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t("Profil")} onClose={close}>
      <div className="profile-card">
        <div className="profile-banner" style={{ background: `linear-gradient(135deg, ${'#17a58c'}, ${'#3f7fd6'})` }} />
        <div className="profile-avatar">
          <PersonAvatar jid={jid} name={name} size={88} show={jid ? (pres ? pres.show : 'offline') : undefined} />
          {me ? (
            <button className="avatar-edit" onClick={() => fileRef.current?.click()} disabled={busy} aria-label={t("Changer d’avatar")} title={t("Changer d’avatar")}>
              <Icon name="clip" size={16} />
            </button>
          ) : null}
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e: any) => e.target.files[0] && void upload(e.target.files[0])} />
        </div>
        <div className="profile-body">
          <h3 className="profile-name">{name}</h3>
          {jid ? <div className="muted">{jid}</div> : <div className="muted">{t("adresse masquée par le salon")}</div>}
          {nick && nick !== name ? <div className="muted small">{t("pseudo dans le salon : {nick}", { nick })}</div> : null}
          {pres ? <div className="profile-status"><span className={'status-dot inline ' + pres.show} /> {pres.status || t(showLabel[pres.show])}</div> : jid ? <div className="profile-status muted">{t("Hors ligne ou statut privé")}</div> : null}
          {!me && jid ? (
            <div className="profile-rel">{rel === 'friend' ? t("Ami") : rel === 'asked' ? t("Demande d’ami envoyée") : rel === 'following' ? t("Vous voyez sa présence") : t("Pas encore ami")}</div>
          ) : null}
          {shared.length ? (
            <div className="profile-section">
              <h4>{me ? t("Vos salons") : t("En commun")}</h4>
              <div className="chips">{shared.map((r) => <button key={r.jid} className="chip" onClick={() => (close(), store.open('room:' + r.jid))}>{r.membersOnly ? '👥' : '#'} {r.name}</button>)}</div>
            </div>
          ) : null}
          {me ? (
            <form className="profile-section" onSubmit={(e: Event) => {
              e.preventDefault();
              void store.profiles.setNick(editNick.trim()).then(() => store.toast(t("Pseudo enregistré")), (err) => store.toast(t("Erreur : ") + (err?.condition ?? err)));
            }}>
              <label>{t("Pseudo affiché")}<input name="nick" maxLength={40} value={editNick} onInput={(e: any) => setEditNick(e.target.value)} /></label>
              <div className="modal-foot">
                {p?.avatar ? <button type="button" className="secondary" onClick={() => void store.profiles.setAvatar(null)}>{t("Retirer l’avatar")}</button> : null}
                <button className="primary">{t("Enregistrer")}</button>
              </div>
            </form>
          ) : (
            <div className="modal-foot">
              {jid ? <button className="primary" onClick={() => store.messageUser(jid)}>{t("Envoyer un message")}</button> : null}
              {jid && rel === 'none' ? <button className="secondary" onClick={() => void store.addContact(jid, '')}>{t("Ajouter en ami")}</button> : null}
              {jid && rel === 'friend' ? <button className="secondary" disabled={!!store.call} onClick={() => (store.messageUser(jid), void store.startCall(jid, false))}>{t("Appeler")}</button> : null}
              {room && nick ? <button className="secondary" onClick={() => (close(), store.mention(room, nick))}>{t("Mentionner")}</button> : null}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

