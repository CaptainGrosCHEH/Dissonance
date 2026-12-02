import { useEffect, useSyncExternalStore } from 'react';
import { store } from '../store';
import { Chat } from './Chat';
import { Login } from './Login';
import { Members } from './Members';
import { SearchPanel } from './Search';
import { PinsPanel, ThreadPanel } from './Chat';
import { IncomingCall, Modals, Toasts } from './Modals';
import { Sidebar } from './Sidebar';
import { ContextMenu } from './People';
import { RoomMenu } from './RoomMenu';
import { Icon } from './common';
import { t } from '../i18n';
import { SetupWizard } from './Setup';

let autoLoginTried = false; // StrictMode runs effects twice in development

export function App() {
  useSyncExternalStore(store.subscribe, store.getVersion);

  useEffect(() => {
    void store.loadConfig();
    // automatic login with the saved account
    const acc = store.savedAccount();
    if (!autoLoginTried && acc?.password && store.status === 'login') autoLoginTried = true, void store.login({ jid: acc.jid, password: acc.password, service: acc.service }).catch(() => {});
    const onFocus = () => {
      const c = store.active ? store.conversations.get(store.active) : null;
      if (c?.unread) {
        c.unread = 0;
        c.mentions = 0;
        store.markRead(c.key);
        store.bump();
      }
    };
    window.addEventListener('focus', onFocus);
    // push-to-talk key (not while typing)
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
    const key = (down: boolean) => (e: KeyboardEvent) => {
      if (store.voicePrefs.mode !== 'ptt' || !store.groupCall || e.code !== store.voicePrefs.pttKey || (down && typing(e.target))) return;
      if (down && e.repeat) return e.preventDefault();
      e.preventDefault();
      store.setPtt(down);
    };
    // desktop application: the key works in other applications too (global shortcut), so leaving the window does not release it
    const desktop = (window as any).dissonanceDesktop;
    const kd = key(true), ku = key(false), release = () => !desktop?.globalPtt && store.setPtt(false);
    const offPtt = desktop?.onPtt?.((down: boolean) => store.groupCall && store.setPtt(down));
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', release);
      offPtt?.();
    };
  }, []);

  // desktop application: listen to the push-to-talk key everywhere while in a voice channel in this mode
  const pttWanted = store.voicePrefs.mode === 'ptt' && !!store.groupCall ? store.voicePrefs.pttKey : '';
  useEffect(() => {
    (window as any).dissonanceDesktop?.setPttKey?.(pttWanted || null);
  }, [pttWanted]);

  useEffect(() => {
    const unread = [...store.conversations.values()].reduce((n, c) => n + c.unread, 0) + store.requests.size + store.invitations.length;
    document.title = unread ? t("({unread}) Dissonance", { unread }) : t("Dissonance");
    (navigator as any).setAppBadge?.(unread || undefined)?.catch?.(() => {});
  });

  if (store.setupPending && store.status === 'login') {
    return (
      <>
        <SetupWizard />
        <Toasts />
      </>
    );
  }
  if (store.status === 'login' || (store.status === 'connecting' && !store.account)) {
    return (
      <>
        <Login />
        <Toasts />
      </>
    );
  }
  return (
    <div className={'app' + (store.mobileChat ? ' show-chat' : '')}>
      {store.status === 'reconnecting' ? <div className="reconnect-bar" role="status">{t("Connexion perdue, reconnexion en cours…")}</div> : null}
      {store.announcements.map((a) => (
        <div key={a.id} className="announce-bar" role="status">
          <b>📢 {a.title} :</b> <span>{a.text}</span>
          <button className="icon-btn small" onClick={() => (store.announcements = store.announcements.filter((x) => x.id !== a.id), store.bump())} aria-label={t("Fermer l’annonce")}><Icon name="x" size={16} /></button>
        </div>
      ))}
      <Sidebar />
      <Chat />
      {store.section === 'admin' || store.section === 'explore' ? null : store.threadView?.key === store.active ? <ThreadPanel /> : store.pinsView === store.active ? <PinsPanel /> : store.search ? <SearchPanel /> : <Members />}
      <IncomingCall />
      <Modals />
      <ContextMenu />
      <RoomMenu />
      <Toasts />
    </div>
  );
}
