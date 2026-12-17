'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const postman = require('../../src/main/postman');

const REAL_DIR = process.env.NOVAPULSE_REAL_API_DIR || 'C:\\Users\\debmalya_dutta\\Downloads\\API Test';

function sampleRequest(over = {}) {
  return {
    id: 'id_req1', name: 'Req', method: 'POST', url: 'http://localhost:8040/x?inline=1',
    params: [{ key: 'a', value: '1', enabled: true }, { key: 'b', value: '2', enabled: false }],
    pathVars: [],
    headers: [{ key: 'H', value: 'v "quoted"', enabled: true }],
    body: { type: 'json', json: '{"k":"{{v}}"}', raw: 'leftover raw', formData: [{ key: 'f', value: 'C:\\tmp\\a.txt', type: 'file', enabled: true }], urlEncoded: [] },
    auth: { type: 'bearer', bearer: '{{TOKEN}}', prefix: 'ZenApiKey', headerName: 'X-Auth', basicUser: 'u', basicPass: '', akN: '', akV: '', akI: 'header' },
    preScript: 'pm.variables.set("a", 1);\nconsole.log(2);', testScript: 'pm.test("ok", () => {});',
    mcpCfg: { method: 'tools/call', params: '{}', custom: '' },
    ...over
  };
}

test('request round-trips losslessly through Postman format', () => {
  const col = { id: 'id_col', name: 'My Coll', items: [{ id: 'id_f', name: 'Folder', items: [sampleRequest()] }] };
  const pm = postman.toPostman(col);
  const back = postman.fromPostman(JSON.parse(JSON.stringify(pm)), { seed: 'x' });
  assert.deepStrictEqual(back.items[0].items[0], sampleRequest());
  assert.strictEqual(back.id, 'id_col');
  assert.strictEqual(back.items[0].id, 'id_f');
});

test('Postman fields are standard and importable', () => {
  const pm = postman.toPostman({ id: 'c', name: 'C', items: [sampleRequest()] });
  const req = pm.item[0].request;
  assert.strictEqual(pm.info.schema, postman.SCHEMA);
  assert.strictEqual(req.url.raw, 'http://localhost:8040/x?inline=1&a=1');
  assert.deepStrictEqual(req.url.query, [{ key: 'a', value: '1', disabled: false }, { key: 'b', value: '2', disabled: true }]);
  assert.deepStrictEqual(req.auth, { type: 'bearer', bearer: [{ key: 'token', value: '{{TOKEN}}', type: 'string' }] });
  assert.strictEqual(req.body.mode, 'raw');
  assert.strictEqual(req.body.options.raw.language, 'json');
  assert.strictEqual(pm.item[0].event[0].listen, 'prerequest');
  assert.deepStrictEqual(pm.item[0]._novapulse.auth, { prefix: 'ZenApiKey', headerName: 'X-Auth', basicUser: 'u' });
});

test('MCP/SSE methods map to POST/GET with extension', () => {
  const r = sampleRequest({ method: 'MCP', mcpCfg: { method: 'tools/list', params: '{"a":1}', custom: '' } });
  const pm = postman.toPostman({ id: 'c', name: 'C', items: [r] });
  assert.strictEqual(pm.item[0].request.method, 'POST');
  assert.strictEqual(pm.item[0]._novapulse.method, 'MCP');
  const back = postman.fromPostman(pm, { seed: 's' });
  assert.strictEqual(back.items[0].method, 'MCP');
  assert.deepStrictEqual(back.items[0].mcpCfg, { method: 'tools/list', params: '{"a":1}', custom: '' });
});

test('body type None keeps content as disabled body', () => {
  const r = sampleRequest({ body: { type: 'none', json: '{"x":1}', raw: '', formData: [], urlEncoded: [{ key: 'k', value: 'v', enabled: true }] } });
  const pm = postman.toPostman({ id: 'c', name: 'C', items: [r] });
  assert.strictEqual(pm.item[0].request.body.disabled, true);
  const back = postman.fromPostman(pm, { seed: 's' });
  assert.deepStrictEqual(back.items[0].body, r.body);
});

test('external edits to Postman fields win over _novapulse hints', () => {
  const pm = postman.toPostman({ id: 'c', name: 'C', items: [sampleRequest()] });
  pm.item[0].request.url.raw = 'http://other/y?a=9';
  pm.item[0].request.url.query = [{ key: 'a', value: '9' }];
  const back = postman.fromPostman(pm, { seed: 's' });
  assert.strictEqual(back.items[0].url, 'http://other/y');
  assert.deepStrictEqual(back.items[0].params, [{ key: 'a', value: '9', enabled: true }]);
});

test('unknown Postman data is preserved (descriptions, responses, oauth2, folder auth)', () => {
  const src = {
    info: { _postman_id: 'abc', name: 'X', schema: postman.SCHEMA, description: 'col desc', _exporter_id: '1' },
    item: [{ name: 'F', auth: { type: 'noauth' }, description: 'fd', item: [{
      name: 'R', protocolProfileBehavior: { disableBodyPruning: true },
      request: { method: 'GET', header: [], url: { raw: 'http://h/p', variable: [{ key: 'id' }] }, auth: { type: 'oauth2', oauth2: [{ key: 'x', value: 'y' }] }, description: 'rd' },
      response: [{ name: 'example' }]
    }] }],
    variable: [{ key: 'v', value: '1' }]
  };
  const col = postman.fromPostman(src, { seed: 's' });
  const out = postman.toPostman(JSON.parse(JSON.stringify(col)));
  assert.deepStrictEqual(out.info, { _postman_id: 'abc', name: 'X', schema: postman.SCHEMA, description: 'col desc', _exporter_id: '1' });
  assert.deepStrictEqual(out.variable, src.variable);
  assert.strictEqual(out.item[0].description, 'fd');
  const r = out.item[0].item[0];
  assert.deepStrictEqual(r.request.auth, src.item[0].item[0].request.auth);
  assert.deepStrictEqual(r.response, [{ name: 'example' }]);
  assert.deepStrictEqual(r.request.url.variable, [{ key: 'id' }]);
  assert.strictEqual(r.request.description, 'rd');
  assert.deepStrictEqual(r.protocolProfileBehavior, { disableBodyPruning: true });
});

test('deterministic ids for files without ids, sanitised unsafe ids', () => {
  const src = { info: { name: 'X' }, item: [{ name: 'a', request: { url: 'http://x' } }, { id: "bad'); alert(1)//", name: 'b', request: { url: 'http://y' } }] };
  const a = postman.fromPostman(src, { seed: 'file.json' });
  const b = postman.fromPostman(src, { seed: 'file.json' });
  assert.strictEqual(a.items[0].id, b.items[0].id);
  assert.match(a.items[1].id, /^np_[0-9a-f]{16}$/);
});

test('workspace (localStorage np31) import normalises collections', () => {
  const ws = { collections: [{ id: 'id_1', name: 'W', items: [sampleRequest()] }, sampleRequest({ id: 'loose' })], environments: [{ name: 'Dev', variables: { a: 1 } }], globals: { g: 1 }, globalHeaders: [{ key: 'X', value: 'y', enabled: true, scope: 'all' }] };
  const r = postman.convertImport(JSON.stringify(ws));
  assert.strictEqual(r.kind, 'workspace');
  assert.strictEqual(r.collections.length, 2);
  assert.strictEqual(r.collections[0].id, 'id_1');
  assert.strictEqual(r.collections[1].name, 'Imported Requests');
  assert.strictEqual(r.environments[0].name, 'Dev');
});

test('real API-details collection files load and re-serialise without losing requests', { skip: !fs.existsSync(REAL_DIR) }, () => {
  for (const f of fs.readdirSync(REAL_DIR).filter(n => n.endsWith('.json'))) {
    const json = JSON.parse(fs.readFileSync(path.join(REAL_DIR, f), 'utf8'));
    const col = postman.fromPostman(json, { seed: f.toLowerCase() });
    const again = postman.fromPostman(JSON.parse(postman.serialize(col)), { seed: f.toLowerCase() });
    assert.deepStrictEqual(again, col, f);
    const count = items => items.reduce((n, i) => n + (i.items ? count(i.items) : 1), 0);
    const countPm = items => items.reduce((n, i) => n + (i.item ? countPm(i.item) : 1), 0);
    assert.strictEqual(count(col.items), countPm(json.item), f);
  }
});

test('CollectionStore: no writes when unchanged, writes/renames/trashes on change, never touches foreign files', async () => {
  const { CollectionStore } = require('../../src/main/collections-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-store-'));
  const original = JSON.stringify({ info: { _postman_id: 'c1', name: 'First Coll', schema: postman.SCHEMA }, item: [{ name: 'r', request: { method: 'GET', header: [], url: { raw: 'http://a' } }, response: [] }] }, null, 2);
  fs.writeFileSync(path.join(dir, 'First_Coll.json'), original);
  fs.writeFileSync(path.join(dir, 'broken.json'), '{not json');
  const trashed = [];
  const store = new CollectionStore({ trash: async p => { trashed.push(path.basename(p)); fs.rmSync(p); } });
  store.setDir(dir);
  const res = await store.loadAll();
  assert.strictEqual(res.collections.length, 1);
  assert.deepStrictEqual(res.errors.map(e => e.file), ['broken.json']);

  const cols = JSON.parse(JSON.stringify(res.collections));
  let r = await store.saveAll(cols);
  assert.deepStrictEqual(r.written, []);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'First_Coll.json'), 'utf8'), original);

  cols[0].name = 'Renamed Coll';
  cols[0].items.push({ id: 'id_new', name: 'New', method: 'GET', url: 'http://b', params: [], headers: [], body: { type: 'none' }, auth: { type: 'none' }, preScript: '', testScript: '' });
  cols.push({ id: 'id_c2', name: 'broken', items: [] });
  r = await store.saveAll(cols);
  assert.ok(fs.existsSync(path.join(dir, 'Renamed_Coll.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'First_Coll.json')));
  assert.strictEqual(r.files.id_c2, 'broken_2.json');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'broken.json'), 'utf8'), '{not json');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'Renamed_Coll.json'), 'utf8'));
  assert.strictEqual(saved.item.length, 2);

  cols.forEach(c => { c._file = r.files[c.id]; });
  r = await store.saveAll(cols.slice(0, 1));
  assert.deepStrictEqual(trashed, ['broken_2.json']);

  r = await store.saveAll([]);
  assert.ok(fs.existsSync(path.join(dir, 'Renamed_Coll.json')), 'empty list must never wipe files');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CollectionStore: a file edited elsewhere is not overwritten unless forced', async () => {
  const { CollectionStore } = require('../../src/main/collections-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-conflict-'));
  const file = path.join(dir, 'C.json');
  fs.writeFileSync(file, JSON.stringify({ info: { _postman_id: 'c1', name: 'C', schema: postman.SCHEMA }, item: [] }, null, 2));
  const store = new CollectionStore({ trash: async () => {} });
  store.setDir(dir);
  const cols = (await store.loadAll()).collections;
  const external = JSON.stringify({ info: { _postman_id: 'c1', name: 'C', schema: postman.SCHEMA }, item: [{ name: 'ext', request: { url: 'http://e' } }] }, null, 2);
  fs.writeFileSync(file, external);
  cols[0].items.push({ id: 'id_mine', name: 'mine', method: 'GET', url: 'http://m', params: [], headers: [], body: { type: 'none' }, auth: { type: 'inherit' } });
  let r = await store.saveAll(cols);
  assert.deepStrictEqual(r.conflicts.map(c => c.file), ['C.json']);
  assert.deepStrictEqual(r.written, []);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), external);
  r = await store.saveAll(cols, { force: ['C.json'] });
  assert.deepStrictEqual(r.written, ['C.json']);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).item[0].name, 'mine');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('auth: missing = inherit, noauth = none; folder auth/scripts/variables are editable and lossless', () => {
  const src = {
    info: { _postman_id: 'c', name: 'C', schema: postman.SCHEMA },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{T}}', type: 'string' }] },
    variable: [{ key: 'base', value: 'http://h', type: 'string' }],
    event: [{ listen: 'prerequest', script: { exec: ['console.log(1)'], type: 'text/javascript' } }],
    item: [
      { name: 'F', item: [
        { name: 'inherit', request: { method: 'GET', url: 'http://h' } },
        { name: 'none', request: { method: 'GET', url: 'http://h', auth: { type: 'noauth' } } }
      ] }
    ]
  };
  const col = postman.fromPostman(src, { seed: 's' });
  assert.strictEqual(col.items[0].items[0].auth.type, 'inherit');
  assert.strictEqual(col.items[0].items[1].auth.type, 'none');
  assert.strictEqual(col.auth.type, 'bearer');
  assert.strictEqual(col.preScript, 'console.log(1)');
  assert.deepStrictEqual(col.vars, [{ key: 'base', value: 'http://h', enabled: true }]);
  // Unchanged -> identical Postman data.
  const out = postman.toPostman(col);
  assert.deepStrictEqual(out.auth, src.auth);
  assert.deepStrictEqual(out.variable, src.variable);
  assert.deepStrictEqual(out.event, src.event);
  assert.strictEqual(out.item[0].item[0].request.auth, undefined);
  assert.deepStrictEqual(out.item[0].item[1].request.auth, { type: 'noauth' });
  // Edited folder settings are written in standard Postman fields.
  col.items[0].auth = { type: 'bearer', bearer: 'x', prefix: 'ZenApiKey', headerName: 'Authorization' };
  col.items[0].testScript = 'pm.test("t",()=>{})';
  col.vars = [{ key: 'base', value: 'http://other', enabled: true }, { key: 'off', value: '1', enabled: false }];
  const out2 = postman.toPostman(col);
  assert.deepStrictEqual(out2.item[0].auth, { type: 'bearer', bearer: [{ key: 'token', value: 'x', type: 'string' }] });
  assert.deepStrictEqual(out2.item[0]._novapulse, { auth: { prefix: 'ZenApiKey' } });
  assert.deepStrictEqual(out2.item[0].event, [{ listen: 'test', script: { type: 'text/javascript', exec: ['pm.test("t",()=>{})'] } }]);
  assert.deepStrictEqual(out2.variable, [{ key: 'base', value: 'http://other', type: 'string' }, { key: 'off', value: '1', disabled: true }]);
  const back = postman.fromPostman(JSON.parse(JSON.stringify(out2)), { seed: 's' });
  assert.strictEqual(back.items[0].auth.prefix, 'ZenApiKey');
  assert.strictEqual(back.items[0].testScript, 'pm.test("t",()=>{})');
});

test('path variables round-trip and keep extra Postman fields', () => {
  const src = { info: { name: 'C' }, item: [{ name: 'r', request: { method: 'GET', url: { raw: 'http://h/users/:id', variable: [{ key: 'id', value: '1', description: 'user id' }] } } }] };
  const col = postman.fromPostman(src, { seed: 's' });
  assert.deepStrictEqual(col.items[0].pathVars, [{ key: 'id', value: '1' }]);
  col.items[0].pathVars[0].value = '42';
  assert.deepStrictEqual(postman.toPostman(col).item[0].request.url.variable, [{ key: 'id', value: '42', description: 'user id' }]);
});

test('Postman environment import/export and globals', () => {
  const env = postman.toPostmanEnvironment('Dev', { a: '1', b: 2 });
  assert.strictEqual(env._postman_variable_scope, 'environment');
  assert.deepStrictEqual(env.values.map(v => [v.key, v.value]), [['a', '1'], ['b', '2']]);
  env.values.push({ key: 'off', value: 'x', enabled: false });
  const r = postman.convertImport(JSON.stringify(env));
  assert.deepStrictEqual(r, { kind: 'environment', name: 'Dev', scope: 'environment', variables: { a: '1', b: '2' } });
  const g = postman.convertImport(JSON.stringify({ name: 'Globals', values: [{ key: 'g', value: 'v', enabled: true }], _postman_variable_scope: 'globals' }));
  assert.strictEqual(g.scope, 'globals');
});

test('curl commands are parsed (bash, cmd, $\'...\', form, basic auth, urlencoded)', () => {
  const { parseCurl } = require('../../src/main/curl');
  let r = parseCurl(`curl 'https://api.example.com/v1/users?page=2&q=a%20b' \\\n  -H 'Authorization: Bearer abc' \\\n  -H 'Content-Type: application/json' \\\n  --data-raw '{"name":"x"}' --compressed`);
  assert.strictEqual(r.method, 'POST');
  assert.strictEqual(r.url, 'https://api.example.com/v1/users');
  assert.deepStrictEqual(r.params, [{ key: 'page', value: '2', enabled: true }, { key: 'q', value: 'a b', enabled: true }]);
  assert.strictEqual(r.headers[0].value, 'Bearer abc');
  assert.strictEqual(r.body.type, 'json');
  assert.strictEqual(r.body.json, '{"name":"x"}');

  r = parseCurl('curl -X PUT -u admin:p@ss "http://localhost:8080/items/1" -d "a=1&b=two"');
  assert.strictEqual(r.method, 'PUT');
  assert.deepStrictEqual([r.auth.type, r.auth.basicUser, r.auth.basicPass], ['basic', 'admin', 'p@ss']);
  assert.strictEqual(r.body.type, 'x-www-form-urlencoded');
  assert.deepStrictEqual(r.body.urlEncoded.map(f => f.value), ['1', 'two']);

  r = parseCurl(`curl http://h/upload -F 'file=@C:\\tmp\\a.txt;type=text/plain' -F name=joe`);
  assert.strictEqual(r.body.type, 'form-data');
  assert.deepStrictEqual(r.body.formData, [{ key: 'file', value: 'C:\\tmp\\a.txt', type: 'file', enabled: true }, { key: 'name', value: 'joe', type: 'text', enabled: true }]);

  r = parseCurl(`curl $'http://h/x' --data-raw $'line1\\nline2'`);
  assert.strictEqual(r.body.raw, 'line1\nline2');

  r = parseCurl('curl ^"http://h/a^" -H ^"X-A: ^\\^"q^\\^"^"');
  assert.strictEqual(r.url, 'http://h/a');
  assert.strictEqual(r.headers[0].value, '"q"');

  const viaImport = postman.convertImport('curl -I https://h/ping');
  assert.strictEqual(viaImport.kind, 'curl');
  assert.strictEqual(viaImport.request.method, 'HEAD');
});
