import { localPart, store } from '../store';
import { Icon, showLabel } from './common';
import { PersonAvatar, personHandlers } from './People';
import { N_, locale, t } from '../i18n';

const roleLabel: Record<string, string> = { owner: N_("Propriétaire"), admin: N_("Administrateurs"), member: N_("Membres"), none: N_("Participants") };

/** "aujourd'hui à 14:05", "hier", "le 3 novembre" */
function seenWhen(iso: string) {
  const d = new Date(iso);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return t("aujourd’hui à {time}", { time: d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) });
  if (days === 1) return t("hier");
  return t("le {date}", { date: d.toLocaleDateString(locale(), { day: 'numeric', month: 'long', ...(days > 300 ? { year: 'numeric' } : {}) }) });
}

export function Members() {
  const key = store.active;
  if (!key || !key.startsWith('room:') || !store.showMembers) return null;
  const jid = key.slice(5);
  const room = store.rooms.get(jid);
  if (!room || room.voice) return null; // voice channels: the people are in the stage and the sidebar
  const online = new Map(room.occupants.map((o) => [o.jid || o.nick, o]));
  if (!room.membersOnly) void store.loadParticipants(jid);
  const canModerate = room.affiliation === 'owner' || room.affiliation === 'admin';
  const groups = new Map<string, { name: string; id: string; online: boolean; nick?: string; aff: string }[]>();
  for (const o of room.occupants) {
    const aff = o.affiliation;
    const list = groups.get(aff) ?? [];
    list.push({ name: o.nick, id: o.jid || o.nick, online: true, nick: o.nick, aff });
    groups.set(aff, list);
  }
  // offline members of private groups
  const lastSeen = new Map<string, string>();
  for (const m of room.members ?? []) {
    if (online.has(m.jid) || store.isBlocked(m.jid)) continue;
    const list = groups.get('offline') ?? [];
    list.push({ name: m.nick || store.displayName(m.jid), id: m.jid, online: false, aff: m.affiliation });
    if (m.last) lastSeen.set(m.jid, m.last);
    groups.set('offline', list);
  }
  groups.get('offline')?.sort((a, b) => (lastSeen.get(b.id) ?? '').localeCompare(lastSeen.get(a.id) ?? '') || a.name.localeCompare(b.name));
  const order = ['owner', 'admin', 'member', 'none', 'offline'];
  return (
    <aside className="members" aria-label={t("Membres")}>
      {order.filter((g) => groups.get(g)?.length).map((g) => (
        <section key={g}>
          <h3>{g === 'offline' ? t("Hors ligne") : t(roleLabel[g])} — {groups.get(g)!.length}</h3>
          {groups.get(g)!.map((m) => {
            const occ = m.nick ? room.occupants.find((o) => o.nick === m.nick) : undefined;
            return (
              <div key={m.id + (m.nick ?? '')} className={'member' + (m.online ? '' : ' offline')} role="button" tabIndex={0}
                {...personHandlers({ jid: occ ? occ.jid : m.id, nick: m.nick, room: jid }, true)}>
                <PersonAvatar jid={occ ? occ.jid : m.id} name={m.name} size={32} show={m.online ? occ?.show ?? 'available' : 'offline'} />
                <span className="conv-text">
                  <span className="conv-title">{m.name}</span>
                  <span className="conv-sub">{occ?.status || (m.online ? t(showLabel[occ?.show ?? 'available']) : lastSeen.has(m.id) ? t("vu {when}", { when: seenWhen(lastSeen.get(m.id)!) }) : '')}</span>
                </span>
                {canModerate && m.nick && m.nick !== room.nick && m.aff !== 'owner' ? (
                  <button className="icon-btn small" title={t("Exclure {name}", { name: m.name })} aria-label={t("Exclure {name}", { name: m.name })}
                    onClick={(e: MouseEvent) => (e.stopPropagation(), void store.muc.kick(jid, m.nick!).catch((err) => store.toast(t("Exclusion impossible : ") + (err?.condition ?? err))))}>
                    <Icon name="x" size={14} />
                  </button>
                ) : null}
              </div>
            );
          })}
        </section>
      ))}
      {room.membersOnly ? (
        <button className="secondary full" onClick={() => (store.modal = { kind: 'invite', data: jid }, store.bump())}>{t("Inviter quelqu’un")}</button>
      ) : null}
      <p className="muted small room-addr" title={t("Adresse du salon")}>{localPart(jid)}</p>
    </aside>
  );
}
