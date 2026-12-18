'use strict';
// Throwaway: open the method dropdown and the env dropdown, shoot the dashboard. node_modules\.bin\electron.cmd .hallmark\shot-dd.js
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
  const slow = req.url.startsWith('/slow');
  setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: { responseStatus: 'Success', responseCode: '200', timestamp: '2026-12-17 12:00:00' }, items: [{ id: 101, name: 'alpha', paid: true, note: null, total: 42.5 }, { id: 102, name: 'beta', paid: false, note: 'gift', total: 18 }] })); }, slow ? 4000 : 0);
});

server.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(apiDir, 'Orders_API.json'), JSON.stringify({
    info: { _postman_id: 'id_orders', name: 'Orders API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [{ name: 'Login', request: { method: 'POST', header: [], url: { raw: base + '/login' } } }]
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
  win.webContents.on('console-message', (_e, lvl, msg) => { if (lvl >= 2) console.log('CONSOLE', lvl, msg.slice(0, 300)); });
  win.webContents.reload(); await sleep(500);
  const exec = js => win.webContents.executeJavaScript(`(async()=>{${js}})()`, true);
  const wait = async js => { for (let i = 0; i < 80; i++) { if (await exec(`return !!(${js})`).catch(() => false)) return; await sleep(100); } };
  const shot = async name => { await sleep(500); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  await wait('window.__npReady');
  await exec(`loadR(S.collections[0].items[0].id);await sendReq();`);
  await wait(`$('rStat').textContent`);
  await exec(`document.querySelectorAll('#toastBox .toast').forEach(t=>t.remove())`);
  await shot('20-dashboard');
  await exec("toast('Login - ECLIPSE: 200 (17147ms)','success');toast('Request timed out after 30s','error');toast('Enter URL','warning');toast('Copied to clipboard','info')"); await sleep(700); await shot('50-toasts');
  await sleep(3000); await exec("toast('Login - ECLIPSE: 200 (17147ms)','success')"); await sleep(5400); await shot('51-after-expiry');
  console.log('left', await exec("return [...document.querySelectorAll('#toastBox .toast')].map(t=>t.className).join(' | ')"));
  console.log('done');
  app.exit(0);
});
