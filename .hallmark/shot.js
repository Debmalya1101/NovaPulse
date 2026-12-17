'use strict';
// Throwaway visual check: node_modules\.bin\electron.cmd .hallmark\shot.js  -> .hallmark\shots\*.png
const fs = require('fs');
const path = require('path');
const http = require('http');
const { app } = require('electron');

const out = path.join(__dirname, 'shots');
fs.mkdirSync(out, { recursive: true });
const tmp = path.join(__dirname, '.tmp-shot-' + Date.now());
const apiDir = path.join(tmp, 'api');
fs.mkdirSync(apiDir, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': 'a1b2c3', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ page: 1, total: 3, items: [{ id: 101, status: 'shipped', total: 42.5, paid: true, note: null }, { id: 102, status: 'pending', total: 18, paid: false, note: 'gift' }] }));
});

server.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const rq = (name, method, p, extra = {}) => ({ name, request: { method, header: [{ key: 'Accept', value: 'application/json' }], url: { raw: base + p }, ...extra } });
  fs.writeFileSync(path.join(apiDir, 'Orders_API.json'), JSON.stringify({
    info: { _postman_id: 'id_orders', name: 'Orders API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [
      { name: 'Orders', item: [rq('List orders', 'GET', '/orders'), rq('Get order', 'GET', '/orders/101'), rq('Create order', 'POST', '/orders', { body: { mode: 'raw', raw: '{"sku":"A-1","qty":2}', options: { raw: { language: 'json' } } } }), rq('Update order', 'PUT', '/orders/101'), rq('Delete order', 'DELETE', '/orders/101')] },
      { name: 'Customers', item: [rq('List customers', 'GET', '/customers')] },
      rq('Health', 'GET', '/health')
    ]
  }, null, 2));
  const cfg = path.join(tmp, 'novapulse.config.json');
  fs.writeFileSync(cfg, JSON.stringify({ apiDetailsDir: apiDir, dataDir: path.join(tmp, 'data'), watchApiDir: false }, null, 2));
  process.env.NOVAPULSE_CONFIG = cfg;
  app.setPath('userData', path.join(tmp, 'userdata'));
  app.on('will-quit', e => e.preventDefault());
  const main = require('../src/main/main.js');
  await app.whenReady();
  let win;
  for (let i = 0; i < 100 && !(win = main.getMainWindow()); i++) await sleep(100);
  win.setSize(1440, 900);
  const exec = js => win.webContents.executeJavaScript(`(async()=>{${js}})()`);
  const wait = async js => { for (let i = 0; i < 80; i++) { if (await exec(`return !!(${js})`).catch(() => false)) return; await sleep(100); } };
  const shot = async name => { await sleep(350); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  await wait('window.__npReady');
  await exec(`Ed.bj.setValue('');const r=S.collections[0].items[0].items[0];loadR(r.id);await sendReq();`);
  await wait(`$('rStat').textContent`);
  await exec(`document.querySelectorAll('#toastBox .toast').forEach(t=>t.remove())`);
  await shot('01-main');
  await exec(`swTab(document.querySelector('[data-t="headers"]'))`); await shot('02-headers');
  await exec(`loadR(S.collections[0].items[0].items[2].id);swTab(document.querySelector('[data-t="body"]'))`); await shot('03-body');
  await exec(`document.querySelector('[name=bType][value=json]').checked=true;swBT();swRT(document.querySelector('[data-r="rHdrs"]'));`); await shot('04-response-headers');
  await exec(`swRT(document.querySelector('[data-r="rBody"]'));loadR(S.collections[0].items[0].items[0].id);swTab(document.querySelector('[data-t="auth"]'));document.querySelector('[name=aType][value=bearer]').checked=true;swAT();`); await shot('05-auth');
  await exec(`openSettings()`); await shot('06-settings'); await exec(`closeM('settingsModal')`);
  await exec(`openVars();addVar();`); await shot('07-vars'); await exec(`closeM('varsModal')`);
  await exec(`addGH('Content-Type','application/json');openGHModal()`); await shot('08-globalheaders'); await exec(`closeM('ghModal')`);
  await exec(`openM('importModal')`); await shot('09-import'); await exec(`closeM('importModal')`);
  await exec(`openM('mcpModal')`); await shot('10-mcp'); await exec(`closeM('mcpModal')`);
  await exec(`openApiDirModal()`); await sleep(300); await shot('11-apidir'); await exec(`closeM('apiDirModal')`);
  await exec(`setSbView('history')`); await shot('12-history'); await exec(`setSbView('collections')`);
  await exec(`ctx({preventDefault(){},stopPropagation(){},clientX:120,clientY:260},S.collections[0].items[0].id,'f')`); await shot('13-context'); await exec(`$('ctxMenu').classList.add('hidden')`);
  await exec(`openFolderSettings(S.collections[0].id)`); await shot('14-foldersettings'); await exec(`closeM('folderModal')`);
  await exec(`uiConfirm('Delete "Orders API"? This moves the file to the Recycle Bin.',{title:'Delete collection',okText:'Delete',danger:true});`); await shot('15-confirm'); await exec(`$('dlgCancel').click()`);
  await exec(`toast('Saved','success');toast('Invalid JSON','error');toast('Copied','info');toast('Enter URL','warning')`); await shot('16-toasts');
  console.log('shots written to', out);
  app.exit(0);
});
