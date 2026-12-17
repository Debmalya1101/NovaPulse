'use strict';
// Renders build/icon.svg to build/icon.png (512 px, transparent) with Electron's own Chromium.
// Run: npm run build:icon   (optional: electron scripts/build-icon.js <in.svg> <out.png>)
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow } = require('electron');

const dir = path.join(__dirname, '..', 'build');
const html = path.join(dir, '.icon-render.html');
const svg = process.argv[2] ? path.resolve(process.argv[2]) : path.join(dir, 'icon.svg');
const png = process.argv[3] ? path.resolve(process.argv[3]) : path.join(dir, 'icon.png');
const SIZE = 512; // px; electron-builder needs at least 256 for the .ico

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.writeFileSync(html, `<!doctype html><body style="margin:0;background:transparent"><img src="${pathToFileURL(svg).href}" style="display:block;width:${SIZE}px;height:${SIZE}px">`);
  const win = new BrowserWindow({ show: false, width: SIZE, height: SIZE, useContentSize: true, transparent: true, frame: false, webPreferences: { offscreen: true } });
  let last = null;
  win.webContents.on('paint', (_e, _dirty, image) => { last = image; });
  await win.loadURL(pathToFileURL(html).href);
  await new Promise(r => setTimeout(r, 1000));
  fs.rmSync(html, { force: true });
  if (!last) throw new Error('nothing painted');
  const { width, height } = last.getSize();
  if (width !== SIZE || height !== SIZE) throw new Error(`unexpected bitmap ${width}x${height}`);
  fs.writeFileSync(png, last.toPNG());
  console.log('wrote', png, width, height);
  app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
