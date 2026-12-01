// Dissonance desktop application (Electron).
// Shows the web application of one Dissonance server in its own window, with what a browser tab
// cannot do: an icon in the notification area, starting with the system, a push-to-talk key that
// works in other applications, a screen picker. The server's page stays a web page: no Node.js
// access, a strict sandbox, and only its own address may use the microphone, camera or screen.
'use strict';

const { app, BrowserWindow, Menu, Tray, desktopCapturer, dialog, ipcMain, nativeImage, net, session, shell } = require('electron');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const ICON = path.join(__dirname, '..', 'build', 'icon.png');
const CONFIG = () => path.join(app.getPath('userData'), 'config.json');
const isLinux = process.platform === 'linux';
const OWN_PAGES = pathToFileURL(__dirname).href + '/';
const ownPage = (url) => String(url).startsWith(OWN_PAGES);

let config = { server: '', autostart: false, closeToTray: true };
let win = null;
let tray = null;
let quitting = false;
let unread = 0;

function loadConfig() {
  try {
    config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG(), 'utf8')) };
  } catch {}
}
function saveConfig() {
  fs.mkdirSync(path.dirname(CONFIG()), { recursive: true });
  fs.writeFileSync(CONFIG(), JSON.stringify(config, null, 2), { mode: 0o600 });
}
const serverOrigin = () => {
  try {
    return new URL(config.server).origin;
  } catch {
    return '';
  }
};
const fromServer = (url) => {
  try {
    return !!serverOrigin() && new URL(url).origin === serverOrigin();
  } catch {
    return false;
  }
};
function openOutside(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') void shell.openExternal(u.toString());
  } catch {}
}

// ---------- single instance ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
}
if (process.platform === 'win32') app.setAppUserModelId('fr.dissonance.desktop');

// ---------- window ----------

function createWindow(hidden) {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 420,
    minHeight: 500,
    show: !hidden,
    title: 'Dissonance',
    icon: ICON,
    backgroundColor: '#1a2833',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true,
    },
  });
  const wc = win.webContents;
  // links to other sites open in the usual browser; the window only shows the server
  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (fromServer(url) || ownPage(url)) return;
    e.preventDefault();
    openOutside(url);
  });
  wc.on('will-redirect', (e, url) => {
    if (!fromServer(url) && !ownPage(url)) e.preventDefault();
  });
  // unread messages: the page title is "(3) Dissonance"
  win.on('page-title-updated', (_e, title) => {
    const n = parseInt(/^\((\d+)\)/.exec(title)?.[1] ?? '0', 10);
    if (n > unread && !win.isFocused()) win.flashFrame(true);
    unread = n;
    updateTray();
    if (isLinux) app.setBadgeCount(n);
  });
  win.on('focus', () => win.flashFrame(false));
  win.on('close', (e) => {
    if (!quitting && config.closeToTray && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') setTimeout(() => win && !win.isDestroyed() && loadServer(), 1500);
  });
  wc.on('did-fail-load', (_e, code, desc, url, mainFrame) => {
    if (!mainFrame || code === -3) return; // -3: aborted (navigation replaced)
    void win.loadFile(path.join(__dirname, 'offline.html'), { query: { server: config.server, error: desc } });
  });
  if (config.server) loadServer();
  else void win.loadFile(path.join(__dirname, 'setup.html'));
}

/** name and version of the server (Administration → Paramètres généraux → Identité du serveur) */
let serverInfo = { name: '', version: '' };
async function refreshServerInfo() {
  try {
    const res = await net.fetch(new URL('config.json', config.server).href, { cache: 'no-store' });
    const cfg = await res.json();
    serverInfo = { name: typeof cfg.serverName === 'string' ? cfg.serverName.slice(0, 40) : '', version: typeof cfg.version === 'string' ? cfg.version.slice(0, 20) : '' };
  } catch {
    serverInfo = { name: '', version: '' };
  }
  updateTray();
}

function loadServer() {
  void win.loadURL(config.server);
  void refreshServerInfo();
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------- notification area ----------

function updateTray() {
  if (!tray) return;
  const label = serverInfo.name ? `Dissonance — ${serverInfo.name}` : 'Dissonance';
  tray.setToolTip(unread ? `${label} — ${unread} non lu${unread > 1 ? 's' : ''}` : label);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir Dissonance', click: showWindow },
    { type: 'separator' },
    { label: 'Démarrer avec le système', type: 'checkbox', checked: !!config.autostart, click: (i) => setAutostart(i.checked) },
    { label: 'Garder dans la zone de notification à la fermeture', type: 'checkbox', checked: !!config.closeToTray, click: (i) => ((config.closeToTray = i.checked), saveConfig()) },
    { label: 'Changer de serveur…', click: changeServer },
    { type: 'separator' },
    { label: 'Quitter', click: () => ((quitting = true), app.quit()) },
  ]));
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(ICON).resize({ width: process.platform === 'win32' ? 16 : 24 });
    tray = new Tray(img);
    tray.on('click', () => (win?.isVisible() && win.isFocused() ? win.hide() : showWindow()));
    updateTray();
  } catch {
    tray = null; // some Linux desktops have no notification area
  }
}

function changeServer() {
  showWindow();
  void win.loadFile(path.join(__dirname, 'setup.html'), { query: { current: config.server } });
}

// ---------- start with the system ----------

function setAutostart(on) {
  config.autostart = on;
  saveConfig();
  if (isLinux) {
    const dir = path.join(app.getPath('home'), '.config', 'autostart');
    const file = path.join(dir, 'dissonance.desktop');
    if (on) {
      const exe = process.env.APPIMAGE || process.execPath;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Dissonance\nExec="${exe}" --hidden\nIcon=dissonance\nX-GNOME-Autostart-enabled=true\nTerminal=false\n`);
    } else {
      fs.rmSync(file, { force: true });
    }
  } else {
    app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  }
  updateTray();
}

// ---------- permissions, screen sharing ----------

const ALLOWED = new Set(['media', 'notifications', 'display-capture', 'clipboard-sanitized-write', 'fullscreen', 'speaker-selection', 'idle-detection']);

function setupSession() {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((wc, permission, cb, details) => cb(ALLOWED.has(permission) && fromServer(details.requestingUrl || wc.getURL())));
  s.setPermissionCheckHandler((_wc, permission, origin) => ALLOWED.has(permission) && fromServer(origin));
  s.setDevicePermissionHandler(() => false); // no USB / HID / serial access
  if (process.platform !== 'darwin') s.setSpellCheckerLanguages(['fr', 'en-US'].filter((l) => s.availableSpellCheckerLanguages.includes(l)));
  // getDisplayMedia(): our own picker of screens and windows
  s.setDisplayMediaRequestHandler(async (req, cb) => {
    if (!fromServer(req.frame?.url ?? req.securityOrigin ?? '')) return cb({});
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
      const id = await pickSource(sources.map((src) => ({ id: src.id, name: src.name, thumb: src.thumbnail.toDataURL(), screen: src.id.startsWith('screen:') })));
      const chosen = sources.find((src) => src.id === id);
      if (!chosen) return cb({});
      // the sound of the whole computer can come with a screen on Windows
      cb({ video: chosen, ...(req.audioRequested && process.platform === 'win32' && chosen.id.startsWith('screen:') ? { audio: 'loopback' } : {}) });
    } catch {
      cb({});
    }
  }, { useSystemPicker: false });
}

let picking = false;
function pickSource(sources) {
  if (picking) return Promise.resolve('');
  picking = true;
  return new Promise((resolve) => {
    const picker = new BrowserWindow({
      parent: win, modal: true, width: 760, height: 540, resizable: true, minimizable: false, maximizable: false,
      title: 'Partager l’écran', icon: ICON, backgroundColor: '#1a2833', autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    let done = false;
    const finish = (id) => {
      if (done) return;
      done = true;
      ipcMain.removeHandler('picker:sources');
      ipcMain.removeAllListeners('picker:choose');
      picking = false;
      resolve(id);
      if (!picker.isDestroyed()) picker.close();
    };
    ipcMain.handle('picker:sources', (e) => (e.sender === picker.webContents ? sources : []));
    ipcMain.on('picker:choose', (e, id) => e.sender === picker.webContents && finish(typeof id === 'string' ? id : ''));
    picker.on('closed', () => finish(''));
    void picker.loadFile(path.join(__dirname, 'picker.html'));
  });
}

// ---------- first launch: address of the server ----------

ipcMain.handle('setup:check', async (e, raw) => {
  if (!win || e.sender !== win.webContents || !ownPage(e.sender.getURL())) return { ok: false, error: 'refusé' };
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch {
    return { ok: false, error: 'Adresse invalide.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'Adresse invalide.' };
  const base = url.origin + url.pathname.replace(/\/+$/, '');
  try {
    const res = await net.fetch(base + '/config.json', { cache: 'no-store' });
    const cfg = await res.json();
    if (!res.ok || typeof cfg.domain !== 'string') throw new Error();
    return { ok: true, url: base + '/', domain: cfg.domain, name: typeof cfg.serverName === 'string' ? cfg.serverName.slice(0, 40) : '', insecure: url.protocol === 'http:' };
  } catch {
    return { ok: false, error: 'Aucun serveur Dissonance ne répond à cette adresse.' };
  }
});
ipcMain.handle('setup:save', (e, url, autostart) => {
  if (!win || e.sender !== win.webContents || !ownPage(e.sender.getURL())) return false;
  config.server = String(url);
  saveConfig();
  if (autostart !== undefined) setAutostart(!!autostart);
  loadServer();
  return true;
});
ipcMain.handle('setup:retry', (e) => {
  if (win && e.sender === win.webContents && ownPage(e.sender.getURL()) && config.server) loadServer();
});
ipcMain.handle('setup:change', (e) => {
  if (win && e.sender === win.webContents && ownPage(e.sender.getURL())) changeServer();
});

// ---------- global push-to-talk ----------

// KeyboardEvent.code (what the web application stores) → uiohook key names
function uiohookName(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  const map = { ControlLeft: 'Ctrl', ControlRight: 'CtrlRight', AltLeft: 'Alt', AltRight: 'AltRight', ShiftLeft: 'Shift', ShiftRight: 'ShiftRight', MetaLeft: 'Meta', MetaRight: 'MetaRight' };
  return map[code] ?? code;
}

let hook = null;
let pttCode = null;
let pttDown = false;
function startHook() {
  if (hook !== null) return hook;
  try {
    const { uIOhook, UiohookKey } = require('uiohook-napi');
    const sendPtt = (down) => {
      if (down === pttDown) return;
      pttDown = down;
      if (win && !win.isDestroyed()) win.webContents.send('ptt', down);
    };
    uIOhook.on('keydown', (e) => pttCode !== null && e.keycode === pttCode && sendPtt(true));
    uIOhook.on('keyup', (e) => pttCode !== null && e.keycode === pttCode && sendPtt(false));
    uIOhook.start();
    hook = { UiohookKey, stop: () => uIOhook.stop() };
  } catch (err) {
    console.error('appuyer-pour-parler global indisponible :', err.message);
    hook = false;
  }
  return hook;
}
ipcMain.on('ptt:key', (e, code) => {
  if (!win || e.sender !== win.webContents || !fromServer(e.sender.getURL())) return;
  if (!code) {
    pttCode = null;
    if (pttDown) ((pttDown = false), win.webContents.send('ptt', false));
    return;
  }
  const h = startHook();
  const kc = h ? h.UiohookKey[uiohookName(String(code))] : undefined;
  pttCode = kc ?? null;
});

// ---------- menu ----------

function createMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Fichier', submenu: [
      { label: 'Changer de serveur…', click: changeServer },
      { type: 'separator' },
      { label: 'Quitter', accelerator: 'CmdOrCtrl+Q', click: () => ((quitting = true), app.quit()) },
    ] },
    { label: 'Édition', submenu: [{ role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, { type: 'separator' }, { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' }, { role: 'selectAll', label: 'Tout sélectionner' }] },
    { label: 'Affichage', submenu: [
      { role: 'reload', label: 'Recharger' },
      { role: 'resetZoom', label: 'Taille normale' }, { role: 'zoomIn', label: 'Zoom avant' }, { role: 'zoomOut', label: 'Zoom arrière' },
      { type: 'separator' }, { role: 'togglefullscreen', label: 'Plein écran' }, { role: 'toggleDevTools', label: 'Outils de développement' },
    ] },
    { label: 'Aide', submenu: [
      { label: 'À propos', click: () => void dialog.showMessageBox(win, { type: 'info', title: 'Dissonance', icon: ICON, message: `Dissonance ${app.getVersion()} (application de bureau)`, detail: `Serveur : ${serverInfo.name ? serverInfo.name + ' — ' : ''}${config.server || '—'}${serverInfo.version ? ' (Dissonance ' + serverInfo.version + ')' : ''}\nElectron ${process.versions.electron}, Chromium ${process.versions.chrome}\nLogiciel libre (AGPL-3.0).` }) },
    ] },
  ]));
}

// ---------- start ----------

app.whenReady().then(() => {
  loadConfig();
  setupSession();
  createMenu();
  createTray();
  createWindow(process.argv.includes('--hidden') && !!tray);
});
app.on('before-quit', () => {
  quitting = true;
  if (hook) hook.stop();
});
app.on('window-all-closed', () => app.quit());
