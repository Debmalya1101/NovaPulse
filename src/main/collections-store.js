'use strict';
// Reads/writes collections as individual Postman JSON files inside the configured API-details folder.
// One top-level collection == one "<Name>.json" file (same naming the original web app used).
const fs = require('fs');
const path = require('path');
const { atomicWrite } = require('./fs-util');
const postman = require('./postman');

const SAFE_FILE_RE = /^[^\\/:*?"<>|]+\.json$/i;
const isCollectionFile = name => SAFE_FILE_RE.test(name) && !name.startsWith('.');

class CollectionStore {
  /** @param {{trash:(p:string)=>Promise<void>, log?:(...a:any[])=>void}} deps */
  constructor(deps) {
    this.trash = deps.trash;
    this.log = deps.log || (() => {});
    this.dir = null;
    // fileName -> { disk: text on disk, serialized: canonical text of the collection, foreign: not a collection }
    this.files = new Map();
    this.queue = Promise.resolve();
    this.watcher = null;
    this.watchTimer = null;
    this.onExternalChange = null;
  }

  /** Serialises all disk operations so loads, saves and watcher checks never interleave. */
  enqueue(fn) {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  setDir(dir) {
    this.stopWatch();
    this.dir = dir;
    this.files.clear();
  }

  filePath(name) {
    return path.join(this.dir, name);
  }

  async listJsonFiles() {
    const entries = await fs.promises.readdir(this.dir, { withFileTypes: true });
    return entries.filter(e => e.isFile() && isCollectionFile(e.name)).map(e => e.name).sort((a, b) => a.localeCompare(b));
  }

  loadAll() {
    return this.enqueue(() => this._loadAll());
  }

  async _loadAll() {
    await fs.promises.mkdir(this.dir, { recursive: true });
    this.files.clear();
    const seen = new Set();
    const collections = [];
    const errors = [];
    for (const name of await this.listJsonFiles()) {
      let text;
      try {
        text = await fs.promises.readFile(this.filePath(name), 'utf8');
        const json = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (!postman.isPostmanCollection(json)) throw new Error('not a Postman collection (missing "info"/"item")');
        const col = postman.fromPostman(json, { seed: name.toLowerCase(), seen });
        col._file = name;
        collections.push(col);
        this.files.set(name, { disk: text, serialized: postman.serialize(col), foreign: false, name: col.name });
      } catch (e) {
        // Never touched again: not overwritten, not deleted, and its name is reserved.
        this.files.set(name, { disk: text, serialized: null, foreign: true });
        errors.push({ file: name, message: e.message });
      }
    }
    return { dir: this.dir, collections, errors };
  }

  /** @param {{force?: string[]}} [opts] force = files to write even if they changed on disk since we last read/wrote them */
  saveAll(collections, opts) {
    return this.enqueue(() => this._saveAll(collections, opts));
  }

  async _changedOnDisk(file, meta) {
    try {
      return (await fs.promises.readFile(this.filePath(file), 'utf8')) !== meta.disk;
    } catch {
      return false; // missing file: it is simply re-created
    }
  }

  async _saveAll(collections, opts) {
    if (!Array.isArray(collections)) throw new Error('collections must be an array');
    // The UI always keeps at least one collection; an empty list means "not loaded" and must never wipe the folder.
    if (!collections.some(c => c && Array.isArray(c.items))) return { files: {}, written: [], removed: [], conflicts: [], errors: [] };
    await fs.promises.mkdir(this.dir, { recursive: true });
    const used = new Set();
    const lower = n => n.toLowerCase();
    const force = new Set((opts && Array.isArray(opts.force) ? opts.force : []).filter(f => typeof f === 'string').map(lower));
    const conflicts = [];
    const errors = [];
    const taken = n => used.has(lower(n)) || [...this.files.keys()].some(k => lower(k) === lower(n) && this.files.get(k).foreign) || (!this.files.has(n) && fs.existsSync(this.filePath(n)));
    const unique = base => {
      let n = `${base}.json`;
      for (let i = 2; taken(n); i++) n = `${base}_${i}.json`;
      return n;
    };
    const result = {};
    const written = [];
    for (const col of collections) {
      if (!col || typeof col !== 'object' || !Array.isArray(col.items)) continue;
      const desired = `${postman.sanitizeFileBase(col.name)}.json`;
      let file = typeof col._file === 'string' && isCollectionFile(col._file) && path.basename(col._file) === col._file ? col._file : null;
      if (file && (used.has(lower(file)) || this.files.get(file)?.foreign)) file = null; // e.g. a duplicated collection
      const meta = file ? this.files.get(file) : null;
      const content = postman.serialize(col);
      // Rename the file only when the collection was renamed in the app (not when another tool edited the name).
      const rename = !!(file && meta && meta.name !== col.name && lower(file) !== lower(desired) && !taken(desired));
      // Edited elsewhere since we last read/wrote it: don't overwrite, let the user decide.
      if (file && meta && (rename || meta.serialized !== content) && !force.has(lower(file)) && await this._changedOnDisk(file, meta)) {
        used.add(lower(file));
        result[col.id] = file;
        conflicts.push({ id: col.id, file, name: col.name, mine: col });
        continue;
      }
      if (rename) {
        try {
          await fs.promises.rename(this.filePath(file), this.filePath(desired));
          this.files.set(desired, this.files.get(file));
          this.files.delete(file);
          file = desired;
        } catch (e) {
          this.log('rename failed', file, e.message);
        }
      }
      if (!file) file = unique(postman.sanitizeFileBase(col.name));
      used.add(lower(file));
      result[col.id] = file;
      const known = this.files.get(file);
      if (known && known.serialized === content) continue;
      const prev = known ? { ...known } : null;
      this.files.set(file, { disk: content, serialized: content, foreign: false, name: col.name });
      try {
        await atomicWrite(this.filePath(file), content);
        written.push(file);
      } catch (e) {
        if (prev) this.files.set(file, prev); else this.files.delete(file);
        errors.push({ id: col.id, file, message: `Could not write ${file}: ${e.message}` });
      }
    }
    const removed = [];
    for (const [name, meta] of [...this.files]) {
      if (meta.foreign || used.has(lower(name))) continue;
      this.files.delete(name);
      const p = this.filePath(name);
      let current;
      try { current = await fs.promises.readFile(p, 'utf8'); } catch { continue; }
      // Only remove files whose content we know; externally edited files are left alone.
      if (current !== meta.disk) continue;
      try {
        await this.trash(p);
        removed.push(name);
      } catch (e) {
        this.log('trash failed', name, e.message);
      }
    }
    return { files: result, written, removed, conflicts, errors };
  }

  startWatch(onChange) {
    this.stopWatch();
    this.onExternalChange = onChange;
    try {
      this.watcher = fs.watch(this.dir, { persistent: false }, (_evt, filename) => {
        if (filename && !isCollectionFile(String(filename))) return;
        clearTimeout(this.watchTimer);
        this.watchTimer = setTimeout(() => this.enqueue(() => this._checkExternal()).catch(e => this.log('watch check failed', e.message)), 500);
      });
      this.watcher.on('error', e => this.log('watcher error', e.message));
    } catch (e) {
      this.log('watch failed', e.message);
    }
  }

  stopWatch() {
    clearTimeout(this.watchTimer);
    if (this.watcher) this.watcher.close();
    this.watcher = null;
  }

  async _checkExternal() {
    const onDisk = await this.listJsonFiles().catch(() => []);
    const changed = [];
    for (const name of onDisk) {
      let text;
      try { text = await fs.promises.readFile(this.filePath(name), 'utf8'); } catch { continue; }
      const known = this.files.get(name);
      if (!known || known.disk !== text) changed.push(name);
    }
    for (const name of this.files.keys()) if (!onDisk.includes(name)) changed.push(name);
    if (!changed.length || !this.onExternalChange) return;
    // What we last read/wrote for each changed file, so the app can tell whether it has unsaved edits there.
    const prevSerialized = {};
    for (const name of changed) { const k = this.files.get(name); if (k && !k.foreign) prevSerialized[name] = k.serialized; }
    const res = await this._loadAll();
    this.onExternalChange({ ...res, changedFiles: changed, prevSerialized });
  }
}

module.exports = { CollectionStore };
