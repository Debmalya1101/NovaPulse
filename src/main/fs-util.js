'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** Write via temp file + rename so a crash never leaves a half-written JSON file. */
async function atomicWrite(file, data) {
  const dir = path.dirname(file);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.promises.writeFile(tmp, data);
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(tmp, file);
      return;
    } catch (e) {
      // Windows: target may be briefly locked by AV/indexer/editor.
      if (attempt < 4 && (e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EACCES')) {
        await new Promise(r => setTimeout(r, 60 * (attempt + 1)));
        continue;
      }
      try {
        await fs.promises.writeFile(file, data);
      } finally {
        await fs.promises.rm(tmp, { force: true });
      }
      return;
    }
  }
}

async function readJsonFile(file, fallback) {
  try {
    const text = await fs.promises.readFile(file, 'utf8');
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}

module.exports = { atomicWrite, readJsonFile };
