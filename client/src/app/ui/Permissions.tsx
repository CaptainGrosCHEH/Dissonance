// Permissions of a room or of a category, group by group (server/acl.go).
import { useEffect, useState } from 'react';
import { store } from '../store';
import type { ACLData, ACLRule } from '../../xmpp/muc';
import { N_, t } from '../i18n';
import { Modal } from './common';

export const ACL_PERMS: [string, string][] = [
  ['view', N_("Voir le salon")],
  ['send', N_("Écrire")],
  ['attach', N_("Envoyer des fichiers")],
  ['voice', N_("Rejoindre le vocal")],
  ['speak', N_("Parler")],
];

/** Table groups × rights, each cell: as above / allowed / refused. */
export function PermissionsEditor({ target, onSaved }: { target: { room?: string; category?: string }; onSaved?: () => void }) {
  const [data, setData] = useState<ACLData | null>(null);
  const [rules, setRules] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    store.muc.getACL(target).then((d) => {
      setData(d);
      setRules(Object.fromEntries(d.rules.map((r) => [r.group + '|' + r.perm, r.value])));
    }).catch((e: any) => setErr(e?.condition === 'forbidden' ? t("Réservé aux propriétaires du salon, aux administrateurs et aux modérateurs.") : String(e?.condition ?? e)));
  }, [target.room, target.category]);
  if (err) return <p className="error small">{err}</p>;
  if (!data) return <p className="muted small">{t("Chargement…")}</p>;
  const save = async () => {
    setBusy(true);
    try {
      const list: ACLRule[] = Object.entries(rules).filter(([, v]) => v === 'allow' || v === 'deny').map(([k, v]) => {
        const [group, perm] = k.split('|');
        return { group: group!, perm: perm!, value: v as 'allow' | 'deny' };
      });
      await store.muc.setACL(target, list);
      store.toast(t("Permissions enregistrées"));
      onSaved?.();
    } catch (e: any) {
      store.toast(t("Action refusée : ") + (e?.text || e?.condition || e?.message));
    }
    setBusy(false);
  };
  return (
    <div className="perm-editor">
      <div className="perm-table" role="table" aria-label={t("Permissions par groupe")}>
        <div className="perm-row head" role="row">
          <span role="columnheader">{t("Groupe")}</span>
          {ACL_PERMS.map(([p, label]) => <span key={p} role="columnheader">{t(label)}</span>)}
        </div>
        {data.groups.map((g) => (
          <div key={g.id} className="perm-row" role="row" data-group={g.id}>
            <span role="rowheader" className="perm-group" style={g.color ? { color: g.color } : undefined}>{g.id === 'everyone' ? t("Tout le monde") : g.name}</span>
            {ACL_PERMS.map(([p, label]) => {
              const v = rules[g.id + '|' + p] ?? '';
              return (
                <span key={p} role="cell">
                  <select className={'perm-cell ' + (v || 'inherit')} name={`acl-${g.id}-${p}`} value={v} aria-label={`${g.id === 'everyone' ? t("Tout le monde") : g.name} — ${t(label)}`}
                    onChange={(e: any) => setRules({ ...rules, [g.id + '|' + p]: e.target.value })}>
                    <option value="">{t("hérité")}</option>
                    <option value="allow">✓ {t("autorisé")}</option>
                    <option value="deny">✕ {t("refusé")}</option>
                  </select>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <p className="muted small">{target.room
        ? t("« Hérité » : la règle de la catégorie du salon, sinon les droits des groupes. Un « autorisé » d’un groupe l’emporte sur un « refusé » ; les propriétaires du salon et les administrateurs gardent tous les droits.")
        : t("« Hérité » : les droits des groupes. Chaque salon de la catégorie peut encore changer ces règles.")}</p>
      <button type="button" className="primary" disabled={busy} onClick={() => void save()}>{t("Enregistrer les permissions")}</button>
    </div>
  );
}

/** Window with the permissions of a category (menu ⋯ of a category). */
export function CategoryPermissions({ category }: { category: string }) {
  const close = () => ((store.modal = null), store.bump());
  return (
    <Modal title={t("Permissions de la catégorie « {name} »", { name: category })} onClose={close} wide>
      <PermissionsEditor target={{ category }} onSaved={close} />
    </Modal>
  );
}
