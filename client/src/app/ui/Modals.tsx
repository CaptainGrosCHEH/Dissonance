import { useEffect, useState } from 'react';
import { InviteLinkModal } from './Invite';
import { LanguageSelect } from './LanguageSelect';
import { type DeviceInfo, type RoomConfig, type Show, type Trust, formatFingerprint } from '../../xmpp';
import { localPart, store } from '../store';
import { Avatar, Icon, Modal, showLabel } from './common';
import { ProfileCard } from './People';
import { SecurityModal } from './Security';
import { VoiceSettings } from './VoiceSettings';
import { N_, t } from '../i18n';
import { RoomWebhooks } from './Bots';
import { CategoryPermissions, PermissionsEditor } from './Permissions';

const close = () => {
  store.modal = null;
  store.bump();
};

function useAsync() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
      close();
    } catch (e: any) {
      setErr(e?.condition ? t("Erreur : {condition}", { condition: e.condition }) : e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, run };
}

function CreateMenu() {
  const go = (kind: string, data?: string) => {
    store.modal = { kind, data };
    store.bump();
  };
  return (
    <Modal title={t("Créer ou rejoindre")} onClose={close}>
      <div className="choice-list">
        {store.canCreateChannels ? (
          <>
            <button className="choice" onClick={() => go('channel', 'text')}><Icon name="hash" size={28} /><span><b>{t("Nouveau salon")}</b><br /><span className="muted">{t("Salon textuel ouvert à tous")}</span></span></button>
            <button className="choice" onClick={() => go('channel', 'voice')}><Icon name="speaker" size={28} /><span><b>{t("Nouveau salon vocal")}</b><br /><span className="muted">{t("Un clic pour rejoindre et parler, en un clic")}</span></span></button>
          </>
        ) : <p className="muted small">{t("Vos groupes ne permettent pas de créer des salons publics.")}</p>}
        {store.canCreateGroups ? <button className="choice" onClick={() => go('group')}><Icon name="users" size={28} /><span><b>{t("Nouveau groupe privé")}</b><br /><span className="muted">{t("Sur invitation, pour tes amis")}</span></span></button> : null}
        <button className="choice" onClick={() => go('join')}><Icon name="compass" size={28} /><span><b>{t("Rejoindre par adresse")}</b><br /><span className="muted">salon@conference.exemple.fr</span></span></button>
      </div>
    </Modal>
  );
}

function AddContact() {
  const [jid, setJid] = useState('');
  const [name, setName] = useState('');
  const { busy, err, run } = useAsync();
  return (
    <Modal title={t("Ajouter un contact")} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(() => store.addContact(jid.trim(), name.trim())))}>
        <label>{t("Adresse")}<input name="jid" required value={jid} onInput={(e: any) => setJid(e.target.value)} placeholder={t("ami ou ami@{domain}", { domain: store.client.conn.domain })} autoFocus /></label>
        <label>{t("Nom affiché (facultatif)")}<input name="name" value={name} onInput={(e: any) => setName(e.target.value)} /></label>
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className="primary" disabled={busy}>{t("Envoyer la demande")}</button></div>
      </form>
    </Modal>
  );
}

function NewChannel({ kind }: { kind?: string }) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [voice, setVoice] = useState(kind?.split(':')[0] === 'voice');
  const [category, setCategory] = useState(kind?.includes(':') ? kind.slice(kind.indexOf(':') + 1) : '');
  const cats = [...new Set([...store.categories, ...store.channelEntries().map((r) => r.category).filter(Boolean)])];
  const { busy, err, run } = useAsync();
  const choice = (v: boolean, icon: string, label: string, sub: string) => (
    <label className={'type-choice' + (voice === v ? ' on' : '')}>
      <input type="radio" name="kind" value={v ? 'voice' : 'text'} checked={voice === v} onChange={() => setVoice(v)} />
      <Icon name={icon} size={24} />
      <span className="conv-text"><span className="conv-title">{label}</span><span className="conv-sub">{sub}</span></span>
    </label>
  );
  return (
    <Modal title={t("Créer un salon")} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(async () => {
        await store.createChannel(name.trim(), desc.trim(), voice, category);
        store.section = 'channels';
      }))}>
        <div className="type-choices" role="radiogroup" aria-label={t("Type de salon")}>
          {choice(false, 'hash', t("Textuel"), t("Messages, images, fichiers, émojis"))}
          {choice(true, 'speaker', t("Vocal"), t("Discuter à la voix, en vidéo ; un clic pour rejoindre"))}
        </div>
        <label>{t("Nom du salon")}<input name="name" required maxLength={60} value={name} onInput={(e: any) => setName(e.target.value)} placeholder={voice ? t("Salon vocal") : t("général")} autoFocus /></label>
        <label>{t("Description")}<input name="desc" value={desc} onInput={(e: any) => setDesc(e.target.value)} placeholder={t("De quoi parle-t-on ici ?")} /></label>
        {cats.length ? (
          <label>{t("Catégorie")}<select name="category" value={category} onChange={(e: any) => setCategory(e.target.value)}>
              <option value="">{t("aucune")}</option>
              {cats.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        ) : null}
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className="primary" disabled={busy}>{t("Créer")}</button></div>
      </form>
    </Modal>
  );
}

function NewGroup({ room }: { room?: string }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const { busy, err, run } = useAsync();
  const contacts = [...store.client.roster.values()].filter((c) => c.subscription === 'both' || c.subscription === 'to');
  const toggle = (j: string) => setPicked(picked.includes(j) ? picked.filter((x) => x !== j) : [...picked, j]);
  const members = () => [...picked, ...extra.split(/[\s,;]+/).filter(Boolean).map((j) => (j.includes('@') ? j : `${j}@${store.client.conn.domain}`))];
  return (
    <Modal title={room ? t("Inviter dans le groupe") : t("Nouveau groupe privé")} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(async () => {
        if (room) for (const m of members()) store.muc.invite(room, m);
        else await store.createGroup(name.trim(), members());
        if (room) store.toast(t("Invitations envoyées"));
      }))}>
        {!room ? <label>{t("Nom du groupe")}<input name="name" required maxLength={60} value={name} onInput={(e: any) => setName(e.target.value)} placeholder={t("Les copains")} autoFocus /></label> : null}
        <div className="pick-list">
          {contacts.length ? contacts.map((c) => (
            <label key={c.jid} className="pick">
              <input type="checkbox" checked={picked.includes(c.jid)} onChange={() => toggle(c.jid)} />
              <Avatar name={store.displayName(c.jid)} id={c.jid} size={28} />
              <span>{store.displayName(c.jid)}</span>
              <span className="muted small">{c.jid}</span>
            </label>
          )) : <p className="muted">{t("Tu n’as pas encore de contact : saisis des adresses ci-dessous.")}</p>}
        </div>
        <label>{t("Autres adresses (séparées par des virgules)")}<input name="extra" value={extra} onInput={(e: any) => setExtra(e.target.value)} /></label>
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className="primary" disabled={busy}>{room ? t("Inviter") : t("Créer le groupe")}</button></div>
      </form>
    </Modal>
  );
}

function JoinRoom() {
  const [jid, setJid] = useState('');
  const { busy, err, run } = useAsync();
  return (
    <Modal title={t("Rejoindre un salon")} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(async () => {
        const full = jid.includes('@') ? jid.trim() : `${jid.trim()}@${store.muc.service}`;
        await store.joinRoom(full);
        store.section = 'channels';
        store.open('room:' + full.toLowerCase());
      }))}>
        <label>{t("Adresse du salon")}<input name="jid" required value={jid} onInput={(e: any) => setJid(e.target.value)} placeholder={`nom@${store.muc.service}`} autoFocus /></label>
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className="primary" disabled={busy}>{t("Rejoindre")}</button></div>
      </form>
    </Modal>
  );
}

let installEvent: any = null;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    installEvent = e;
    store.bump();
  });
}

function Settings() {
  const [show, setShow] = useState<Show>(store.myShow);
  const [status, setStatus] = useState(store.myStatus);
  const notif = typeof Notification !== 'undefined' ? Notification.permission : 'denied';
  const standalone = typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches;
  return (
    <Modal title={t("Statut et paramètres")} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), store.setMyPresence(show, status.trim()), close())}>
        <div className="status-choices" role="radiogroup" aria-label={t("Statut")}>
          {(['available', 'away', 'dnd'] as Show[]).map((s) => (
            <label key={s} className={'status-choice' + (show === s ? ' on' : '')}>
              <input type="radio" name="show" checked={show === s} onChange={() => setShow(s)} />
              <span className={'status-dot inline ' + s} /> {t(showLabel[s])}
            </label>
          ))}
        </div>
        <label>{t("Message de statut")}<input name="status" maxLength={120} value={status} onInput={(e: any) => setStatus(e.target.value)} placeholder={t("En train de jouer…")} /></label>
        <div className="settings-rows">
          <div className="settings-row">
            <span><Icon name="bell" size={18} />{" "}{t("Notifications (même application fermée)")}</span>
            {store.pushState === 'on' ? <button type="button" className="small-btn" onClick={() => void store.disablePush()}>{t("Désactiver")}</button>
              : store.pushState === 'denied' || notif === 'denied' ? <span className="muted">{t("bloquées par le navigateur")}</span>
              : store.pushState === 'unsupported' ? (notif === 'granted' ? <span className="ok-text">{t("application ouverte seulement")}</span>
                : <button type="button" className="small-btn" onClick={() => void store.askNotifications()}>{t("Activer")}</button>)
              : <button type="button" className="small-btn" onClick={() => void store.enablePush()}>{t("Activer")}</button>}
          </div>
          {store.pushState === 'on' ? (
            <label className="check">
              <input type="checkbox" checked={store.pushPreview} onChange={(e: any) => void store.enablePush(e.target.checked)} />{" "}{t("Afficher le contenu des messages dans les notifications")}</label>
          ) : null}
          {store.linkPreviews ? (
            <label className="check">
              <input type="checkbox" name="show-previews" checked={store.showPreviews} onChange={(e: any) => store.setShowPreviews(e.target.checked)} />{" "}{t("Afficher un aperçu des liens (titre, image)")}</label>
          ) : null}
          <div className="settings-row">
            <span><Icon name="install" size={18} />{" "}{t("Application")}</span>
            {standalone ? <span className="ok-text">{t("installée")}</span>
              : installEvent ? <button type="button" className="small-btn" onClick={async () => { await installEvent.prompt(); installEvent = null; store.bump(); }}>{t("Installer")}</button>
              : <span className="muted small">{t("menu du navigateur → « Installer » ou « Sur l’écran d’accueil »")}</span>}
          </div>
          <div className="settings-row">
            <span><Icon name="lock" size={18} />{" "}{t("Chiffrement OMEMO")}</span>
            {store.omemoState === 'ready' ? <button type="button" className="small-btn" onClick={() => (store.modal = { kind: 'omemo' }, store.bump())}>{t("Mes appareils")}</button>
              : <span className="muted small">{store.omemoState === 'error' ? 'indisponible' : t("préparation…")}</span>}
          </div>
          {store.omemoState === 'ready' ? <div className="settings-row"><span className="muted small">{t("Empreinte de cet appareil")}</span><code className="fingerprint">{formatFingerprint(store.omemo.fingerprint)}</code></div> : null}
          <div className="settings-row"><span>{t("Compte")}</span><span className="muted">{store.me}</span></div>
          <div className="settings-row"><span>{t("Langue de l’interface")}</span><LanguageSelect compact /></div>
          <div className="settings-row"><span>{t("À l’ouverture de Dissonance")}</span>
            <select name="start-page" value={store.startPage} onChange={(e: any) => store.setStartPage(e.target.value)}>
              <option value="last">{t("reprendre là où j’étais")}</option>
              <option value="channels">{t("les salons du serveur")}</option>
              <option value="home">{t("les messages privés")}</option>
            </select>
          </div>
          <div className="settings-row"><span>{t("Dissonance {serverVersion}", { serverVersion: store.serverVersion })}</span><span className="muted small">{t("Logiciel libre (AGPL-3.0)")}{store.sourceUrl ? <> · <a href={store.sourceUrl} target="_blank" rel="noopener noreferrer">{t("code source")}</a></> : null}</span></div>
          <label className="settings-row check">
            <span>{t("Montrer aux autres quand j’écris")}</span>
            <input type="checkbox" checked={store.privacy.typing} onChange={(e: any) => store.savePrivacy({ typing: e.target.checked })} />
          </label>
          <label className="settings-row check">
            <span>{t("Envoyer les confirmations de lecture (« Lu », « Vu par »)")}</span>
            <input type="checkbox" checked={store.privacy.readReceipts} onChange={(e: any) => store.savePrivacy({ readReceipts: e.target.checked })} />
          </label>
          <div className="settings-row">
            <span><Icon name="mic" size={18} />{" "}{t("Voix et vidéo (micro, caméra, appuyer pour parler)")}</span>
            <button type="button" className="small-btn" onClick={() => (store.modal = { kind: 'voice' }, store.bump())}>{t("Régler")}</button>
          </div>
          <div className="settings-row">
            <span><Icon name="key" size={18} />{" "}{t("Sécurité (double authentification, mots de passe d’application)")}</span>
            <button type="button" className="small-btn" onClick={() => (store.modal = { kind: 'security' }, store.bump())}>{t("Gérer")}</button>
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="danger-btn" onClick={() => (close(), store.logout())}><Icon name="logout" size={16} />{" "}{t("Se déconnecter")}</button>
          <button className="primary">{t("Enregistrer")}</button>
        </div>
      </form>
    </Modal>
  );
}

function RoomSettings({ jid }: { jid: string }) {
  const room = store.rooms.get(jid);
  const owner = room?.affiliation === 'owner';
  const [cfg, setCfg] = useState<RoomConfig | null>(null);
  const { busy, err, run } = useAsync();
  useEffect(() => {
    if (owner) void store.muc.getConfig(jid).then(setCfg).catch(() => {});
  }, [jid, owner]);
  const [subject, setSubject] = useState(room?.subject ?? '');
  return (
    <Modal title={t("Paramètres — {0}", { 0: room?.name ?? localPart(jid) })} onClose={close} wide>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(async () => {
        if (subject !== (room?.subject ?? '')) store.muc.setSubject(jid, subject);
        if (owner && cfg) {
          await store.muc.setConfig(jid, { name: cfg.name, desc: cfg.desc, public: cfg.public, allowInvites: cfg.allowInvites,
            moderated: cfg.moderated, category: cfg.category ?? '', slowMode: cfg.slowMode ?? 0, ...(cfg.voice ? { voiceSpeak: cfg.voiceSpeak ?? 'all' } : {}) });
        }
        await store.refreshRoomInfo(jid);
      }))}>
        <label>{t("Sujet affiché")}<input name="subject" value={subject} onInput={(e: any) => setSubject(e.target.value)} /></label>
        {owner && cfg ? (
          <>
            <label>{t("Nom")}<input name="name" value={cfg.name} onInput={(e: any) => setCfg({ ...cfg, name: e.target.value })} /></label>
            <label>{t("Description")}<input name="desc" value={cfg.desc} onInput={(e: any) => setCfg({ ...cfg, desc: e.target.value })} /></label>
            {!cfg.membersOnly ? <label className="check"><input type="checkbox" checked={cfg.public} onChange={(e: any) => setCfg({ ...cfg, public: e.target.checked })} />{" "}{t("Visible dans l’annuaire")}</label> : null}
            {cfg.membersOnly ? <label className="check"><input type="checkbox" checked={cfg.allowInvites} onChange={(e: any) => setCfg({ ...cfg, allowInvites: e.target.checked })} />{" "}{t("Les membres peuvent inviter")}</label> : null}
            {!cfg.membersOnly ? (
              <label>{t("Catégorie (regroupe les salons dans la liste)")}<input name="category" list="room-categories" value={cfg.category ?? ''} onInput={(e: any) => setCfg({ ...cfg, category: e.target.value })} placeholder={t("ex. Jeux, Projets…")} maxLength={40} />
                <datalist id="room-categories">{[...new Set([...store.categories, ...[...store.rooms.values()].map((r) => r.category).filter(Boolean)])].map((c) => <option key={c} value={c} />)}</datalist>
              </label>
            ) : null}
            {!cfg.membersOnly ? <label className="check"><input type="checkbox" name="moderated" checked={!!cfg.moderated} onChange={(e: any) => setCfg({ ...cfg, moderated: e.target.checked })} />{" "}{t("Seuls les membres et modérateurs écrivent (les autres lisent)")}</label> : null}
            {cfg.voice ? (
              <label>{t("Qui peut parler dans ce salon vocal ?")}<select name="voice-speak" value={cfg.voiceSpeak ?? 'all'} onChange={(e: any) => setCfg({ ...cfg, voiceSpeak: e.target.value })}>
                  <option value="all">{t("tout le monde")}</option>
                  <option value="members">{t("les membres et modérateurs (les autres écoutent)")}</option>
                  <option value="stage">{t("conférence : les modérateurs, et ceux à qui ils donnent la parole (main levée)")}</option>
                </select>
              </label>
            ) : null}
            <label>{t("Mode lent")}<select name="slow-mode" value={cfg.slowMode ?? 0} onChange={(e: any) => setCfg({ ...cfg, slowMode: +e.target.value })}>
                {[[0, t("désactivé")], [5, t("5 secondes")], [10, t("10 secondes")], [30, t("30 secondes")], [60, t("1 minute")], [300, t("5 minutes")]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </>
        ) : null}
        <p className="muted small">{t("Adresse : {jid}", { jid })}</p>
        {room && !room.membersOnly && !store.isRemoteRoom(jid) && (room.affiliation === 'owner' || room.affiliation === 'admin' || store.canManageRooms) ? (
          <details className="perm-section">
            <summary>{t("Permissions")}</summary>
            <PermissionsEditor target={{ room: jid }} onSaved={() => void store.refreshRoomInfo(jid)} />
          </details>
        ) : null}
        {room && (room.affiliation === 'owner' || room.affiliation === 'admin') ? <RoomWebhooks room={jid} /> : null}
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot">
          <button type="button" className="danger-btn" onClick={() => (close(), void store.leaveRoom(jid))}>{t("Quitter")}</button>
          {owner || (store.canManageRooms && !store.isRemoteRoom(jid)) ? <button type="button" className="danger-btn" onClick={() => {
            if (!confirmDelete(room?.name ?? jid)) return;
            // owner: the room itself; administrators and moderators: through the administration
            const del = owner ? store.muc.destroy(jid) : store.admin.deleteRoom(jid.split('@')[0]!);
            void del.then(() => (close(), store.forgetRoom(jid), void store.syncPublicRooms())).catch((e: any) => store.toast(t("Suppression impossible : ") + (e?.text ?? e?.condition ?? e)));
          }}>{t("Supprimer")}</button> : null}
          <button className="primary" disabled={busy}>{t("Enregistrer")}</button>
        </div>
      </form>
    </Modal>
  );
}

function confirmDelete(name: string) {
  return window.confirm(t("Supprimer définitivement « {name} » et tout son historique ?", { name }));
}

export function IncomingCall() {
  const c = store.incoming;
  if (!c) return null;
  const name = store.displayName(c.peerBare);
  return (
    <div className="incoming-call" role="alertdialog" aria-label={t("Appel de {name}", { name })}>
      <Avatar name={name} id={c.peerBare} size={72} />
      <div className="incoming-text"><b>{name}</b><span className="muted">{c.video ? t("Appel vidéo entrant") : t("Appel vocal entrant")}</span></div>
      <div className="call-ctrls">
        <button className="round-btn hang" onClick={() => store.rejectCall()} aria-label={t("Refuser")}><Icon name="hangup" /></button>
        {c.video ? <button className="round-btn accept" onClick={() => void store.acceptCall(false)} aria-label={t("Répondre sans vidéo")} title={t("Répondre sans vidéo")}><Icon name="phone" /></button> : null}
        <button className="round-btn accept" onClick={() => void store.acceptCall()} aria-label={t("Répondre")}><Icon name={c.video ? 'video' : 'phone'} /></button>
      </div>
    </div>
  );
}

export function Toasts() {
  return (
    <div className="toasts" aria-live="polite">
      {store.toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}
    </div>
  );
}

const trustLabel: Record<string, string> = {
  verified: N_("vérifié"), blind: N_("approuvé automatiquement"), undecided: N_("en attente de décision"), untrusted: N_("refusé"), unknown: N_("clé inconnue"),
};

/** OMEMO devices of the conversation's people and of our account, with their fingerprints. */
function OmemoDevices({ conv }: { conv?: string }) {
  const [lists, setLists] = useState<{ jid: string; devices: DeviceInfo[] }[] | null>(null);
  const [err, setErr] = useState('');
  const load = async () => {
    try {
      const jids = [...(conv ? store.encRecipients(conv) : []), store.me];
      setLists(await Promise.all(jids.map(async (jid) => ({ jid, devices: await store.omemo.devices(jid) }))));
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    }
  };
  useEffect(() => {
    void load();
  }, [conv]);
  const set = async (d: DeviceInfo, t: Trust) => {
    await store.omemo.setTrust(d.jid, d.id, t);
    await load();
  };
  return (
    <Modal title={t("Chiffrement de bout en bout (OMEMO)")} onClose={close}>
      <p className="muted small">{t("Compare les empreintes avec celles affichées sur l’appareil de ton correspondant (Conversations : Détails du contact ; Dino : Chiffrement), de vive voix ou par un autre moyen sûr, puis marque-les comme vérifiées. Tant qu’aucun appareil d’un contact n’est vérifié, ses nouveaux appareils sont approuvés automatiquement ; ensuite, ils attendent ta décision.")}</p>
      {err ? <p className="error">{err}</p> : null}
      {!lists ? <p className="muted">{t("Chargement…")}</p> : lists.map(({ jid, devices }) => (
        <section key={jid} className="omemo-person">
          <h3>{jid === store.me ? t("Mes appareils") : store.displayName(jid)} <span className="muted small">{jid}</span></h3>
          {!devices.length ? <p className="muted small">{t("Aucun appareil OMEMO.")}</p> : null}
          {devices.map((d) => (
            <div key={d.id} className={'omemo-device' + (d.active ? '' : ' inactive')} data-device={d.id}>
              <code className="fingerprint">{d.fingerprint ? formatFingerprint(d.fingerprint) : '—'}</code>
              <span className="muted small">
                {d.self ? t("cet appareil") : t(trustLabel[d.trust])}{d.active ? '' : t(" · plus utilisé")} · n° {d.id}
              </span>
              {!d.self && d.fingerprint ? (
                <span className="omemo-actions">
                  {d.trust !== 'verified' ? <button className="small-btn" onClick={() => void set(d, 'verified')}>{t("Vérifié")}</button> : null}
                  {d.trust === 'undecided' || d.trust === 'untrusted' ? <button className="small-btn" onClick={() => void set(d, 'blind')}>{t("Approuver")}</button> : null}
                  {d.trust !== 'untrusted' ? <button className="small-btn danger-btn" onClick={() => void set(d, 'untrusted')}>{t("Refuser")}</button> : null}
                  {jid === store.me && d.active ? (
                    <button className="small-btn" onClick={async () => (await store.omemo.removeOwnDevices([d.id]), void load())} title={t("Ne plus chiffrer pour cet appareil (ancien navigateur…)")}>{t("Retirer")}</button>
                  ) : null}
                </span>
              ) : null}
            </div>
          ))}
        </section>
      ))}
    </Modal>
  );
}

function DeleteMessage({ data }: { data: { key: string; msg: any } }) {
  const [reason, setReason] = useState('');
  const { busy, err, run } = useAsync();
  const m = data.msg;
  const moderation = !m.outgoing;
  return (
    <Modal title={moderation ? t("Supprimer ce message (modération)") : t("Supprimer le message")} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(() => store.deleteMessage(data.key, m, reason.trim())))}>
        <blockquote className="quote-preview"><b>{m.author}</b> {m.body || (m.attachment ? '📎 ' + m.attachment.name : '')}</blockquote>
        <p className="muted">{moderation ? t("Le message sera remplacé chez tout le monde par « supprimé par la modération ».") : t("Le message sera supprimé pour tout le monde (les applications compatibles le masquent).")}</p>
        {moderation ? <label>{t("Raison (facultatif)")}<input value={reason} onInput={(e: any) => setReason(e.target.value)} maxLength={200} autoFocus /></label> : null}
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className="danger" disabled={busy} autoFocus={!moderation}>{t("Supprimer")}</button></div>
      </form>
    </Modal>
  );
}

const REPORT_REASONS: [string, string][] = [['spam', N_("Spam ou publicité")], ['abuse', N_("Harcèlement ou insultes")], ['illegal', N_("Contenu illégal")], ['other', N_("Autre")]];

function ReportMessage({ data }: { data: { key: string; msg: any } }) {
  const [reason, setReason] = useState('spam');
  const [text, setText] = useState('');
  const { busy, err, run } = useAsync();
  const m = data.msg;
  return (
    <Modal title={t("Signaler aux administrateurs")} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(async () => {
        await store.report(data.key, m, reason, text.trim());
        store.toast(t("Signalement envoyé aux administrateurs. Merci."));
      }))}>
        <blockquote className="quote-preview"><b>{m.author}</b> {m.body || (m.attachment ? '📎 ' + m.attachment.name : '')}</blockquote>
        <fieldset className="radio-list">
          <legend>{t("Motif")}</legend>
          {REPORT_REASONS.map(([v, l]) => <label key={v} className="radio"><input type="radio" name="reason" value={v} checked={reason === v} onChange={() => setReason(v)} /> {t(l)}</label>)}
        </fieldset>
        <label>{t("Précisions (facultatif)")}<textarea rows={3} value={text} onInput={(e: any) => setText(e.target.value)} maxLength={1000} /></label>
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className="danger" disabled={busy}>{t("Signaler")}</button></div>
      </form>
    </Modal>
  );
}

const MUTE_DURATIONS: [number, string][] = [[300, N_("5 minutes")], [3600, N_("1 heure")], [86400, N_("24 heures")], [604800, N_("7 jours")], [0, N_("jusqu’à nouvel ordre")]];

/** Mute, kick or ban someone in a room, with a reason (and a duration for mutes). */
function ModAction({ data }: { data: { room: string; action: 'mute' | 'kick' | 'ban'; nick?: string; jid?: string; name: string } }) {
  const [reason, setReason] = useState('');
  const [seconds, setSeconds] = useState(3600);
  const { busy, err, run } = useAsync();
  const title = { mute: t("Rendre {name} muet", { name: data.name }), kick: t("Exclure {name}", { name: data.name }), ban: t("Bannir {name}", { name: data.name }) }[data.action];
  const explain = {
    mute: t("Cette personne pourra lire mais ni écrire ni parler dans le salon vocal."),
    kick: t("Cette personne quitte le salon ; elle pourra revenir."),
    ban: t("Cette personne quitte le salon et ne pourra plus y revenir."),
  }[data.action];
  return (
    <Modal title={title} onClose={close}>
      <form onSubmit={(e: Event) => (e.preventDefault(), void run(() => store.moderate(data.room, data.action, data.action === 'ban' ? { jid: data.jid } : { nick: data.nick, jid: data.jid }, { reason: reason.trim(), seconds })))}>
        <p className="muted">{explain}</p>
        {data.action === 'mute' ? (
          <label>{t("Durée")}<select name="duration" value={seconds} onChange={(e: any) => setSeconds(+e.target.value)}>
              {MUTE_DURATIONS.map(([s, l]) => <option key={s} value={s}>{t(l)}</option>)}
            </select>
          </label>
        ) : null}
        <label>{t("Raison (facultatif)")}<input name="reason" value={reason} onInput={(e: any) => setReason(e.target.value)} maxLength={200} autoFocus /></label>
        {err ? <div className="error">{err}</div> : null}
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className={data.action === 'mute' ? 'primary' : 'danger'} disabled={busy}>{t("Confirmer")}</button></div>
      </form>
    </Modal>
  );
}

/** New poll in a room. */
function NewPoll({ conv }: { conv: string }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const valid = q.trim() && opts.filter((o) => o.trim()).length >= 2;
  return (
    <Modal title={t("Nouveau sondage")} onClose={close}>
      <form onSubmit={(e: Event) => {
        e.preventDefault();
        if (!valid) return;
        store.createPoll(conv, { question: q.trim(), options: opts.map((o) => o.trim()).filter(Boolean).map((text, i) => ({ id: String(i + 1), text })), multiple, anonymous });
        close();
      }}>
        <label>{t("Question")}<input name="poll-question" value={q} onInput={(e: any) => setQ(e.target.value)} maxLength={200} required autoFocus /></label>
        {opts.map((o, i) => (
          <div key={i} className="inline-form">
            <input name={'poll-option-' + (i + 1)} placeholder={t("Choix {0}", { 0: i + 1 })} aria-label={t("Choix {0}", { 0: i + 1 })} value={o} maxLength={100} onInput={(e: any) => setOpts(opts.map((x, k) => (k === i ? e.target.value : x)))} />
            {opts.length > 2 ? <button type="button" className="icon-btn small" aria-label={t("Retirer le choix {0}", { 0: i + 1 })} onClick={() => setOpts(opts.filter((_, k) => k !== i))}><Icon name="x" size={14} /></button> : null}
          </div>
        ))}
        {opts.length < 10 ? <button type="button" className="small-btn" onClick={() => setOpts([...opts, ''])}>{t("Ajouter un choix")}</button> : null}
        <label className="check"><input type="checkbox" checked={multiple} onChange={(e: any) => setMultiple(e.target.checked)} />{" "}{t("Plusieurs choix possibles")}</label>
        <label className="check"><input type="checkbox" checked={anonymous} onChange={(e: any) => setAnonymous(e.target.checked)} />{" "}{t("Votes anonymes")}</label>
        <p className="muted small">{t("Le serveur compte les votes : un sondage n’est pas chiffré de bout en bout.")}</p>
        <div className="modal-foot"><button type="button" className="secondary" onClick={close}>{t("Annuler")}</button><button className="primary" disabled={!valid}>{t("Publier")}</button></div>
      </form>
    </Modal>
  );
}

export function Modals() {
  const m = store.modal;
  if (!m) return null;
  switch (m.kind) {
    case 'create': return <CreateMenu />;
    case 'contact': return <AddContact />;
    case 'channel': return <NewChannel kind={m.data} />;
    case 'categoryPerms': return <CategoryPermissions category={m.data} />;
    case 'group': return <NewGroup />;
    case 'invite': return <NewGroup room={m.data} />;
    case 'inviteLink': return <InviteLinkModal room={m.data ?? ''} />;
    case 'join': return <JoinRoom />;
    case 'settings': return <Settings />;
    case 'roomSettings': return <RoomSettings jid={m.data} />;
    case 'profile': return <ProfileCard jid={m.data.jid} nick={m.data.nick} room={m.data.room} />;
    case 'omemo': return <OmemoDevices conv={m.data} />;
    case 'deleteMessage': return <DeleteMessage data={m.data} />;
    case 'modAction': return <ModAction data={m.data} />;
    case 'voice': return <VoiceSettings />;
    case 'poll': return <NewPoll conv={m.data} />;
    case 'security': return <SecurityModal forced={m.data?.forced} />;
    case 'report': return <ReportMessage data={m.data} />;
  }
  return null;
}
