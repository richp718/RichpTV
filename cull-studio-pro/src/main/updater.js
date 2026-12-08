// In-app updates from the public GitHub release "cull-studio-latest" (rolling: published by the
// Windows CI job when run by hand). The installed app uses electron-updater; the portable .exe
// downloads its replacement and swaps itself on restart (portable-update.js).
const { app, shell } = require('electron');
const portable = require('./portable-update');
const RELEASE_PAGE = 'https://github.com/richp718/RichpTV/releases/tag/cull-studio-latest';
let pfeed = null, pfile = null;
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
  updater.on('error', err => set({ state: 'error', message: friendly(err), retry: state.state === 'downloading', version: state.version }));
}
function friendly(err) {
  const m = String(err && err.message || err);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::|EAI_AGAIN/i.test(m)) return 'No internet connection, or GitHub could not be reached.';
  if (/404/.test(m)) return 'No release has been published yet.';
  if (/terminated|ECONNRESET|socket|aborted|stalled/i.test(m)) return 'The connection dropped during the download. ' + (/continue/.test(m) ? '' : 'Click Update to try again.');
  return m.split('\n')[0].slice(0, 200);
}
async function check() {
  const k = kind();
  if (k === 'dev') { set({ state: 'unsupported', message: 'Updates work in the installed app, not when running from source.' }); return state; }
  if (k === 'portable') {
    try {
      const feed = await portable.latest();
      if (newer(feed.version, app.getVersion())) { pfeed = feed; set({ state: 'available', version: feed.version }); }
      else set({ state: 'none' });
      return state;
    } catch (err) {
      if (!/no-portable-feed/.test(String(err && err.message))) { set({ state: 'error', message: friendly(err) }); return state; }
      // release published before portable.yml existed: fall through to the download page
    }
  }
  if (k !== 'installed') {
    // Other: compare versions through the release feed, then offer the download page.
    try {
      // Mac test builds have their own feed (mac.yml), published only when the Mac build succeeded.
      const feed = process.platform === 'darwin' ? 'mac.yml' : 'latest.yml';
      const r = await fetch('https://github.com/richp718/RichpTV/releases/download/cull-studio-latest/' + feed, { headers: { 'user-agent': 'CullStudioPro' } });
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
  if (kind() === 'portable' && pfeed) {
    set({ state: 'downloading', version: pfeed.version, percent: 0 });
    try {
      pfile = await portable.download(pfeed, process.env.PORTABLE_EXECUTABLE_FILE, pc => set({ state: 'downloading', version: pfeed.version, percent: pc }));
      set({ state: 'ready', version: pfeed.version });
    } catch (err) { set({ state: 'error', message: friendly(err), retry: true, version: pfeed.version }); }
    return state;
  }
  if (!updater) return state;
  set({ state: 'downloading', version: state.version, percent: 0 });
  try { await updater.downloadUpdate(); } catch (err) { set({ state: 'error', message: friendly(err), retry: true, version: state.version }); }
  return state;
}
function install() {
  if (state.state !== 'ready') return false;
  const w = getWin(); if (w) w.forceClose = true; // skip the save-before-close round trip; the page already saved
  if (kind() === 'portable' && pfile) {
    portable.swapLater(pfile, process.env.PORTABLE_EXECUTABLE_FILE);
    setImmediate(() => app.quit());
    return true;
  }
  if (!updater) return false;
  setImmediate(() => updater.quitAndInstall(false, true));
  return true;
}
module.exports = { init, check, download, install, status: () => ({ ...state, current: app.getVersion(), kind: kind(), page: RELEASE_PAGE }) };
