'use strict';
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, protocol, net, session, Menu, shell, dialog, ipcMain } = require('electron');
const config = require('./config');
const http = require('./http');
const { CollectionStore } = require('./collections-store');
const { StateStore } = require('./state-store');
const { registerIpc } = require('./ipc');

const SCHEME = 'app';
const HOST = 'novapulse';
const APP_ORIGIN = `${SCHEME}://${HOST}`;
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);

// Chromium only reads this switch at startup, so changing the setting needs a restart.
let startupPorts = [];
try {
  startupPorts = config.load().allowedUnsafePorts;
  if (startupPorts.length) app.commandLine.appendSwitch('explicitly-allowed-ports', startupPorts.join(','));
} catch { /* reported by the error dialog after ready */ }

let mainWindow = null;
let stateStore = null;
const store = new CollectionStore({
  trash: p => shell.trashItem(p),
  log: (...a) => console.warn('[collections]', ...a)
});

function startWatching() {
  if (!config.get().watchApiDir) return store.stopWatch();
  store.startWatch(res => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('collections:external-change', res);
  });
}

/** Applies settings that can change at runtime (after startup or a Settings save). */
function applyConfig() {
  const c = config.get();
  http.setOptions({ insecureHosts: c.insecureHosts, maxResponseBytes: c.maxResponseMB * 1024 * 1024 });
  startWatching();
}

function sendCommand(win, cmd) {
  if (win && !win.isDestroyed()) win.webContents.send('app:command', cmd);
}

async function switchApiDir(dir) {
  config.update({ apiDetailsDir: dir });
  store.setDir(config.get().apiDetailsDir);
  const res = await store.loadAll();
  startWatching();
  return res;
}

function serveRenderer(req) {
  const u = new URL(req.url);
  if (u.host !== HOST) return new Response('Not found', { status: 404 });
  let rel = decodeURIComponent(u.pathname);
  if (!rel || rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(RENDERER_DIR, rel));
  if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
  return net.fetch(pathToFileURL(file).toString());
}

function hardenSessions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', e => e.preventDefault());
}

/** Asks the renderer to flush pending edits to disk before the window goes away. */
function requestFlush(win, timeoutMs = 3000) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      ipcMain.removeListener('app:flush-done', onDone);
      clearTimeout(timer);
      resolve();
    };
    const onDone = e => { if (e.sender === win.webContents) finish(); };
    const timer = setTimeout(finish, timeoutMs);
    ipcMain.on('app:flush-done', onDone);
    if (win.webContents.isDestroyed() || win.webContents.isCrashed()) return finish();
    win.webContents.send('app:flush-request');
  });
}

async function createWindow() {
  const ws = await stateStore.loadWindow();
  const win = new BrowserWindow({
    width: ws.width || 1440,
    height: ws.height || 900,
    x: Number.isFinite(ws.x) ? ws.x : undefined,
    y: Number.isFinite(ws.y) ? ws.y : undefined,
    minWidth: 1000,
    minHeight: 640,
    title: 'NovaPulse',
    backgroundColor: '#0a0715',
    show: false,
    autoHideMenuBar: true,
    // Packaged builds take the icon embedded in the .exe; in development use the source image.
    ...(app.isPackaged ? {} : { icon: path.join(__dirname, '..', '..', 'build', 'icon.png') }),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  });
  mainWindow = win;
  if (ws.maximized) win.maximize();
  win.once('ready-to-show', () => { if (!process.env.NOVAPULSE_HIDDEN) win.show(); });

  const saveBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    stateStore.saveWindow({ ...(win.isMaximized() ? ws : win.getNormalBounds()), maximized: win.isMaximized() });
  };
  let closing = false;
  win.on('close', e => {
    if (closing) return;
    e.preventDefault();
    closing = true;
    saveBounds();
    requestFlush(win).then(() => { if (!win.isDestroyed()) win.destroy(); });
  });
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });

  await win.loadURL(`${APP_ORIGIN}/index.html`);
  return win;
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Settings…', click: (_m, w) => sendCommand(w, 'settings') },
        { type: 'separator' },
        { label: 'Open API Details Folder', click: () => shell.openPath(config.get().apiDetailsDir) },
        { label: 'Show Config File', click: () => shell.showItemInFolder(config.get().file) },
        { label: 'Open Data Folder', click: () => shell.openPath(config.get().dataDir) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    ...(isMac ? [{ role: 'editMenu' }] : []),
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'F5', click: (_m, w) => w && w.webContents.reload() },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Help',
      submenu: [{ label: 'Keyboard Shortcuts', click: (_m, w) => sendCommand(w, 'shortcuts') }, {
        label: 'About NovaPulse',
        click: (_m, w) => dialog.showMessageBox(w, {
          type: 'info',
          title: 'About NovaPulse',
          message: `NovaPulse ${app.getVersion()}`,
          detail: `API & MCP Client\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}\n\nConfig: ${config.get().file}\nAPI folder: ${config.get().apiDetailsDir}\nData: ${config.get().dataDir}`
        })
      }]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e, url) => { if (!url.startsWith(APP_ORIGIN + '/')) e.preventDefault(); });
  contents.on('will-attach-webview', e => e.preventDefault());
});

if (!app.requestSingleInstanceLock()) {
  // A second instance would race on the same collection files.
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    let cfg;
    try {
      cfg = config.load();
    } catch (e) {
      dialog.showErrorBox('NovaPulse configuration error', e.message);
      app.exit(1);
      return;
    }
    stateStore = new StateStore(cfg.dataDir);
    store.setDir(cfg.apiDetailsDir);
    protocol.handle(SCHEME, serveRenderer);
    hardenSessions();
    registerIpc({ appOrigin: APP_ORIGIN, store, getStateStore: () => stateStore, switchApiDir, applyConfig, startupPorts });
    buildMenu();
    applyConfig();
    await createWindow();
  });

  app.on('window-all-closed', () => {
    store.stopWatch();
    app.quit();
  });
}

module.exports = { getMainWindow: () => mainWindow, store };
