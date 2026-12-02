// Server administration: dashboard, accounts, connections, reports, rooms, invitations,
// security, settings, e-mail, custom emojis, announcements, files, logs, audit log, backup.
import { useEffect, useState } from 'react';
import type { AdminRoom, AdminSettings, AdminUser } from '../../xmpp';
import { store } from '../store';
import { Icon } from './common';
import { AdminEmojis } from './AdminEmojis';
import { AdminBots } from './Bots';
import { locale, N_, t, tj, tn } from '../i18n';

export type AdminPage = 'identity' | 'dashboard' | 'users' | 'sessions' | 'reports' | 'rooms' | 'invites' | 'roles' | 'security' | 'automod' | 'bots' | 'settings' | 'mail' | 'emojis' | 'announce' | 'files' | 'logs' | 'audit' | 'backup' | 'languages';
/** perm: right needed ('*' = administrators, 'any' = every server role) */
export const ADMIN_PAGES: { id: AdminPage; label: string; icon: string; group: string; perm: string }[] = [
  { id: 'dashboard', label: N_("Tableau de bord"), icon: 'signal', group: N_("Vue d’ensemble"), perm: 'any' },
  { id: 'users', label: N_("Comptes"), icon: 'users', group: N_("Communauté"), perm: 'users' },
  { id: 'sessions', label: N_("Connexions"), icon: 'phone', group: N_("Communauté"), perm: 'sessions' },
  { id: 'reports', label: N_("Signalements"), icon: 'flag', group: N_("Communauté"), perm: 'reports' },
  { id: 'rooms', label: N_("Salons et groupes"), icon: 'hash', group: N_("Communauté"), perm: 'rooms' },
  { id: 'invites', label: N_("Invitations"), icon: 'plus', group: N_("Communauté"), perm: 'invites' },
  { id: 'announce', label: N_("Annonce"), icon: 'bell', group: N_("Communauté"), perm: 'announce' },
  { id: 'identity', label: N_("Identité du serveur"), icon: 'home', group: N_("Configuration"), perm: '*' },
  { id: 'roles', label: N_("Groupes et permissions"), icon: 'key', group: N_("Configuration"), perm: '*' },
  { id: 'security', label: N_("Sécurité et anti-abus"), icon: 'shield', group: N_("Configuration"), perm: '*' },
  { id: 'automod', label: N_("Modération automatique"), icon: 'flag', group: N_("Configuration"), perm: '*' },
  { id: 'bots', label: N_("Bots et webhooks"), icon: 'plus', group: N_("Configuration"), perm: '*' },
  { id: 'settings', label: N_("Paramètres généraux"), icon: 'gear', group: N_("Configuration"), perm: '*' },
  { id: 'mail', label: 'E-mail', icon: 'at', group: N_("Configuration"), perm: '*' },
  { id: 'emojis', label: N_("Émojis, autocollants, GIF"), icon: 'smile', group: N_("Configuration"), perm: 'emojis' },
  { id: 'languages', label: N_("Langues"), icon: 'chat', group: N_("Configuration"), perm: '*' },
  { id: 'files', label: N_("Fichiers"), icon: 'file', group: N_("Maintenance"), perm: 'files' },
  { id: 'logs', label: N_("Journal du serveur"), icon: 'chat', group: N_("Maintenance"), perm: 'logs' },
  { id: 'audit', label: N_("Journal d’audit"), icon: 'clock', group: N_("Maintenance"), perm: 'logs' },
  { id: 'backup', label: N_("Sauvegarde"), icon: 'download', group: N_("Maintenance"), perm: '*' },
];
const pageAllowed = (p: { perm: string }) => (p.perm === '*' ? store.adminPerms.has('*') : store.can(p.perm));

const PERM_LABELS: Record<string, string> = {
  // community
  view: N_("Voir les salons"), send: N_("Écrire dans les salons"), attach: N_("Envoyer des fichiers"), voice: N_("Rejoindre les vocaux"), speak: N_("Parler dans les vocaux"),
  create_rooms: N_("Créer des salons publics"), create_groups: N_("Créer des groupes privés"), invite: N_("Inviter des gens (liens d’invitation)"),
  // administration
  moderate: N_("Modérer tous les salons publics (supprimer des messages, exclure, rendre muet)"),
  rooms: N_("Gérer les salons (créer, modifier, supprimer, catégories, permissions) et les modérer"),
  users: N_("Comptes (créer, mot de passe, suspendre, déconnecter)"), sessions: N_("Connexions (voir, déconnecter, bannir une IP)"),
  reports: N_("Signalements (traiter, supprimer un message)"),
  invites: N_("Invitations"), announce: N_("Annonces"), files: N_("Fichiers (quotas, suppression)"), emojis: N_("Émojis, autocollants, GIF"), logs: N_("Journaux (serveur et audit)"),
};
const permShort = (p: string) => (PERM_LABELS[p] ? t(PERM_LABELS[p]).split(' (')[0] : p);

type RoleEdit = { id?: string; name: string; color: string; perms: string[] };

function Roles() {
  const { data, err, reload } = useLoad(() => store.admin.roles());
  const [edit, setEdit] = useState<RoleEdit | null>(null);
  const [who, setWho] = useState<Record<string, string>>({});
  const act = async (fn: () => Promise<any>, ok: string) => (await run(fn, ok)) && reload();
  const roles = data?.roles ?? [];
  const checks = (list: string[]) => list.map((p) => (
    <label key={p} className="check"><input type="checkbox" name={'perm-' + p} checked={!!edit?.perms.includes(p)} onChange={(e: any) => edit && setEdit({ ...edit, perms: e.target.checked ? [...edit.perms, p] : edit.perms.filter((x) => x !== p) })} /> {PERM_LABELS[p] ? t(PERM_LABELS[p]) : p}</label>
  ));
  const editor = edit ? (
    <form className="admin-form role-edit" onSubmit={(e: Event) => (e.preventDefault(), void act(() => store.admin.saveRole(edit), t("Groupe enregistré")).then(() => setEdit(null)))}>
      {edit.id === 'everyone' ? <h3>{t("Tout le monde")}</h3> : (
        <div className="row-2">
          <label>{t("Nom du groupe")}<input name="role-name" value={edit.name} onInput={(e: any) => setEdit({ ...edit, name: e.target.value })} required maxLength={40} autoFocus /></label>
          <label>{t("Couleur")}<input type="color" name="role-color" value={edit.color || '#17a58c'} onInput={(e: any) => setEdit({ ...edit, color: e.target.value })} /></label>
        </div>
      )}
      <fieldset className="radio-list">
        <legend>{t("Communauté")}</legend>
        {checks(data?.community ?? [])}
      </fieldset>
      {edit.id !== 'everyone' ? (
        <fieldset className="radio-list">
          <legend>{t("Administration")}</legend>
          {checks(data?.perms ?? [])}
        </fieldset>
      ) : <p className="muted small">{t("Tous les comptes ont ces droits (et les personnes des autres serveurs, dans vos salons). Pour en retirer à certains, enlevez-les ici et donnez-les à un groupe ; pour un salon ou une catégorie, utilisez leurs permissions.")}</p>}
      <div className="modal-foot"><button type="button" className="secondary" onClick={() => setEdit(null)}>{t("Annuler")}</button><button className="primary">{t("Enregistrer")}</button></div>
    </form>
  ) : null;
  return (
    <>
      <p className="muted">{t("Les groupes donnent des droits aux comptes : ceux de la communauté (voir, écrire, parler…) et, si besoin, une partie de l’administration. Un compte peut être dans plusieurs groupes : il a tous leurs droits. Chaque catégorie et chaque salon peut ensuite autoriser ou refuser un droit à un groupe (menu ⋯ d’une catégorie, ou Paramètres du salon → Permissions).")}</p>
      {err ? <p className="error">{err}</p> : null}
      {roles.map((r, i) => (
        <div key={r.id} className="role-card" data-role={r.name}>
          <div className="pack-head">
            <span className="role-dot" style={{ background: r.color || 'var(--muted)' }} />
            <b>{r.id === 'everyone' ? t("Tout le monde") : r.name}</b>
            <span className="muted small">{r.perms.map(permShort).join(', ') || t("aucun droit")}</span>
            {r.id !== 'everyone' && i > 1 ? <button className="icon-btn small" title={t("Monter")} aria-label={t("Monter {name}", { name: r.name })} onClick={() => void act(() => store.admin.moveRole(r.id, 'up'), t("Ordre changé"))}>↑</button> : null}
            {r.id !== 'everyone' && i < roles.length - 1 ? <button className="icon-btn small" title={t("Descendre")} aria-label={t("Descendre {name}", { name: r.name })} onClick={() => void act(() => store.admin.moveRole(r.id, 'down'), t("Ordre changé"))}>↓</button> : null}
            <button className="small-btn" onClick={() => setEdit({ id: r.id, name: r.name, color: r.color, perms: r.perms })}>{t("Modifier")}</button>
            {r.id !== 'everyone' ? <button className="small-btn danger-btn" onClick={() => confirm(t("Supprimer le groupe « {name} » ? Ses membres perdent les droits qu’il donnait.", { name: r.name })) && void act(() => store.admin.deleteRole(r.id), t("Groupe supprimé"))}>{t("Supprimer")}</button> : null}
          </div>
          {edit?.id === r.id ? editor : null}
          {r.id === 'everyone' ? <div className="role-members muted small">{t("Tous les comptes du serveur")}</div> : (
            <div className="role-members">
              {r.members.map((m) => <span key={m} className="tag">{m} <button className="link" aria-label={t("Retirer {m}", { m })} onClick={() => void act(() => store.admin.assignRole(m, r.id, false), t("Retiré du groupe"))}>×</button></span>)}
              <form className="inline-form" onSubmit={(e: Event) => (e.preventDefault(), void act(() => store.admin.assignRole((who[r.id] ?? '').trim().toLowerCase(), r.id, true), t("Ajouté au groupe")).then(() => setWho({ ...who, [r.id]: '' })))}>
                <input name="role-member" placeholder={t("identifiant")} aria-label={t("Ajouter au groupe {name}", { name: r.name })} value={who[r.id] ?? ''} onInput={(e: any) => setWho({ ...who, [r.id]: e.target.value })} required />
                <button className="small-btn">{t("Ajouter")}</button>
              </form>
            </div>
          )}
        </div>
      ))}
      {edit && !edit.id ? editor : null}
      {!edit ? <button className="primary" onClick={() => setEdit({ name: '', color: '#17a58c', perms: ['view', 'send', 'attach', 'voice', 'speak'] })}>{t("Nouveau groupe")}</button> : null}
    </>
  );
}
const when = (s: string) => (s ? new Date(s).toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

const errText = (e: any) => e?.text || e?.condition || e?.message || String(e);
const mb = (b: number) => (b / 1048576).toFixed(b > 10485760 ? 0 : 1) + t(" Mo");
function duration(s: number) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? t("{d} j {h} h", { d, h }) : h ? t("{h} h {m} min", { h, m }) : t("{m} min", { m });
}

function useLoad<T>(fn: () => Promise<T>, deps: any[] = [], every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const load = async () => {
    try {
      setData(await fn());
      setErr('');
    } catch (e) {
      setErr(errText(e));
    }
  };
  useEffect(() => {
    void load();
    if (!every) return;
    const t = setInterval(() => void load(), every);
    return () => clearInterval(t);
  }, deps);
  return { data, err, reload: load };
}

async function run(fn: () => Promise<any>, ok?: string) {
  try {
    await fn();
    if (ok) store.toast(ok);
    return true;
  } catch (e) {
    store.toast(t("Échec : ") + errText(e));
    return false;
  }
}

function Dashboard() {
  const { data: s, err } = useLoad(() => store.admin.stats(), [], 5000);
  if (err) return <p className="error">{err}</p>;
  if (!s) return <p className="muted">{t("Chargement…")}</p>;
  const n = (k: string) => parseInt(s[k] ?? '0', 10);
  const cards: [string, string, string?][] = [
    [t("Comptes"), s.users],
    [t("En ligne"), s['online-users'], tn("{n} connexion", "{n} connexions", { n: Number(s.sessions) })],
    [t("Salons"), s.rooms, t("{0} publics · {1} vocaux", { 0: s['public-rooms'], 1: s['voice-rooms'] })],
    [t("Appels en cours"), s.calls, tn("{n} personne", "{n} personnes", { n: Number(s['in-calls']) })],
    [t("Messages privés archivés"), s['private-messages']],
    [t("Messages de salons"), s['room-messages']],
    [t("Fichiers envoyés"), mb(n('upload-bytes'))],
    [t("Mémoire utilisée"), mb(n('memory-bytes')), t("{goroutines} tâches", { goroutines: s.goroutines })],
    [t("En service depuis"), duration(n('uptime-seconds'))],
    [t("Stockage"), s.storage === 'json' ? t("Fichier JSON") : s.storage === 'sqlite' ? 'SQLite' : t("MariaDB / MySQL")],
    [t("Fédération"), s.federation === '1' ? t("activée") : t("désactivée"), t("autres serveurs XMPP")],
    [t("Processeurs"), s.cpus, s.go],
  ];
  return (
    <>
      {s.storage === 'json' && n('users') > 200 ? (
        <p className="admin-warn">{tj("Plus de 200 comptes avec le stockage JSON : passez à SQLite ou MariaDB (commande {cmd}) pour de meilleures performances.", { cmd: <code>migrate</code> })}</p>
      ) : null}
      <div className="stat-grid">
        {cards.map(([label, value, sub]) => (
          <div key={label} className="stat-card" data-stat={label}>
            <span className="stat-label">{label}</span>
            <span className="stat-value">{value}</span>
            {sub ? <span className="muted small">{sub}</span> : null}
          </div>
        ))}
      </div>
      {n('open-reports') ? <p className="admin-warn"><Icon name="flag" size={16} />{" "}{tn("{n} signalement à traiter —", "{n} signalements à traiter —", { n: Number(s['open-reports']) })}{" "}<button className="link" onClick={() => (store.adminPage = 'reports', store.bump())}>{t("voir")}</button></p> : null}
      <DailyChart />
    </>
  );
}

/** Messages, logins and new accounts per day (30 days). */
function DailyChart() {
  const { data } = useLoad(() => store.admin.daily(30), [], 60000);
  if (!data) return null;
  const max = Math.max(1, ...data.map((d) => d.messages));
  const total = (k: 'messages' | 'logins' | 'registrations') => data.reduce((a, d) => a + d[k], 0);
  return (
    <section className="daily">
      <h3>{t("Activité sur 30 jours")}</h3>
      <p className="muted small">{t("{0} messages · {1} connexions · {2} nouveaux comptes", { 0: total('messages'), 1: total('logins'), 2: total('registrations') })}</p>
      <div className="daily-bars" role="img" aria-label={t("Messages par jour")}>
        {data.map((d) => (
          <div key={d.date} className="daily-col" title={t("{0} : {messages} messages, {logins} connexions, {registrations} inscriptions", { 0: new Date(d.date).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }), messages: d.messages, logins: d.logins, registrations: d.registrations })}>
            <span className="daily-bar" style={{ height: `${(d.messages / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="daily-axis muted small"><span>{data[0] ? new Date(data[0].date).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) : ''}</span><span>{t("aujourd’hui")}</span></div>
    </section>
  );
}

function Users() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const { data, err, reload } = useLoad(() => store.admin.users(q, page * 100, 100), [q, page]);
  const [nu, setNu] = useState({ name: '', password: '', admin: false });
  const act = async (fn: () => Promise<any>, ok: string) => (await run(fn, ok)) && reload();
  const row = (u: AdminUser) => (
    <tr key={u.name} data-user={u.name} className={u.disabled ? 'disabled' : ''}>
      <td><b>{u.name}</b> {u.admin ? <span className="tag">{t("admin")}</span> : null} {u.disabled ? <span className="tag red">{t("suspendu")}</span> : null} {u.totp ? <span className="tag" title={t("Double authentification activée")}>2FA</span> : null} {u.unverified ? <span className="tag red" title={t("Le compte ne peut pas se connecter avant d’avoir ouvert le lien reçu par e-mail.")}>{t("e-mail non confirmé")}</span> : null}
        {u.email ? <><br /><span className="muted small">{u.email}</span></> : null}</td>
      <td>{u.sessions ? <span className="ok-text">{t("en ligne ({sessions})", { sessions: u.sessions })}</span> : <span className="muted small" title={u.lastIp}>{u.lastLogin ? t("vu le ") + when(u.lastLogin) : t("jamais connecté")}</span>}</td>
      <td>{u.friends}</td>
      <td>{u.messages}</td>
      <td>{mb(u.uploadBytes)}</td>
      <td className="row-actions">
        <button className="small-btn" onClick={() => {
          const p = prompt(t("Nouveau mot de passe pour {name} (6 caractères minimum) :", { name: u.name }));
          if (p) void act(() => store.admin.setPassword(u.name, p), t("Mot de passe changé"));
        }}>{t("Mot de passe")}</button>
        {u.unverified ? <button className="small-btn" onClick={() => void act(() => store.admin.verifyUser(u.name), t("Adresse confirmée"))}>{t("Confirmer l’adresse")}</button> : null}
        <button className="small-btn" onClick={() => void act(() => store.admin.disableUser(u.name, !u.disabled), u.disabled ? t("Compte réactivé") : t("Compte suspendu"))}>{u.disabled ? t("Réactiver") : t("Suspendre")}</button>
        {u.sessions ? <button className="small-btn" onClick={() => void act(() => store.admin.kickUser(u.name), t("Déconnecté"))}>{t("Déconnecter")}</button> : null}
        <button className="small-btn" onClick={() => void act(() => store.admin.setAdmin(u.name, !u.admin), u.admin ? t("N’est plus administrateur") : t("Est administrateur"))}>{u.admin ? t("Retirer admin") : t("Rendre admin")}</button>
        {u.totp ? <button className="small-btn" onClick={() => {
          if (confirm(t("Retirer la double authentification de {name} (téléphone perdu) ?", { name: u.name }))) void act(() => store.admin.resetTwoFactor(u.name), t("Double authentification retirée"));
        }}>{t("Retirer 2FA")}</button> : null}
        <button className="small-btn danger-btn" onClick={() => {
          if (confirm(t("Supprimer définitivement le compte {name}, ses contacts et ses messages ?", { name: u.name }))) void act(() => store.admin.deleteUser(u.name), t("Compte supprimé"));
        }}>{t("Supprimer")}</button>
      </td>
    </tr>
  );
  return (
    <>
      <form className="admin-form inline" onSubmit={(e: Event) => {
        e.preventDefault();
        void act(() => store.admin.createUser(nu.name.trim(), nu.password, nu.admin), t("Compte {name} créé", { name: nu.name })).then(() => setNu({ name: '', password: '', admin: false }));
      }}>
        <b>{t("Créer un compte")}</b>
        <input name="new-user" placeholder={t("nom d’utilisateur")} value={nu.name} onInput={(e: any) => setNu({ ...nu, name: e.target.value })} required />
        <input name="new-password" type="password" placeholder={t("mot de passe")} value={nu.password} onInput={(e: any) => setNu({ ...nu, password: e.target.value })} required minLength={6} />
        <label className="check"><input type="checkbox" checked={nu.admin} onChange={(e: any) => setNu({ ...nu, admin: e.target.checked })} /> {t("administrateur")}</label>
        <button className="primary">{t("Créer")}</button>
      </form>
      <div className="admin-toolbar">
        <input placeholder={t("Rechercher un compte")} value={q} onInput={(e: any) => (setQ(e.target.value), setPage(0))} aria-label={t("Rechercher un compte")} />
        <span className="muted">{data ? tn("{n} compte", "{n} comptes", { n: data.total }) : ''}</span>
      </div>
      {err ? <p className="error">{err}</p> : null}
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t("Compte")}</th><th>{t("État")}</th><th>{t("Amis")}</th><th>{t("Messages")}</th><th>{t("Fichiers")}</th><th></th></tr></thead>
          <tbody>{data?.users.map(row)}</tbody>
        </table>
      </div>
      {data && data.total > 100 ? (
        <div className="pager">
          <button className="small-btn" disabled={page === 0} onClick={() => setPage(page - 1)}>{t("Précédents")}</button>
          <span>{t("Page {0} / {1}", { 0: page + 1, 1: Math.ceil(data.total / 100) })}</span>
          <button className="small-btn" disabled={(page + 1) * 100 >= data.total} onClick={() => setPage(page + 1)}>{t("Suivants")}</button>
        </div>
      ) : null}
    </>
  );
}

function Rooms() {
  const { data, err, reload } = useLoad(() => store.admin.rooms());
  const act = async (fn: () => Promise<any>, ok: string) => (await run(fn, ok)) && reload();
  const kind = (r: AdminRoom) => (r.membersOnly ? t("Groupe privé") : r.voice ? t("Vocal") : t("Textuel"));
  return (
    <>
      {err ? <p className="error">{err}</p> : null}
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t("Salon")}</th><th>{t("Type")}</th><th>{t("Visible")}</th><th>{t("Présents")}</th><th>{t("Membres")}</th><th>{t("Messages")}</th><th>{t("Propriétaires")}</th><th></th></tr></thead>
          <tbody>
            {data?.map((r) => (
              <tr key={r.name} data-room={r.name}>
                <td><b>{r.title || r.name}</b><br /><span className="muted small">{r.jid}{r.persistent ? '' : t(" · temporaire")}</span></td>
                <td>{kind(r)}</td>
                <td>{r.membersOnly ? '—' : r.public ? 'annuaire' : t("caché")}</td>
                <td>{r.occupants}</td>
                <td>{r.members}</td>
                <td>{r.messages}</td>
                <td className="small">{r.owners.join(', ')}</td>
                <td className="row-actions">
                  <button className="small-btn" onClick={() => {
                    const title = prompt(t("Nouveau nom du salon :"), r.title);
                    if (title) void act(() => store.admin.setRoom(r.name, { title }), t("Salon renommé"));
                  }}>{t("Renommer")}</button>
                  {!r.membersOnly ? <button className="small-btn" onClick={() => void act(() => store.admin.setRoom(r.name, { public: !r.public }), r.public ? t("Salon retiré de l’annuaire") : t("Salon visible dans l’annuaire"))}>{r.public ? t("Cacher") : t("Publier")}</button> : null}
                  {!r.membersOnly ? <button className="small-btn" onClick={() => void act(() => store.admin.setRoom(r.name, { voice: !r.voice }), t("Type modifié"))}>{r.voice ? t("En textuel") : t("En vocal")}</button> : null}
                  <button className="small-btn" onClick={() => {
                    const o = prompt(t("Compte à rendre propriétaire (nom ou adresse) :"));
                    if (o) void act(() => store.admin.setRoom(r.name, { owner: o.includes('@') ? o : `${o}@${store.client.conn.domain}` }), t("Propriétaire ajouté"));
                  }}>{t("Propriétaire…")}</button>
                  <button className="small-btn danger-btn" onClick={() => {
                    if (confirm(t("Supprimer le salon « {0} » et son historique ?", { 0: r.title || r.name }))) void act(() => store.admin.deleteRoom(r.name), t("Salon supprimé"));
                  }}>{t("Supprimer")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && !data.length ? <p className="muted">{t("Aucun salon.")}</p> : null}
    </>
  );
}

/** Resizes a picture to a 256×256 PNG (centered, cropped). */
async function squareIcon(file: File): Promise<File> {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
  const blob: Blob = await new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error('png'))), 'image/png'));
  return new File([blob], 'server-icon.png', { type: 'image/png' });
}

/** Icon of the server: shown in the rail, in Explore, and to the users of other Dissonance servers. */
function ServerIdentity() {
  const pick = (e: any) => {
    const f: File | undefined = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    void run(async () => {
      const up = await store.uploader.upload(await squareIcon(f));
      await store.admin.setServerIcon(up.url);
      await store.refreshServerConfig();
    }, t("Icône du serveur changée"));
  };
  return (
    <div className="server-identity">
      {store.serverIcon ? <img className="server-icon" src={store.serverIcon} alt={t("Icône du serveur")} width={64} height={64} /> : <span className="server-icon letters big" aria-hidden="true">{(store.serverName || store.client.conn.domain)[0]?.toUpperCase()}</span>}
      <label className="small-btn file-btn">{t("Choisir une image…")}<input type="file" name="server-icon" accept="image/png,image/jpeg,image/webp,image/gif" onChange={pick} hidden /></label>
      {store.serverIcon ? <button type="button" className="small-btn ghost" onClick={() => void run(async () => {
        await store.admin.setServerIcon('');
        await store.refreshServerConfig();
      }, t("Icône retirée"))}>{t("Retirer")}</button> : null}
      <span className="muted small">{t("Carrée de préférence ; elle est recadrée en 256 × 256.")}</span>
    </div>
  );
}

/** Name, icon, description and welcome room: what members and other servers see first. */
function Identity() {
  const { data, err } = useLoad(() => store.admin.settings());
  const [f, setF] = useState<{ server_name: string; server_description: string; welcome_room: string } | null>(null);
  useEffect(() => {
    if (data) setF({ server_name: data.extra.server_name ?? '', server_description: data.extra.server_description ?? '', welcome_room: data.extra.welcome_room ?? '' });
  }, [data]);
  if (err) return <p className="error">{err}</p>;
  if (!f) return <p className="muted">{t("Chargement…")}</p>;
  const rooms = store.channelEntries().filter((r) => !r.voice && !store.isRemoteRoom(r.jid));
  const welcome = f.welcome_room && !f.welcome_room.includes('@') ? f.welcome_room + '@' + store.muc.service : f.welcome_room;
  return (
    <form className="admin-form" onSubmit={(e: Event) => {
      e.preventDefault();
      void run(async () => {
        await store.admin.saveSettings({ extra: { server_name: f.server_name.trim(), server_description: f.server_description.trim(), welcome_room: f.welcome_room } });
        await store.refreshServerConfig();
      }, t("Identité enregistrée"));
    }}>
      <fieldset>
        <legend>{t("Icône du serveur")}</legend>
        <ServerIdentity />
        <p className="muted small">{t("Elle remplace le # dans la barre de gauche, et s’affiche dans Explorer et sur les autres serveurs Dissonance.")}</p>
      </fieldset>
      <fieldset>
        <legend>{t("Nom et description")}</legend>
        <label>{t("Nom du serveur")}<input name="server-name" maxLength={40} value={f.server_name} placeholder={store.client.conn.domain} onInput={(e: any) => setF({ ...f, server_name: e.target.value })} /></label>
        <label>{t("Description (affichée dans Explorer, ici et sur les autres serveurs Dissonance)")}<input name="server-description" maxLength={200} value={f.server_description} onInput={(e: any) => setF({ ...f, server_description: e.target.value })} /></label>
      </fieldset>
      <fieldset>
        <legend>{t("Salon d’accueil")}</legend>
        <label>{t("Salon ouvert à la première connexion (et après un lien d’invitation vers le serveur)")}<select name="welcome-room" value={welcome} onChange={(e: any) => setF({ ...f, welcome_room: e.target.value })}>
            <option value="">{t("le premier salon textuel de la liste")}</option>
            {rooms.map((r) => <option key={r.jid} value={r.jid}>#{r.name}</option>)}
          </select>
        </label>
      </fieldset>
      <div className="modal-foot"><button className="primary">{t("Enregistrer")}</button></div>
    </form>
  );
}

function Settings() {
  const { data, err } = useLoad(() => store.admin.settings());
  const [s, setS] = useState<AdminSettings | null>(null);
  useEffect(() => setS(data), [data]);
  if (err) return <p className="error">{err}</p>;
  if (!s) return <p className="muted">{t("Chargement…")}</p>;
  const setX = (k: string, v: string) => setS({ ...s, extra: { ...s.extra, [k]: v } });
  return (
    <form className="admin-form" onSubmit={(e: Event) => {
      e.preventDefault();
      const { registration: _r, ...rest } = s;
      void run(async () => (setS(await store.admin.saveSettings({ ...rest, extra: { archive_days: s.extra.archive_days ?? '', archive_user_max: s.extra.archive_user_max ?? '', archive_room_max: s.extra.archive_room_max ?? '', metrics_token: s.extra.metrics_token ?? '', link_previews: s.extra.link_previews ?? '',
        participants_days: s.extra.participants_days || '0', xmpp_push: s.extra.xmpp_push || '1', xmpp_push_content: s.extra.xmpp_push_content || 'none' } })), await store.refreshServerConfig()), t("Paramètres enregistrés"));
    }}>
      <p className="muted">{t("Le nom, l’icône et le salon d’accueil du serveur sont dans")}{" "}<button type="button" className="link" onClick={() => store.openAdmin('identity')}>{t("Identité du serveur")}</button>.</p>
      <fieldset>
        <legend>{t("Notifications des applications XMPP (XEP-0357)")}</legend>
        <p className="muted small">{t("Conversations, Monal, Siskin… réveillent le téléphone par leur service de notifications quand un message arrive alors que l’application est fermée. Ce service est sur un autre serveur : la fédération doit être activée. L’application Dissonance utilise les notifications du navigateur, indépendantes de ce réglage.")}</p>
        <label>{t("Notifications des applications XMPP")}<select name="xmpp-push" value={s.extra.xmpp_push || '1'} onChange={(e: any) => setX('xmpp_push', e.target.value)}>
            <option value="1">{t("activées")}</option>
            <option value="0">{t("désactivées")}</option>
          </select>
        </label>
        <label>{t("Contenu envoyé au service de notifications")}<select name="xmpp-push-content" value={s.extra.xmpp_push_content || 'none'} onChange={(e: any) => setX('xmpp_push_content', e.target.value)}>
            <option value="none">{t("rien d’autre que le nombre de messages (recommandé)")}</option>
            <option value="sender">{t("l’expéditeur")}</option>
            <option value="body">{t("l’expéditeur et le début du message")}</option>
          </select>
        </label>
      </fieldset>
      <fieldset>
        <legend>{t("Membres hors ligne des salons publics")}</legend>
        <label>{t("Les personnes non connectées restent dans la liste des membres")}<select name="participants-days" value={s.extra.participants_days || '0'} onChange={(e: any) => setX('participants_days', e.target.value)}>
            <option value="0">{t("jusqu’à ce qu’elles quittent le salon")}</option>
            <option value="7">{t("1 semaine après leur dernière visite")}</option>
            <option value="30">{t("1 mois après leur dernière visite")}</option>
            <option value="90">{t("3 mois après leur dernière visite")}</option>
            <option value="180">{t("6 mois après leur dernière visite")}</option>
            <option value="365">{t("1 an après leur dernière visite")}</option>
            <option value="off">{t("jamais : fonctionnement habituel de XMPP (seules les personnes présentes)")}</option>
          </select>
        </label>
        <p className="muted small">{t("En fonctionnement XMPP habituel, le serveur ne retient plus qui a participé aux salons publics, et efface ce qu’il avait retenu (dans l’heure). Les groupes privés affichent toujours tous leurs membres.")}</p>
      </fieldset>
      <label>{t("Taille maximale d’un fichier (Mo)")}<input name="max-upload" type="number" min={1} value={s.maxUploadMB} onInput={(e: any) => setS({ ...s, maxUploadMB: +e.target.value })} /></label>
      <label>{t("Espace par compte (Mo, 0 = illimité)")}<input name="quota" type="number" min={0} value={s.quotaMB} onInput={(e: any) => setS({ ...s, quotaMB: +e.target.value })} /></label>
      <label>{t("Message du jour (affiché à chaque connexion, vide = aucun)")}<textarea name="motd" rows={3} value={s.motd} onInput={(e: any) => setS({ ...s, motd: e.target.value })} />
      </label>
      <label className="check"><input type="checkbox" name="link-previews" checked={s.extra.link_previews !== '0'} onChange={(e: any) => setX('link_previews', e.target.checked ? '1' : '0')} />{" "}{t("Aperçu des liens : le serveur lit le titre et l’image des pages partagées dans les conversations (jamais pour les messages chiffrés)")}</label>
      <fieldset>
        <legend>{t("Historique des messages")}</legend>
        <label>{t("Conserver les messages (jours, 0 = toujours)")}<input name="archive-days" type="number" min={0} value={s.extra.archive_days || '0'} onInput={(e: any) => setX('archive_days', e.target.value)} /></label>
        <label>{t("Messages gardés par conversation privée (par compte)")}<input name="archive-user-max" type="number" min={100} placeholder="20000" value={s.extra.archive_user_max} onInput={(e: any) => setX('archive_user_max', e.target.value)} /></label>
        <label>{t("Messages gardés par salon")}<input name="archive-room-max" type="number" min={100} placeholder="5000" value={s.extra.archive_room_max} onInput={(e: any) => setX('archive_room_max', e.target.value)} /></label>
        <p className="muted small">{t("Les messages plus anciens sont effacés automatiquement (vérification toutes les heures).")}</p>
      </fieldset>
      <fieldset>
        <legend>{t("Supervision")}</legend>
        <p className="muted small">{tj("État pour Uptime Kuma & co : {status}. Métriques Prometheus : {metrics}, lisibles depuis cette machine, ou ailleurs avec le jeton ci-dessous (en-tête {header} ou {query}).", { status: <code>{location.origin}/status</code>, metrics: <code>{location.origin}/metrics</code>, header: <code>Authorization: Bearer …</code>, query: <code>?token=…</code> })}</p>
        <label>{t("Jeton des métriques")}<input name="metrics-token" type="password" autoComplete="new-password" value={s.extra.metrics_token ?? ''} onInput={(e: any) => setX('metrics_token', e.target.value)} /></label>
        <button type="button" className="small-btn" onClick={() => setX('metrics_token', [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, '0')).join(''))}>{t("Générer un jeton")}</button>
      </fieldset>
      <p className="muted small">{t("Administrateurs :")}{" "}{s.admins.join(', ') || '—'}{" "}{t("· Stockage : {storage}", { storage: s.storage })}</p>
      <div className="modal-foot"><button className="primary">{t("Enregistrer")}</button></div>
    </form>
  );
}

/** Settings form on the "extra" values (validated by the server). */
function useSettings() {
  const { data, err } = useLoad(() => store.admin.settings());
  const [s, setS] = useState<AdminSettings | null>(null);
  useEffect(() => setS(data), [data]);
  const setX = (k: string, v: string) => s && setS({ ...s, extra: { ...s.extra, [k]: v } });
  const save = (keys: string[], extra?: Partial<AdminSettings>) =>
    run(async () => setS(await store.admin.saveSettings({ ...extra, extra: Object.fromEntries(keys.map((k) => [k, s!.extra[k] ?? ''])) })), t("Paramètres enregistrés"));
  return { s, err, setX, save };
}

const SECURITY_KEYS = ['registration', 'email_verification', 'email_domains', 'password_min', 'password_classes', 'password_common', 'password_breached', 'totp', 'register_per_hour', 'login_failures', 'messages_per_minute', 'ip_bans', 'blocked_domains'];

function Security() {
  const { s, err, setX, save } = useSettings();
  if (err) return <p className="error">{err}</p>;
  if (!s) return <p className="muted">{t("Chargement…")}</p>;
  const x = s.extra;
  return (
    <form className="admin-form" onSubmit={(e: Event) => (e.preventDefault(), void save(SECURITY_KEYS))}>
      <fieldset>
        <legend>{t("Inscriptions")}</legend>
        <label>{t("Qui peut créer un compte ?")}<select name="registration" value={x.registration} onChange={(e: any) => setX('registration', e.target.value)}>
            <option value="open">{t("tout le monde")}</option>
            <option value="captcha">{t("tout le monde, avec une question anti-robots")}</option>
            <option value="invite">{t("sur invitation seulement (page Invitations)")}</option>
            <option value="closed">{t("personne (comptes créés par un administrateur)")}</option>
          </select>
        </label>
        <label>{t("Confirmation de l’adresse e-mail à l’inscription")}<select name="email-verification" value={x.email_verification || 'off'} onChange={(e: any) => setX('email_verification', e.target.value)}>
            <option value="off">{t("non")}</option>
            <option value="required">{t("obligatoire : le compte s’active en ouvrant le lien reçu par e-mail")}</option>
          </select>
        </label>
        {x.email_verification === 'required' ? (
          <>
            <label>{t("Domaines e-mail autorisés (un par ligne, vide = tous)")}<textarea name="email-domains" rows={2} value={x.email_domains} onInput={(e: any) => setX('email_domains', e.target.value)} placeholder="exemple.fr" /></label>
            <p className="muted small">{t("Nécessite l’envoi d’e-mails (page E-mail). Une adresse ne sert qu’à un compte ; les comptes non confirmés sont supprimés au bout de 7 jours. Un administrateur peut confirmer un compte à la main (page Comptes).")}</p>
          </>
        ) : null}
        <label>{t("Comptes créés au maximum par adresse IP et par heure (0 = sans limite)")}<input name="register-per-hour" type="number" min={0} placeholder="5" value={x.register_per_hour} onInput={(e: any) => setX('register_per_hour', e.target.value)} /></label>
      </fieldset>
      <fieldset>
        <legend>{t("Mots de passe")}</legend>
        <label>{t("Longueur minimale")}<input name="password-min" type="number" min={6} max={128} placeholder="8" value={x.password_min} onInput={(e: any) => setX('password_min', e.target.value)} /></label>
        <label>{t("Sortes de caractères exigées (minuscules, majuscules, chiffres, symboles)")}<select name="password-classes" value={x.password_classes || '0'} onChange={(e: any) => setX('password_classes', e.target.value)}>
            <option value="0">{t("aucune exigence")}</option>
            <option value="2">{t("au moins 2 sortes")}</option>
            <option value="3">{t("au moins 3 sortes")}</option>
            <option value="4">{t("les 4 sortes")}</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" name="password-common" checked={x.password_common !== '0'} onChange={(e: any) => setX('password_common', e.target.checked ? '1' : '0')} />{" "}{t("Refuser les mots de passe courants (123456, azerty, motdepasse…) et l’identifiant lui-même")}</label>
        <label className="check"><input type="checkbox" name="password-breached" checked={x.password_breached === '1'} onChange={(e: any) => setX('password_breached', e.target.checked ? '1' : '0')} />{" "}{t("Refuser les mots de passe présents dans des fuites de données (Have I Been Pwned)")}</label>
        <p className="muted small">{t("La vérification des fuites envoie seulement les 5 premiers caractères de l’empreinte SHA-1 du mot de passe au service Have I Been Pwned (anonymat k) ; s’il ne répond pas, le mot de passe est accepté. Les règles s’appliquent aux nouveaux mots de passe, pas aux existants.")}</p>
      </fieldset>
      <fieldset>
        <legend>{t("Connexion")}</legend>
        <label>{t("Double authentification (application de codes)")}<select name="totp" value={x.totp} onChange={(e: any) => setX('totp', e.target.value)}>
            <option value="optional">{t("au choix de chacun (dans « Sécurité du compte »)")}</option>
            <option value="admins">{t("obligatoire pour les administrateurs")}</option>
            <option value="required">{t("obligatoire pour tout le monde")}</option>
            <option value="off">{t("désactivée")}</option>
          </select>
        </label>
        <label>{t("Échecs de connexion tolérés par adresse IP en 15 minutes (0 = sans limite)")}<input name="login-failures" type="number" min={0} placeholder="10" value={x.login_failures} onInput={(e: any) => setX('login_failures', e.target.value)} /></label>
        <p className="muted small">{t("Les applications XMPP (Conversations, Gajim…) se connectent avec un mot de passe d’application quand la double authentification est active.")}</p>
      </fieldset>
      <fieldset>
        <legend>{t("Anti-flood")}</legend>
        <label>{t("Messages par minute et par connexion (0 = sans limite)")}<input name="messages-per-minute" type="number" min={0} placeholder="60" value={x.messages_per_minute} onInput={(e: any) => setX('messages_per_minute', e.target.value)} /></label>
      </fieldset>
      <fieldset>
        <legend>{t("Blocages")}</legend>
        <label>{t("Adresses IP bannies (une par ligne, réseaux acceptés : 203.0.113.0/24)")}<textarea name="ip-bans" rows={4} value={x.ip_bans} onInput={(e: any) => setX('ip_bans', e.target.value)} placeholder="198.51.100.7" />
        </label>
        <label>{t("Serveurs XMPP bloqués (fédération, un domaine par ligne, sous-domaines inclus)")}<textarea name="blocked-domains" rows={3} value={x.blocked_domains} onInput={(e: any) => setX('blocked_domains', e.target.value)} placeholder="spam.example" />
        </label>
      </fieldset>
      <div className="modal-foot"><button className="primary">{t("Enregistrer")}</button></div>
    </form>
  );
}

const AUTOMOD_KEYS = ['automod', 'automod_words', 'automod_action', 'automod_mute_minutes', 'automod_max_links', 'automod_max_mentions', 'automod_new_minutes', 'automod_duplicates', 'automod_raid'];

function AutoMod() {
  const { s, err, setX, save } = useSettings();
  const [lock, setLock] = useState<string | null>(null);
  if (err) return <p className="error">{err}</p>;
  if (!s) return <p className="muted">{t("Chargement…")}</p>;
  const x = s.extra;
  const until = lock ?? x.lockdown_until ?? '';
  const setLockdown = (m: number) => void run(async () => {
    await store.admin.lockdown(m);
    setLock(m === 0 ? '' : m < 0 ? 'forever' : new Date(Date.now() + m * 60000).toISOString());
  }, m === 0 ? t("Inscriptions rouvertes") : t("Inscriptions suspendues"));
  const on = x.automod === '1';
  return (
    <form className="admin-form" onSubmit={(e: Event) => (e.preventDefault(), void save(AUTOMOD_KEYS))}>
      <label className="check"><input type="checkbox" name="automod" checked={on} onChange={(e: any) => setX('automod', e.target.checked ? '1' : '0')} />{" "}<b>{t("Activer la modération automatique des salons")}</b></label>
      <p className="muted small">{t("S’applique aux messages des salons (pas aux conversations privées). Les modérateurs et propriétaires des salons, les administrateurs et l’équipe de modération (droit « Signalements ») ne sont pas concernés. Les messages chiffrés de bout en bout ne peuvent pas être lus par le serveur : seule leur répétition est vérifiée. Chaque message bloqué est noté dans le journal d’audit.")}</p>
      <fieldset disabled={!on}>
        <legend>{t("Mots interdits")}</legend>
        <label>{t("Un mot ou une expression par ligne ; * remplace n’importe quelles lettres (con* bloque aussi « connard »)")}<textarea name="automod-words" rows={5} value={x.automod_words} onInput={(e: any) => setX('automod_words', e.target.value)} /></label>
        <p className="muted small">{t("Majuscules, accents et chiffres déguisés (p4t4te) sont ignorés ; le mot doit être entier.")}</p>
      </fieldset>
      <fieldset disabled={!on}>
        <legend>{t("Limites par message")}</legend>
        <label>{t("Liens au maximum (0 = sans limite)")}<input name="automod-max-links" type="number" min={0} max={100} value={x.automod_max_links || '0'} onInput={(e: any) => setX('automod_max_links', e.target.value)} /></label>
        <label>{t("Mentions (@pseudo) au maximum (0 = sans limite)")}<input name="automod-max-mentions" type="number" min={0} max={100} value={x.automod_max_mentions || '0'} onInput={(e: any) => setX('automod_max_mentions', e.target.value)} /></label>
        <label>{t("Nouveaux comptes : pas de liens ni de fichiers pendant (minutes, 0 = jamais)")}<input name="automod-new-minutes" type="number" min={0} value={x.automod_new_minutes || '0'} onInput={(e: any) => setX('automod_new_minutes', e.target.value)} /></label>
        <label className="check"><input type="checkbox" name="automod-duplicates" checked={x.automod_duplicates === '1'} onChange={(e: any) => setX('automod_duplicates', e.target.checked ? '1' : '0')} />{" "}{t("Bloquer le même message envoyé 3 fois en une minute")}</label>
      </fieldset>
      <fieldset disabled={!on}>
        <legend>{t("Sanction")}</legend>
        <label>{t("Quand un message est bloqué")}<select name="automod-action" value={x.automod_action || 'block'} onChange={(e: any) => setX('automod_action', e.target.value)}>
            <option value="block">{t("le bloquer seulement (son auteur est prévenu)")}</option>
            <option value="mute">{t("le bloquer et rendre l’auteur muet dans le salon")}</option>
          </select>
        </label>
        {x.automod_action === 'mute' ? <label>{t("Durée du silence (minutes)")}<input name="automod-mute-minutes" type="number" min={1} placeholder="10" value={x.automod_mute_minutes} onInput={(e: any) => setX('automod_mute_minutes', e.target.value)} /></label> : null}
      </fieldset>
      <fieldset>
        <legend>{t("Anti-raid")}</legend>
        <label>{t("Suspendre les inscriptions 30 minutes au-delà de N comptes créés en 10 minutes (0 = jamais)")}<input name="automod-raid" type="number" min={0} value={x.automod_raid || '0'} onInput={(e: any) => setX('automod_raid', e.target.value)} /></label>
        <p className="small" data-lockdown={until ? 'on' : 'off'}>
          {until ? (until === 'forever' ? t("Inscriptions suspendues jusqu’à nouvel ordre.") : t("Inscriptions suspendues jusqu’à {time}.", { time: new Date(until).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) })) : t("Inscriptions ouvertes (selon la page Sécurité).")}
          {" "}{t("Pendant une suspension, seules les invitations permettent de créer un compte.")}
        </p>
        <div className="row-btns">
          {until ? <button type="button" className="small-btn" onClick={() => setLockdown(0)}>{t("Rouvrir les inscriptions")}</button> : null}
          <button type="button" className="small-btn" onClick={() => setLockdown(60)}>{t("Suspendre 1 heure")}</button>
          <button type="button" className="small-btn danger" onClick={() => setLockdown(-1)}>{t("Suspendre jusqu’à nouvel ordre")}</button>
        </div>
      </fieldset>
      <div className="modal-foot"><button className="primary">{t("Enregistrer")}</button></div>
    </form>
  );
}

const MAIL_KEYS = ['smtp_host', 'smtp_port', 'smtp_tls', 'smtp_user', 'smtp_password', 'smtp_from', 'smtp_insecure'];

function Mail() {
  const { s, err, setX, save } = useSettings();
  const [to, setTo] = useState('');
  if (err) return <p className="error">{err}</p>;
  if (!s) return <p className="muted">{t("Chargement…")}</p>;
  const x = s.extra;
  return (
    <>
      <form className="admin-form" onSubmit={(e: Event) => (e.preventDefault(), void save(MAIL_KEYS))}>
        <p className="muted">{t("Sert à envoyer les liens « mot de passe oublié » (les personnes indiquent leur adresse dans « Sécurité du compte »).")}</p>
        <label>{t("Serveur SMTP")}<input name="smtp-host" value={x.smtp_host} onInput={(e: any) => setX('smtp_host', e.target.value)} placeholder="smtp.exemple.fr" /></label>
        <div className="form-row">
          <label>{t("Port")}<input name="smtp-port" type="number" value={x.smtp_port} onInput={(e: any) => setX('smtp_port', e.target.value)} placeholder="587" /></label>
          <label>{t("Chiffrement")}<select name="smtp-tls" value={x.smtp_tls || 'starttls'} onChange={(e: any) => setX('smtp_tls', e.target.value)}>
              <option value="starttls">{t("STARTTLS (port 587)")}</option>
              <option value="tls">{t("TLS (port 465)")}</option>
              <option value="none">{t("aucun (réseau local seulement)")}</option>
            </select>
          </label>
        </div>
        <label>{t("Identifiant")}<input name="smtp-user" value={x.smtp_user} onInput={(e: any) => setX('smtp_user', e.target.value)} autoComplete="off" /></label>
        <label>{t("Mot de passe")}<input name="smtp-password" type="password" value={x.smtp_password} onInput={(e: any) => setX('smtp_password', e.target.value)} autoComplete="new-password" /></label>
        <label>{t("Expéditeur")}<input name="smtp-from" value={x.smtp_from} onInput={(e: any) => setX('smtp_from', e.target.value)} placeholder={t("Dissonance <noreply@exemple.fr>")} /></label>
        <label className="check"><input type="checkbox" checked={x.smtp_insecure === '1'} onChange={(e: any) => setX('smtp_insecure', e.target.checked ? '1' : '0')} />{" "}{t("Accepter un certificat non vérifiable (serveur interne)")}</label>
        <div className="modal-foot"><button className="primary">{t("Enregistrer")}</button></div>
      </form>
      <form className="admin-form inline" onSubmit={(e: Event) => (e.preventDefault(), void run(() => store.admin.testMail(to.trim()), t("E-mail d’essai envoyé")))}>
        <b>{t("Essai")}</b><input name="test-to" type="email" placeholder="destinataire@exemple.fr" value={to} onInput={(e: any) => setTo(e.target.value)} required /><button className="secondary">{t("Envoyer un e-mail d’essai")}</button>
      </form>
    </>
  );
}

function Sessions() {
  const { data, err, reload } = useLoad(() => store.admin.sessions(), [], 10000);
  return (
    <>
      {err ? <p className="error">{err}</p> : null}
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t("Compte")}</th><th>{t("Appareil")}</th><th>{t("Adresse IP")}</th><th>{t("Depuis")}</th><th></th></tr></thead>
          <tbody>
            {data?.map((c) => (
              <tr key={c.user + '/' + c.resource} data-session={c.user}>
                <td><b>{c.user}</b></td>
                <td>{c.kind === 'app' ? t("Application XMPP") : t("Navigateur")} <span className="muted small">{c.resource}{c.appPassword ? t(" · mot de passe « {appPassword} »", { appPassword: c.appPassword }) : ''}</span>{c.waiting ? <span className="tag" title={t("Connexion perdue : la session attend que l’application se reconnecte (jusqu’à 5 minutes).")}>{t("en attente de reprise")}</span> : null}</td>
                <td><code>{c.ip}</code></td>
                <td className="small">{when(c.since)}</td>
                <td className="row-actions">
                  <button className="small-btn" onClick={() => void run(() => store.admin.kickSession(c.user, c.resource), t("Connexion fermée")).then(() => setTimeout(reload, 300))}>{t("Déconnecter")}</button>
                  <button className="small-btn danger-btn" onClick={() => {
                    if (!confirm(t("Bannir l’adresse {ip} (plus aucune connexion ni inscription depuis cette adresse) ?", { ip: c.ip }))) return;
                    void run(async () => {
                      const st = await store.admin.settings();
                      await store.admin.saveSettings({ extra: { ip_bans: [st.extra.ip_bans, c.ip].filter(Boolean).join('\n') } });
                    }, t("Adresse bannie")).then(() => setTimeout(reload, 300));
                  }}>{t("Bannir l’IP")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && !data.length ? <p className="muted">{t("Personne n’est connecté.")}</p> : null}
    </>
  );
}

const reasonLabel: Record<string, string> = { spam: N_("Spam"), abuse: N_("Harcèlement"), illegal: N_("Contenu illégal"), other: N_("Autre") };

function Reports() {
  const { data, err, reload } = useLoad(() => store.admin.reports(), [], 15000);
  const [all, setAll] = useState(false);
  const list = (data ?? []).filter((r) => all || r.status === 'open');
  const act = async (fn: () => Promise<any>, ok: string) => (await run(fn, ok)) && reload();
  const author = (r: (typeof list)[0]) => r.jid ? r.jid.split('@')[0] : r.nick;
  return (
    <>
      <div className="admin-toolbar">
        <label className="check"><input type="checkbox" checked={all} onChange={(e: any) => setAll(e.target.checked)} />{" "}{t("Afficher aussi les signalements traités")}</label>
      </div>
      {err ? <p className="error">{err}</p> : null}
      {list.map((r) => (
        <div key={r.id} className={'report-card' + (r.status !== 'open' ? ' closed' : '')} data-report={r.id}>
          <div className="report-head">
            <span className="tag red">{reasonLabel[r.reason] ? t(reasonLabel[r.reason]) : r.reason}</span>
            <b>{author(r)}</b>{r.room ? <span className="muted">{" "}{t("dans {room}", { room: r.room.split('@')[0] })}</span> : null}
            <span className="muted small">{" "}{t("· signalé par {0} le {1}", { 0: r.reporter.split('@')[0], 1: when(r.stamp) })}</span>
          </div>
          {r.body ? <blockquote className="quote-preview">{r.body}</blockquote> : null}
          {r.text ? <p className="small">« {r.text} »</p> : null}
          {r.status === 'open' ? (
            <div className="row-actions">
              {r.room && r.stanzaId ? <button className="small-btn danger-btn" onClick={() => void act(() => store.admin.closeReport(r.id, 'delete-message'), t("Message supprimé"))}>{t("Supprimer le message")}</button> : null}
              {r.jid && r.jid.endsWith('@' + store.client.conn.domain) ? <button className="small-btn" onClick={() => {
                if (confirm(t("Suspendre le compte {jid} ?", { jid: r.jid }))) void act(async () => (await store.admin.disableUser(r.jid.split('@')[0], true), await store.admin.closeReport(r.id)), t("Compte suspendu"));
              }}>{t("Suspendre l’auteur")}</button> : null}
              <button className="small-btn" onClick={() => void act(() => store.admin.closeReport(r.id), t("Signalement classé"))}>{t("Classer sans suite")}</button>
            </div>
          ) : <p className="muted small">{t("Traité par {handled}", { handled: r.handled })}</p>}
        </div>
      ))}
      {data && !list.length ? <p className="muted">{t("Aucun signalement")}{" "}{all ? '' : t("en attente")}.</p> : null}
    </>
  );
}

function Invites() {
  const { data, err, reload } = useLoad(() => store.admin.invites());
  const [f, setF] = useState({ uses: 1, days: 7, note: '' });
  const [last, setLast] = useState('');
  const act = async (fn: () => Promise<any>, ok: string) => (await run(fn, ok)) && reload();
  return (
    <>
      <form className="admin-form inline" onSubmit={(e: Event) => (e.preventDefault(), void run(async () => setLast(await store.admin.createInvite(f.uses, f.days, f.note.trim())), t("Invitation créée")).then(() => reload()))}>
        <b>{t("Nouvelle invitation")}</b>
        <label>{t("Utilisations")}<input name="invite-uses" type="number" min={1} max={1000} value={f.uses} onInput={(e: any) => setF({ ...f, uses: +e.target.value })} /></label>
        <label>{t("Valable (jours, 0 = toujours)")}<input name="invite-days" type="number" min={0} value={f.days} onInput={(e: any) => setF({ ...f, days: +e.target.value })} /></label>
        <input name="invite-note" placeholder={t("Note (pour qui ?)")} value={f.note} onInput={(e: any) => setF({ ...f, note: e.target.value })} />
        <button className="primary">{t("Créer")}</button>
      </form>
      {last ? <p className="created-pw" role="status">{t("Lien à envoyer :")}{" "}<code data-testid="invite-url">{last}</code> <button className="small-btn" onClick={() => void navigator.clipboard?.writeText(last)}>{t("Copier")}</button></p> : null}
      <p className="muted small">{t("Les liens d’invitation permettent de créer un compte même quand les inscriptions sont réservées aux invitations. Les membres qui en ont le droit (Groupes et permissions → « Inviter des gens ») créent aussi les leurs depuis un salon : ils apparaissent ici, avec leur auteur et leur salon.")}</p>
      {err ? <p className="error">{err}</p> : null}
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t("Lien")}</th><th>{t("Par")}</th><th>{t("Salon")}</th><th>{t("Note")}</th><th>{t("Restantes")}</th><th>{t("Expire")}</th><th>{t("Utilisée par")}</th><th></th></tr></thead>
          <tbody>
            {data?.map((i) => (
              <tr key={i.token}>
                <td className="small"><code>{i.url}</code></td>
                <td className="small">{i.by}</td>
                <td className="small">{i.room ? '#' + (store.rooms.get(i.room)?.name ?? i.room.split('@')[0]) : '—'}</td>
                <td>{i.note}</td>
                <td>{i.unlimited ? '∞' : i.uses}</td>
                <td className="small">{i.expires ? when(i.expires) : t("jamais")}</td>
                <td className="small">{i.used.join(', ')}</td>
                <td className="row-actions">
                  <button className="small-btn" onClick={() => void navigator.clipboard?.writeText(i.url).then(() => store.toast(t("Lien copié")))}>{t("Copier")}</button>
                  <button className="small-btn danger-btn" onClick={() => void act(() => store.admin.deleteInvite(i.token), t("Invitation supprimée"))}>{t("Supprimer")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Audit() {
  const { data, err } = useLoad(() => store.admin.audit(), [], 15000);
  return (
    <>
      <p className="muted small">{t("Actions des administrateurs (300 dernières).")}</p>
      {err ? <p className="error">{err}</p> : null}
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t("Date")}</th><th>{t("Administrateur")}</th><th>{t("Action")}</th></tr></thead>
          <tbody>{data?.map((a, i) => <tr key={i}><td className="small">{when(a.stamp)}</td><td>{a.admin}</td><td>{a.what}</td></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}

function Announce() {
  const [text, setText] = useState('');
  const [sent, setSent] = useState<number | null>(null);
  return (
    <form className="admin-form" onSubmit={(e: Event) => {
      e.preventDefault();
      void run(async () => setSent(await store.admin.announce(text.trim()))).then((ok) => ok && setText(''));
    }}>
      <p className="muted">{t("Le message s’affiche aussitôt chez les personnes connectées, et à leur prochaine connexion pour les autres.")}</p>
      <label>{t("Annonce")}<textarea name="announce" rows={4} value={text} onInput={(e: any) => (setText(e.target.value), setSent(null))} required placeholder={t("Maintenance du serveur ce soir à 22 h…")} /></label>
      {sent !== null ? <p className="ok-text">{tn("Annonce envoyée à {n} compte.", "Annonce envoyée à {n} comptes.", { n: sent })}</p> : null}
      <div className="modal-foot"><button className="primary" disabled={!text.trim()}>{t("Envoyer à tout le monde")}</button></div>
    </form>
  );
}

function Files() {
  const [url, setUrl] = useState('');
  const [who, setWho] = useState('');
  const { data, err, reload } = useLoad(() => store.admin.files(who), [who]);
  const { s: st, setX, save } = useSettings();
  const act = async (fn: () => Promise<any>, ok: string) => (await run(fn, ok)) && reload();
  const mb = (b: number) => (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + t(" Mo");
  return (
    <>
      {st ? (
        <form className="admin-form inline" onSubmit={(e: Event) => (e.preventDefault(), void save(['upload_days']))}>
          <label>{t("Supprimer automatiquement les fichiers de plus de (jours, 0 = jamais)")}<input name="upload-days" type="number" min={0} value={st.extra.upload_days || '0'} onInput={(e: any) => setX('upload_days', e.target.value)} /></label>
          <button className="secondary">{t("Enregistrer")}</button>
          <button type="button" className="small-btn" onClick={() => void act(() => store.admin.recountFiles(), t("Espace recalculé"))}>{t("Recalculer l’espace utilisé")}</button>
        </form>
      ) : null}
      {err ? <p className="error">{err}</p> : null}
      <h3>{t("Espace par compte")}</h3>
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t("Compte")}</th><th>{t("Fichiers")}</th><th>{t("Espace")}</th><th>{t("Quota")}</th><th></th></tr></thead>
          <tbody>
            {data?.usage.map((u) => (
              <tr key={u.user} data-usage={u.user}>
                <td><b>{u.user || '—'}</b></td>
                <td>{u.files}</td>
                <td>{mb(u.bytes)}{u.quota ? <span className="quota-bar"><span style={{ width: Math.min(100, (u.bytes / u.quota) * 100) + '%' }} /></span> : null}</td>
                <td>{u.quota ? mb(u.quota) : t("illimité")}</td>
                <td className="row-actions">
                  <button className="small-btn" onClick={() => setWho(who === u.user ? '' : u.user)}>{who === u.user ? t("Tous les fichiers") : t("Voir ses fichiers")}</button>
                  <button className="small-btn" onClick={() => {
                    const v = prompt(t("Quota de {user} en Mo (vide = celui du serveur, 0 = illimité) :", { user: u.user }), u.quota ? String(Math.round(u.quota / 1048576)) : '');
                    if (v === null) return;
                    void act(() => store.admin.setQuota(u.user, v.trim() === '' ? -1 : Math.max(0, parseInt(v, 10) || 0)), t("Quota enregistré"));
                  }}>{t("Quota…")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>{who ? t("Fichiers de {who}", { who }) : t("Derniers fichiers")}</h3>
      <div className="table-wrap">
        <table className="admin-table">
          <thead><tr><th>{t("Fichier")}</th><th>{t("Compte")}</th><th>{t("Taille")}</th><th>{t("Date")}</th><th></th></tr></thead>
          <tbody>
            {data?.files.slice(0, 300).map((f) => (
              <tr key={f.id} data-file={f.name}>
                <td><a href={f.url} target="_blank" rel="noopener noreferrer">{f.name}</a> <span className="muted small">{f.type}</span></td>
                <td>{f.user}</td>
                <td>{mb(f.size)}</td>
                <td className="small">{when(f.created)}</td>
                <td className="row-actions"><button className="small-btn danger-btn" onClick={() => confirm(t("Supprimer « {name} » ? Le lien ne fonctionnera plus.", { name: f.name })) && void act(() => store.admin.deleteFile(f.id), t("Fichier supprimé"))}>{t("Supprimer")}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && !data.files.length ? <p className="muted">{t("Aucun fichier.")}</p> : null}
      <form className="admin-form inline" onSubmit={(e: Event) => {
        e.preventDefault();
        if (confirm(t("Supprimer ce fichier du serveur ? Le lien ne fonctionnera plus."))) void act(() => store.admin.deleteUpload(url.trim()), t("Fichier supprimé")).then(() => setUrl(''));
      }}>
        <b>{t("Par lien")}</b><input name="upload-url" value={url} onInput={(e: any) => setUrl(e.target.value)} placeholder="https://…/upload/…/photo.jpg" required />
        <button className="danger-btn" disabled={!url.trim()}>{t("Supprimer le fichier")}</button>
      </form>
    </>
  );
}

function Logs() {
  const { data, err, reload } = useLoad(() => store.admin.logs(), [], 10000);
  return (
    <>
      <div className="admin-toolbar"><button className="small-btn" onClick={() => void reload()}>{t("Actualiser")}</button><span className="muted small">{t("1000 dernières lignes")}</span></div>
      {err ? <p className="error">{err}</p> : null}
      <pre className="admin-logs">{(data ?? []).slice().reverse().join('\n')}</pre>
    </>
  );
}

function Backup() {
  return (
    <div className="admin-form">
      <p>{tj("Télécharge une copie complète des données (comptes, contacts, salons, messages archivés, paramètres) au format JSON. Les fichiers envoyés ne sont pas inclus : sauvegarde aussi le dossier {dir}.", { dir: <code>uploads</code> })}</p>
      <p className="muted small">{tj("Restauration : {cmd} (ou vers MariaDB), serveur arrêté.", { cmd: <code>dissonance migrate json:{t("sauvegarde")}.json sqlite:data/xmppchat.db</code> })}</p>
      <div className="modal-foot">
        <button className="primary" onClick={() => void run(async () => {
          const url = await store.admin.backupUrl();
          const a = document.createElement('a');
          a.href = url;
          a.download = '';
          document.body.appendChild(a);
          a.click();
          a.remove();
        })}><Icon name="download" size={16} />{" "}{t("Télécharger la sauvegarde")}</button>
      </div>
    </div>
  );
}

function Languages() {
  const { data, err, reload } = useLoad(() => store.admin.languages());
  const conf = useLoad(() => store.admin.settings());
  const [code, setCode] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const def = conf.data?.extra.default_language || 'fr';
  const after = async () => (reload(), conf.reload(), await store.refreshLanguages());
  const origin = (l: { custom: boolean; builtIn: boolean }) => (l.custom && l.builtIn ? t("intégrée, modifiée") : l.custom ? t("ajoutée") : t("intégrée"));
  return (
    <div className="admin-section lang-admin">
      {err ? <p className="error">{err}</p> : null}
      <h3>{t("Langue par défaut")}</h3>
      <p className="muted small">{t("Pour les personnes qui n’ont pas encore choisi de langue (chacun peut changer la sienne dans « Statut et paramètres » ou sur la page de connexion).")}</p>
      <select aria-label={t("Langue par défaut")} value={def} onChange={(e: any) => void run(() => store.admin.saveSettings({ extra: { default_language: e.target.value } }), t("Langue par défaut enregistrée")).then(after)}>
        <option value="auto">{t("Automatique (langue du navigateur)")}</option>
        {(data ?? []).map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
      </select>

      <h3>{t("Langues disponibles")}</h3>
      <table className="admin-table">
        <thead><tr><th>{t("Langue")}</th><th>{t("Code")}</th><th>{t("Traduit")}</th><th>{t("Origine")}</th><th /></tr></thead>
        <tbody>
          {(data ?? []).map((l) => (
            <tr key={l.code} data-lang={l.code}>
              <td><b>{l.name}</b></td>
              <td><code>{l.code}</code></td>
              <td>{Math.round(l.coverage * 100)} %</td>
              <td className="muted small">{l.code === 'fr' ? t("langue d’origine") : origin(l)}</td>
              <td className="row-actions">
                {l.code !== 'fr' ? <a className="small-btn" href={`/lang/${l.code}.json?download`} download>{t("Télécharger")}</a> : null}
                {l.custom ? <button className="small-btn danger" onClick={() => confirm(l.builtIn ? t("Revenir à la traduction intégrée ({name}) ?", { name: l.name }) : t("Supprimer la langue {name} ?", { name: l.name })) && void run(() => store.admin.deleteLanguage(l.code), t("Langue supprimée")).then(after)}>{l.builtIn ? t("Rétablir") : t("Supprimer")}</button> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>{t("Ajouter ou corriger une langue")}</h3>
      <ol className="muted small">
        <li>{tj("Téléchargez le {template} : il contient tous les textes de l’application, en français.", { template: <a href="/lang/template.json?download" download>{t("modèle de traduction")}</a> })}</li>
        <li>{t("Écrivez la traduction de chaque texte entre les guillemets vides, et le nom de la langue dans « _name » (ex. « Español »). Gardez tels quels les mots entre accolades, comme {n}.")}</li>
        <li>{t("Importez le fichier ci-dessous. Pour corriger une langue existante, téléchargez-la, modifiez-la et importez-la avec le même code : seuls les textes du fichier remplacent ceux d’origine.")}</li>
      </ol>
      <form className="inline-form" onSubmit={(e: Event) => {
        e.preventDefault();
        if (!file) return;
        void run(async () => {
          const text = await file.text();
          const c = (code.trim() || file.name.replace(/\.json$/i, '')).toLowerCase();
          await store.admin.uploadLanguage(c, text);
        }, t("Langue importée")).then((ok) => {
          if (ok) (setFile(null), setCode(''), void after());
        });
      }}>
        <input aria-label={t("Code de la langue")} placeholder={t("code (es, de, pt-br…)")} value={code} onInput={(e: any) => setCode(e.target.value)} />
        <input type="file" accept=".json,application/json" aria-label={t("Fichier de traduction")} onChange={(e: any) => setFile(e.target.files?.[0] ?? null)} />
        <button className="btn" disabled={!file}>{t("Importer")}</button>
      </form>
    </div>
  );
}

export function AdminView() {
  const page = ADMIN_PAGES.find((p) => p.id === store.adminPage && pageAllowed(p)) ? store.adminPage : 'dashboard';
  const title = t(ADMIN_PAGES.find((p) => p.id === page)?.label ?? '');
  const body = {
    identity: <Identity />, dashboard: <Dashboard />, users: <Users />, sessions: <Sessions />, reports: <Reports />, rooms: <Rooms />, invites: <Invites />, security: <Security />, automod: <AutoMod />, bots: <AdminBots />,
    settings: <Settings />, mail: <Mail />, emojis: <AdminEmojis />, roles: <Roles />, announce: <Announce />, files: <Files />, logs: <Logs />, audit: <Audit />, backup: <Backup />, languages: <Languages />,
  }[page];
  return (
    <main className="chat admin-view" aria-label={t("Administration")}>
      <header className="chat-head">
        <button className="icon-btn mobile-only" onClick={() => (store.mobileChat = false, store.bump())} aria-label={t("Retour")}><Icon name="back" /></button>
        <Icon name="shield" />
        <h2 className="chat-title">{title}</h2>
        <span className="chat-topic">{t("Administration de {domain}", { domain: store.client.conn.domain })}</span>
      </header>
      <div className="admin-body" data-page={page}>{body}</div>
    </main>
  );
}

export function AdminNav() {
  return (
    <div className="side-scroll">
      {store.adminRole ? <p className="muted small admin-role">{t("Rôle : {adminRole}", { adminRole: store.adminRole })}</p> : null}
      {[...new Set(ADMIN_PAGES.filter(pageAllowed).map((p) => p.group))].map((g) => (
        <section key={g}>
          <h3>{t(g)}</h3>
          {ADMIN_PAGES.filter((p) => p.group === g && pageAllowed(p)).map((p) => (
            <button key={p.id} className={'conv-item' + (store.adminPage === p.id ? ' active' : '')} data-admin-page={p.id} onClick={() => (store.adminPage = p.id, store.mobileChat = true, store.bump())}>
              <span className="conv-icon"><Icon name={p.icon} size={18} /></span>
              <span className="conv-text"><span className="conv-title">{t(p.label)}</span></span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}
