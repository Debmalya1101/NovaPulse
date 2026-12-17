'use strict';
// Converts between Postman Collection v2.1 files (the on-disk format in the API-details folder)
// and NovaPulse's in-memory request model. Pure module: no Electron dependencies (unit-testable).
//
// Fidelity rules:
//  - Everything Postman can express is written in standard Postman fields (so Postman can still import the files).
//  - NovaPulse-only settings go into an optional per-item "_novapulse" block, written ONLY when non-default.
//  - Unknown Postman fields we don't edit (descriptions, saved responses, folder auth, ...) are carried through untouched.
const crypto = require('crypto');
const { parseCurl, looksLikeCurl } = require('./curl');

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const EXT_METHODS = ['MCP', 'SSE'];
const DEFAULT_AUTH = { type: 'none', bearer: '', prefix: 'Bearer', headerName: 'Authorization', basicUser: '', basicPass: '', akN: '', akV: '', akI: 'header' };
const DEFAULT_MCP = { method: 'tools/call', params: '{}', custom: '' };
const ACTIVE_AUTH_FIELDS = { bearer: ['bearer'], basic: ['basicUser', 'basicPass'], apikey: ['akN', 'akV', 'akI'] };
// Folder/collection-level Postman fields carried in `_pm` ("_novapulse" holds the custom token prefix/header name of folder auth).
const FOLDER_KEYS = ['description', 'auth', 'event', 'variable', 'protocolProfileBehavior', '_novapulse'];
const COLLECTION_KEYS = ['variable', 'event', 'auth', 'description', 'protocolProfileBehavior', '_novapulse'];

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = v => (v === undefined || v === null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

function sanitizeFileBase(name) {
  // Same rule the original web app used when writing collection files ("ECLIPSE GUI" -> "ECLIPSE_GUI").
  return str(name).replace(/[^a-zA-Z0-9_-]/g, '_') || 'Collection';
}

const hashId = s => 'np_' + crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const randomId = () => 'id_' + crypto.randomBytes(9).toString('hex');

/** Ids are reused when valid & unique; otherwise derived deterministically from seed+position so they survive restarts. */
function makeIdFactory(seed, seen) {
  return (candidate, key) => {
    let id = typeof candidate === 'string' && ID_RE.test(candidate) && !seen.has(candidate) ? candidate : null;
    if (!id) {
      id = seed != null ? hashId(`${seed}|${key}`) : randomId();
      while (seen.has(id)) id = randomId();
    }
    seen.add(id);
    return id;
  };
}

function kvLookup(arr, key) {
  if (Array.isArray(arr)) {
    const f = arr.find(x => isObj(x) && x.key === key);
    return f ? f.value : '';
  }
  return isObj(arr) ? arr[key] : '';
}

function buildRaw(url, params) {
  const qs = params.filter(p => p.enabled && p.key).map(p => `${p.key}=${p.value}`).join('&');
  if (!qs) return url;
  const sep = !url.includes('?') ? '?' : /[?&]$/.test(url) ? '' : '&';
  return url + sep + qs;
}

function rawFromParts(u) {
  const host = Array.isArray(u.host) ? u.host.join('.') : str(u.host);
  const p = Array.isArray(u.path) ? u.path.join('/') : str(u.path);
  let raw = (u.protocol ? `${u.protocol}://` : '') + host + (u.port ? `:${u.port}` : '') + (p ? `/${p.replace(/^\//, '')}` : '');
  if (Array.isArray(u.query)) {
    const qs = u.query.filter(q => isObj(q) && !q.disabled && q.key).map(q => `${q.key}=${str(q.value)}`).join('&');
    if (qs) raw += `?${qs}`;
  }
  return raw;
}

// ------------------------------------------------------------------ Postman -> NovaPulse

function urlFrom(u, ext) {
  let raw = '';
  let query = null;
  if (typeof u === 'string') raw = u;
  else if (isObj(u)) {
    raw = typeof u.raw === 'string' ? u.raw : rawFromParts(u);
    if (Array.isArray(u.query)) {
      query = u.query.filter(isObj).map(q => ({ key: str(q.key), value: str(q.value), enabled: !q.disabled })).filter(q => q.key || q.value);
    }
  }
  if (query && query.length) {
    // If raw is exactly what we wrote last time, restore the URL bar text verbatim (it may hold an inline query).
    if (typeof ext.url === 'string' && buildRaw(ext.url, query) === raw) return { url: ext.url, params: query };
    const qi = raw.indexOf('?');
    return { url: qi >= 0 ? raw.slice(0, qi) : raw, params: query };
  }
  return { url: raw, params: [] };
}

function bodyFrom(b, ext, pm) {
  const extBody = isObj(ext.body) ? ext.body : {};
  const body = { type: 'none', json: str(extBody.json), formData: [], urlEncoded: [], raw: str(extBody.raw) };
  if (!isObj(b)) return body;
  const rawText = typeof b.raw === 'string' ? b.raw : '';
  const lang = isObj(b.options) && isObj(b.options.raw) ? b.options.raw.language : undefined;
  const isJson = lang === 'json' || (!lang && /^\s*[{[]/.test(rawText));
  if (typeof b.raw === 'string') {
    if (isJson) body.json = rawText;
    else body.raw = rawText;
  }
  if (Array.isArray(b.formdata)) {
    body.formData = b.formdata.filter(isObj).map(f => {
      const file = f.type === 'file';
      const src = Array.isArray(f.src) ? str(f.src[0]) : str(f.src);
      return { key: str(f.key), value: file ? src : str(f.value), type: file ? 'file' : 'text', enabled: !f.disabled };
    });
  }
  if (Array.isArray(b.urlencoded)) {
    body.urlEncoded = b.urlencoded.filter(isObj).map(f => ({ key: str(f.key), value: str(f.value), enabled: !f.disabled }));
  }
  const modeType = { raw: isJson ? 'json' : 'raw', formdata: 'form-data', urlencoded: 'x-www-form-urlencoded' }[b.mode];
  if (modeType && !b.disabled) body.type = modeType;
  else if (!modeType && b.mode) pm.body = b; // file/graphql bodies: not supported by the UI, preserved verbatim
  return body;
}

function authFrom(a, ext, pm) {
  // No auth in Postman means "inherit from parent"; explicit "noauth" means none.
  const auth = { ...DEFAULT_AUTH, type: 'inherit' };
  if (isObj(ext.auth)) {
    for (const k of Object.keys(DEFAULT_AUTH)) if (k !== 'type' && ext.auth[k] !== undefined) auth[k] = str(ext.auth[k]);
  }
  if (isObj(a)) {
    if (a.type === 'bearer') {
      auth.type = 'bearer';
      auth.bearer = str(kvLookup(a.bearer, 'token'));
    } else if (a.type === 'basic') {
      auth.type = 'basic';
      auth.basicUser = str(kvLookup(a.basic, 'username'));
      auth.basicPass = str(kvLookup(a.basic, 'password'));
    } else if (a.type === 'apikey') {
      auth.type = 'apikey';
      auth.akN = str(kvLookup(a.apikey, 'key'));
      auth.akV = str(kvLookup(a.apikey, 'value'));
      auth.akI = kvLookup(a.apikey, 'in') === 'query' ? 'query' : 'header';
    } else if (a.type === 'noauth') {
      auth.type = 'none';
    } else if (a.type) {
      auth.type = 'none';
      pm.auth = a; // oauth2, digest, ... preserved verbatim
    }
  }
  if (auth.akI !== 'query') auth.akI = 'header';
  return auth;
}

/** Converts a Postman auth block (folder/collection level) to the NovaPulse auth model; null = not set (inherit) or unsupported type. */
function authFromPostman(a, ext) {
  if (!isObj(a) || !['bearer', 'basic', 'apikey', 'noauth'].includes(a.type)) return null;
  return authFrom(a, isObj(ext) ? ext : {}, {});
}

/** NovaPulse auth model -> Postman auth block for folders/collections (pa undefined = inherit). */
function authToPostman(A) {
  if (!isObj(A) || A.type === 'inherit' || !A.type) return { pa: undefined, extAuth: {} };
  return authTo(A, {});
}

const normAuth = a => (isObj(a) ? Object.fromEntries(Object.keys(DEFAULT_AUTH).map(k => [k, str(a[k])])) : null);
const varsFrom = v => (Array.isArray(v) ? v.filter(x => isObj(x) && x.key).map(x => ({ key: str(x.key), value: str(x.value), enabled: !x.disabled })) : []);
const normVars = v => (Array.isArray(v) ? v.filter(x => isObj(x) && x.key).map(x => ({ key: str(x.key), value: str(x.value), enabled: x.enabled !== false })) : []);

/** Editable model of folder/collection-level settings (auth, scripts, variables) derived from the carried Postman fields. */
function groupFrom(pm) {
  const s = scriptsFrom(pm.event);
  return { auth: authFromPostman(pm.auth, pm._novapulse), preScript: s.pre, testScript: s.test, vars: varsFrom(pm.variable) };
}

/** Writes edited folder/collection settings back; untouched parts keep the original Postman data byte-for-byte. */
function groupTo(g, pm, out) {
  const d = groupFrom(pm);
  if (g.auth !== undefined && JSON.stringify(normAuth(g.auth)) !== JSON.stringify(normAuth(d.auth))) {
    const { pa, extAuth } = authToPostman(g.auth);
    if (pa) out.auth = pa; else delete out.auth;
    const nx = { ...(isObj(pm._novapulse) ? pm._novapulse : {}) };
    delete nx.auth;
    if (Object.keys(extAuth).length) nx.auth = extAuth;
    if (Object.keys(nx).length) out._novapulse = nx; else delete out._novapulse;
  }
  const pre = g.preScript === undefined ? d.preScript : str(g.preScript);
  const test = g.testScript === undefined ? d.testScript : str(g.testScript);
  if (pre !== d.preScript || test !== d.testScript) {
    const events = Array.isArray(pm.event) ? pm.event : [];
    const mk = (listen, code) => {
      const e = events.find(x => isObj(x) && x.listen === listen) || {};
      return { ...e, listen, script: { ...(isObj(e.script) ? e.script : {}), type: 'text/javascript', exec: code.split('\n') } };
    };
    const others = events.filter(e => !(isObj(e) && (e.listen === 'prerequest' || e.listen === 'test')));
    const ev = [...(pre ? [mk('prerequest', pre)] : []), ...(test ? [mk('test', test)] : []), ...others];
    if (ev.length) out.event = ev; else delete out.event;
  }
  if (Array.isArray(g.vars) && JSON.stringify(normVars(g.vars)) !== JSON.stringify(d.vars)) {
    const orig = Array.isArray(pm.variable) ? pm.variable.filter(isObj) : [];
    const vars = normVars(g.vars).map(x => {
      const o = { ...(orig.find(y => y.key === x.key) || {}), key: x.key, value: x.value };
      if (x.enabled) delete o.disabled; else o.disabled = true;
      return o;
    });
    if (vars.length) out.variable = vars; else delete out.variable;
  }
}

function scriptsFrom(events) {
  const out = { pre: '', test: '' };
  if (!Array.isArray(events)) return out;
  const get = listen => {
    const e = events.find(x => isObj(x) && x.listen === listen);
    if (!e || !isObj(e.script)) return '';
    return Array.isArray(e.script.exec) ? e.script.exec.map(str).join('\n') : str(e.script.exec);
  };
  out.pre = get('prerequest');
  out.test = get('test');
  return out;
}

function requestFrom(it, key, mkId) {
  const ext = isObj(it._novapulse) ? it._novapulse : {};
  let req = it.request;
  if (typeof req === 'string') req = { url: req };
  if (!isObj(req)) req = {};
  const pm = {};
  let method = str(req.method || 'GET').toUpperCase() || 'GET';
  if (EXT_METHODS.includes(ext.method)) method = ext.method;
  const { url, params } = urlFrom(req.url, ext);
  if (isObj(req.url) && req.url.variable !== undefined) pm.urlVariable = req.url.variable;
  const pathVars = isObj(req.url) && Array.isArray(req.url.variable)
    ? req.url.variable.filter(v => isObj(v) && v.key).map(v => ({ key: str(v.key), value: str(v.value) }))
    : [];
  const headers = Array.isArray(req.header)
    ? req.header.filter(isObj).map(h => ({ key: str(h.key), value: str(h.value), enabled: !h.disabled })).filter(h => h.key || h.value)
    : [];
  const body = bodyFrom(req.body, ext, pm);
  const auth = authFrom(req.auth, ext, pm);
  const scripts = scriptsFrom(it.event);
  const mcpCfg = { ...DEFAULT_MCP };
  if (isObj(ext.mcpCfg)) for (const k of Object.keys(DEFAULT_MCP)) if (ext.mcpCfg[k] !== undefined) mcpCfg[k] = str(ext.mcpCfg[k]);
  if (req.description !== undefined) pm.description = req.description;
  if (it.response !== undefined && !(Array.isArray(it.response) && it.response.length === 0)) pm.response = it.response;
  if (it.protocolProfileBehavior !== undefined) pm.protocolProfileBehavior = it.protocolProfileBehavior;
  const r = {
    id: mkId(it.id, key),
    name: str(it.name) || 'Untitled',
    method,
    url,
    params,
    pathVars,
    headers,
    body,
    auth,
    preScript: scripts.pre,
    testScript: scripts.test,
    mcpCfg
  };
  if (Object.keys(pm).length) r._pm = pm;
  return r;
}

function itemFrom(it, key, mkId) {
  if (!isObj(it)) return requestFrom({}, key, mkId);
  if (Array.isArray(it.item)) {
    const f = { id: mkId(it.id, key), name: str(it.name) || 'Folder', items: it.item.map((c, i) => itemFrom(c, `${key}.${i}`, mkId)) };
    const pm = {};
    for (const k of FOLDER_KEYS) if (it[k] !== undefined) pm[k] = it[k];
    if (Object.keys(pm).length) f._pm = pm;
    Object.assign(f, groupFrom(pm));
    return f;
  }
  return requestFrom(it, key, mkId);
}

function isPostmanCollection(json) {
  return isObj(json) && isObj(json.info) && Array.isArray(json.item);
}

/**
 * @param {object} json Postman collection
 * @param {{seed?: string|null, seen?: Set<string>}} opts seed => deterministic ids for items lacking one
 */
function fromPostman(json, opts = {}) {
  if (!isPostmanCollection(json)) throw new Error('Not a Postman v2.x collection (missing "info" or "item")');
  const mkId = makeIdFactory(opts.seed === undefined ? null : opts.seed, opts.seen || new Set());
  const { _postman_id, name, ...infoRest } = json.info;
  const col = {
    id: mkId(_postman_id, 'collection'),
    name: str(name) || 'Untitled',
    items: json.item.map((it, i) => itemFrom(it, String(i), mkId))
  };
  const pm = {};
  if (Object.keys(infoRest).length) pm.info = infoRest;
  for (const k of COLLECTION_KEYS) if (json[k] !== undefined) pm[k] = json[k];
  if (Object.keys(pm).length) col._pm = pm;
  Object.assign(col, groupFrom(pm));
  return col;
}

// ------------------------------------------------------------------ NovaPulse -> Postman

function bodyTo(B, pm) {
  B = isObj(B) ? B : {};
  const t = B.type || 'none';
  const json = str(B.json);
  const raw = str(B.raw);
  const fd = (Array.isArray(B.formData) ? B.formData : []).filter(f => isObj(f) && (f.key || f.value)).map(f =>
    f.type === 'file'
      ? { key: str(f.key), src: str(f.value), type: 'file', disabled: f.enabled === false }
      : { key: str(f.key), value: str(f.value), type: 'text', disabled: f.enabled === false });
  const ue = (Array.isArray(B.urlEncoded) ? B.urlEncoded : []).filter(f => isObj(f) && (f.key || f.value))
    .map(f => ({ key: str(f.key), value: str(f.value), disabled: f.enabled === false }));
  const extBody = {};
  let pb = null;
  if (t === 'json' || t === 'raw') {
    const useJson = t === 'json';
    pb = { mode: 'raw', raw: useJson ? json : raw };
    if (useJson) pb.options = { raw: { language: 'json' } };
    const other = useJson ? raw : json;
    if (other) extBody[useJson ? 'raw' : 'json'] = other;
  } else {
    if (json) extBody.json = json;
    if (raw) extBody.raw = raw;
    if (t === 'form-data') pb = { mode: 'formdata', formdata: fd };
    else if (t === 'x-www-form-urlencoded') pb = { mode: 'urlencoded', urlencoded: ue };
  }
  if (pb) {
    if (t !== 'form-data' && fd.length) pb.formdata = fd;
    if (t !== 'x-www-form-urlencoded' && ue.length) pb.urlencoded = ue;
  } else if (fd.length || ue.length || json || raw) {
    // Body type "None" but content exists: keep it, flagged as disabled (Postman's own semantics).
    pb = { mode: json || raw ? 'raw' : fd.length ? 'formdata' : 'urlencoded', disabled: true };
    if (fd.length) pb.formdata = fd;
    if (ue.length) pb.urlencoded = ue;
  } else if (pm.body) {
    pb = pm.body;
  }
  return { pb, extBody };
}

function authTo(A, pm) {
  A = { ...DEFAULT_AUTH, ...(isObj(A) ? A : {}) };
  let pa;
  if (A.type === 'bearer') pa = { type: 'bearer', bearer: [{ key: 'token', value: str(A.bearer), type: 'string' }] };
  else if (A.type === 'basic') pa = { type: 'basic', basic: [{ key: 'username', value: str(A.basicUser), type: 'string' }, { key: 'password', value: str(A.basicPass), type: 'string' }] };
  else if (A.type === 'apikey') pa = { type: 'apikey', apikey: [{ key: 'key', value: str(A.akN), type: 'string' }, { key: 'value', value: str(A.akV), type: 'string' }, { key: 'in', value: A.akI === 'query' ? 'query' : 'header', type: 'string' }] };
  else if (pm.auth) pa = pm.auth;
  else if (A.type !== 'inherit') pa = { type: 'noauth' };
  const covered = ACTIVE_AUTH_FIELDS[A.type] || [];
  const extAuth = {};
  for (const k of Object.keys(DEFAULT_AUTH)) {
    if (k === 'type' || covered.includes(k)) continue;
    if (str(A[k]) !== DEFAULT_AUTH[k]) extAuth[k] = str(A[k]);
  }
  return { pa, extAuth };
}

function requestTo(r) {
  const pm = isObj(r._pm) ? r._pm : {};
  const ext = {};
  const m = str(r.method).toUpperCase() || 'GET';
  const method = m === 'MCP' ? 'POST' : m === 'SSE' ? 'GET' : m;
  if (EXT_METHODS.includes(m)) ext.method = m;
  const url = str(r.url);
  const params = (Array.isArray(r.params) ? r.params : []).filter(p => isObj(p) && (p.key || p.value))
    .map(p => ({ key: str(p.key), value: str(p.value), enabled: p.enabled !== false }));
  const urlObj = { raw: buildRaw(url, params) };
  if (params.length) {
    urlObj.query = params.map(p => ({ key: p.key, value: p.value, disabled: !p.enabled }));
    ext.url = url;
  }
  const pathVars = (Array.isArray(r.pathVars) ? r.pathVars : []).filter(v => isObj(v) && v.key).map(v => ({ key: str(v.key), value: str(v.value) }));
  const origVars = Array.isArray(pm.urlVariable) ? pm.urlVariable.filter(v => isObj(v) && v.key) : [];
  if (pm.urlVariable !== undefined && JSON.stringify(pathVars) === JSON.stringify(origVars.map(v => ({ key: str(v.key), value: str(v.value) })))) {
    urlObj.variable = pm.urlVariable; // unchanged: keep the original bytes
  } else if (pathVars.length) {
    // Keep extra Postman fields (description, type) of existing path variables.
    urlObj.variable = pathVars.map(v => ({ ...(origVars.find(o => o.key === v.key) || {}), key: v.key, value: v.value }));
  }
  const headers = (Array.isArray(r.headers) ? r.headers : []).filter(h => isObj(h) && (h.key || h.value))
    .map(h => ({ key: str(h.key), value: str(h.value), disabled: h.enabled === false }));
  const request = { method, header: headers, url: urlObj };
  const { pb, extBody } = bodyTo(r.body, pm);
  if (pb) request.body = pb;
  if (Object.keys(extBody).length) ext.body = extBody;
  const { pa, extAuth } = authTo(r.auth, pm);
  if (pa) request.auth = pa;
  if (Object.keys(extAuth).length) ext.auth = extAuth;
  if (pm.description !== undefined) request.description = pm.description;
  const out = { id: r.id, name: str(r.name) || 'Untitled', request, response: pm.response !== undefined ? pm.response : [] };
  const ev = [];
  if (str(r.preScript)) ev.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: str(r.preScript).split('\n') } });
  if (str(r.testScript)) ev.push({ listen: 'test', script: { type: 'text/javascript', exec: str(r.testScript).split('\n') } });
  if (ev.length) out.event = ev;
  if (pm.protocolProfileBehavior !== undefined) out.protocolProfileBehavior = pm.protocolProfileBehavior;
  const mc = isObj(r.mcpCfg) ? r.mcpCfg : {};
  const mcp = { method: str(mc.method) || DEFAULT_MCP.method, params: mc.params === undefined ? DEFAULT_MCP.params : str(mc.params), custom: str(mc.custom) };
  if (mcp.method !== DEFAULT_MCP.method || mcp.params !== DEFAULT_MCP.params || mcp.custom !== DEFAULT_MCP.custom) ext.mcpCfg = mcp;
  if (Object.keys(ext).length) out._novapulse = ext;
  return out;
}

function itemTo(it) {
  if (!isObj(it)) return null;
  if (Array.isArray(it.items)) {
    const pm = isObj(it._pm) ? it._pm : {};
    const out = { id: it.id, name: str(it.name) || 'Folder', item: it.items.map(itemTo).filter(Boolean) };
    for (const k of FOLDER_KEYS) if (pm[k] !== undefined) out[k] = pm[k];
    groupTo(it, pm, out);
    return out;
  }
  return requestTo(it);
}

function toPostman(col) {
  const pm = isObj(col._pm) ? col._pm : {};
  const info = { _postman_id: col.id, name: str(col.name) || 'Untitled', ...(isObj(pm.info) ? pm.info : {}) };
  if (!info.schema) info.schema = SCHEMA;
  const out = { info, item: (Array.isArray(col.items) ? col.items : []).map(itemTo).filter(Boolean) };
  for (const k of COLLECTION_KEYS) if (pm[k] !== undefined) out[k] = pm[k];
  groupTo(col, pm, out);
  return out;
}

function serialize(col) {
  return JSON.stringify(toPostman(col), null, 2);
}

function isPostmanEnvironment(json) {
  return isObj(json) && Array.isArray(json.values) && !Array.isArray(json.item) && (typeof json.name === 'string' || typeof json._postman_variable_scope === 'string');
}

/** Postman environment/globals export -> {name, scope, variables} (disabled values are skipped). */
function fromPostmanEnvironment(json) {
  const variables = {};
  for (const v of json.values) if (isObj(v) && v.key && v.enabled !== false) variables[str(v.key)] = str(v.value);
  return { name: str(json.name) || 'Imported', scope: json._postman_variable_scope === 'globals' ? 'globals' : 'environment', variables };
}

function toPostmanEnvironment(name, variables, scope = 'environment') {
  return {
    id: crypto.randomUUID(),
    name: str(name) || 'Environment',
    values: Object.entries(isObj(variables) ? variables : {}).map(([key, value]) => ({ key, value: str(value), type: 'default', enabled: true })),
    _postman_variable_scope: scope === 'globals' ? 'globals' : 'environment',
    _postman_exported_at: new Date().toISOString(),
    _postman_exported_using: 'NovaPulse'
  };
}

/**
 * Parses user-imported text: a curl command, a Postman collection, a Postman environment/globals file,
 * or a NovaPulse workspace ({collections, environments, globals, globalHeaders} - e.g. the old web app's localStorage "np31").
 */
function convertImport(text) {
  if (looksLikeCurl(text)) return { kind: 'curl', request: parseCurl(String(text)) };
  const json = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  if (isPostmanEnvironment(json)) return { kind: 'environment', ...fromPostmanEnvironment(json) };
  if (isPostmanCollection(json)) {
    const variables = {};
    if (Array.isArray(json.variable)) json.variable.forEach(v => { if (isObj(v) && v.key) variables[v.key] = str(v.value); });
    return { kind: 'postman', collection: fromPostman(json, { seed: null }), variables };
  }
  if (isObj(json) && Array.isArray(json.collections)) {
    const seen = new Set();
    const loose = [];
    const collections = [];
    for (const c of json.collections) {
      if (!isObj(c)) continue;
      if (!Array.isArray(c.items)) { loose.push(c); continue; }
      // Round-trip through the file format to normalise shape and sanitise ids.
      collections.push(fromPostman(toPostman(c), { seed: null, seen }));
    }
    if (loose.length) collections.push(fromPostman(toPostman({ id: null, name: 'Imported Requests', items: loose }), { seed: null, seen }));
    const environments = Array.isArray(json.environments)
      ? json.environments.filter(isObj).map(e => ({ name: str(e.name) || 'Imported', variables: isObj(e.variables) ? e.variables : {} }))
      : [];
    const globalHeaders = Array.isArray(json.globalHeaders)
      ? json.globalHeaders.filter(isObj).map(h => ({ key: str(h.key), value: str(h.value), enabled: h.enabled !== false, scope: h.scope === 'env' ? 'env' : 'all', ...(h.envName ? { envName: str(h.envName) } : {}) }))
      : [];
    return { kind: 'workspace', collections, environments, globals: isObj(json.globals) ? json.globals : {}, globalHeaders };
  }
  throw new Error('Unknown format: expected a curl command, a Postman collection/environment or a NovaPulse workspace export');
}

module.exports = { SCHEMA, fromPostman, toPostman, serialize, convertImport, sanitizeFileBase, isPostmanCollection, buildRaw, fromPostmanEnvironment, toPostmanEnvironment };
