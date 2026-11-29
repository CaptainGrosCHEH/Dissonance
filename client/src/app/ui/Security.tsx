// Account security: two-factor authentication (code generator app), application passwords for
// native XMPP apps, recovery e-mail, password change, personal data export.
import { useEffect, useState } from 'react';
import qrcode from 'qrcode-generator';
import type { AccountSecurity } from '../../xmpp';
import { store } from '../store';
import { Icon, Modal } from './common';
import { locale, t, tj, tn } from '../i18n';
import { PasswordHint } from './PasswordHint';

function QR({ text }: { text: string }) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  return (
    <svg className="qr" viewBox={`0 0 ${n + 8} ${n + 8}`} width={200} height={200} role="img" aria-label={t("QR code à scanner")}>
      <rect width={n + 8} height={n + 8} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

const errText = (e: any) => e?.text || (e?.condition ? t("Erreur : {condition}", { condition: e.condition }) : e?.message ?? String(e));
const date = (s: string) => (s ? new Date(s).toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

function TwoFactor({ sec, reload, forced }: { sec: AccountSecurity; reload: () => void; forced: boolean }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState('');
  const acc = store.accountClient;
  if (sec.totpPolicy === 'off') return <p className="muted">{t("La double authentification est désactivée sur ce serveur.")}</p>;
  if (codes) {
    return (
      <div className="sec-box">
        <p className="ok-text"><Icon name="check" size={16} />{" "}{t("Double authentification activée.")}</p>
        <p>{tj("Garde ces {codes} en lieu sûr : chacun permet une connexion si tu perds ton téléphone.", { codes: <b>{t("codes de secours")}</b> })}</p>
        <pre className="recovery-codes" data-testid="recovery-codes">{codes.join('\n')}</pre>
        <div className="row-btns">
          <button type="button" className="secondary" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>{t("Copier")}</button>
          <a className="secondary btn-link" download="codes-de-secours.txt" href={'data:text/plain;charset=utf-8,' + encodeURIComponent(codes.join('\n'))}>{t("Télécharger")}</a>
          <button type="button" className="primary" onClick={() => (setCodes(null), reload())}>{t("J’ai noté les codes")}</button>
        </div>
      </div>
    );
  }
  if (setup) {
    return (
      <form className="sec-box" onSubmit={(e: Event) => (e.preventDefault(), void acc.totpEnable(code).then((c) => (setCodes(c), setSetup(null), setCode(''), setErr('')), (e) => setErr(errText(e))))}>
        <p>{t("1. Scanne ce code avec une application d’authentification (FreeOTP, Aegis, Google Authenticator, Microsoft Authenticator…).")}</p>
        <QR text={setup.uri} />
        <p className="muted small">{t("Ou saisis la clé :")}{" "}<code className="secret" data-testid="totp-secret">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code></p>
        <label>{t("2. Code affiché par l’application")}<input inputMode="numeric" autoComplete="one-time-code" value={code} onInput={(e: any) => setCode(e.target.value)} required autoFocus /></label>
        {err ? <div className="error">{err}</div> : null}
        <div className="row-btns"><button type="button" className="secondary" onClick={() => setSetup(null)}>{t("Annuler")}</button><button className="primary">{t("Activer")}</button></div>
      </form>
    );
  }
  if (!sec.totpEnabled) {
    return (
      <div className="sec-box">
        {forced ? <p className="warn-text">{t("L’administrateur exige la double authentification : active-la pour continuer.")}</p> : <p className="muted">{t("Protège ton compte avec un code à usage unique demandé à la connexion.")}</p>}
        <button type="button" className="primary" onClick={() => void acc.totpBegin().then(setSetup, (e) => setErr(errText(e)))}>{t("Activer la double authentification")}</button>
        {err ? <div className="error">{err}</div> : null}
      </div>
    );
  }
  return (
    <form className="sec-box" onSubmit={(e: Event) => (e.preventDefault(), void acc.totpDisable(code).then(() => (setCode(''), setErr(''), reload()), (e) => setErr(errText(e))))}>
      <p className="ok-text"><Icon name="check" size={16} />{" "}{tn("Activée — {n} code de secours restant", "Activée — {n} codes de secours restants", { n: sec.recoveryLeft })}{sec.trustedDevices ? tn(", {n} appareil de confiance", ", {n} appareils de confiance", { n: sec.trustedDevices }) : ''}.</p>
      {sec.trustedDevices ? <button type="button" className="small-btn" onClick={() => void acc.forgetDevices().then(reload)}>{t("Oublier les appareils de confiance")}</button> : null}
      {!sec.totpRequired ? (
        <div className="inline-form">
          <input inputMode="numeric" placeholder={t("Code actuel")} aria-label={t("Code pour désactiver")} value={code} onInput={(e: any) => setCode(e.target.value)} required />
          <button className="danger-btn">{t("Désactiver")}</button>
        </div>
      ) : <p className="muted small">{t("Obligatoire sur ce serveur.")}</p>}
      {err ? <div className="error">{err}</div> : null}
    </form>
  );
}

function AppPasswords({ sec, reload }: { sec: AccountSecurity; reload: () => void }) {
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ name: string; password: string } | null>(null);
  const [err, setErr] = useState('');
  const acc = store.accountClient;
  return (
    <div className="sec-box">
      <p className="muted small">{t("Pour les applications XMPP (Conversations, Gajim, Dino, Monal…) : elles ne savent pas demander le code de double authentification. Chaque application a son propre mot de passe, révocable à tout moment.")}</p>
      {created ? (
        <div className="created-pw" role="status">{tj("Mot de passe pour {name} (affiché une seule fois) :", { name: <b>{created.name}</b> })}<code data-testid="app-password">{created.password}</code>
          <button type="button" className="small-btn" onClick={() => void navigator.clipboard?.writeText(created.password)}>{t("Copier")}</button>
        </div>
      ) : null}
      {sec.apps.length ? (
        <ul className="app-pw-list">
          {sec.apps.map((a) => (
            <li key={a.id}><b>{a.name}</b><span className="muted small">{t("créé le {0} ·", { 0: date(a.created) })}{" "}{a.lastUsed ? t("utilisé le ") + date(a.lastUsed) : t("jamais utilisé")}</span>
              <button type="button" className="icon-btn small danger" aria-label={t("Révoquer {name}", { name: a.name })} title={t("Révoquer")} onClick={() => void acc.deleteAppPassword(a.id).then(reload)}><Icon name="trash" size={16} /></button></li>
          ))}
        </ul>
      ) : null}
      <form className="inline-form" onSubmit={(e: Event) => (e.preventDefault(), void acc.createAppPassword(name.trim()).then((p) => (setCreated({ name: name.trim() || t("Application"), password: p }), setName(''), reload()), (e) => setErr(errText(e))))}>
        <input placeholder={t("Nom (ex. Téléphone)")} aria-label={t("Nom de l’application")} value={name} onInput={(e: any) => setName(e.target.value)} maxLength={60} />
        <button className="secondary">{t("Créer un mot de passe")}</button>
      </form>
      {err ? <div className="error">{err}</div> : null}
    </div>
  );
}

function EmailAndPassword({ sec, reload }: { sec: AccountSecurity; reload: () => void }) {
  const [email, setEmail] = useState(sec.email);
  const [emailPw, setEmailPw] = useState('');
  const [old, setOld] = useState('');
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const acc = store.accountClient;
  const done = (m: string) => (setMsg(m), setErr(''), reload());
  return (
    <div className="sec-box">
      <form className="inline-form" onSubmit={(e: Event) => (e.preventDefault(), void acc.setEmail(email.trim(), emailPw).then(() => (setEmailPw(''), done(t("Adresse enregistrée."))), (e) => setErr(errText(e))))}>
        <input type="email" placeholder="adresse@exemple.fr" aria-label={t("Adresse e-mail de récupération")} value={email} onInput={(e: any) => setEmail(e.target.value)} />
        <input type="password" placeholder={t("Mot de passe actuel")} aria-label={t("Mot de passe actuel (adresse e-mail)")} autoComplete="current-password" value={emailPw} onInput={(e: any) => setEmailPw(e.target.value)} />
        <button className="secondary">{t("Enregistrer")}</button>
      </form>
      <p className="muted small">{sec.mailConfigured ? t("Sert à recevoir un lien si tu oublies ton mot de passe.") : t("Le serveur n’envoie pas encore d’e-mails (à configurer par l’administrateur).")}</p>
      <form className="pw-form" onSubmit={(e: Event) => (e.preventDefault(), void acc.changePassword(old, pw).then(() => {
        done(t("Mot de passe changé. Les mots de passe d’application ont été révoqués."));
        setOld('');
        setPw('');
        if (store.account) store.account.password = pw;
      }, (e) => setErr(errText(e))))}>
        <input type="password" autoComplete="current-password" placeholder={t("Mot de passe actuel")} aria-label={t("Mot de passe actuel")} value={old} onInput={(e: any) => setOld(e.target.value)} required />
        <input type="password" autoComplete="new-password" placeholder={t("Nouveau mot de passe")} aria-label={t("Nouveau mot de passe")} value={pw} onInput={(e: any) => setPw(e.target.value)} required />
        <PasswordHint value={pw} user={store.me.split('@')[0]} />
        <button className="secondary">{t("Changer le mot de passe")}</button>
      </form>
      {msg ? <p className="ok-text">{msg}</p> : null}
      {err ? <div className="error">{err}</div> : null}
    </div>
  );
}

export function SecurityModal({ forced }: { forced?: boolean }) {
  const [sec, setSec] = useState<AccountSecurity | null>(null);
  const [err, setErr] = useState('');
  const reload = () => void store.accountClient.security().then(setSec, (e) => setErr(errText(e)));
  useEffect(reload, []);
  const mustSetup = !!forced && !!sec && sec.totpRequired && !sec.totpEnabled;
  const close = () => {
    if (mustSetup) return;
    store.modal = null;
    store.bump();
  };
  return (
    <Modal title={t("Sécurité du compte")} onClose={close}>
      {!sec ? <p className="muted">{err || t("Chargement…")}</p> : (
        <div className="security">
          <h3><Icon name="key" size={18} />{" "}{t("Double authentification")}</h3>
          <TwoFactor sec={sec} reload={reload} forced={mustSetup} />
          {!mustSetup ? (
            <>
              <h3><Icon name="phone" size={18} />{" "}{t("Mots de passe d’application")}</h3>
              <AppPasswords sec={sec} reload={reload} />
              <h3><Icon name="lock" size={18} />{" "}{t("E-mail et mot de passe")}</h3>
              <EmailAndPassword sec={sec} reload={reload} />
              <h3><Icon name="download" size={18} />{" "}{t("Mes données")}</h3>
              <div className="sec-box">
                <p className="muted small">{t("Télécharge une copie de tes contacts et de tes messages (hors messages chiffrés de bout en bout, illisibles pour le serveur).")}</p>
                <button type="button" className="secondary" onClick={() => void store.accountClient.exportUrl().then((u) => location.assign(u))}>{t("Télécharger mes données")}</button>
              </div>
            </>
          ) : null}
          {mustSetup ? <div className="modal-foot"><button type="button" className="danger-btn" onClick={() => (store.modal = null, store.logout())}><Icon name="logout" size={16} />{" "}{t("Se déconnecter")}</button></div> : null}
        </div>
      )}
    </Modal>
  );
}
