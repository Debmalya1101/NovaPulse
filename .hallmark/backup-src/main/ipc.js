'use strict';
// All renderer <-> main communication. Every handler validates the sender and its inputs.
const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, shell, clipboard, app, BrowserWindow } = require('electron');
const config = require('./config');
const http = require('./http');
const postman = require('./postman');
const { atomicWrite } = require('./fs-util');

const isStr = v => typeof v === 'string';

/**
 * @param {object} ctx
 * @param {string} ctx.appOrigin e.g. "app://novapulse"
 * @param {import('./collections-store').CollectionStore} ctx.store
 * @param {() => import('./state-store').StateStore} ctx.getStateStore
 * @param {(dir:string) => Promise<object>} ctx.switchApiDir
 * @param {() => void} ctx.applyConfig re-applies runtime settings after a change
 * @param {number[]} ctx.startupPorts unsafe ports allowed at startup (changing them needs a restart)
 */
function registerIpc(ctx) {
  const trusted = e => {
    const f = e.senderFrame;
    return !!f && f === e.sender.mainFrame && f.url.startsWith(ctx.appOrigin + '/');
  };
  const handle = (channel, fn) => ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) throw new Error('Blocked IPC from untrusted frame');
    return fn(e, ...args);
  });
  const on = (channel, fn) => ipcMain.on(channel, (e, ...args) => { if (trusted(e)) fn(e, ...args); });
  const winOf = e => BrowserWindow.fromWebContents(e.sender);

  const appInfo = () => {
    const c = config.get();
    const settings = Object.fromEntries(config.SETTINGS_KEYS.map(k => [k, c[k]]));
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      platform: process.platform,
      configPath: c.file,
      apiDetailsDir: c.apiDetailsDir,
      dataDir: c.dataDir,
      requestTimeoutMs: c.requestTimeoutMs,
      downloadsDir: app.getPath('downloads'),
      settings,
      restartNeeded: String(c.allowedUnsafePorts) !== String(ctx.startupPorts || [])
    };
  };

  // ---------- app / config
  handle('app:info', () => appInfo());
  handle('app:relaunch', () => { app.relaunch(); app.quit(); });
  handle('settings:update', (_e, patch) => {
    const clean = config.normalizeSettings(patch);
    if (Object.keys(clean).length) config.update(clean);
    ctx.applyConfig();
    return appInfo();
  });
  handle('config:choose-api-dir', async e => {
    const r = await dialog.showOpenDialog(winOf(e), { title: 'Select API details folder', defaultPath: config.get().apiDetailsDir, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const load = await ctx.switchApiDir(r.filePaths[0]);
    return { info: appInfo(), load };
  });
  handle('config:open-api-dir', async () => {
    const err = await shell.openPath(config.get().apiDetailsDir);
    if (err) throw new Error(err);
  });
  handle('config:show-config-file', () => shell.showItemInFolder(config.get().file));

  // ---------- state
  handle('state:load', () => ctx.getStateStore().load());
  handle('state:save', (_e, state) => ctx.getStateStore().save(state));
  handle('data:load', (_e, kind) => ctx.getStateStore().loadExtra(String(kind)));
  handle('data:save', (_e, kind, data) => ctx.getStateStore().saveExtra(String(kind), data));

  // ---------- collections
  handle('collections:load', () => ctx.store.loadAll());
  handle('collections:save', (_e, cols, opts) => ctx.store.saveAll(cols, opts && typeof opts === 'object' ? { force: Array.isArray(opts.force) ? opts.force.filter(isStr) : [] } : {}));
  handle('collections:reveal', (_e, file) => {
    if (!isStr(file) || path.basename(file) !== file) throw new Error('Invalid file');
    shell.showItemInFolder(path.join(config.get().apiDetailsDir, file));
  });
  handle('collections:convert', (_e, text) => {
    if (!isStr(text)) throw new Error('Expected JSON text');
    return postman.convertImport(text);
  });
  handle('collections:serialize', (_e, col) => {
    if (!col || !Array.isArray(col.items)) throw new Error('Invalid collection');
    return postman.serialize(col);
  });
  handle('collections:export-one', async (e, col, variables) => {
    if (!col || !Array.isArray(col.items)) throw new Error('Invalid collection');
    const pc = postman.toPostman(col);
    if (variables && typeof variables === 'object') {
      const merged = new Map((Array.isArray(pc.variable) ? pc.variable : []).map(v => [v.key, v]));
      for (const [k, v] of Object.entries(variables)) merged.set(k, { key: k, value: String(v), type: 'string' });
      pc.variable = [...merged.values()];
    }
    const r = await dialog.showSaveDialog(winOf(e), {
      title: 'Export collection',
      defaultPath: path.join(app.getPath('downloads'), `${postman.sanitizeFileBase(col.name)}.postman_collection.json`),
      filters: [{ name: 'Postman Collection', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return null;
    await atomicWrite(r.filePath, JSON.stringify(pc, null, 2));
    return r.filePath;
  });
  handle('collections:export-dir', async (e, cols) => {
    if (!Array.isArray(cols)) throw new Error('Invalid collections');
    const r = await dialog.showOpenDialog(winOf(e), { title: 'Save collections to folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const dir = r.filePaths[0];
    for (const c of cols) {
      if (!c || !Array.isArray(c.items)) continue;
      await atomicWrite(path.join(dir, `${postman.sanitizeFileBase(c.name)}.json`), postman.serialize(c));
    }
    return dir;
  });
  handle('env:export', async (e, name, variables, scope) => {
    if (!isStr(name) || !variables || typeof variables !== 'object') throw new Error('Invalid environment');
    const r = await dialog.showSaveDialog(winOf(e), {
      title: scope === 'globals' ? 'Export globals' : 'Export environment',
      defaultPath: path.join(app.getPath('downloads'), `${postman.sanitizeFileBase(name)}.postman_${scope === 'globals' ? 'globals' : 'environment'}.json`),
      filters: [{ name: 'Postman Environment', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return null;
    await atomicWrite(r.filePath, JSON.stringify(postman.toPostmanEnvironment(name, variables, scope), null, 2));
    return r.filePath;
  });

  // ---------- http / sse
  handle('http:send', (_e, req) => http.send(req, config.get().requestTimeoutMs));
  handle('http:abort', (_e, id) => http.abort(id));
  handle('sse:start', (e, req) => {
    const wc = e.sender;
    http.startSse(req, msg => { if (!wc.isDestroyed()) wc.send('sse:event', msg); });
    return true;
  });
  handle('sse:stop', (_e, id) => http.abort(id));

  // ---------- dialogs / files / clipboard
  handle('dialog:pick-file', async e => {
    const r = await dialog.showOpenDialog(winOf(e), { title: 'Select file to upload', properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  handle('dialog:save-file', async (e, defaultName, data) => {
    const name = path.basename(isStr(defaultName) && defaultName ? defaultName : 'response.bin');
    const r = await dialog.showSaveDialog(winOf(e), { title: 'Save response', defaultPath: path.join(app.getPath('downloads'), name) });
    if (r.canceled || !r.filePath) return null;
    await fs.promises.writeFile(r.filePath, toBuffer(data));
    return r.filePath;
  });
  handle('files:save-download', async (_e, defaultName, data) => {
    // Mirrors the browser behaviour of the original app: binary responses go straight to Downloads.
    const dir = app.getPath('downloads');
    const base = path.basename(isStr(defaultName) && defaultName ? defaultName : 'response.bin').replace(/[<>:"/\\|?*]/g, '_');
    const ext = path.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    let target = path.join(dir, base);
    for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, `${stem} (${i})${ext}`);
    await fs.promises.writeFile(target, toBuffer(data));
    return target;
  });
  handle('files:show', (_e, p) => { if (isStr(p) && path.isAbsolute(p)) shell.showItemInFolder(p); });
  handle('clipboard:write', (_e, text) => { clipboard.writeText(String(text ?? '')); });

  // ---------- lifecycle
  on('persist:final', (_e, state, cols) => {
    if (state) ctx.getStateStore().save(state).catch(() => {});
    if (Array.isArray(cols)) ctx.store.saveAll(cols).catch(() => {});
  });
}

function toBuffer(data) {
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(String(data ?? ''), 'utf8');
}

module.exports = { registerIpc };
