'use strict';
// App/UI state (environments, globals, global headers, open tabs, ...) stored as JSON in the data dir.
// Collections are NOT stored here - they live in the API-details folder.
const path = require('path');
const { atomicWrite, readJsonFile } = require('./fs-util');

const STATE_FILE = 'state.json';
const WINDOW_FILE = 'window-state.json';
const EXTRA_FILES = { history: 'history.json', responses: 'responses.json' };
const MAX_STATE_BYTES = 50 * 1024 * 1024;

class StateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.queue = Promise.resolve();
  }

  async load() {
    try {
      const s = await readJsonFile(path.join(this.dataDir, STATE_FILE), {});
      return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
    } catch {
      return {}; // corrupt state must never block startup
    }
  }

  save(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) return Promise.reject(new Error('Invalid state'));
    const text = JSON.stringify(state, null, 2);
    if (text.length > MAX_STATE_BYTES) return Promise.reject(new Error('State too large'));
    const p = this.queue.then(() => atomicWrite(path.join(this.dataDir, STATE_FILE), text));
    this.queue = p.catch(() => {});
    return p;
  }

  async loadWindow() {
    try { return await readJsonFile(path.join(this.dataDir, WINDOW_FILE), {}); } catch { return {}; }
  }

  /** Request history / saved response tabs, kept apart from state.json so routine state saves stay small. */
  async loadExtra(kind) {
    const file = EXTRA_FILES[kind];
    if (!file) throw new Error('Unknown data kind');
    try { return await readJsonFile(path.join(this.dataDir, file), null); } catch { return null; }
  }

  saveExtra(kind, data) {
    const file = EXTRA_FILES[kind];
    if (!file) return Promise.reject(new Error('Unknown data kind'));
    const text = JSON.stringify(data ?? null);
    if (text.length > MAX_STATE_BYTES) return Promise.reject(new Error('Data too large'));
    const p = this.queue.then(() => atomicWrite(path.join(this.dataDir, file), text));
    this.queue = p.catch(() => {});
    return p;
  }

  saveWindow(bounds) {
    return atomicWrite(path.join(this.dataDir, WINDOW_FILE), JSON.stringify(bounds)).catch(() => {});
  }
}

module.exports = { StateStore };
