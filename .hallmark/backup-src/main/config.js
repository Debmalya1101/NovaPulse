'use strict';
// Single source of truth for runtime configuration (novapulse.config.json).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const CONFIG_FILE = 'novapulse.config.json';
const DEFAULTS = {
  apiDetailsDir: '', dataDir: '', watchApiDir: true, requestTimeoutMs: 30 * 60 * 1000,
  maxResponseMB: 256, scriptTimeoutMs: 15000, insecureHosts: [], allowedUnsafePorts: [],
  maxResponseTabs: 20, historyLimit: 200, restoreResponses: true
};
// Keys editable from the in-app Settings screen.
const SETTINGS_KEYS = ['watchApiDir', 'requestTimeoutMs', 'maxResponseMB', 'scriptTimeoutMs', 'insecureHosts', 'allowedUnsafePorts', 'maxResponseTabs', 'historyLimit', 'restoreResponses'];
// Default shipped by v3.1.0; configs seeded with it are upgraded to the new default.
const LEGACY_DEFAULT_TIMEOUT_MS = 120000;

let cache = null;

const num = (v, def, min, max) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
const hostList = v => [...new Set((Array.isArray(v) ? v : []).map(s => String(s).trim().toLowerCase()).filter(s => /^[a-z0-9*._:[\]-]+$/.test(s)))];
const portList = v => [...new Set((Array.isArray(v) ? v : []).map(Number).filter(p => Number.isInteger(p) && p > 0 && p < 65536))].sort((a, b) => a - b);

/** Validates a settings patch; unknown keys are dropped. */
function normalizeSettings(patch) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const out = {};
  if ('watchApiDir' in p) out.watchApiDir = p.watchApiDir !== false;
  if ('restoreResponses' in p) out.restoreResponses = p.restoreResponses !== false;
  if ('requestTimeoutMs' in p) out.requestTimeoutMs = num(p.requestTimeoutMs, DEFAULTS.requestTimeoutMs, 1000, 24 * 3600 * 1000);
  if ('maxResponseMB' in p) out.maxResponseMB = num(p.maxResponseMB, DEFAULTS.maxResponseMB, 1, 4096);
  if ('scriptTimeoutMs' in p) out.scriptTimeoutMs = num(p.scriptTimeoutMs, DEFAULTS.scriptTimeoutMs, 1000, 600000);
  if ('maxResponseTabs' in p) out.maxResponseTabs = Math.round(num(p.maxResponseTabs, DEFAULTS.maxResponseTabs, 1, 200));
  if ('historyLimit' in p) out.historyLimit = Math.round(num(p.historyLimit, DEFAULTS.historyLimit, 0, 5000));
  if ('insecureHosts' in p) out.insecureHosts = hostList(p.insecureHosts);
  if ('allowedUnsafePorts' in p) out.allowedUnsafePorts = portList(p.allowedUnsafePorts);
  return out;
}

function bundledConfigPath() {
  return path.join(app.getAppPath(), CONFIG_FILE);
}

/**
 * Resolution order:
 *  1. NOVAPULSE_CONFIG env var
 *  2. packaged: novapulse.config.json next to the .exe (portable override), else %APPDATA%/NovaPulse (seeded from bundled default)
 *  3. dev: project root
 */
function configPath() {
  if (process.env.NOVAPULSE_CONFIG) return path.resolve(process.env.NOVAPULSE_CONFIG);
  if (!app.isPackaged) return bundledConfigPath();
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  const beside = path.join(exeDir, CONFIG_FILE);
  if (fs.existsSync(beside)) return beside;
  return path.join(app.getPath('userData'), CONFIG_FILE);
}

function expandPath(p) {
  if (typeof p !== 'string' || !p.trim()) return '';
  let s = p.trim()
    .replace(/%([^%]+)%/g, (m, k) => (process.env[k] !== undefined ? process.env[k] : m))
    .replace(/\$\{([^}]+)\}/g, (m, k) => (process.env[k] !== undefined ? process.env[k] : m));
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(s);
}

function readRaw() {
  const file = configPath();
  if (!fs.existsSync(file) && app.isPackaged) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const seed = fs.existsSync(bundledConfigPath()) ? fs.readFileSync(bundledConfigPath(), 'utf8') : JSON.stringify(DEFAULTS, null, 2);
    fs.writeFileSync(file, seed);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`Invalid config file ${file}: ${e.message}`);
  }
}

function load() {
  const raw = readRaw();
  if (raw.requestTimeoutMs === LEGACY_DEFAULT_TIMEOUT_MS) {
    raw.requestTimeoutMs = DEFAULTS.requestTimeoutMs;
    try { fs.writeFileSync(configPath(), JSON.stringify(raw, null, 2) + '\n'); } catch { /* read-only config: still use the new value */ }
  }
  const merged = { ...DEFAULTS, ...raw };
  const apiDetailsDir = expandPath(merged.apiDetailsDir) || path.join(app.getPath('documents'), 'NovaPulse', 'API Collections');
  const dataDir = expandPath(merged.dataDir) || app.getPath('userData');
  const settings = { ...normalizeSettings(DEFAULTS), ...normalizeSettings(merged) };
  cache = {
    raw,
    file: configPath(),
    apiDetailsDir,
    dataDir,
    ...settings
  };
  return cache;
}

function get() {
  return cache || load();
}

/** Persists changed keys while keeping any unknown keys/comments the user added. */
function update(patch) {
  const file = configPath();
  const raw = { ...readRaw(), ...patch };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
  return load();
}

module.exports = { get, load, update, configPath, expandPath, normalizeSettings, SETTINGS_KEYS };
