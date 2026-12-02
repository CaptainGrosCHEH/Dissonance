import { useEffect, useState } from 'react';
import { defaultService, store, type InviteInfo } from '../store';
import { Icon } from './common';
import { LanguageSelect } from './LanguageSelect';
import { t, tr } from '../i18n';
import { PasswordHint, passwordProblem } from './PasswordHint';

const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();

/** Code of the two-factor authentication (asked after the password). */
function OtpForm() {
  const p = store.otpPrompt!;
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  return (
    <div className="login-page">
      <form className="login-card" onSubmit={(e: Event) => (e.preventDefault(), p.resolve({ code: code.trim(), remember }))}>
        <div className="brand">
          <img src="/icons/icon-192.png" alt="" width={56} height={56} />
          <h1>{t("Double authentification")}</h1>
          <p className="muted">{t("Saisis le code à 6 chiffres affiché par ton application d’authentification (ou un code de secours).")}</p>
        </div>
        <label>{t("Code")}<input name="otp" inputMode="numeric" autoComplete="one-time-code" required value={code} onInput={(e: any) => setCode(e.target.value)} autoFocus placeholder="123456" />
        </label>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e: any) => setRemember(e.target.checked)} />{" "}{t("Faire confiance à cet appareil (ne plus demander de code ici)")}</label>
        {p.error ? <div className="error" role="alert">{p.error}</div> : null}
        <button className="primary" type="submit">{t("Valider")}</button>
        <div className="login-links"><button type="button" className="link" onClick={() => p.resolve(null)}>{t("Annuler")}</button></div>
      </form>
    </div>
  );
}

/** New password from the link received by e-mail (?reset=…). */
function ResetForm({ token }: { token: string }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const submit = async (e: Event) => {
    e.preventDefault();
    if (pw !== pw2) return setErr(t("Les deux mots de passe sont différents."));
    if (passwordProblem(pw)) return setErr(passwordProblem(pw));
    const r = await fetch('/account/reset', { method: 'POST', body: new URLSearchParams({ token, password: pw }) });
    if (!r.ok) return setErr(tr((await r.text()).trim()) || t("Lien expiré."));
    const { user } = await r.json();
    setErr('');
    setMsg(t("Mot de passe changé pour {user}. Tu peux te connecter.", { user }));
    history.replaceState(null, '', location.pathname);
  };
  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="brand"><img src="/icons/icon-192.png" alt="" width={56} height={56} /><h1>{t("Nouveau mot de passe")}</h1></div>
        {msg ? <p className="ok-msg" role="status">{msg}</p> : (
          <>
            <label>{t("Nouveau mot de passe")}<input type="password" autoComplete="new-password" required value={pw} onInput={(e: any) => setPw(e.target.value)} autoFocus /><PasswordHint value={pw} /></label>
            <label>{t("Confirmation")}<input type="password" autoComplete="new-password" minLength={6} required value={pw2} onInput={(e: any) => setPw2(e.target.value)} /></label>
          </>
        )}
        {err ? <div className="error" role="alert">{err}</div> : null}
        {msg ? <button type="button" className="primary" onClick={() => location.assign('/')}>{t("Se connecter")}</button> : <button className="primary" type="submit">{t("Enregistrer")}</button>}
      </form>
    </div>
  );
}

/** Confirmation of the e-mail address from the link received after sign-up (?verify=…). */
function VerifyPage({ token }: { token: string }) {
  const [state, setState] = useState<{ ok?: boolean; text: string; user?: string }>({ text: t("Confirmation…") });
  useEffect(() => {
    void (async () => {
      const r = await fetch('/account/verify', { method: 'POST', body: new URLSearchParams({ token }) }).catch(() => null);
      if (r?.ok) {
        const { user } = await r.json();
        setState({ ok: true, user, text: t("Adresse confirmée, ton compte {user} est activé : tu peux te connecter.", { user }) });
      } else {
        setState({ ok: false, text: r ? tr((await r.text()).trim()) || t("Lien invalide ou déjà utilisé.") : t("Connexion impossible") });
      }
      history.replaceState(null, '', location.pathname);
    })();
  }, [token]);
  return (
    <div className="login-page">
      <div className="login-card">
        <div className="brand"><img src="/icons/icon-192.png" alt="" width={56} height={56} /><h1>{t("Confirmation de l’adresse e-mail")}</h1></div>
        <p className={state.ok === false ? 'error' : state.ok ? 'ok-msg' : 'muted'} role="status">{state.text}</p>
        {state.ok !== undefined ? <button type="button" className="primary" onClick={() => location.assign('/')}>{t("Se connecter")}</button> : null}
      </div>
    </div>
  );
}

export function Login() {
  const saved = store.savedAccount();
  // the XMPP domain comes from the server (it can differ from the address typed in the browser)
  const host = store.serverDomain || (typeof location !== 'undefined' ? location.hostname : 'localhost');
  const invite = store.pendingInvite;
  const [inv, setInv] = useState<InviteInfo | null>(null);
  useEffect(() => {
    if (invite) void store.inviteInfo(invite).then(setInv);
  }, [invite]);
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>(invite ? 'register' : 'login');
  const [user, setUser] = useState(saved?.jid ?? '');
  const [password, setPassword] = useState('');
  const [service, setService] = useState(saved?.service ?? defaultService());
  const [advanced, setAdvanced] = useState(false);
  const [remember, setRemember] = useState(true);
  const [inviteCode, setInviteCode] = useState(invite);
  const [email, setEmail] = useState('');
  const [captcha, setCaptcha] = useState<{ id: string; question: string } | null>(null);
  const [answer, setAnswer] = useState('');
  const [info, setInfo] = useState('');
  const busy = store.status === 'connecting';
  const regMode = store.registrationMode;

  useEffect(() => {
    if (mode === 'register' && regMode === 'captcha' && !captcha) {
      fetch('/register/captcha', { cache: 'no-store' }).then((r) => r.json()).then(setCaptcha).catch(() => {});
    }
  }, [mode, regMode, captcha]);

  if (params.get('reset')) return <ResetForm token={params.get('reset')!} />;
  if (params.get('verify')) return <VerifyPage token={params.get('verify')!} />;
  if (store.otpPrompt) return <OtpForm />;

  const submit = async (e: Event) => {
    e.preventDefault();
    if (mode === 'forgot') {
      const r = await fetch('/account/forgot', { method: 'POST', body: new URLSearchParams({ user: user.trim() }) });
      setInfo(r.ok ? tr((await r.json()).message) : tr((await r.text()).trim()));
      return;
    }
    const jid = user.includes('@') ? user.trim() : `${user.trim()}@${host}`;
    const registerFields: Record<string, string> = {};
    if (mode === 'register' && regMode === 'captcha' && captcha && !inviteCode) Object.assign(registerFields, { challenge: captcha.id, captcha: answer.trim() });
    if (mode === 'register' && (regMode === 'invite' || inviteCode)) registerFields.invite = inviteCode.trim();
    if (mode === 'register' && store.emailVerification) registerFields.email = email.trim();
    try {
      await store.login({ jid, password, service, register: mode === 'register', remember, registerFields });
    } catch {
      /* error shown by the store */
      if (store.notice) (setMode('login'), setPassword(''));
      if (mode === 'register' && regMode === 'captcha') {
        setCaptcha(null); // one try per question
        setAnswer('');
      }
    }
  };

  const canRegister = store.registration || !!invite;
  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="brand">
          <img src="/icons/icon-192.png" alt="" width={56} height={56} />
          <div className="brand-name">{t("Dissonance")}</div>
          <h1>{mode === 'login' ? t("Ha, te revoilà !") : mode === 'forgot' ? t("Mot de passe oublié") : t("Créer un compte")}</h1>
          <p className="muted">{mode === 'login' ? t("Connecte-toi pour retrouver tes discussions.") : mode === 'forgot' ? t("Un lien sera envoyé à l’adresse e-mail de ton compte.") : t("Ton adresse sera identifiant@{host}", { host })}</p>
        </div>
        {invite && inv ? (
          inv.valid ? (
            <div className="invite-banner" data-invite>
              {inv.serverIcon ? <img src={inv.serverIcon} alt="" width={48} height={48} /> : <span className="invite-banner-icon"><Icon name={inv.group ? 'users' : 'hash'} size={26} /></span>}
              <div>
                <div className="muted small">{t("{name} t’invite à rejoindre", { name: inv.by ?? '' })}</div>
                <strong>{inv.roomName ? (inv.group ? inv.roomName : '#' + inv.roomName) : inv.server}</strong>
                {inv.roomName ? <div className="muted small">{t("sur {server}", { server: inv.server ?? '' })}</div> : null}
                {inv.roomDescription ? <div className="small">{inv.roomDescription}</div> : null}
              </div>
            </div>
          ) : <div className="error" role="alert">{t("Cette invitation n’est plus valable (expirée, déjà utilisée ou supprimée).")}</div>
        ) : null}
        {typeof window !== 'undefined' && !window.isSecureContext ? (
          <div className="error" role="alert" data-insecure>
            {t("Connexion non sécurisée : Dissonance a besoin de HTTPS (chiffrement, micro, notifications). Ouvrez le serveur avec une adresse https:// — l’administrateur peut activer le certificat Let’s Encrypt automatique (acme = oui dans dissonance.ini).")}
          </div>
        ) : null}
        <label>{t("Identifiant")}{" "}{mode === 'login' ? t("ou adresse XMPP") : ''}
          <input name="user" autoComplete="username" required value={user} onInput={(e: any) => setUser(e.target.value)} placeholder={mode === 'login' ? t("toi ou toi@{host}", { host }) : 'toi'} autoFocus />
        </label>
        {mode !== 'forgot' ? (
          <label>{t("Mot de passe")}<input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required
              value={password} onInput={(e: any) => setPassword(e.target.value)} />
            {mode === 'register' ? <PasswordHint value={password} user={user.split('@')[0]} /> : null}
          </label>
        ) : null}
        {mode === 'register' && store.emailVerification ? (
          <label>{t("Adresse e-mail")}<input name="email" type="email" autoComplete="email" required value={email} onInput={(e: any) => setEmail(e.target.value)} />
            <span className="muted small">{t("Un lien de confirmation y sera envoyé : le compte s’active en l’ouvrant.")}</span>
          </label>
        ) : null}
        {mode === 'register' && (regMode === 'invite' || invite) ? (
          <label>{t("Code d’invitation")}<input name="invite" required value={inviteCode} onInput={(e: any) => setInviteCode(e.target.value)} />
          </label>
        ) : null}
        {mode === 'register' && regMode === 'captcha' && !inviteCode ? (
          <label>
            {captcha?.question ?? t("Question…")}
            <input name="captcha" inputMode="numeric" required value={answer} onInput={(e: any) => setAnswer(e.target.value)} />
          </label>
        ) : null}
        {mode !== 'forgot' ? (
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e: any) => setRemember(e.target.checked)} />{" "}{t("Rester connecté sur cet appareil")}</label>
        ) : null}
        {advanced ? (
          <label>{t("Serveur (WebSocket)")}<input name="service" value={service} onInput={(e: any) => setService(e.target.value)} placeholder="wss://chat.exemple.fr/xmpp-websocket" />
          </label>
        ) : null}
        {store.error && mode !== 'forgot' ? <div className="error" role="alert">{store.error}</div> : null}
        {info ? <p className="ok-msg" role="status">{info}</p> : null}
        {store.notice && mode === 'login' ? <p className="ok-msg" role="status">{store.notice}</p> : null}
        {store.unverifiedUser && mode === 'login' ? <button type="button" className="link" onClick={() => void store.resendVerification(store.unverifiedUser)}>{t("Renvoyer le lien de confirmation")}</button> : null}
        <button className="primary" type="submit" disabled={busy}>{busy ? t("Connexion…") : mode === 'login' ? t("Se connecter") : mode === 'forgot' ? t("Envoyer le lien") : t("Créer mon compte")}</button>
        <div className="login-links">
          {mode === 'forgot' ? <button type="button" className="link" onClick={() => (setMode('login'), setInfo(''))}>{t("Retour à la connexion")}</button>
            : !canRegister && mode === 'login' && !advanced ? <span className="muted small">{t("Inscriptions fermées : demande un compte à l’administrateur.")}</span> : (
              <button type="button" className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
                {mode === 'login' ? (regMode === 'invite' ? t("Tu as une invitation ? S’inscrire") : t("Pas encore de compte ? S’inscrire")) : t("Déjà un compte ? Se connecter")}
              </button>
            )}
          {mode === 'login' && store.passwordReset ? <button type="button" className="link" onClick={() => (setMode('forgot'), setInfo(''))}>{t("Mot de passe oublié ?")}</button> : null}
          <button type="button" className="link" onClick={() => setAdvanced(!advanced)}>{t("Autre serveur")}</button>
        </div>
        <div className="login-lang"><LanguageSelect compact /></div>
      </form>
    </div>
  );
}
