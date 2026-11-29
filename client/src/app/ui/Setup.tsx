import { useEffect, useState } from 'react';
import { defaultService, store } from '../store';
import { language, t, tr } from '../i18n';
import { LanguageSelect } from './LanguageSelect';
import { PasswordHint, passwordProblem } from './PasswordHint';

/** First-run assistant of a new server (shown instead of the login page, see server/setup.go). */
export function SetupWizard() {
  const params = new URLSearchParams(location.search);
  const [step, setStep] = useState(0);
  const [info, setInfo] = useState<{ domain: string; publicUrl: string; version: string } | null>(null);
  const [token, setToken] = useState(params.get('setup') ?? '');
  const [user, setUser] = useState('admin');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [email, setEmail] = useState('');
  const [registration, setRegistration] = useState('captcha');
  const [totp, setTotp] = useState('admins');
  const [pwMin, setPwMin] = useState(8);
  const [pwClasses, setPwClasses] = useState(0);
  const [smtp, setSmtp] = useState({ smtp_host: '', smtp_port: '587', smtp_tls: 'starttls', smtp_user: '', smtp_password: '', smtp_from: '' });
  const [verify, setVerify] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch('/setup/status').then((r) => r.json()).then(setInfo).catch(() => {});
  }, []);
  // the rules chosen at step 4 also apply to the administrator's password
  const policy = { ...store.passwordPolicy, min: pwMin, classes: pwClasses };
  const pwProblem = () => {
    const saved = store.passwordPolicy;
    store.passwordPolicy = policy;
    const p = passwordProblem(pw, user);
    store.passwordPolicy = saved;
    return p;
  };
  const steps = [t("Bienvenue"), t("Administrateur"), t("Inscriptions"), t("E-mail"), t("Sécurité"), t("Résumé")];
  const next = () => {
    setErr('');
    if (step === 0 && !token.trim()) return setErr(t("Saisissez le code d’installation affiché dans la console du serveur."));
    if (step === 1) {
      if (!/^[a-z0-9._-]{1,64}$/i.test(user.trim())) return setErr(t("Identifiant invalide (lettres, chiffres, . _ -)."));
      if (pw !== pw2) return setErr(t("Les deux mots de passe sont différents."));
      const p = pwProblem();
      if (p) return setErr(p);
    }
    if (step === 3 && verify && !smtp.smtp_host.trim()) return setErr(t("La confirmation des adresses demande un serveur d’envoi (SMTP)."));
    setStep(step + 1);
  };
  const finish = async () => {
    setBusy(true);
    setErr('');
    try {
      const body = {
        token, language: language(), admin: { user: user.trim(), password: pw, email: email.trim() }, registration, totp,
        emailVerification: verify, passwordMin: pwMin, passwordClasses: pwClasses,
        smtp: smtp.smtp_host.trim() ? smtp : {},
      };
      const r = await fetch('/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(tr((await r.text()).trim()));
      const { jid } = await r.json();
      history.replaceState(null, '', location.pathname);
      store.setupPending = false;
      await store.login({ jid, password: pw, service: defaultService(), remember: true });
      store.section = 'admin';
      store.bump();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const sm = (k: keyof typeof smtp) => (e: any) => setSmtp({ ...smtp, [k]: e.target.value });
  return (
    <div className="login-page">
      <form className="login-card setup-card" onSubmit={(e: Event) => (e.preventDefault(), step < steps.length - 1 ? next() : void finish())}>
        <div className="brand"><img src="/icons/icon-192.png" alt="" width={56} height={56} /><h1>{t("Configuration de Dissonance")}</h1></div>
        <ol className="setup-steps" aria-label={t("Étapes")}>
          {steps.map((s, i) => <li key={i} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>{s}</li>)}
        </ol>

        {step === 0 ? (
          <div className="setup-body">
            <p>{t("Ce serveur est neuf. En quelques étapes : le compte administrateur, qui peut s’inscrire, l’envoi d’e-mails et la sécurité. Tout reste modifiable ensuite dans l’administration.")}</p>
            <label>{t("Langue")}<LanguageSelect compact /></label>
            {info ? <p className="muted small">{t("Domaine : {domain} · adresse publique : {url} · version {version}", { domain: info.domain, url: info.publicUrl, version: info.version })}<br />{t("Le domaine et l’adresse publique se changent dans dissonance.ini (redémarrage nécessaire).")}</p> : null}
            <label>{t("Code d’installation")}<input name="setup-token" value={token} onInput={(e: any) => setToken(e.target.value)} placeholder="XXXX-XXXX-XXXX" autoComplete="off" required />
              <span className="muted small">{t("Affiché dans la console (ou le journal) du serveur au démarrage : seule la personne qui a installé le serveur le connaît.")}</span>
            </label>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="setup-body">
            <label>{t("Identifiant de l’administrateur")}<input name="admin-user" value={user} onInput={(e: any) => setUser(e.target.value)} autoComplete="username" required />
              <span className="muted small">{t("Adresse : {jid}", { jid: `${user.trim() || '…'}@${info?.domain ?? store.serverDomain}` })}</span>
            </label>
            <label>{t("Mot de passe")}<input name="admin-password" type="password" value={pw} onInput={(e: any) => setPw(e.target.value)} autoComplete="new-password" required />
              <PasswordHint value={pw} user={user} />
            </label>
            <label>{t("Confirmation")}<input name="admin-password2" type="password" value={pw2} onInput={(e: any) => setPw2(e.target.value)} autoComplete="new-password" required /></label>
            <label>{t("Adresse e-mail (facultatif, pour récupérer le mot de passe)")}<input name="admin-email" type="email" value={email} onInput={(e: any) => setEmail(e.target.value)} autoComplete="email" /></label>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="setup-body">
            <p>{t("Qui peut créer un compte ?")}</p>
            {[
              ['open', t("Tout le monde")],
              ['captcha', t("Tout le monde, avec une question anti-robots (conseillé)")],
              ['invite', t("Sur invitation seulement (liens créés par les administrateurs)")],
              ['closed', t("Personne : les comptes sont créés par un administrateur")],
            ].map(([v, l]) => <label key={v} className="check"><input type="radio" name="registration" value={v} checked={registration === v} onChange={() => setRegistration(v)} />{" "}{l}</label>)}
          </div>
        ) : null}

        {step === 3 ? (
          <div className="setup-body">
            <p className="muted small">{t("Facultatif : sert pour « mot de passe oublié » et la confirmation des adresses. Laissez vide pour configurer plus tard.")}</p>
            <label>{t("Serveur SMTP")}<input name="smtp-host" value={smtp.smtp_host} onInput={sm('smtp_host')} placeholder="smtp.exemple.fr" /></label>
            <div className="setup-row">
              <label>{t("Port")}<input name="smtp-port" type="number" value={smtp.smtp_port} onInput={sm('smtp_port')} /></label>
              <label>{t("Chiffrement")}<select name="smtp-tls" value={smtp.smtp_tls} onChange={sm('smtp_tls')}>
                  <option value="starttls">{t("STARTTLS (port 587)")}</option>
                  <option value="tls">{t("TLS (port 465)")}</option>
                  <option value="none">{t("aucun (réseau local seulement)")}</option>
                </select>
              </label>
            </div>
            <label>{t("Utilisateur")}<input name="smtp-user" value={smtp.smtp_user} onInput={sm('smtp_user')} autoComplete="off" /></label>
            <label>{t("Mot de passe")}<input name="smtp-password" type="password" value={smtp.smtp_password} onInput={sm('smtp_password')} autoComplete="new-password" /></label>
            <label>{t("Expéditeur")}<input name="smtp-from" value={smtp.smtp_from} onInput={sm('smtp_from')} placeholder="Dissonance <noreply@exemple.fr>" /></label>
            <label className="check"><input type="checkbox" name="email-verification" checked={verify} onChange={(e: any) => setVerify(e.target.checked)} />{" "}{t("Confirmer l’adresse e-mail des nouveaux comptes")}</label>
          </div>
        ) : null}

        {step === 4 ? (
          <div className="setup-body">
            <label>{t("Double authentification")}<select name="totp" value={totp} onChange={(e: any) => setTotp(e.target.value)}>
                <option value="optional">{t("au choix de chacun")}</option>
                <option value="admins">{t("obligatoire pour les administrateurs (conseillé)")}</option>
                <option value="required">{t("obligatoire pour tous")}</option>
                <option value="off">{t("désactivée")}</option>
              </select>
            </label>
            <label>{t("Longueur minimale des mots de passe")}<input name="password-min" type="number" min={6} max={128} value={pwMin} onInput={(e: any) => setPwMin(Math.max(6, Number(e.target.value) || 8))} /></label>
            <label>{t("Sortes de caractères exigées")}<select name="password-classes" value={String(pwClasses)} onChange={(e: any) => setPwClasses(Number(e.target.value))}>
                <option value="0">{t("aucune exigence")}</option>
                <option value="2">{t("au moins 2 sortes")}</option>
                <option value="3">{t("au moins 3 sortes")}</option>
                <option value="4">{t("les 4 sortes")}</option>
              </select>
            </label>
            {pw && pwProblem() ? <p className="error-text small">{t("Le mot de passe choisi pour l’administrateur ne respecte pas ces règles : revenez à l’étape 2.")}</p> : null}
          </div>
        ) : null}

        {step === 5 ? (
          <div className="setup-body">
            <ul className="setup-summary">
              <li>{t("Administrateur : {jid}", { jid: `${user.trim()}@${info?.domain ?? store.serverDomain}` })}</li>
              <li>{t("Inscriptions : {mode}", { mode: { open: t("tout le monde"), captcha: t("avec question anti-robots"), invite: t("sur invitation"), closed: t("fermées") }[registration] ?? registration })}</li>
              <li>{smtp.smtp_host ? t("E-mail : {host}", { host: smtp.smtp_host }) + (verify ? ' · ' + t("adresses confirmées") : '') : t("E-mail : à configurer plus tard")}</li>
              <li>{t("Mots de passe : {n} caractères minimum", { n: pwMin })} · {t("double authentification : {mode}", { mode: { optional: t("au choix"), admins: t("administrateurs"), required: t("tous"), off: t("désactivée") }[totp] ?? totp })}</li>
            </ul>
            <p className="muted small">{t("Ensuite : invitez vos premiers membres, créez des salons, et pensez à configurer HTTPS (voir le README) si le serveur est accessible depuis Internet.")}</p>
          </div>
        ) : null}

        {err ? <div className="error" role="alert">{err}</div> : null}
        <div className="setup-nav">
          {step > 0 ? <button type="button" className="secondary" onClick={() => (setErr(''), setStep(step - 1))}>{t("Retour")}</button> : <span />}
          <button className="primary" type="submit" disabled={busy}>{step < steps.length - 1 ? t("Suivant") : busy ? t("Configuration…") : t("Terminer et se connecter")}</button>
        </div>
      </form>
    </div>
  );
}
