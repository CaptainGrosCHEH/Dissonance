// Invitation links: "Inviter des gens" on a room or on the server. A link is made at once with the
// usual settings (7 days, no limit of uses); they can be changed, which makes a new link.
import { useEffect, useState } from 'react';
import { localPart, store, type MyInvite } from '../store';
import { Icon, Modal } from './common';
import { N_, t } from '../i18n';

// minutes, label
const DURATIONS: [number, string][] = [[30, N_("30 minutes")], [60, N_("1 heure")], [360, N_("6 heures")], [720, N_("12 heures")], [1440, N_("1 jour")], [10080, N_("7 jours")], [43200, N_("30 jours")], [0, N_("Jamais")]];
const USES = [0, 1, 5, 10, 25, 50, 100];

export function expiresLabel(iso: string) {
  if (!iso) return t("n’expire jamais");
  const d = new Date(iso);
  return t("expire le {date}", { date: d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) });
}

export function InviteLinkModal({ room }: { room: string }) {
  const meta = room ? store.rooms.get(room) : undefined;
  const name = room ? meta?.name || localPart(room) : store.serverName || store.client.conn.domain;
  const [minutes, setMinutes] = useState(10080);
  const [uses, setUses] = useState(0);
  const [link, setLink] = useState<MyInvite | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);
  const [copied, setCopied] = useState(false);
  const make = async (m = minutes, u = uses) => {
    setBusy(true);
    setErr('');
    try {
      setLink(await store.createInvite(room, m, u));
      setCopied(false);
    } catch (e: any) {
      setErr(e?.text || e?.condition || e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void make(), []);
  const close = () => ((store.modal = null), store.bump());
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      (document.querySelector('input[name=invite-url]') as HTMLInputElement | null)?.select();
    }
  };
  return (
    <Modal title={room ? t("Inviter des gens dans « {name} »", { name }) : t("Inviter des gens sur {name}", { name })} onClose={close}>
      <div className="invite-link">
        <p className="muted">{t("Envoie ce lien : sans compte, on le crée en l’ouvrant ; avec un compte, on arrive directement ici.")}{meta?.membersOnly ? ' ' + t("Le lien ajoute aussi la personne au groupe.") : ''}</p>
        <div className="invite-url">
          <input name="invite-url" readOnly value={link?.url ?? (busy ? t("Création du lien…") : '')} onFocus={(e: any) => e.target.select()} aria-label={t("Lien d’invitation")} />
          <button className="primary" onClick={() => void copy()} disabled={!link}>{copied ? t("Copié") : t("Copier")}</button>
        </div>
        {err ? <p className="error">{err}</p> : null}
        {link ? (
          <p className="muted small">
            {expiresLabel(link.expires)}{" · "}{link.unlimited ? t("utilisations illimitées") : t("{n} utilisation(s) possible(s)", { n: link.uses })}{" · "}
            <button className="link" onClick={() => setEdit(!edit)}>{t("Modifier le lien")}</button>
          </p>
        ) : null}
        {edit ? (
          <form className="invite-edit" onSubmit={(e: Event) => (e.preventDefault(), setEdit(false), void make())}>
            <label>{t("Expire après")}<select name="invite-minutes" value={minutes} onChange={(e: any) => setMinutes(+e.target.value)}>
                {DURATIONS.map(([m, l]) => <option key={m} value={m}>{t(l)}</option>)}
              </select>
            </label>
            <label>{t("Nombre d’utilisations")}<select name="invite-uses" value={uses} onChange={(e: any) => setUses(+e.target.value)}>
                {USES.map((u) => <option key={u} value={u}>{u ? String(u) : t("Illimité")}</option>)}
              </select>
            </label>
            <div className="modal-foot"><button className="primary" disabled={busy}>{t("Créer un nouveau lien")}</button></div>
          </form>
        ) : null}
        <MyInvites />
      </div>
    </Modal>
  );
}

/** The links I made, still valid or not: remove one to stop it at once. */
function MyInvites() {
  const [list, setList] = useState<MyInvite[] | null>(null);
  const load = () => void store.myInvites().then(setList).catch(() => setList([]));
  useEffect(load, []);
  if (!list?.length) return null;
  const valid = (i: MyInvite) => (!i.expires || new Date(i.expires) > new Date()) && (i.unlimited || i.uses > 0);
  return (
    <details className="my-invites">
      <summary>{t("Mes liens d’invitation ({n})", { n: list.length })}</summary>
      <ul>
        {list.map((i) => (
          <li key={i.token} className={valid(i) ? '' : 'muted'}>
            <span className="conv-text">
              <code>{i.url.replace(/^https?:\/\//, '')}</code>
              <span className="small muted">{i.roomName ? '#' + i.roomName + ' · ' : ''}{t("{n} inscription(s) ou arrivée(s)", { n: i.used })} · {valid(i) ? expiresLabel(i.expires) : t("plus valable")}</span>
            </span>
            <button className="icon-btn" onClick={() => void store.deleteInvite(i.token).then(load)} aria-label={t("Supprimer le lien")} title={t("Supprimer le lien")}><Icon name="trash" size={16} /></button>
          </li>
        ))}
      </ul>
    </details>
  );
}
