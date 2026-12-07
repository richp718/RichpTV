// Title-bar Update button. States come from the main process (src/main/updater.js).
import { S, $, toast, confirmBox } from './state.js';
import { save } from './actions.js';
const api = window.api;
let st = { state: 'idle' }, userAsked = false;
const ICON_DL = '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
const ICON_RS = '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 11-2.3-5.6M20 4v5h-5"/></svg>';

function render() {
  const b = $('#updBtn'); if (!b) return;
  b.classList.remove('busy'); b.hidden = false;
  if (st.state === 'available') { b.innerHTML = `${ICON_DL}Update to ${st.version}`; b.title = `Version ${st.version} is ready to download (you have ${st.current})`; }
  else if (st.state === 'manual') { b.innerHTML = `${ICON_DL}Get version ${st.version}`; b.title = 'Opens the download page'; }
  else if (st.state === 'downloading') { b.classList.add('busy'); b.innerHTML = `Downloading update ${st.percent || 0}%`; b.title = ''; }
  else if (st.state === 'error' && st.retry) { b.innerHTML = `${ICON_DL}Update failed: try again`; b.title = st.message || ''; }
  else if (st.state === 'ready') { b.innerHTML = `${ICON_RS}Restart to update`; b.title = `Version ${st.version} is downloaded. Your project is saved first.`; }
  else b.hidden = true;
  const m = $('#sUpdMsg');
  if (m) m.textContent = {
    checking: 'Checking…',
    none: `You have the latest version (${st.current}).`,
    available: `Version ${st.version} is available (you have ${st.current}). Use the Update button at the top.`,
    manual: `Version ${st.version} is available. The button at the top opens the download page.`,
    downloading: `Downloading version ${st.version}: ${st.percent || 0}%`,
    ready: `Version ${st.version} is downloaded. Click "Restart to update" at the top.`,
    error: st.retry ? `The update download stopped: ${st.message || 'unknown error'}` : `Could not check for updates: ${st.message || 'unknown error'}`,
    unsupported: st.message || ''
  }[st.state] ?? m.textContent;
}
export async function checkForUpdates(manual) {
  userAsked = !!manual;
  st = await api.update.check(); render();
  if (manual && st.state === 'none') toast('You have the latest version');
}
async function onClick() {
  if (st.state === 'available' || st.state === 'manual' || (st.state === 'error' && st.retry)) { await api.update.download(); return; }
  if (st.state === 'ready') {
    if (S.run && S.run.active && !await confirmBox('Restart to update?', 'Analysis is still running. It will continue from where it stopped after the update.', 'Restart now')) return;
    try { await save(); } catch (e) { /* the installer keeps project files; continue */ }
    await api.update.install();
  }
}
export function initUpdates() {
  $('#updBtn').onclick = onClick;
  api.update.onStatus(s => {
    st = s; render();
    if (s.state === 'ready') toast(`Update ${s.version} downloaded. Click "Restart to update" when you're ready.`);
    if (s.state === 'error' && s.retry) toast('Update download stopped: ' + s.message, 9000);
    else if (s.state === 'error' && userAsked) toast('Update check failed: ' + s.message);
  });
  if (S.settings.autoUpdate !== false) setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => { if (S.settings.autoUpdate !== false && !['downloading', 'ready'].includes(st.state) && !(st.state === 'error' && st.retry)) checkForUpdates(false); }, 4 * 3600 * 1000);
}
