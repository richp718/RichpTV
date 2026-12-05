// In-app updates from the public GitHub release "cull-studio-latest" (rolling: the Windows CI job
// replaces its files on every build). Only the installed (NSIS) app can update itself; the portable
// .exe and a source checkout are told where to download instead.
const { app, shell } = require('electron');
const RELEASE_PAGE = 'https://github.com/richp718/RichpTV/releases/tag/cull-studio-latest';
let updater = null, send = () => {}, state = { state: 'idle' }, getWin = () => null;

function set(s) { state = { ...s, current: app.getVersion() }; send(state); }
function kind() {
  if (!app.isPackaged) return 'dev';
  if (process.env.PORTABLE_EXECUTABLE_FILE) return 'portable';
  if (process.platform !== 'win32') return 'other';
  return 'installed';
}
function init(win, sender) {
  getWin = () => win; send = sender;
  if (kind() !== 'installed') return;
  updater = require('electron-updater').autoUpdater;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.logger = null;
  updater.on('checking-for-update', () => set({ state: 'checking' }));
  updater.on('update-available', i => set({ state: 'available', version: i.version }));
  updater.on('update-not-available', () => set({ state: 'none' }));
  updater.on('download-progress', p => set({ state: 'downloading', version: state.version, percent: Math.round(p.percent) }));
  updater.on('update-downloaded', i => set({ state: 'ready', version: i.version }));
  updater.on('error', err => set({ state: 'error', message: friendly(err) }));
}
function friendly(err) {
  const m = String(err && err.message || err);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::|EAI_AGAIN/i.test(m)) return 'No internet connection, or GitHub could not be reached.';
  if (/404/.test(m)) return 'No release has been published yet.';
  return m.split('\n')[0].slice(0, 200);
}
async function check() {
  const k = kind();
  if (k === 'dev') { set({ state: 'unsupported', message: 'Updates work in the installed app, not when running from source.' }); return state; }
  if (k !== 'installed') {
    // Portable / other: compare versions through the release feed, then offer the download page.
    try {
      const r = await fetch('https://github.com/richp718/RichpTV/releases/download/cull-studio-latest/latest.yml', { headers: { 'user-agent': 'CullStudioPro' } });
      if (!r.ok) throw new Error(r.status === 404 ? '404' : 'HTTP ' + r.status);
      const v = ((await r.text()).match(/^version:\s*(\S+)/m) || [])[1];
      set(v && newer(v, app.getVersion()) ? { state: 'manual', version: v, url: RELEASE_PAGE } : { state: 'none' });
    } catch (err) { set({ state: 'error', message: friendly(err) }); }
    return state;
  }
  try { await updater.checkForUpdates(); } catch (err) { set({ state: 'error', message: friendly(err) }); }
  return state;
}
function newer(a, b) {
  const x = a.split('.').map(n => parseInt(n, 10) || 0), y = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
async function download() {
  if (state.state === 'manual') { shell.openExternal(state.url); return state; }
  if (!updater) return state;
  set({ state: 'downloading', version: state.version, percent: 0 });
  try { await updater.downloadUpdate(); } catch (err) { set({ state: 'error', message: friendly(err) }); }
  return state;
}
function install() {
  if (!updater || state.state !== 'ready') return false;
  const w = getWin(); if (w) w.forceClose = true; // skip the save-before-close round trip; the page already saved
  setImmediate(() => updater.quitAndInstall(false, true));
  return true;
}
module.exports = { init, check, download, install, status: () => ({ ...state, current: app.getVersion(), kind: kind(), page: RELEASE_PAGE }) };
