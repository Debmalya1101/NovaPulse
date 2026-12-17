'use strict';
// Runs user pre-request / post-response scripts. This iframe is sandboxed (opaque origin, no app API, no network);
// the scripts themselves run in a Worker created here, so an endless loop can be stopped without freezing the app.
// Variable changes are returned as a list of operations that the app applies afterwards.
// pm.sendRequest() is relayed to the app, which performs the HTTP call in the main process.
(function () {
  function workerMain() {
    const toPlain = v => {
      if (v === undefined) return undefined;
      try { return JSON.parse(JSON.stringify(v)); } catch { return String(v); }
    };
    const fmt = args => args.map(x => (x !== null && typeof x === 'object' ? (() => { try { return JSON.stringify(x, null, 2); } catch { return String(x); } })() : String(x))).join(' ');
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const pendingHttp = new Map();
    let httpSeq = 0;

    function mkExp(v) {
      const chk = (c, m) => { if (!c) throw new Error(m); };
      return {
        to: {
          equal: e => { chk(v === e, `Expected ${JSON.stringify(e)}, got ${JSON.stringify(v)}`); },
          eql: e => { chk(JSON.stringify(v) === JSON.stringify(e), 'Deep equal failed'); },
          be: {
            a: t => chk(typeof v === t, `Expected ${t}, got ${typeof v}`),
            above: n => chk(v > n, `${v} not > ${n}`),
            below: n => chk(v < n, `${v} not < ${n}`)
          },
          not: { equal: e => chk(v !== e, `Should not equal ${JSON.stringify(e)}`) },
          include: i => {
            if (typeof v === 'string') chk(v.includes(i), `Missing "${i}"`);
            else if (Array.isArray(v)) chk(v.includes(i), 'Missing');
            else if (v && typeof v === 'object') chk(i in v, `Missing key "${i}"`);
          },
          have: {
            property: (p, val) => {
              chk(v && typeof v === 'object' && (p in v), `Missing "${p}"`);
              if (val !== undefined) chk(v[p] === val, `${p}: expected ${val}`);
            },
            lengthOf: l => chk(v?.length === l, `Expected length ${l}`),
            status: c => chk(v === c, `Expected ${c}, got ${v}`)
          }
        }
      };
    }

    const headerList = pairs => {
      const h = {};
      for (const [k, v] of pairs || []) h[k] = v;
      Object.defineProperty(h, 'get', { enumerable: false, value: k => { const n = String(k).toLowerCase(); const key = Object.keys(h).find(x => x.toLowerCase() === n); return key === undefined ? undefined : h[key]; } });
      return h;
    };
    const mkResponse = r => ({
      code: r.code,
      status: r.status,
      headers: headerList(Array.isArray(r.headers) ? r.headers : Object.entries(r.headers || {})),
      responseTime: r.responseTime,
      text: () => r.text,
      json: () => { try { return JSON.parse(r.text); } catch { throw new Error('Not JSON'); } }
    });

    /** Postman-style request (string URL or {url, method, header, body}) -> what the app's HTTP bridge expects. */
    function normRequest(req, resolve) {
      const r = typeof req === 'string' ? { url: req } : req && typeof req === 'object' ? req : {};
      const url = resolve(typeof r.url === 'string' ? r.url : (r.url && r.url.raw) || '');
      const headers = {};
      const h = r.header || r.headers;
      if (Array.isArray(h)) h.forEach(x => { if (x && x.key && !x.disabled) headers[resolve(x.key)] = resolve(String(x.value ?? '')); });
      else if (typeof h === 'string') h.split(/\r?\n/).forEach(l => { const i = l.indexOf(':'); if (i > 0) headers[l.slice(0, i).trim()] = resolve(l.slice(i + 1).trim()); });
      else if (h && typeof h === 'object') Object.entries(h).forEach(([k, v]) => { headers[resolve(k)] = resolve(String(v ?? '')); });
      const hasCt = () => Object.keys(headers).some(k => k.toLowerCase() === 'content-type');
      let body = null;
      const b = r.body;
      if (b && typeof b === 'object') {
        if (b.mode === 'urlencoded') {
          const p = new URLSearchParams();
          (b.urlencoded || []).forEach(x => { if (x && x.key && !x.disabled) p.append(resolve(x.key), resolve(String(x.value ?? ''))); });
          body = p.toString();
          if (!hasCt()) headers['Content-Type'] = 'application/x-www-form-urlencoded';
        } else if (b.mode === 'formdata') {
          body = { kind: 'formdata', parts: (b.formdata || []).filter(x => x && x.key && !x.disabled).map(x => ({ key: resolve(x.key), value: resolve(String(x.value ?? '')), type: 'text' })) };
        } else if (b.raw !== undefined) {
          body = typeof b.raw === 'string' ? resolve(b.raw) : JSON.stringify(b.raw);
          if (!hasCt() && /^\s*[{[]/.test(body)) headers['Content-Type'] = 'application/json';
        }
      } else if (typeof b === 'string') body = resolve(b);
      return { url, method: String(r.method || 'GET').toUpperCase(), headers, body };
    }

    async function run(script, ctx, runId) {
      const ops = [];
      const logs = [];
      const tests = [];
      const env = { ...(ctx.env || {}) };
      const globals = { ...(ctx.globals || {}) };
      const cvars = { ...(ctx.collectionVars || {}) };
      const con = {
        log: (...a) => logs.push({ t: 'log', m: fmt(a) }),
        error: (...a) => logs.push({ t: 'error', m: fmt(a) }),
        warn: (...a) => logs.push({ t: 'warn', m: fmt(a) }),
        info: (...a) => logs.push({ t: 'info', m: fmt(a) })
      };
      const op = (name, k, v) => ops.push([name, String(k), toPlain(v)]);
      const lookup = k => (env[k] !== undefined ? env[k] : globals[k] !== undefined ? globals[k] : cvars[k]);
      const resolve = s => String(s ?? '').replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (m, k) => { const v = lookup(k); return v === undefined ? m : String(v); });
      let error = null;
      const outstanding = new Set();
      const pm = {
        variables: {
          set: (k, v) => { env[k] = v; globals[k] = v; op('vset', k, v); },
          get: k => lookup(k),
          has: k => lookup(k) !== undefined,
          toObject: () => ({ ...cvars, ...globals, ...env }),
          unset: k => { delete env[k]; delete globals[k]; op('vunset', k); },
          replaceIn: resolve
        },
        environment: {
          set: (k, v) => { env[k] = v; op('eset', k, v); },
          get: k => env[k],
          has: k => env[k] !== undefined,
          toObject: () => ({ ...env }),
          unset: k => { delete env[k]; op('eunset', k); }
        },
        globals: {
          set: (k, v) => { globals[k] = v; op('gset', k, v); },
          get: k => globals[k],
          has: k => globals[k] !== undefined,
          toObject: () => ({ ...globals }),
          unset: k => { delete globals[k]; op('gunset', k); }
        },
        // Runtime values live with the globals; the collection file's variables are the initial values.
        collectionVariables: {
          get: k => (globals[k] !== undefined ? globals[k] : cvars[k]),
          set: (k, v) => { globals[k] = v; op('gset', k, v); },
          has: k => globals[k] !== undefined || cvars[k] !== undefined,
          toObject: () => ({ ...cvars, ...globals }),
          unset: k => { delete globals[k]; op('gunset', k); }
        },
        info: { requestName: ctx.requestName || '' },
        response: null,
        test: null,
        expect: v => mkExp(v),
        sendRequest: (req, cb) => {
          const p = new Promise((resolveP, rejectP) => {
            const reqId = ++httpSeq;
            pendingHttp.set(reqId, { resolve: resolveP, reject: rejectP });
            postMessage({ type: 'http', runId, reqId, request: normRequest(req, resolve) });
          }).then(mkResponse);
          const tracked = p.then(
            res => { if (typeof cb === 'function') cb(null, res); },
            err => { if (typeof cb === 'function') cb(err, null); else logs.push({ t: 'error', m: 'pm.sendRequest: ' + err.message }); }
          ).catch(e => { error = error || (e && e.message) || String(e); });
          outstanding.add(tracked);
          tracked.finally(() => outstanding.delete(tracked));
          p.catch(() => {});
          return p;
        }
      };
      pm.test = (n, fn) => { try { fn(); tests.push({ n: String(n), ok: true }); } catch (e) { tests.push({ n: String(n), ok: false, e: e && e.message }); } };
      if (ctx.response) pm.response = mkResponse(ctx.response);
      try {
        await new AsyncFunction('pm', 'console', script)(pm, con);
        // Callback-style pm.sendRequest calls may still be running (and may start more).
        while (outstanding.size) await Promise.allSettled([...outstanding]);
      } catch (e) {
        error = (e && e.message) || String(e);
      }
      return { ops, logs, tests, error };
    }

    self.onmessage = async ev => {
      const d = ev.data || {};
      if (d.type === 'ping') { postMessage({ type: 'pong' }); return; }
      if (d.type === 'http-result') {
        const p = pendingHttp.get(d.reqId);
        if (!p) return;
        pendingHttp.delete(d.reqId);
        if (d.error) p.reject(new Error(d.error)); else p.resolve(d.res);
        return;
      }
      if (d.type === 'run') {
        const res = await run(String(d.script || ''), d.ctx || {}, d.runId);
        postMessage({ type: 'result', runId: d.runId, ...res });
      }
    };
  }

  const workerUrl = URL.createObjectURL(new Blob([`(${workerMain.toString()})()`], { type: 'text/javascript' }));
  const active = new Map(); // runId -> busy limit (ms)
  let worker = null;
  let lastPong = Date.now();

  function spawn() {
    worker = new Worker(workerUrl);
    lastPong = Date.now();
    worker.onmessage = ev => {
      const d = ev.data || {};
      if (d.type === 'pong') { lastPong = Date.now(); return; }
      if (d.type === 'http') { if (active.has(d.runId)) window.parent.postMessage({ type: 'http', runId: d.runId, reqId: d.reqId, request: d.request }, '*'); return; }
      if (d.type === 'result') {
        active.delete(d.runId);
        window.parent.postMessage({ runId: d.runId, ops: d.ops, logs: d.logs, tests: d.tests, error: d.error }, '*');
      }
    };
  }

  // Watchdog: a worker that stops answering pings is stuck in synchronous code -> terminate and restart it.
  setInterval(() => {
    if (!active.size) { lastPong = Date.now(); return; }
    worker.postMessage({ type: 'ping' });
    const limit = Math.max(...active.values());
    if (Date.now() - lastPong <= limit) return;
    worker.terminate();
    const ids = [...active.keys()];
    active.clear();
    spawn();
    ids.forEach(runId => window.parent.postMessage({ runId, ops: [], logs: [], tests: [], error: `Script stopped: busy for more than ${Math.round(limit / 1000)}s (endless loop?)` }, '*'));
  }, 250);

  window.addEventListener('message', ev => {
    if (ev.source !== window.parent) return;
    const d = ev.data || {};
    if (d.type === 'http-result') { worker.postMessage(d); return; }
    if (!d.runId) return;
    if (!active.size) lastPong = Date.now();
    active.set(d.runId, Math.max(1000, Number(d.ctx && d.ctx.timeoutMs) || 15000));
    worker.postMessage({ type: 'run', runId: d.runId, script: String(d.script || ''), ctx: d.ctx || {} });
  });
  spawn();
  window.parent.postMessage({ type: 'sandbox-ready' }, '*');
})();
