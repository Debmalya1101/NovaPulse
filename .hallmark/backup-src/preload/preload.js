'use strict';
// Exposes a minimal, purpose-built API to the renderer. No Node/Electron objects leak through.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
const subscribe = (ch, cb) => {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(ch, fn);
  return () => ipcRenderer.removeListener(ch, fn);
};

contextBridge.exposeInMainWorld('novapulse', {
  app: {
    info: () => invoke('app:info'),
    relaunch: () => invoke('app:relaunch'),
    onCommand: cb => subscribe('app:command', cb),
    onFlushRequest: cb => subscribe('app:flush-request', () => cb()),
    flushDone: () => ipcRenderer.send('app:flush-done'),
    persistFinal: (state, collections) => ipcRenderer.send('persist:final', state, collections)
  },
  settings: {
    update: patch => invoke('settings:update', patch)
  },
  config: {
    chooseApiDir: () => invoke('config:choose-api-dir'),
    openApiDir: () => invoke('config:open-api-dir'),
    showConfigFile: () => invoke('config:show-config-file')
  },
  state: {
    load: () => invoke('state:load'),
    save: state => invoke('state:save', state)
  },
  // kind: 'history' | 'responses'
  data: {
    load: kind => invoke('data:load', kind),
    save: (kind, data) => invoke('data:save', kind, data)
  },
  collections: {
    load: () => invoke('collections:load'),
    save: (cols, opts) => invoke('collections:save', cols, opts),
    reveal: file => invoke('collections:reveal', file),
    convert: text => invoke('collections:convert', text),
    serialize: col => invoke('collections:serialize', col),
    exportOne: (col, variables) => invoke('collections:export-one', col, variables),
    exportToDir: cols => invoke('collections:export-dir', cols),
    onExternalChange: cb => subscribe('collections:external-change', cb)
  },
  env: {
    exportFile: (name, variables, scope) => invoke('env:export', name, variables, scope)
  },
  http: {
    send: req => invoke('http:send', req),
    abort: id => invoke('http:abort', id)
  },
  sse: {
    start: req => invoke('sse:start', req),
    stop: id => invoke('sse:stop', id),
    onEvent: cb => subscribe('sse:event', cb)
  },
  dialog: {
    pickFile: () => invoke('dialog:pick-file'),
    saveFile: (name, data) => invoke('dialog:save-file', name, data)
  },
  files: {
    saveDownload: (name, data) => invoke('files:save-download', name, data),
    show: p => invoke('files:show', p)
  },
  clipboard: {
    writeText: text => invoke('clipboard:write', text)
  }
});
