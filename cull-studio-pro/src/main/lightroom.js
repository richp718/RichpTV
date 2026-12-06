'use strict';
// "Send to Lightroom Classic": find Lightroom Classic and start it with a folder. Lightroom Classic
// opens its Import window on a folder it is started with (the same as dropping the folder on its
// icon); the photographer then clicks Import. There is no plug-in and no access to the catalog.
const fs = require('fs'), path = require('path'), { execFile, spawn } = require('child_process');

function regAppPath() {
  // Installers register Lightroom under App Paths; read the default value of that key.
  return new Promise(res => {
    if (process.platform !== 'win32') return res(null);
    const keys = ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\lightroom.exe', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\lightroom.exe'];
    let left = keys.length, found = null;
    for (const k of keys) execFile('reg', ['query', k, '/ve'], { windowsHide: true }, (err, out) => {
      const m = !err && String(out).match(/REG_(?:EXPAND_)?SZ\s+(.+\.exe)/i);
      if (m && !found) { const p = m[1].trim().replace(/^"|"$/g, '').replace(/%([^%]+)%/g, (_, v) => process.env[v] || ''); if (fs.existsSync(p)) found = p; }
      if (--left === 0) res(found);
    });
  });
}
function candidates() {
  if (process.platform === 'darwin') return ['/Applications/Adobe Lightroom Classic/Adobe Lightroom Classic.app'];
  const pf = [process.env.ProgramW6432, process.env.ProgramFiles, 'C:\\Program Files'].filter(Boolean);
  const out = [];
  for (const p of pf) for (const d of ['Adobe Lightroom Classic', 'Adobe Lightroom Classic CC', 'Adobe Photoshop Lightroom Classic CC']) out.push(path.join(p, 'Adobe', d, 'Lightroom.exe'));
  return out;
}
async function find(saved) {
  if (saved && fs.existsSync(saved)) return saved;
  const r = await regAppPath(); if (r) return r;
  return candidates().find(p => fs.existsSync(p)) || null;
}
function open(exe, folder) {
  return new Promise((res, rej) => {
    const c = process.platform === 'darwin' ? spawn('open', ['-a', exe, folder], { detached: true, stdio: 'ignore' })
      : spawn(exe, [folder], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) });
    c.once('error', rej); c.once('spawn', () => { c.unref(); res(); });
  });
}
module.exports = { find, open };
