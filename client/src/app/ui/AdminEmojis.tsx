// Administration: custom emojis, sticker packs and the GIF search.
import { useEffect, useState } from 'react';
import type { AdminSettings } from '../../xmpp';
import { store } from '../store';
import { Icon } from './common';
import { t, tj, tn } from '../i18n';

const errText = (e: any) => e?.text || e?.condition || e?.message || String(e);
async function run(fn: () => Promise<any>, ok?: string) {
  try {
    await fn();
    if (ok) store.toast(ok);
    await store.loadEmojis();
    return true;
  } catch (e) {
    store.toast(t("Échec : ") + errText(e));
    return false;
  }
}

/** Sends the image with the normal file upload, returns its link. */
async function upload(file: File) {
  if (!file.type.startsWith('image/')) throw new Error(t("image attendue"));
  return (await store.uploader.upload(file)).url;
}

export function AdminEmojis() {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [packName, setPackName] = useState('');
  const [s, setS] = useState<AdminSettings | null>(null);
  useEffect(() => {
    void store.loadEmojis();
    void store.admin.settings().then(setS).catch(() => {});
  }, []);
  const setX = (k: string, v: string) => s && setS({ ...s, extra: { ...s.extra, [k]: v } });
  return (
    <>
      <section className="admin-form">
        <h3>{t("Émojis du serveur")}</h3>
        <p className="muted small">{tj("Utilisables par tout le monde en écrivant {code} ou depuis le sélecteur d’émojis. Image carrée de préférence, 256 Ko au maximum (PNG, GIF animé, WebP).", { code: <code>:{t("nom")}:</code> })}</p>
        <form className="admin-form inline" onSubmit={(e: Event) => {
          e.preventDefault();
          if (!file) return;
          void run(async () => store.emojiClient.addEmoji(name.trim(), await upload(file)), t("Émoji :{0}: ajouté", { 0: name.trim() })).then((ok) => ok && (setName(''), setFile(null)));
        }}>
          <input name="emoji-name" placeholder={t("nom (ex. chat_content)")} value={name} onInput={(e: any) => setName(e.target.value.toLowerCase())} required pattern="[a-z0-9_]{2,32}" />
          <input name="emoji-file" type="file" accept="image/png,image/gif,image/webp,image/jpeg" onChange={(e: any) => setFile(e.target.files?.[0] ?? null)} required />
          <button className="primary">{t("Ajouter")}</button>
        </form>
        <div className="emoji-admin-grid">
          {store.customEmojis.map((e) => (
            <div key={e.name} className="emoji-admin" data-emoji={e.name}>
              <img src={e.url} alt="" />
              <code>:{e.name}:</code>
              <button className="icon-btn small danger" aria-label={t("Supprimer :{name}:", { name: e.name })} onClick={() => void run(() => store.emojiClient.deleteEmoji(e.name), t("Émoji supprimé"))}><Icon name="trash" size={16} /></button>
            </div>
          ))}
          {!store.customEmojis.length ? <p className="muted">{t("Aucun émoji personnalisé.")}</p> : null}
        </div>
        {s ? (
          <label className="check"><input type="checkbox" checked={s.extra.user_emoji === '1'} onChange={(e: any) => {
            const v = e.target.checked ? '1' : '0';
            setX('user_emoji', v);
            void run(() => store.admin.saveSettings({ extra: { user_emoji: v } }), t("Paramètre enregistré"));
          }} />{" "}{t("Tout le monde peut ajouter des émojis (la suppression reste réservée aux administrateurs)")}</label>
        ) : null}
      </section>

      <section className="admin-form">
        <h3>{t("Autocollants")}</h3>
        <form className="admin-form inline" onSubmit={(e: Event) => (e.preventDefault(), void run(() => store.emojiClient.addPack(packName.trim()), t("Paquet créé")).then((ok) => ok && setPackName('')))}>
          <input name="pack-name" placeholder={t("nom du paquet")} value={packName} onInput={(e: any) => setPackName(e.target.value)} required />
          <button className="secondary">{t("Créer un paquet")}</button>
        </form>
        {store.stickerPacks.map((p) => (
          <div key={p.id} className="sticker-pack" data-pack={p.name}>
            <div className="pack-head">
              <b>{p.name}</b> <span className="muted small">{tn("{n} autocollant", "{n} autocollants", { n: p.items.length })}</span>
              <label className="small-btn file-btn">{t("Ajouter des images")}<input type="file" multiple accept="image/png,image/gif,image/webp,image/jpeg" hidden onChange={(e: any) => {
                  const files: File[] = [...(e.target.files ?? [])];
                  e.target.value = '';
                  void run(async () => {
                    for (const f of files) await store.emojiClient.addSticker(p.id, f.name.replace(/\.[^.]+$/, ''), await upload(f));
                  }, tn("{n} autocollant ajouté", "{n} autocollants ajoutés", { n: files.length }));
                }} />
              </label>
              <button className="small-btn danger-btn" onClick={() => confirm(t("Supprimer le paquet « {name} » ?", { name: p.name })) && void run(() => store.emojiClient.deletePack(p.id), t("Paquet supprimé"))}>{t("Supprimer le paquet")}</button>
            </div>
            <div className="sticker-grid admin">
              {p.items.map((st) => (
                <div key={st.id} className="sticker-cell">
                  <img src={st.url} alt={st.name} title={st.name} />
                  <button className="icon-btn small danger" aria-label={t("Supprimer {name}", { name: st.name })} onClick={() => void run(() => store.emojiClient.deleteSticker(p.id, st.id))}><Icon name="x" size={14} /></button>
                </div>
              ))}
            </div>
          </div>
        ))}
      </section>

      {s ? (
        <form className="admin-form" onSubmit={(e: Event) => {
          e.preventDefault();
          void run(async () => {
            setS(await store.admin.saveSettings({ extra: { gif_provider: s.extra.gif_provider || 'off', gif_key: s.extra.gif_key ?? '', gif_url: s.extra.gif_url ?? '' } }));
            await store.loadConfig();
          }, t("Paramètres enregistrés"));
        }}>
          <h3>{t("Recherche de GIF")}</h3>
          <label>{t("Service")}<select name="gif-provider" value={s.extra.gif_provider || 'off'} onChange={(e: any) => setX('gif_provider', e.target.value)}>
              <option value="off">{t("désactivée")}</option>
              <option value="tenor">{t("Tenor (Google)")}</option>
            </select>
          </label>
          <label>{t("Clé d’API Tenor")}<input name="gif-key" type="password" value={s.extra.gif_key ?? ''} onInput={(e: any) => setX('gif_key', e.target.value)} autoComplete="off" placeholder={t("clé de la console Google Cloud")} /></label>
          <p className="muted small">{t("Les recherches passent par ce serveur (la clé reste secrète) ; seuls les GIF choisis sont chargés depuis Tenor par les navigateurs.")}</p>
          <div className="modal-foot"><button className="primary">{t("Enregistrer")}</button></div>
        </form>
      ) : null}
    </>
  );
}
