// Friends page, "En ligne", "Tous", "En attente", "Ajouter un ami".
import { useState } from 'react';
import { localPart, store } from '../store';
import { Icon, showLabel } from './common';
import { PersonAvatar, personHandlers } from './People';
import { t } from '../i18n';

type Tab = 'online' | 'all' | 'pending' | 'blocked' | 'add';

function friends() {
  return [...store.client.roster.values()]
    .filter((c) => (c.subscription === 'both' || c.subscription === 'to' || c.subscription === 'from') && !store.isBlocked(c.jid))
    .map((c) => c.jid)
    .sort((a, b) => store.displayName(a).localeCompare(store.displayName(b)));
}
const outgoing = () => [...store.client.roster.values()].filter((c) => c.ask && c.subscription !== 'both' && c.subscription !== 'to').map((c) => c.jid);

function Row({ jid, children, sub }: { jid: string; children?: any; sub?: string }) {
  const p = store.presence(jid);
  return (
    <div className="friend-row" data-friend={jid} {...personHandlers({ jid })}>
      <PersonAvatar jid={jid} name={store.displayName(jid)} size={36} show={p ? p.show : 'offline'} />
      <span className="conv-text">
        <span className="conv-title">{store.displayName(jid)} <span className="muted small">{jid}</span></span>
        <span className="conv-sub">{sub ?? (p ? p.status || t(showLabel[p.show]) : t("Hors ligne"))}</span>
      </span>
      <span className="friend-actions">{children}</span>
    </div>
  );
}

const act = (icon: string, label: string, fn: () => void, cls = '') => (
  <button className={'round-btn small ' + cls} onClick={(e: any) => (e.stopPropagation(), fn())} title={label} aria-label={label}><Icon name={icon} size={18} /></button>
);

function AddFriend() {
  const [jid, setJid] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!jid.trim()) return;
    try {
      const full = jid.trim().includes('@') ? jid.trim() : `${jid.trim()}@${store.client.conn.domain}`;
      await store.client.addContact(full, '');
      setMsg({ ok: true, text: t("Demande d’ami envoyée à {full}.", { full }) });
      setJid('');
      store.bump();
    } catch (err: any) {
      setMsg({ ok: false, text: t("Impossible : ") + (err?.condition ?? err?.message ?? err) });
    }
  };
  return (
    <div className="add-friend">
      <h2>{t("Ajouter un ami")}</h2>
      <p className="muted">{t("Tu peux ajouter quelqu’un avec son nom d’utilisateur, ou son adresse complète sur n’importe quel serveur XMPP (ami@jabber.fr).")}</p>
      <form className={'add-friend-box' + (msg ? (msg.ok ? ' ok' : ' bad') : '')} onSubmit={submit}>
        <input name="friend" value={jid} onInput={(e: any) => (setJid(e.target.value), setMsg(null))} placeholder={t("nom d’utilisateur ou ami@{domain}", { domain: store.client.conn.domain })} aria-label={t("Adresse de l’ami")} autoFocus />
        <button className="primary" disabled={!jid.trim()}>{t("Envoyer une demande d’ami")}</button>
      </form>
      {msg ? <p className={msg.ok ? 'ok-text' : 'error'}>{msg.text}</p> : null}
    </div>
  );
}

export function FriendsView() {
  const [tab, setTab] = useState<Tab>('online');
  const all = friends();
  const online = all.filter((j) => store.presence(j));
  const incoming = [...store.requests];
  const sent = outgoing();
  const pendingCount = incoming.length + store.invitations.length;
  const tabBtn = (t: Tab, label: string, extra?: any) => (
    <button className={'tab' + (tab === t ? ' active' : '') + (t === 'add' ? ' add-tab' : '')} onClick={() => setTab(t)} role="tab" aria-selected={tab === t}>{label}{extra}</button>
  );
  const message = (j: string) => store.open('dm:' + j);
  const list = tab === 'online' ? online : all;
  return (
    <main className="chat friends-view" aria-label={t("Amis")}>
      <header className="chat-head">
        <button className="icon-btn mobile-only" onClick={() => (store.mobileChat = false, store.bump())} aria-label={t("Retour")}><Icon name="back" /></button>
        <Icon name="users" />
        <h2 className="chat-title">{t("Amis")}</h2>
        <nav className="friend-tabs" role="tablist">
          {tabBtn('online', t("En ligne"))}
          {tabBtn('all', t("Tous"))}
          {tabBtn('pending', t("En attente"), pendingCount ? <span className="badge">{pendingCount}</span> : null)}
          {store.client.blocked.size ? tabBtn('blocked', t("Bloqués")) : null}
          {tabBtn('add', t("Ajouter un ami"))}
        </nav>
      </header>
      <div className="friends-body">
        {tab === 'blocked' ? (
          <>
            <h3 className="friends-count">{t("Bloqués — {0}", { 0: store.client.blocked.size })}</h3>
            {[...store.client.blocked].sort().map((j) => (
              <Row key={j} jid={j} sub={j.includes('@') ? t("Bloqué") : t("Serveur entier bloqué")}>
                {act('ban', t("Débloquer {0}", { 0: j }), () => void store.setBlocked(j, false))}
              </Row>
            ))}
            {!store.client.blocked.size ? <p className="empty-big">{t("Personne n’est bloqué.")}</p> : null}
          </>
        ) : tab === 'add' ? <AddFriend /> : tab === 'pending' ? (
          <>
            <h3 className="friends-count">{t("En attente — {0}", { 0: incoming.length + sent.length + store.invitations.length })}</h3>
            {incoming.map((j) => (
              <Row key={j} jid={j} sub={t("Demande d’ami reçue")}>
                {act('check', t("Accepter {j}", { j }), () => store.approve(j), 'accept')}
                {act('x', t("Refuser {j}", { j }), () => store.deny(j), 'hang')}
              </Row>
            ))}
            {sent.map((j) => (
              <Row key={j} jid={j} sub={t("Demande d’ami envoyée")}>
                {act('x', t("Annuler la demande à {j}", { j }), () => void store.removeContact(j))}
              </Row>
            ))}
            {store.invitations.map((i) => (
              <div key={i.room} className="friend-row">
                <span className="conv-icon"><Icon name="users" size={22} /></span>
                <span className="conv-text"><span className="conv-title">{store.rooms.get(i.room)?.name ?? localPart(i.room)}</span><span className="conv-sub">{t("Invitation de {0} dans un groupe", { 0: localPart(i.from) })}</span></span>
                <span className="friend-actions">
                  {act('check', t("Accepter l’invitation"), () => void store.acceptInvitation(i.room), 'accept')}
                  {act('x', t("Refuser l’invitation"), () => store.declineInvitation(i.room), 'hang')}
                </span>
              </div>
            ))}
            {!incoming.length && !sent.length && !store.invitations.length ? <p className="empty-big">{t("Aucune demande en attente.")}</p> : null}
          </>
        ) : (
          <>
            <h3 className="friends-count">{tab === 'online' ? t("En ligne") : t("Tous les amis")} — {list.length}</h3>
            {list.map((j) => (
              <Row key={j} jid={j}>
                {act('chat', t("Envoyer un message à {0}", { 0: store.displayName(j) }), () => message(j))}
                {act('phone', t("Appeler {0}", { 0: store.displayName(j) }), () => void store.startCall(j, false))}
                {act('x', t("Retirer {0} des amis", { 0: store.displayName(j) }), () => {
                  if (confirm(t("Retirer {0} de tes amis ?", { 0: store.displayName(j) }))) void store.removeContact(j);
                }, 'hang')}
              </Row>
            ))}
            {!list.length ? (
              <div className="empty-big">
                {!all.length ? <h2 className="welcome-title">{t("Bienvenue, {0} !", { 0: store.myNick() })}</h2> : null}
                <p>{all.length ? (tab === 'online' ? t("Aucun ami en ligne pour l’instant.") : t("Tu n’as pas encore d’amis ici.")) : t("Ajoute des amis pour discuter, les appeler et les voir en ligne ici.")}</p>
                <button className="primary" onClick={() => setTab('add')}>{t("Ajouter un ami")}</button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
