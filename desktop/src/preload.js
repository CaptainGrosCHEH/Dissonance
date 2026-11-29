// Preload of the main window. The server's web page gets `window.dissonanceDesktop` (push-to-talk
// key everywhere), the local pages of the application (first launch, offline) get `window.setup`.
// Nothing else: no Node.js in the pages. The main process checks who sends each message too.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('setup', {
    check: (url) => ipcRenderer.invoke('setup:check', String(url).slice(0, 500)),
    save: (url, autostart) => ipcRenderer.invoke('setup:save', url, autostart),
    retry: () => ipcRenderer.invoke('setup:retry'),
    change: () => ipcRenderer.invoke('setup:change'),
  });
} else {
  contextBridge.exposeInMainWorld('dissonanceDesktop', {
    platform: process.platform,
    /** the push-to-talk key is captured in every application */
    globalPtt: true,
    /** KeyboardEvent.code of the key to listen to, or null to stop */
    setPttKey: (code) => ipcRenderer.send('ptt:key', typeof code === 'string' ? code.slice(0, 32) : null),
    /** called with true / false when the key goes down / up; returns a function that stops listening */
    onPtt: (cb) => {
      const fn = (_e, down) => cb(!!down);
      ipcRenderer.on('ptt', fn);
      return () => ipcRenderer.removeListener('ptt', fn);
    },
  });
}
