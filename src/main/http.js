'use strict';
// HTTP bridge: every outgoing API call is made here (main process) via Chromium's network stack,
// so there is no CORS, no browser restrictions, and the renderer itself has no network access.
const fs = require('fs');
const path = require('path');
const { session } = require('electron');

// Headers the network stack must control itself.
const BLOCKED_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'keep-alive', 'upgrade', 'te', 'trailer', 'expect']);
const inflight = new Map();
let httpSession = null;
const options = { insecureHosts: [], maxResponseBytes: 256 * 1024 * 1024 };

/** Exact host or "*.example.com" wildcard match (case-insensitive). */
function hostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return options.insecureHosts.some(p => {
    const pat = p.replace(/^\[|\]$/g, '');
    return pat.startsWith('*.') ? h.endsWith(pat.slice(1)) && h.length > pat.length - 1 : h === pat;
  });
}

function setOptions(o) {
  if (Array.isArray(o.insecureHosts)) options.insecureHosts = o.insecureHosts.map(s => String(s).toLowerCase());
  if (Number.isFinite(o.maxResponseBytes) && o.maxResponseBytes > 0) options.maxResponseBytes = o.maxResponseBytes;
  // Drop pooled TLS connections so a changed allow-list applies to the next request.
  if (httpSession) httpSession.closeAllConnections().catch(() => {});
}

function getSession() {
  // In-memory partition: isolated from the UI session, no cookie/cache persistence across restarts.
  if (!httpSession) {
    httpSession = session.fromPartition('novapulse-http', { cache: false });
    // 0 = accept, -3 = use Chromium's own verification result.
    httpSession.setCertificateVerifyProc((req, cb) => cb(hostAllowed(req.hostname) ? 0 : -3));
  }
  return httpSession;
}

function validateUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { throw new Error(`Invalid URL: ${url}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http:// and https:// URLs are supported');
  return u.toString();
}

function cleanHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    const key = String(k).trim();
    if (!key || BLOCKED_HEADERS.has(key.toLowerCase())) continue;
    out[key] = String(v ?? '');
  }
  return out;
}

function dropHeader(h, name) {
  for (const k of Object.keys(h)) if (k.toLowerCase() === name) delete h[k];
}

async function buildBody(body, headers) {
  if (!body) return undefined;
  if (body.kind === 'text') return String(body.data ?? '');
  if (body.kind === 'formdata') {
    const fd = new FormData();
    for (const p of Array.isArray(body.parts) ? body.parts : []) {
      if (p.type === 'file') {
        const filePath = String(p.value || '');
        if (!filePath) continue;
        const buf = await fs.promises.readFile(filePath).catch(e => { throw new Error(`Form-data file "${filePath}": ${e.message}`); });
        fd.append(String(p.key), new Blob([buf]), path.basename(filePath));
      } else {
        fd.append(String(p.key), String(p.value ?? ''));
      }
    }
    // Let the platform encode multipart and generate the boundary.
    const encoded = new Response(fd);
    dropHeader(headers, 'content-type');
    headers['Content-Type'] = encoded.headers.get('content-type');
    return Buffer.from(await encoded.arrayBuffer());
  }
  throw new Error('Unsupported body kind');
}

function errorResult(e, timedOut, timeoutMs) {
  if (timedOut) {
    const after = timeoutMs >= 60000 ? `${Math.round(timeoutMs / 60000)} min` : `${Math.round(timeoutMs / 1000)}s`;
    return { error: { name: 'TimeoutError', message: `Request timed out after ${after} (Settings → Request timeout)` } };
  }
  if (e && e.name === 'ResponseTooLarge') return { error: { name: e.name, message: e.message } };
  if (e && e.name === 'AbortError') return { error: { name: 'AbortError', message: 'Aborted' } };
  return { error: { name: (e && e.name) || 'Error', message: (e && e.message) || String(e) } };
}

function tooLarge() {
  const e = new Error(`Response is larger than ${Math.round(options.maxResponseBytes / 1048576)} MB (Settings → Max response size)`);
  e.name = 'ResponseTooLarge';
  return e;
}

/** Reads the body but stops (and aborts the request) once it exceeds the configured size limit. */
async function readBody(resp, ac) {
  const limit = options.maxResponseBytes;
  if (Number(resp.headers.get('content-length')) > limit) { ac.abort(); throw tooLarge(); }
  if (!resp.body) return new Uint8Array(0);
  const reader = resp.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { ac.abort(); throw tooLarge(); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

/**
 * @param {{id:string,url:string,method?:string,headers?:object,body?:{kind:'text',data:string}|{kind:'formdata',parts:any[]}}} req
 */
async function send(req, timeoutMs) {
  const id = String(req && req.id || '');
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  if (id) inflight.set(id, ac);
  const t0 = performance.now();
  try {
    const url = validateUrl(req.url);
    const method = String(req.method || 'GET').toUpperCase();
    const headers = cleanHeaders(req.headers);
    const body = method === 'GET' || method === 'HEAD' ? undefined : await buildBody(req.body, headers);
    const resp = await getSession().fetch(url, { method, headers, body, signal: ac.signal, redirect: 'follow', bypassCustomProtocolHandlers: true });
    const buf = await readBody(resp, ac);
    const respHeaders = [];
    resp.headers.forEach((v, k) => respHeaders.push([k, v]));
    return {
      ok: resp.ok,
      status: resp.status,
      statusText: resp.statusText,
      url: resp.url,
      headers: respHeaders,
      body: buf,
      durationMs: Math.round(performance.now() - t0)
    };
  } catch (e) {
    return errorResult(e, timedOut, timeoutMs);
  } finally {
    clearTimeout(timer);
    if (id) inflight.delete(id);
  }
}

function abort(id) {
  const ac = inflight.get(String(id));
  if (ac) ac.abort();
  return !!ac;
}

function parseSseBlock(block) {
  let event = 'message';
  let lastId;
  const data = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const i = line.indexOf(':');
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else if (field === 'id') lastId = value;
  }
  if (!data.length && event === 'message') return null;
  return { event, data: data.join('\n'), lastId };
}

/** Streams Server-Sent Events; emit() is called with {id,type:'open'|'event'|'error'|'end',...}. */
async function startSse(req, emit) {
  const id = String(req && req.id || '');
  const ac = new AbortController();
  inflight.set(id, ac);
  try {
    const url = validateUrl(req.url);
    const method = String(req.method || 'GET').toUpperCase();
    const headers = { Accept: 'text/event-stream', 'Cache-Control': 'no-cache', ...cleanHeaders(req.headers) };
    const body = method === 'GET' || method === 'HEAD' ? undefined : await buildBody(req.body, headers);
    const resp = await getSession().fetch(url, { method, headers, body, signal: ac.signal, bypassCustomProtocolHandlers: true });
    const respHeaders = [];
    resp.headers.forEach((v, k) => respHeaders.push([k, v]));
    emit({ id, type: 'open', ok: resp.ok, status: resp.status, statusText: resp.statusText, headers: respHeaders });
    if (!resp.ok || !resp.body) {
      const text = await resp.text().catch(() => '');
      emit({ id, type: 'error', message: `HTTP ${resp.status} ${resp.statusText}`.trim(), body: text });
      return;
    }
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      // Keep a trailing \r until the next chunk so a split \r\n is not seen as two line breaks.
      const hold = buf.endsWith('\r') ? '\r' : '';
      if (hold) buf = buf.slice(0, -1);
      buf = buf.replace(/\r\n?/g, '\n');
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const ev = parseSseBlock(buf.slice(0, idx));
        buf = buf.slice(idx + 2);
        if (ev) emit({ id, type: 'event', ...ev });
      }
      buf += hold;
    }
    const tail = parseSseBlock(buf.replace(/\r\n?/g, '\n').trim());
    if (tail) emit({ id, type: 'event', ...tail });
    emit({ id, type: 'end' });
  } catch (e) {
    if (ac.signal.aborted) emit({ id, type: 'end', aborted: true });
    else emit({ id, type: 'error', message: e.message || String(e) });
  } finally {
    inflight.delete(id);
  }
}

module.exports = { send, abort, startSse, parseSseBlock, setOptions, hostAllowed };
