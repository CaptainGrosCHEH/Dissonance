// Webhooks of a room (room settings) and bots of the server (administration). See server/bots.go.
import { useEffect, useState } from 'react';
import { type BotInfo, store } from '../store';
import { locale, t, tn } from '../i18n';

const copy = (s: string) => void navigator.clipboard?.writeText(s).then(() => store.toast(t("Copié")));

/** Room settings: the incoming webhooks of the room (owners and admins). */
export function RoomWebhooks({ room }: { room: string }) {
  const [list, setList] = useState<BotInfo[] | null>(null);
  const [name, setName] = useState('');
  const reload = () => void store.listBots(room).then(setList).catch(() => setList([]));
  useEffect(reload, [room]);
  if (!list) return null;
  return (
    <fieldset className="webhooks">
      <legend>{t("Webhooks")}</legend>
      <p className="muted small">{t("Une adresse secrète par webhook : un autre programme (intégration continue, supervision, formulaire…) y envoie du JSON comme {\"text\": \"…\"} et le message apparaît dans le salon.")}</p>
      {list.map((b) => (
        <div key={b.id} className="hook-row" data-hook={b.name}>
          <b>{b.name}</b>
          <span className="muted small">{tn("{n} message", "{n} messages", { n: b.uses })}</span>
          <code className="hook-url" title={b.hookUrl}>{b.hookUrl}</code>
          <button type="button" className="small-btn" onClick={() => copy(b.hookUrl ?? '')}>{t("Copier")}</button>
          <button type="button" className="small-btn danger" onClick={() => window.confirm(t("Supprimer le webhook « {name} » ? Les programmes qui l’utilisent ne pourront plus écrire.", { name: b.name })) && void store.deleteBot(b.id).then(reload)}>{t("Supprimer")}</button>
        </div>
      ))}
      <div className="hook-new">
        <input name="hook-name" value={name} maxLength={40} placeholder={t("Nom affiché (ex. Supervision)")} onInput={(e: any) => setName(e.target.value)} />
        <button type="button" className="small-btn" onClick={() => void store.createBot({ kind: 'hook', room, name: name.trim() || 'Webhook' }).then(() => (setName(''), reload())).catch((e: any) => store.toast(t("Action refusée : ") + (e?.text || e?.condition)))}>{t("Créer un webhook")}</button>
      </div>
    </fieldset>
  );
}

/** Administration: every webhook, and the commands ("/meteo") handled by outside programs. */
export function AdminBots() {
  const [list, setList] = useState<BotInfo[] | null>(null);
  const [f, setF] = useState({ trigger: '', url: '', name: '', description: '', room: '' });
  const [created, setCreated] = useState<BotInfo | null>(null);
  const reload = () => void store.listBots().then(setList).catch(() => setList([]));
  useEffect(reload, []);
  if (!list) return <p className="muted">{t("Chargement…")}</p>;
  const rooms = [...store.rooms.values()].filter((r) => !r.membersOnly);
  const cmds = list.filter((b) => b.kind === 'command');
  const hooks = list.filter((b) => b.kind === 'hook');
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="admin-form">
      <h3>{t("Commandes")}</h3>
      <p className="muted small">{t("Un message qui commence par /commande est envoyé (POST JSON signé) à l’adresse indiquée ; sa réponse ({\"text\": \"…\"} ou du texte) s’affiche dans le salon. Signature : en-tête X-Dissonance-Signature = sha256= HMAC-SHA256(secret, horodatage + \".\" + corps), horodatage dans X-Dissonance-Timestamp. Les messages chiffrés ne déclenchent pas de commande.")}</p>
      <table className="admin-table">
        <thead><tr><th>{t("Commande")}</th><th>{t("Adresse")}</th><th>{t("Salon")}</th><th>{t("Utilisations")}</th><th /></tr></thead>
        <tbody>
          {cmds.map((b) => (
            <tr key={b.id} data-command={b.trigger}>
              <td><b>/{b.trigger}</b><br /><span className="muted small">{b.description || b.name}</span></td>
              <td><code className="small">{b.url}</code></td>
              <td>{b.room || t("tous")}</td>
              <td>{b.uses}{b.last ? <span className="muted small"><br />{new Date(b.last).toLocaleString(locale())}</span> : null}</td>
              <td><button className="small-btn danger" onClick={() => window.confirm(t("Supprimer la commande /{trigger} ?", { trigger: b.trigger ?? '' })) && void store.deleteBot(b.id).then(reload)}>{t("Supprimer")}</button></td>
            </tr>
          ))}
          {!cmds.length ? <tr><td colSpan={5} className="muted">{t("Aucune commande.")}</td></tr> : null}
        </tbody>
      </table>
      <form className="bot-new" onSubmit={(e: Event) => {
        e.preventDefault();
        void store.createBot({ kind: 'command', ...f, trigger: f.trigger.replace(/^\//, ''), name: f.name || f.trigger.replace(/^\//, '') })
          .then((b) => (setCreated(b), setF({ trigger: '', url: '', name: '', description: '', room: '' }), reload()))
          .catch((e: any) => store.toast(t("Action refusée : ") + (e?.text || e?.condition)));
      }}>
        <label>{t("Commande")}<input name="trigger" required value={f.trigger} onInput={set('trigger')} placeholder="/meteo" pattern="/?[a-zA-Z0-9_\-]{1,32}" /></label>
        <label>{t("Adresse du programme")}<input name="url" required type="url" value={f.url} onInput={set('url')} placeholder="https://bot.exemple.fr/meteo" /></label>
        <label>{t("Nom du bot")}<input name="bot-name" value={f.name} maxLength={40} onInput={set('name')} placeholder={t("Météo")} /></label>
        <label>{t("Description (aide affichée en tapant /)")}<input name="description" value={f.description} maxLength={120} onInput={set('description')} /></label>
        <label>{t("Salon")}<select name="room" value={f.room} onChange={set('room')}>
            <option value="">{t("tous les salons")}</option>
            {rooms.map((r) => <option key={r.jid} value={r.jid}>{r.name}</option>)}
          </select>
        </label>
        <button className="primary">{t("Ajouter la commande")}</button>
      </form>
      {created?.secret ? <p className="created-pw" role="status">{t("Secret de signature de /{trigger} (à donner au programme) :", { trigger: created.trigger ?? '' })}{" "}<code data-testid="bot-secret">{created.secret}</code> <button className="small-btn" onClick={() => copy(created.secret!)}>{t("Copier")}</button></p> : null}

      <h3>{t("Webhooks entrants")}</h3>
      <p className="muted small">{t("Créés par les propriétaires des salons (Paramètres du salon → Webhooks).")}</p>
      <table className="admin-table">
        <thead><tr><th>{t("Nom")}</th><th>{t("Salon")}</th><th>{t("Créé par")}</th><th>{t("Messages")}</th><th /></tr></thead>
        <tbody>
          {hooks.map((b) => (
            <tr key={b.id}>
              <td>{b.name}</td><td>{b.room}</td><td>{b.by}</td><td>{b.uses}</td>
              <td><button className="small-btn danger" onClick={() => void store.deleteBot(b.id).then(reload)}>{t("Supprimer")}</button></td>
            </tr>
          ))}
          {!hooks.length ? <tr><td colSpan={5} className="muted">{t("Aucun webhook.")}</td></tr> : null}
        </tbody>
      </table>
    </div>
  );
}
