'use strict';
// End-to-end smoke test: launches the real app against a TEMP COPY of the API-details folder
// and a local test server, drives the UI through executeJavaScript, and verifies files on disk.
// Run: npm run test:e2e
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { app } = require('electron');

const REAL_DIR = process.env.NOVAPULSE_REAL_API_DIR || 'C:\\Users\\debmalya_dutta\\Downloads\\API Test';
const tmp = path.join(__dirname, '.tmp', `run-${Date.now()}`);
const apiDir = path.join(tmp, 'api');
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(apiDir, { recursive: true });
fs.mkdirSync(downloads, { recursive: true });
const originals = {};
if (fs.existsSync(REAL_DIR)) {
  for (const f of fs.readdirSync(REAL_DIR).filter(n => n.endsWith('.json'))) {
    fs.copyFileSync(path.join(REAL_DIR, f), path.join(apiDir, f));
    originals[f] = fs.readFileSync(path.join(apiDir, f), 'utf8');
  }
} else {
  fs.writeFileSync(path.join(apiDir, 'My_Workspace.json'), JSON.stringify({ info: { _postman_id: 'id_ws', name: 'My Workspace', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] }, null, 2));
  originals['My_Workspace.json'] = fs.readFileSync(path.join(apiDir, 'My_Workspace.json'), 'utf8');
}
fs.writeFileSync(path.join(apiDir, 'broken.json'), '{ this is not json');
const uploadFile = path.join(tmp, 'upload.txt');
fs.writeFileSync(uploadFile, 'UPLOAD-CONTENT-123');
const cfgFile = path.join(tmp, 'novapulse.config.json');
fs.writeFileSync(cfgFile, JSON.stringify({ apiDetailsDir: apiDir, dataDir: path.join(tmp, 'data'), watchApiDir: true, requestTimeoutMs: 3000 }, null, 2));
process.env.NOVAPULSE_CONFIG = cfgFile;
app.setPath('userData', path.join(tmp, 'userdata'));
app.setPath('downloads', downloads);
app.on('will-quit', e => e.preventDefault()); // the harness calls app.exit() itself

// ---------------------------------------------------------------- local test server
let legacySseRes = null;
const server = http.createServer((req, res) => {
  let body = [];
  req.on('data', c => body.push(c));
  req.on('end', () => {
    body = Buffer.concat(body);
    const u = new URL(req.url, 'http://x');
    const json = (o, status = 200, extra = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...extra }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/echo' || u.pathname.startsWith('/echo/')) return json({ method: req.method, url: req.url, headers: req.headers, body: body.toString() });
    if (u.pathname === '/big') return json(Array.from({ length: 30000 }, (_, i) => ({ id: i, name: 'item-' + i, tag: i === 29999 ? 'needle' : 'x' })));
    if (u.pathname === '/upload') return json({ contentType: req.headers['content-type'], hasFile: body.includes('UPLOAD-CONTENT-123'), hasFilename: body.includes('filename="upload.txt"'), hasText: body.includes('text-value') });
    if (u.pathname === '/bin') { res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="data.zip"' }); return res.end(Buffer.from([0x50, 0x4b, 3, 4, 1, 2, 3])); }
    if (u.pathname === '/slow') { setTimeout(() => json({ slow: true }), Number(u.searchParams.get('ms') || 4000)); return; }
    if (u.pathname === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`data: {"n":1,"auth":${JSON.stringify(req.headers['x-global'] || '')}}\n\n`);
      setTimeout(() => res.write('event: tick\ndata: {"n":2}\n\n'), 50);
      setTimeout(() => { res.write('data: plain text\r\n\r\n'); res.end(); }, 100);
      return;
    }
    const rpc = msg => {
      if (msg.method === 'initialize') return { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'TestMCP', version: '1.0' }, capabilities: { tools: {} } } };
      if (msg.method === 'tools/list') return { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: '<img src=x onerror="window.__xss=1">', inputSchema: { properties: { text: { type: 'string' }, mode: { enum: ['a', '<b>'] } }, required: ['text'] } }] } };
      if (msg.method === 'tools/call') return { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + msg.params.arguments.text }] } };
      return null;
    };
    if (u.pathname === '/mcp' && req.method === 'POST') {
      const msg = JSON.parse(body.toString());
      const out = rpc(msg);
      if (!out) { res.writeHead(202); return res.end(); }
      if (msg.method === 'tools/call') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'sess-1' }); return res.end(`event: message\ndata: ${JSON.stringify(out)}\n\n`); }
      return json(out, 200, { 'Mcp-Session-Id': 'sess-1' });
    }
    if (u.pathname === '/mcp-sse' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: endpoint\ndata: /mcp-sse/msg?sid=1\n\n');
      legacySseRes = res;
      return;
    }
    if (u.pathname === '/mcp-sse/msg' && req.method === 'POST') {
      const out = rpc(JSON.parse(body.toString()));
      res.writeHead(202); res.end();
      if (out && legacySseRes) legacySseRes.write(`event: message\ndata: ${JSON.stringify(out)}\n\n`);
      return;
    }
    res.writeHead(404); res.end('nope');
  });
});

// ---------------------------------------------------------------- harness
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + JSON.stringify(detail)}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const main = require('../../src/main/main.js');
  await app.whenReady();
  let win;
  for (let i = 0; i < 100 && !(win = main.getMainWindow()); i++) await sleep(100);
  const exec = js => win.webContents.executeJavaScript(`(async()=>{${js}})()`);
  const waitFor = async (js, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await exec(`return !!(${js})`).catch(() => false)) return true; await sleep(100); } return false; };
  const fileText = f => fs.readFileSync(path.join(apiDir, f), 'utf8');

  check('app boots', await waitFor('window.__npReady', 15000));
  const boot = await exec(`return {names:S.collections.map(c=>c.name),files:S.collections.map(c=>c._file),count:cntR(S.collections),errors:lastLoad.errors.map(e=>e.file),fonts:document.fonts.check('12px "Figtree"'),icons:document.fonts.check('20px "Material Symbols Outlined"'),tw:getComputedStyle(document.body).backgroundColor,hidden:getComputedStyle($('dlgModal')).display}`);
  check('collections loaded from API folder', boot.files.length === Object.keys(originals).length, boot);
  if (originals['ECLIPSE_GUI.json']) {
    const countPm = items => items.reduce((n, i) => n + (Array.isArray(i.item) ? countPm(i.item) : 1), 0);
    const expected = Object.values(originals).reduce((n, t) => n + countPm(JSON.parse(t).item || []), 0);
    check(`all ${expected} requests in the API folder loaded`, boot.count === expected, boot.count);
  }
  check('unparseable file reported, not loaded', boot.errors.includes('broken.json'), boot.errors);
  check('tokens, tailwind + fonts offline', boot.tw !== 'rgba(0, 0, 0, 0)' && boot.hidden === 'none' && boot.fonts && boot.icons, boot);

  // Browsing requests must not rewrite files.
  await exec(`const ids=[];const w=i=>i.forEach(x=>x.items?w(x.items):ids.push(x.id));w(S.collections);ids.forEach(id=>loadR(id));await persistNow();`);
  await sleep(400);
  const firstDiff = () => {
    for (const [f, t] of Object.entries(originals)) {
      const now = fileText(f);
      if (now === t) continue;
      const a = t.split('\n'), b = now.split('\n');
      const i = a.findIndex((l, k) => l !== b[k]);
      return { file: f, line: i, was: a.slice(Math.max(0, i - 3), i + 4), now: b.slice(Math.max(0, i - 3), i + 4) };
    }
    return null;
  };
  check('browsing requests does not modify collection files', !firstDiff(), firstDiff());
  for (const f of Object.keys(originals)) fs.copyFileSync(path.join(apiDir, f), path.join(tmp, 'after-browse-' + f));
  check('broken.json untouched', fileText('broken.json') === '{ this is not json');

  // Full request: globals, pre-script var, sandbox isolation, auth prefix, params, JSON body, post-script tests.
  await exec(`
    S.globals.TOKEN='abc';S.globalHeaders.push({key:'X-Global',value:'g1',enabled:true,scope:'all'},{key:'X-EnvOnly',value:'e',enabled:true,scope:'env',envName:'Other'});
    addReq();
    $('mSel').value='POST';updMC();handleMC();$('urlInp').value='${base}/echo';
    $('pList').innerHTML='';addP('a','{{myVar}}',true);addP('off','x',false);
    document.querySelector('[name=bType][value=json]').checked=true;swBT();Ed.bj.setValue('{"v":"{{myVar}}","q":"say \\\\"hi\\\\""}');
    document.querySelector('[name=aType][value=bearer]').checked=true;swAT();setAuthPrefix('ZenApiKey');$('aTok').value='{{TOKEN}}';
    Ed.pre.setValue("pm.variables.set('myVar','fromPre');console.log('iso', typeof globalThis.novapulse, (()=>{try{return typeof parent.novapulse}catch(e){return 'blocked'}})(), typeof require);");
    Ed.test.setValue("const j=pm.response.json();pm.test('status 200',()=>pm.expect(pm.response.code).to.equal(200));pm.test('body var',()=>pm.expect(j.body).to.include('fromPre'));pm.test('hdr get',()=>pm.expect(pm.response.headers.get('Content-Type')).to.include('json'));pm.collectionVariables.set('TOKEN','tok123');");
    sendReq();`);
  await waitFor(`!$('sendBtn').disabled && $('rStat').textContent`);
  const r1 = await exec(`return {stat:$('rStat').textContent,tests:$('rTestEl').innerText,cons:$('consEl').innerText,token:S.globals.TOKEN,raw:curResp().raw}`);
  const echo = JSON.parse(r1.raw || '{}');
  check('request sent, 200 OK', r1.stat.startsWith('200'), r1.stat);
  check('pre-script variable used in URL and body', echo.url === '/echo?a=fromPre' && echo.body.includes('fromPre'), echo);
  check('global header applied, env-scoped header filtered', echo.headers && echo.headers['x-global'] === 'g1' && !echo.headers['x-envonly'], echo.headers);
  check('custom auth prefix', echo.headers && echo.headers.authorization === 'ZenApiKey abc', echo.headers && echo.headers.authorization);
  check('post-script tests pass', /3 passed/.test(r1.tests) && /0 failed/.test(r1.tests), r1.tests);
  check('post-script sets collection variable', r1.token === 'tok123', r1.token);
  check('scripts are sandboxed (no app API, no parent, no require)', /iso undefined blocked undefined/.test(r1.cons), r1.cons);

  await exec('saveR(true);await persistNow();');
  const firstFile = boot.files[0];
  const saved = JSON.parse(fileText(firstFile));
  const savedReq = saved.item[saved.item.length - 1];
  check('new request written to collection file', savedReq.name === 'New Request' && savedReq.request.method === 'POST' && savedReq.request.url.raw.endsWith('/echo?a={{myVar}}'), savedReq.request && savedReq.request.url);
  check('auth prefix persisted via _novapulse', savedReq._novapulse && savedReq._novapulse.auth && savedReq._novapulse.auth.prefix === 'ZenApiKey', savedReq._novapulse);
  const stateFile = path.join(tmp, 'data', 'state.json');
  check('state.json written with global headers', fs.existsSync(stateFile) && JSON.parse(fs.readFileSync(stateFile, 'utf8')).globalHeaders.length === 2);

  // Quote-safe rendering (old esc() bug)
  await exec(`addH('X-Json','{"a":"b"}',true);saveR(true);loadR(S.openTabs[0]);loadR(S.activeId);`);
  const hv = await exec(`const r=fById(S.openTabs[S.openTabs.length-1]);return r.headers.find(h=>h.key==='X-Json')?.value`);
  check('header values with quotes survive re-render', hv === '{"a":"b"}', hv);

  // Form-data with file upload
  await exec(`addReq();$('mSel').value='POST';$('urlInp').value='${base}/upload';document.querySelector('[name=bType][value="form-data"]').checked=true;swBT();addFD('t','text-value','text',true);addFD('file',${JSON.stringify(uploadFile)},'file',true);sendReq();`);
  await waitFor(`!$('sendBtn').disabled && $('rStat').textContent.startsWith('200')`);
  const up = JSON.parse(await exec('return curResp().raw') || '{}');
  check('form-data file upload', up.hasFile && up.hasFilename && up.hasText && /multipart\/form-data; boundary=/.test(up.contentType), up);

  // Binary download
  await exec(`addReq();$('urlInp').value='${base}/bin';sendReq();`);
  await waitFor(`!$('sendBtn').disabled && curResp().bodyEl.innerText.includes('data.zip')`);
  await sleep(200);
  check('binary response auto-saved to Downloads', fs.existsSync(path.join(downloads, 'data.zip')) && fs.readFileSync(path.join(downloads, 'data.zip')).length === 7);

  // Abort
  await exec(`addReq();$('urlInp').value='${base}/slow';sendReq();`);
  await sleep(400);
  await exec('stopReq()');
  await sleep(300);
  check('request can be stopped', await exec(`return $('rStat').textContent==='STOPPED' && !$('sendBtn').disabled`));

  // Connection error is reported, not thrown
  const closedPort = await new Promise(r => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  await exec(`addReq();$('urlInp').value='localhost:${closedPort}/none';sendReq();`);
  await waitFor(`!$('sendBtn').disabled && $('rStat').textContent==='Error'`);
  check('connection error shown (http:// assumed for localhost)', await exec(`return /ERR_CONNECTION_REFUSED|refused/i.test(respText(curResp()))`), await exec(`return respText(curResp())`));

  // Timeout (requestTimeoutMs=3000 in this test config) is reported in the request's own tab
  await exec(`addReq();$('urlInp').value='${base}/slow?ms=5000';sendReq();`);
  await waitFor(`!$('sendBtn').disabled && $('rStat').textContent==='Error'`, 8000);
  check('request timeout reported', await exec(`return /timed out after 3s/.test(respText(curResp()))`), await exec(`return respText(curResp())`));

  // Response tabs: one per request, several in flight at once
  const tabsBefore = await exec('return respOrder.length');
  await exec(`addReq();fById(S.activeId).name='Slow A';$('urlInp').value='${base}/slow?ms=1500';sendReq();`);
  const aId = await exec('return S.activeId');
  await sleep(150);
  await exec(`addReq();fById(S.activeId).name='Fast B';$('urlInp').value='${base}/echo';sendReq();`);
  const bId = await exec('return S.activeId');
  await waitFor(`!RESP.get('${bId}').loading`);
  const conc = await exec(`return {aLoading:RESP.get('${aId}').loading,bStat:RESP.get('${bId}').stat.text,active:activeRespId,sendDisabled:$('sendBtn').disabled,tabs:respOrder.length,tabText:$('respTabs').innerText}`);
  check('requests run concurrently in separate response tabs', conc.aLoading && conc.bStat.startsWith('200') && conc.active === bId && !conc.sendDisabled && conc.tabs === tabsBefore + 2 && /Slow A/.test(conc.tabText) && /Fast B/.test(conc.tabText), conc);
  await exec(`loadR('${aId}')`);
  check('switching request tab shows its response tab + busy state', await exec(`return activeRespId==='${aId}' && $('sendBtn').disabled`));
  await waitFor(`!RESP.get('${aId}').loading`, 5000);
  check('slow request completes in its own tab', await exec(`return RESP.get('${aId}').stat.text.startsWith('200') && JSON.parse(RESP.get('${aId}').raw).slow===true && RESP.get('${bId}').raw.includes('/echo')`));
  await exec(`switchRespTab('${bId}')`);
  check('clicking a response tab shows that response', await exec(`return $('rStat').textContent.startsWith('200') && respText(curResp()).includes('/echo')`));
  await exec(`loadR('${bId}');sendReq();`);
  await waitFor(`!RESP.get('${bId}').loading`);
  check('re-sending reuses the same response tab', await exec(`return respOrder.length===${tabsBefore + 2} && respOrder.filter(i=>i==='${bId}').length===1`));
  await exec(`closeRespTab('${bId}')`);
  check('response tab can be closed', await exec(`return !RESP.has('${bId}') && respOrder.length===${tabsBefore + 1}`));

  // SSE stream (headers included now)
  await exec(`addReq();$('mSel').value='SSE';updMC();handleMC();$('urlInp').value='${base}/sse';sendReq();`);
  await waitFor(`$('rStat').textContent==='ENDED'`);
  const sse = await exec(`return {n:curResp().strmEl.children.length,txt:curResp().strmEl.innerText}`);
  check('SSE stream receives events incl. named + CRLF events', sse.n === 3 && /TICK/i.test(sse.txt) && /plain text/.test(sse.txt) && /g1/.test(sse.txt), sse);

  // MCP Streamable HTTP
  await exec(`$('mcpUrl').value='${base}/mcp';document.querySelector('[name=mcpTr][value="streamable-http"]').checked=true;await mcpConnect();`);
  const mcp = await exec(`return {badge:$('mcpBadgeT').textContent,img:!!$('mcpCapEl').querySelector('img'),xss:!!window.__xss,cap:$('mcpCapEl').innerText}`);
  check('MCP connect (streamable HTTP) + tool list', mcp.badge === 'TestMCP' && /echo/.test(mcp.cap), mcp);
  check('MCP server strings are escaped (no XSS)', !mcp.img && !mcp.xss, mcp);
  await exec(`openToolIdx(0);document.querySelector('#toolParams [data-p="text"]').value='yo';await execTool();`);
  check('MCP tool execution from sidebar', /echo:yo/.test(await exec(`return $('toolResultBody').innerText`)));
  await exec(`closeM('toolModal');addMcpReq();$('mcpMSel').value='tools/call';Ed.mcpP.setValue('{"name":"echo","arguments":{"text":"{{myVar}}"}}');sendReq();`);
  await waitFor(`!$('sendBtn').disabled && respText(curResp()).includes('echo:')`);
  check('MCP Call request (SSE-framed response) with variables', /echo:fromPre/.test(await exec(`return respText(curResp())`)));

  // MCP legacy SSE transport
  await exec(`mcpDisconnect();$('mcpUrl').value='${base}/mcp-sse';document.querySelector('[name=mcpTr][value="sse"]').checked=true;await mcpConnect();`);
  const legacy = await exec(`return {badge:$('mcpBadgeT').textContent,msgUrl:S.mcpConn&&S.mcpConn.msgUrl,cap:$('mcpCapEl').innerText}`);
  check('MCP SSE transport (endpoint event + responses on stream)', legacy.badge === 'TestMCP' && /\/mcp-sse\/msg\?sid=1$/.test(legacy.msgUrl || '') && /echo/.test(legacy.cap), legacy);
  await exec('mcpDisconnect()');

  // Variables modal keeps unsaved edits when adding rows
  await exec(`openVars();addVar();const ks=document.querySelectorAll('[data-vk]'),vs=document.querySelectorAll('[data-vv]');ks[ks.length-1].value='typedKey';vs[vs.length-1].value='typedVal';addVar();saveVars();closeM('varsModal');`);
  check('variables modal keeps typed values when adding rows', await exec(`const v=S.environments[S.activeEnv].variables;return v.typedKey==='typedVal' && Object.keys(v).filter(k=>/^var\\d+$/.test(k)).length===1`), await exec('return S.environments[S.activeEnv].variables'));

  // ---------------- features added 2026-10-27
  // Collection/folder auth, scripts, collection variables + path variables
  await exec(`
    const col={id:'id_feat',name:'Feature Coll',items:[],auth:{type:'bearer',bearer:'{{colTok}}',prefix:'Bearer',headerName:'Authorization'},preScript:'',testScript:'',vars:[{key:'colTok',value:'tok-from-collection',enabled:true},{key:'cv',value:'colval',enabled:true}]};
    const folder={id:'id_featf',name:'Sub',items:[],auth:null,preScript:"pm.variables.set('fromFolder','F1')",testScript:"pm.test('folder test',()=>pm.expect(pm.response.code).to.equal(200))"};
    const r=newR('GET','Inherit Req');r.id='id_featr';r.url='${base}/echo/:id?v={{cv}}';r.pathVars=[{key:'id',value:'7'}];r.headers=[{key:'X-F',value:'{{fromFolder}}',enabled:true}];
    folder.items.push(r);col.items.push(folder);S.collections.push(col);save();await persistNow();renderSB();loadR('id_featr');sendReq();`);
  await waitFor(`!RESP.get('id_featr')?.loading && RESP.get('id_featr')?.raw`);
  const feat = await exec(`const s=RESP.get('id_featr');return {raw:s.raw,tests:s.tests,pv:$('pvList').innerText,inherit:$('aInherit').innerText}`);
  const fe = JSON.parse(feat.raw || '{}');
  check('path variable + collection variable in URL', fe.url === '/echo/7?v=colval', fe.url);
  check('auth inherited from the collection', fe.headers && fe.headers.authorization === 'Bearer tok-from-collection', fe.headers && fe.headers.authorization);
  check('folder pre-script runs before the request', fe.headers && fe.headers['x-f'] === 'F1', fe.headers);
  check('folder post-script tests run', feat.tests.some(t => t.n === 'folder test' && t.ok), feat.tests);
  check('inherit panel names the source', /Feature Coll/.test(feat.inherit), feat.inherit);
  const featFile = JSON.parse(fileText('Feature_Coll.json'));
  check('folder/collection settings saved as standard Postman fields', featFile.auth && featFile.auth.type === 'bearer' && featFile.variable.length === 2 && featFile.item[0].event[0].listen === 'prerequest' && featFile.item[0].item[0].request.url.variable[0].value === '7' && featFile.item[0].item[0].request.auth === undefined, featFile);

  // pm.sendRequest (await + callback style) from a pre-request script
  await exec(`addReq();$('urlInp').value='${base}/echo?via={{sent}}';
    Ed.pre.setValue("const r=await pm.sendRequest('${base}/echo?x=1');pm.variables.set('sent', r.json().url.length);pm.sendRequest({url:'${base}/echo',method:'POST',header:{'X-A':'1'},body:{mode:'raw',raw:'{\\"a\\":1}'}},(err,res)=>{pm.environment.set('cbCode',res.code);pm.environment.set('cbBody',res.json().body)});");
    sendReq();`);
  await waitFor(`!$('sendBtn').disabled && curResp() && curResp().raw`);
  const sr = await exec(`return {raw:curResp().raw,code:S.environments[S.activeEnv].variables.cbCode,body:S.environments[S.activeEnv].variables.cbBody,cons:$('consEl').innerText}`);
  check('pm.sendRequest works (await and callback)', JSON.parse(sr.raw).url === '/echo?via=9' && sr.code === 200 && sr.body === '{"a":1}', sr);

  // Busy script is stopped by the watchdog; the next script still works
  await exec(`apiInfo=await NP.settings.update({scriptTimeoutMs:1500});addReq();$('urlInp').value='${base}/echo';Ed.pre.setValue('while(true){}');sendReq();`);
  await waitFor(`!$('sendBtn').disabled && curResp() && curResp().raw`, 10000);
  const busy = await exec(`return $('consEl').innerText`);
  await exec(`Ed.pre.setValue("pm.variables.set('afterBusy','ok')");sendReq();`);
  await waitFor(`!$('sendBtn').disabled && S.globals.afterBusy==='ok'`, 5000);
  check('endless-loop script is stopped, app stays responsive', /busy for more than 2s/.test(busy) && await exec(`return S.globals.afterBusy==='ok'`), busy);
  await exec('apiInfo=await NP.settings.update({scriptTimeoutMs:15000})');

  // Large response -> formatted in the Monaco viewer (virtualised); response search; JSONPath filter
  await exec(`addReq();$('urlInp').value='${base}/big';Ed.pre.setValue('');sendReq();`);
  await waitFor(`!$('sendBtn').disabled && curResp() && curResp().raw`);
  check('large response is formatted in the viewer', await exec(`return curResp().model.getLanguageId()==='json' && curResp().model.getLineCount()>100000 && !curResp().bodyEl.querySelector('.resp-note')`), await exec(`return curResp().model && curResp().model.getLineCount()`));
  await exec(`$('rFilter').value='needle';applyRespFilter();`);
  check('response text search finds and highlights matches', await exec(`return filterState.ranges.length===1 && $('rFilterInfo').textContent==='1/1' && RV.ed.getPosition().lineNumber===RV.cur.model.getLineCount()-2`), await exec(`return $('rFilterInfo').textContent+' line '+RV.ed.getPosition().lineNumber+' of '+RV.cur.model.getLineCount()`));
  await exec(`$('rFilter').value="$[?(@.tag=='needle')].id";applyRespFilter();`);
  check('JSONPath filter', await exec(`return $('rFilterInfo').textContent==='1 match' && RV.ed.getModel().getValue().includes('29999')`), await exec(`return $('rFilterInfo').textContent`));
  await exec(`$('rFilter').value='';applyRespFilter();`);
  check('clearing the filter shows the response again', await exec(`return RV.ed.getModel()===curResp().model`));
  await exec(`apiInfo=await NP.settings.update({maxResponseMB:1});sendReq();`);
  await waitFor(`!$('sendBtn').disabled && $('rStat').textContent==='Error'`);
  check('responses above the size limit are refused', await exec(`return /larger than 1 MB/.test(respText(curResp()))`), await exec(`return respText(curResp())`));
  await exec('apiInfo=await NP.settings.update({maxResponseMB:256})');

  // cURL: copy, import and paste
  await exec(`addReq();$('mSel').value='POST';updMC();handleMC();$('urlInp').value='${base}/echo';$('hList').innerHTML='';addH('X-C',"it's",true);document.querySelector('[name=bType][value=json]').checked=true;swBT();Ed.bj.setValue('{"c":1}');await copyCurl();`);
  const curl = String(await require('electron').clipboard.readText());
  check('copy as cURL', curl.startsWith(`curl -X POST '${base}/echo'`) && curl.includes(`-H 'X-C: it'\\''s'`) && curl.includes(`--data-raw '{"c":1}'`) && curl.includes('X-Global: g1'), curl);
  await exec(`await impJson(${JSON.stringify(curl)});sendReq();`);
  await waitFor(`!$('sendBtn').disabled && curResp() && curResp().raw.includes('"c"')`);
  const ci = JSON.parse(await exec('return curResp().raw'));
  check('imported cURL request sends the same request', ci.method === 'POST' && ci.headers['x-c'] === "it's" && ci.body === '{"c":1}', ci);

  // History
  const hist = await exec(`setSbView('history');return {n:HIST.length,items:$('histPanel').querySelectorAll('.hist-item').length,first:HIST[0]&&HIST[0].url}`);
  check('request history is recorded and listed', hist.n >= 5 && hist.items === hist.n && hist.first.endsWith('/echo'), hist);
  await exec(`const n=respOrder.length;resendHist(HIST[1].id);`);
  await waitFor(`HIST.length===${hist.n + 1}`);
  check('history entry can be re-sent', await exec(`return HIST.length===${hist.n + 1}`));
  await exec(`setSbView('collections')`);

  // Restoring response tabs
  await exec(`restoreResponses({active:'id_restored',list:[{id:'id_restored',name:'Restored',method:'GET',stat:{text:'200 OK',short:'200',color:'text-green-400'},time:'5ms',raw:'{"restored":true}'}]})`);
  check('response tabs can be restored', await exec(`return activeRespId==='id_restored' && respText(curResp()).includes('restored')`));

  // Postman environment import
  await exec(`await impJson(JSON.stringify({name:'PmEnv',values:[{key:'k1',value:'v1',enabled:true},{key:'off',value:'x',enabled:false}],_postman_variable_scope:'environment'}))`);
  check('Postman environment import', await exec(`const e=S.environments.find(e=>e.name==='PmEnv');return !!e && e.variables.k1==='v1' && !('off' in e.variables)`));

  // Settings screen writes the config file
  await exec(`await openSettings();$('setInsecure').value='localhost\\n*.dev.local';$('setHistory').value='150';await saveSettings();`);
  const cfgNow = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  check('settings saved to the config file', cfgNow.historyLimit === 150 && cfgNow.insecureHosts.join(',') === 'localhost,*.dev.local' && cfgNow.requestTimeoutMs === 3000, cfgNow);
  const { hostAllowed } = require('../../src/main/http');
  check('self-signed certificate allow-list applied', hostAllowed('localhost') && hostAllowed('api.dev.local') && !hostAllowed('dev.local.evil.com') && !hostAllowed('example.com'));
  const portInfo = await exec(`return await NP.settings.update({allowedUnsafePorts:[6000]})`);
  await exec(`apiInfo=await NP.settings.update({allowedUnsafePorts:[]})`);
  check('unsafe-port change asks for a restart', portInfo.restartNeeded === true && portInfo.settings.allowedUnsafePorts[0] === 6000, portInfo.settings);

  // Keyboard shortcuts
  await exec(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'F1',bubbles:true}))`);
  const kbdOpen = await exec(`return !$('kbdModal').classList.contains('hidden') && $('kbdList').children.length>10`);
  await exec(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.dispatchEvent(new KeyboardEvent('keydown',{key:'h',ctrlKey:true,bubbles:true}))`);
  check('keyboard shortcuts (F1 help, Esc, Ctrl+H)', kbdOpen && await exec(`return $('kbdModal').classList.contains('hidden') && sbView==='history'`));
  await exec(`setSbView('collections')`);

  // Collections: create, rename (file renamed), delete (file to recycle bin)
  await exec(`S.collections.push({id:'id_e2e_coll',name:'E2E Temp',items:[]});save();await persistNow();`);
  check('new collection creates a file', fs.existsSync(path.join(apiDir, 'E2E_Temp.json')));
  await exec(`fById('id_e2e_coll').name='E2E Renamed';save();await persistNow();`);
  check('renaming a collection renames its file', fs.existsSync(path.join(apiDir, 'E2E_Renamed.json')) && !fs.existsSync(path.join(apiDir, 'E2E_Temp.json')));
  await exec(`del('id_e2e_coll');`);
  await sleep(200);
  await exec(`$('dlgOk').click();await new Promise(r=>setTimeout(r,50));await persistNow();`);
  check('deleting a collection removes its file (Recycle Bin)', !fs.existsSync(path.join(apiDir, 'E2E_Renamed.json')));
  check('root drop of a request is rejected', await exec(`const n=S.collections.length;const rid=S.collections[0].items.find(i=>!i.items).id;moveToSlot(rid,'root',0);return S.collections.length===n`));

  // External change on disk is picked up
  const wsFile = boot.files.find(f => /My_Workspace/i.test(f)) || boot.files[0];
  const ext = JSON.parse(fileText(wsFile));
  ext.info.name = 'Changed Externally';
  fs.writeFileSync(path.join(apiDir, wsFile), JSON.stringify(ext, null, 2));
  check('external file edits are reloaded', await waitFor(`S.collections.some(c=>c.name==='Changed Externally')`, 6000));

  // Conflict: unsaved edits in the app + the file changed on disk -> ask; "Keep mine" overwrites, "Use disk version" discards.
  const conflictRound = async (mineName, extName, keep) => {
    await exec('await persistNow()');
    await exec(`const c=S.collections.find(c=>c._file==='${wsFile}');c.items.push(newR('GET','${mineName}'));`);
    const onDisk = JSON.parse(fileText(wsFile));
    onDisk.item.push({ name: extName, request: { method: 'GET', url: 'http://ext' } });
    fs.writeFileSync(path.join(apiDir, wsFile), JSON.stringify(onDisk, null, 2));
    const asked = await waitFor(`!$('dlgModal').classList.contains('hidden') && $('dlgTitle').textContent.includes('changed on disk')`, 6000);
    await exec(keep ? `$('dlgOk').click()` : `$('dlgCancel').click()`);
    await sleep(300);
    await exec('await persistNow()');
    await sleep(300);
    return { asked, file: fileText(wsFile), inApp: await exec(`const c=S.collections.find(c=>c._file==='${wsFile}');return c.items.map(i=>i.name)`) };
  };
  let cr = await conflictRound('Mine Keep', 'Ext Lost', true);
  check('conflict dialog shown; "Keep mine" writes the app version', cr.asked && cr.file.includes('Mine Keep') && !cr.file.includes('Ext Lost') && cr.inApp.includes('Mine Keep'), cr);
  cr = await conflictRound('Mine Lost', 'Ext Kept', false);
  check('"Use disk version" keeps the external edit', cr.asked && cr.file.includes('Ext Kept') && !cr.file.includes('Mine Lost') && cr.inApp.includes('Ext Kept') && !cr.inApp.includes('Mine Lost'), cr);
  check('save indicator shows saved state', await exec(`const c=S.collections.find(c=>c._file==='${wsFile}');return saveStatus.get(c.id)?.state==='saved' && !!document.querySelector('[data-colstat="'+c.id+'"]')`));

  // Screenshot for visual check
  await exec(`const ids=[];const w=i=>i.forEach(x=>x.items?w(x.items):ids.push(x.id));w(S.collections);loadR(ids[0]);`);
  await sleep(500);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(tmp, 'screenshot.png'), img.toPNG());

  // Close flushes state
  await exec(`S.ui.e2eMarker=1;`);
  await new Promise(r => { win.once('closed', r); win.close(); });
  const finalState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  check('closing the window flushes state', finalState.ui && finalState.ui.e2eMarker === 1 && finalState.openTabs.length > 0);
  const readData = f => { try { return JSON.parse(fs.readFileSync(path.join(tmp, 'data', f), 'utf8')); } catch { return null; } };
  const histFile = readData('history.json'), respFile = readData('responses.json');
  check('history and response tabs saved to the data folder', Array.isArray(histFile) && histFile.length > 0 && respFile && respFile.list.length > 0, { hist: histFile && histFile.length, resp: respFile && respFile.list.length });

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Artifacts: ${tmp}`);
  server.close();
  app.exit(failed.length ? 1 : 0);
}

run().catch(e => { console.error(e); app.exit(2); });
