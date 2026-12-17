'use strict';
// Parses a curl command line (bash, Windows cmd or PowerShell style, e.g. "Copy as cURL" from a browser)
// into a NovaPulse request. Pure module: no Electron dependencies (unit-testable).

const looksLikeCurl = text => /^\s*curl(\.exe)?\s/i.test(String(text || ''));

/** Splits a command line into arguments, honouring quotes, $'...' strings, escapes and line continuations. */
function tokenize(cmd) {
  let s = String(cmd).replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ').replace(/`\r?\n/g, ' ');
  // Windows cmd ("Copy as cURL (cmd)"): ^ escapes the next character, then quotes follow C-runtime rules.
  const win = /\^"/.test(s);
  if (win) s = s.replace(/\^(.)/g, '$1');
  const out = [];
  let cur = null;
  const push = ch => { cur = (cur ?? '') + ch; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) { if (cur !== null) { out.push(cur); cur = null; } continue; }
    if (!win && c === '$' && s[i + 1] === "'") {
      // ANSI-C quoting: $'line1\nline2'
      cur = cur ?? '';
      for (i += 2; i < s.length && s[i] !== "'"; i++) {
        if (s[i] === '\\' && i + 1 < s.length) {
          const n = s[++i];
          cur += { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '0': '\0' }[n] ?? '\\' + n;
        } else cur += s[i];
      }
      continue;
    }
    if (!win && c === "'") {
      cur = cur ?? '';
      for (i++; i < s.length && s[i] !== "'"; i++) cur += s[i];
      continue;
    }
    if (c === '"') {
      cur = cur ?? '';
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && (win ? s[i + 1] === '"' : '"\\$`'.includes(s[i + 1]))) { cur += s[++i]; continue; }
        cur += s[i];
      }
      continue;
    }
    if (c === '\\' && i + 1 < s.length && (!win || s[i + 1] === '"')) { push(s[++i]); continue; }
    push(c);
  }
  if (cur !== null) out.push(cur);
  return out;
}

// Flags whose value we don't use but must skip.
const IGNORED_VALUE_FLAGS = new Set(['-o', '--output', '-m', '--max-time', '--connect-timeout', '-x', '--proxy', '-w', '--write-out',
  '-c', '--cookie-jar', '-T', '--upload-file', '-r', '--range', '-y', '--speed-time', '-Y', '--speed-limit', '--retry', '--cacert',
  '--cert', '-E', '--key', '--resolve', '--interface', '--limit-rate', '-K', '--config', '--max-redirs', '--proto', '--ciphers']);

const decode = v => { try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch { return v; } };
const splitPairs = s => s.split('&').filter(Boolean).map(p => {
  const i = p.indexOf('=');
  return i === -1 ? { key: decode(p), value: '', enabled: true } : { key: decode(p.slice(0, i)), value: decode(p.slice(i + 1)), enabled: true };
});

function parseCurl(text) {
  const args = tokenize(text);
  if (!args.length || !/^curl(\.exe)?$/i.test(args[0])) throw new Error('Not a curl command');
  let method = '';
  let url = '';
  let head = false;
  let getMode = false;
  let user = null;
  const headers = [];
  const data = [];
  const urlencoded = [];
  const form = [];
  const takeValue = (i, a, flag) => (a.length > flag.length && !a.startsWith('--') ? [a.slice(flag.length), i] : [args[i + 1] ?? '', i + 1]);

  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    const short = a.startsWith('-') && !a.startsWith('--') ? a.slice(0, 2) : a;
    let v;
    if (short === '-X' || a === '--request') { [v, i] = takeValue(i, a, '-X'); method = v.toUpperCase(); }
    else if (short === '-H' || a === '--header') {
      [v, i] = takeValue(i, a, '-H');
      const c = v.indexOf(':');
      if (c > 0) headers.push({ key: v.slice(0, c).trim(), value: v.slice(c + 1).trim(), enabled: true });
    }
    else if (short === '-d' || ['--data', '--data-raw', '--data-binary', '--data-ascii', '--json'].includes(a)) {
      [v, i] = takeValue(i, a, '-d');
      data.push(v);
      if (a === '--json') {
        if (!headers.some(h => /^content-type$/i.test(h.key))) headers.push({ key: 'Content-Type', value: 'application/json', enabled: true });
        if (!headers.some(h => /^accept$/i.test(h.key))) headers.push({ key: 'Accept', value: 'application/json', enabled: true });
      }
    }
    else if (a === '--data-urlencode') {
      v = args[++i] ?? '';
      const e = v.indexOf('=');
      urlencoded.push(e === -1 ? { key: v, value: '', enabled: true } : { key: v.slice(0, e), value: v.slice(e + 1), enabled: true });
    }
    else if (short === '-F' || a === '--form' || a === '--form-string') {
      [v, i] = takeValue(i, a, '-F');
      const e = v.indexOf('=');
      if (e <= 0) continue;
      const key = v.slice(0, e);
      const val = v.slice(e + 1);
      if (a !== '--form-string' && val.startsWith('@')) form.push({ key, value: val.slice(1).split(';')[0].replace(/^"|"$/g, ''), type: 'file', enabled: true });
      else form.push({ key, value: val, type: 'text', enabled: true });
    }
    else if (short === '-u' || a === '--user') { [v, i] = takeValue(i, a, '-u'); const c = v.indexOf(':'); user = c === -1 ? [v, ''] : [v.slice(0, c), v.slice(c + 1)]; }
    else if (short === '-A' || a === '--user-agent') { [v, i] = takeValue(i, a, '-A'); headers.push({ key: 'User-Agent', value: v, enabled: true }); }
    else if (short === '-e' || a === '--referer') { [v, i] = takeValue(i, a, '-e'); headers.push({ key: 'Referer', value: v, enabled: true }); }
    else if (short === '-b' || a === '--cookie') { [v, i] = takeValue(i, a, '-b'); if (v.includes('=')) headers.push({ key: 'Cookie', value: v, enabled: true }); }
    else if (a === '-I' || a === '--head') head = true;
    else if (a === '-G' || a === '--get') getMode = true;
    else if (a === '--url') url = args[++i] ?? '';
    else if (IGNORED_VALUE_FLAGS.has(a)) i++;
    else if (a.startsWith('-')) { /* boolean flag (-s, -L, -k, --compressed, ...) */ }
    else if (!url) url = a;
  }
  if (!url) throw new Error('curl command has no URL');

  const qi = url.indexOf('?');
  const params = qi === -1 ? [] : splitPairs(url.slice(qi + 1));
  if (qi !== -1) url = url.slice(0, qi);
  if (getMode) { data.forEach(d => params.push(...splitPairs(d))); data.length = 0; }

  const body = { type: 'none', json: '', raw: '', formData: [], urlEncoded: [] };
  const ct = (headers.find(h => /^content-type$/i.test(h.key)) || {}).value || '';
  if (form.length) body.type = 'form-data', body.formData = form;
  else if (urlencoded.length) body.type = 'x-www-form-urlencoded', body.urlEncoded = [...urlencoded, ...data.flatMap(splitPairs)];
  else if (data.length) {
    const joined = data.join('&');
    if (/json/i.test(ct) || /^\s*[{[]/.test(joined)) { body.type = 'json'; body.json = joined; }
    else if (/x-www-form-urlencoded/i.test(ct) || (!ct && /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(joined))) { body.type = 'x-www-form-urlencoded'; body.urlEncoded = splitPairs(joined); }
    else { body.type = 'raw'; body.raw = joined; }
  }
  if (!method) method = head ? 'HEAD' : body.type !== 'none' ? 'POST' : 'GET';

  const auth = { type: 'none', bearer: '', prefix: 'Bearer', headerName: 'Authorization', basicUser: '', basicPass: '', akN: '', akV: '', akI: 'header' };
  if (user) { auth.type = 'basic'; auth.basicUser = user[0]; auth.basicPass = user[1]; }

  let name = url;
  try { const u = new URL(/^[a-z]+:\/\//i.test(url) ? url : 'http://' + url); name = u.pathname && u.pathname !== '/' ? u.pathname : u.host; } catch { /* keep raw */ }
  return { name: `${method} ${name}`, method, url, params, headers, body, auth };
}

module.exports = { parseCurl, looksLikeCurl, tokenize };
