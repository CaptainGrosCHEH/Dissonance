import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { store } from './store';
import { listLanguages, preferredLanguage, setLanguage, tr } from './i18n';
import { setServerTextTranslator } from '../xmpp/connection';

// The language is loaded before the first render: the user's choice on this device, else the
// server default (Administration → Paramètres généraux), else French.
async function start() {
  let def = 'fr';
  try {
    const r = await fetch('/config.json', { cache: 'no-store' });
    if (r.ok) def = (await r.json()).defaultLanguage ?? 'fr';
  } catch {
    /* not served by our server */
  }
  const langs = await listLanguages();
  store.languages = langs;
  store.defaultLanguage = def;
  await setLanguage(preferredLanguage(def, langs));
  setServerTextTranslator(tr);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
void start();

// Offline shell + installability (PWA)
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker', e));
  });
}
