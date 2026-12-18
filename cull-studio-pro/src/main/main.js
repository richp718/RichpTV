'use strict';
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, clipboard, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const raw = require('./raw');
const store = require('./store');
const exporter = require('./exporter');
const license = require('./license');
const updater = require('./updater');
const lightroom = require('./lightroom');
const xmp = require('./xmp');
// Copy the original JPEG's EXIF (date, camera, lens) into a rendered JPEG; the pixels are already upright.
function withExif(rendered, original) {
  const seg = xmp.jpegSegments(original).find(s => s.marker === 0xe1 && original.slice(s.start + 4, s.start + 10).toString('latin1') === 'Exif\0\0');
  if (!seg) return rendered;
  const exif = Buffer.from(original.slice(seg.start, seg.end)), t = 10, le = exif.toString('latin1', t, t + 2) === 'II';
  const u16 = o => (le ? exif.readUInt16LE(o) : exif.readUInt16BE(o)), u32 = o => (le ? exif.readUInt32LE(o) : exif.readUInt32BE(o));
  const ifd = t + u32(t + 4), n = u16(ifd);
  for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === 0x0112) { if (le) exif.writeUInt16LE(1, e + 8); else exif.writeUInt16BE(1, e + 8); } }
  const segs = xmp.jpegSegments(rendered); let at = 2;
  for (const s of segs) { if (s.marker === 0xe0) at = s.end; else break; }
  return Buffer.concat([rendered.slice(0, at), exif, rendered.slice(at)]);
}
const video = require('./video');
const { Readable } = require('stream');

// WebGL is needed by the face model even in CPU mode. On PCs without a usable GPU
// Chromium may fall back to its software renderer; this switch allows that.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
if (process.env.CSP_USER_DATA) app.setPath('userData', path.resolve(process.env.CSP_USER_DATA)); // isolated profile for automated tests
license.init(app);

protocol.registerSchemesAsPrivileged([
  { scheme: 'csp', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const MP = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision');
const MODELS = path.join(ROOT, 'models');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.json': 'application/json', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream' };

let win;
let allowedRoots = [];
const allowed = p => { const r = path.resolve(p); return allowedRoots.some(a => r === a || r.startsWith(a + path.sep)); };

function within(base, rel) {
  const p = path.resolve(base, '.' + path.sep + rel);
  if (p !== base && !p.startsWith(base + path.sep)) throw new Error('outside');
  return p;
}
async function fileResponse(p, extra = {}) {
  const data = await fs.promises.readFile(p);
  return new Response(data, { headers: { 'content-type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-source, x-size', ...extra } });
}
// Byte ranges, so the video player can seek without reading the whole file.
async function rangeResponse(req, p, type) {
  const st = await fs.promises.stat(p), size = st.size;
  const h = { 'content-type': type, 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'cache-control': 'no-cache' };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  if (!m || (!m[1] && !m[2])) return new Response(Readable.toWeb(fs.createReadStream(p)), { status: 200, headers: { ...h, 'content-length': String(size) } });
  let a = m[1] ? +m[1] : size - +m[2], b = m[1] && m[2] ? +m[2] : size - 1;
  if (a >= size || a > b) return new Response('', { status: 416, headers: { ...h, 'content-range': `bytes */${size}` } });
  b = Math.min(b, size - 1);
  return new Response(Readable.toWeb(fs.createReadStream(p, { start: a, end: b })), { status: 206, headers: { ...h, 'content-length': String(b - a + 1), 'content-range': `bytes ${a}-${b}/${size}` } });
}
const VTYPE = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/webm' };
const notFound = (msg = 'not found') => new Response(msg, { status: 404, headers: { 'access-control-allow-origin': '*' } });

async function handle(req) {
  const u = new URL(req.url);
  const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  try {
    if (u.host === 'app') {
      if (rel.startsWith('vendor/mediapipe/')) return await fileResponse(within(MP, rel.slice('vendor/mediapipe/'.length)));
      if (rel.startsWith('vendor/utif/')) return await fileResponse(within(path.join(ROOT, 'node_modules', 'utif'), rel.slice('vendor/utif/'.length)));
      if (rel.startsWith('vendor/pako/')) return await fileResponse(within(path.join(ROOT, 'node_modules', 'pako'), rel.slice('vendor/pako/'.length)));
      if (rel.startsWith('models/')) return await fileResponse(within(MODELS, rel.slice('models/'.length)));
      return await fileResponse(within(RENDERER, rel || 'index.html'));
    }
    if (u.host === 'img') {
      const p = u.searchParams.get('p');
      if (!p || !allowed(p)) return notFound('not in an open project');
      if (rel === 'meta') return new Response(JSON.stringify(await raw.readMeta(p)), { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
      if (rel === 'preview') {
        const o = +u.searchParams.get('o') || 1;
        if (raw.isRaw(p)) {
          const r = await raw.rawPreview(p, o);
          return new Response(r.data, { headers: { 'content-type': 'image/jpeg', 'x-source': 'embedded-preview', 'x-size': r.w + 'x' + r.h, 'cache-control': 'max-age=600', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-source, x-size' } });
        }
        return await fileResponse(p, { 'x-source': 'image', 'cache-control': 'max-age=600' });
      }
    }
    if (u.host === 'video') {
      if (rel === 'file') { // an original clip (or its proxy), read only
        const p = u.searchParams.get('p');
        if (!p || !allowed(p) || !video.VIDEO.test(p)) return notFound('not in an open album');
        return await rangeResponse(req, p, VTYPE[path.extname(p).toLowerCase()] || 'application/octet-stream');
      }
      const [kind, pid, name] = rel.split('/'); // prev/<projectId>/<clipId>.webm
      if (kind !== 'prev' || !/^[a-z0-9-]+$/i.test(pid || '') || !/^[a-z0-9-]+\.(webm|mp4)$/i.test(name || '')) return notFound();
      const f = path.join(store.cacheDir(pid), 'vp', name);
      if (!fs.existsSync(f)) return notFound();
      return await rangeResponse(req, f, VTYPE[path.extname(f)]);
    }
    if (u.host === 'cache') {
      // cache/<projectId>/<kind>/<name>.jpg
      const [pid, kind, name] = rel.split('/');
      if (!/^[a-z0-9-]+$/i.test(pid || '') || !/^(thumb|mid|big|vf)$/.test(kind || '') || !/^[a-z0-9-]+\.jpg$/i.test(name || '')) return notFound();
      const dir = path.join(store.cacheDir(pid), kind);
      const f = path.join(dir, name);
      if (req.method === 'PUT') {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(f, Buffer.from(await req.arrayBuffer()));
        return new Response('ok');
      }
      if (!fs.existsSync(f)) return notFound();
      return await fileResponse(f, { 'cache-control': 'no-cache' });
    }
  } catch (e) {
    return new Response(String(e.message || e), { status: 500, headers: { 'access-control-allow-origin': '*' } });
  }
  return notFound();
}

function lrBase() { const s = store.getSettings(); return s.lrDir || path.join(app.getPath('pictures'), 'Cull Studio Pro'); }

function createWindow() {
  const s = store.getSettings();
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 680, backgroundColor: '#101114', show: false,
    // Mac: the usual red / yellow / green buttons inside our own title bar. Windows: our own buttons.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 30 } } : { frame: false }),
    icon: path.join(ROOT, 'build', 'icon.png'), title: 'Cull Studio Pro',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
  });
  win.loadURL('csp://app/index.html' + (s.theme === 'light' ? '#light' : ''));
  win.once('ready-to-show', () => { win.show(); if (process.env.CSP_MAXIMIZE) win.maximize(); });
  updater.init(win, st => { if (!win.isDestroyed()) win.webContents.send('update:status', st); });
  win.on('maximize', () => win.webContents.send('win:state', true));
  win.on('unmaximize', () => win.webContents.send('win:state', false));
  // Let the page save before the window goes away (Alt+F4, taskbar close, shutdown)
  win.on('close', e => {
    if (win.forceClose) return;
    e.preventDefault();
    win.webContents.send('app:before-close');
    setTimeout(() => { if (!win.isDestroyed()) { win.forceClose = true; win.close(); } }, 4000);
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
}

const SKIP_DIRS = /^(\.|\$RECYCLE\.BIN$|System Volume Information$|@eaDir$)/i;
async function scan(folder, out) {
  let entries;
  try { entries = await fs.promises.readdir(folder, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    const p = path.join(folder, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) await scan(p, out); }
    else if (e.isFile() && (raw.isRaw(p) || raw.isImage(p)) && !e.name.startsWith('._')) {
      try { const st = await fs.promises.stat(p); out.push({ path: p, size: st.size, mtime: st.mtimeMs }); } catch (err) { /* vanished */ }
    }
  }
  return out;
}

function registerIpc() {
  ipcMain.handle('win:min', () => win.minimize());
  ipcMain.handle('win:max', () => (win.isMaximized() ? win.unmaximize() : win.maximize(), win.isMaximized()));
  ipcMain.handle('win:close', () => { win.forceClose = true; win.close(); });
  ipcMain.handle('win:fullscreen', (e, v) => { win.setFullScreen(typeof v === 'boolean' ? v : !win.isFullScreen()); return win.isFullScreen(); });
  ipcMain.handle('dialog:folder', async (e, opts = {}) => {
    const r = await dialog.showOpenDialog(win, { title: opts.title || 'Choose folder', defaultPath: opts.defaultPath || undefined, properties: ['openDirectory', 'createDirectory', ...(opts.multi ? ['multiSelections'] : [])] });
    return r.canceled ? null : r.filePaths;
  });
  // Send to Lightroom Classic: copy the photos (with rating/label sidecars) into a new folder, then
  // start Lightroom Classic with that folder so its Import window opens on them.
  ipcMain.handle('lr:find', async () => ({ exe: await lightroom.find(store.getSettings().lrPath), base: lrBase() }));
  ipcMain.handle('lr:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Where is Lightroom Classic? (Lightroom.exe)', defaultPath: process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Adobe') : undefined, filters: process.platform === 'win32' ? [{ name: 'Lightroom Classic', extensions: ['exe'] }] : [], properties: ['openFile'] });
    if (r.canceled) return null;
    store.setSettings({ lrPath: r.filePaths[0] });
    return r.filePaths[0];
  });
  ipcMain.handle('lr:send', async (e, items, opts) => {
    const safe = String(opts.album || 'Album').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Album';
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    const dest = path.join(lrBase(), `${safe} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`);
    const r = await exporter.copyItems(items, { dest, keepStructure: false, writeXmp: true, includeSidecars: true, xmpMap: opts.xmpMap, replaceEdits: !!opts.replaceEdits }, progress('export:progress'));
    const exe = await lightroom.find(store.getSettings().lrPath);
    let opened = false, openError = null;
    if (exe && r.copied) { try { await lightroom.open(exe, dest); opened = true; } catch (err) { openError = err.message; } }
    return { ...r, dest, exe, opened, openError };
  });
  ipcMain.handle('dialog:save', async (e, opts = {}) => {
    const r = await dialog.showSaveDialog(win, { title: opts.title, defaultPath: opts.defaultPath, filters: opts.filters });
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle('fs:scan', async (e, folders) => {
    const out = [];
    for (const f of folders) await scan(path.resolve(f), out);
    return out;
  });
  ipcMain.handle('fs:exists', (e, p) => fs.existsSync(p));
  ipcMain.handle('roots:set', (e, roots) => { allowedRoots = (roots || []).map(r => path.resolve(r)); return true; });
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:set', (e, patch) => store.setSettings(patch));
  ipcMain.handle('settings:reset', () => store.resetSettings());
  ipcMain.handle('proj:list', () => store.listProjects());
  ipcMain.handle('proj:load', (e, id) => store.loadProject(id));
  ipcMain.handle('proj:save', (e, id, json) => store.saveProject(id, json));
  ipcMain.handle('proj:saveEmb', (e, id, json) => store.saveEmb(id, json));
  ipcMain.handle('proj:delete', (e, id) => store.deleteProject(id));
  ipcMain.handle('cache:size', () => store.cacheSize());
  ipcMain.handle('cache:clear', () => store.clearCache());
  // Feedback: opens the user's own email; only mailto/Gmail compose to the fixed address, text capped.
  const fbArgs = (to, subject, body) => [String(to).slice(0, 100), String(subject).slice(0, 200), String(body).slice(0, 1800)];
  ipcMain.handle('feedback:mail', (e, ...a) => { const [to, su, bo] = fbArgs(...a); if (!/^[^@\s?&]+@[^@\s?&]+$/.test(to)) return false; shell.openExternal(`mailto:${to}?subject=${encodeURIComponent(su)}&body=${encodeURIComponent(bo)}`); return true; });
  ipcMain.handle('feedback:gmail', (e, ...a) => { const [to, su, bo] = fbArgs(...a); shell.openExternal(`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(su)}&body=${encodeURIComponent(bo)}`); return true; });
  ipcMain.handle('feedback:copy', (e, t) => { clipboard.writeText(String(t).slice(0, 5000)); return true; });
  ipcMain.handle('shell:show', (e, p) => { if (fs.existsSync(p)) shell.showItemInFolder(p); });
  ipcMain.handle('shell:open', (e, p) => { if (fs.existsSync(p)) shell.openPath(p); });
  ipcMain.handle('license:status', () => license.status());
  ipcMain.handle('sys:info', async () => {
    let gpu = null;
    try { gpu = await app.getGPUInfo('basic'); } catch (e) { gpu = null; }
    return {
      version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
      platform: process.platform + ' ' + os.release(), arch: process.arch, cpus: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model,
      memGB: Math.round(os.totalmem() / 1073741824), gpuFeatures: app.getGPUFeatureStatus(), gpuDevices: gpu && gpu.gpuDevice,
      userData: app.getPath('userData'), license: license.status()
    };
  });
  const progress = ch => (n, t) => win.webContents.send(ch, n, t);
  ipcMain.handle('export:xmp', async (e, items, map, opts) => exporter.writeSidecars(items, map, path.join(app.getPath('userData'), 'xmp-backups'), progress('export:progress'), opts || {}));
  // Styles: read Lightroom .xmp files the person picks (sidecars or exported presets)
  ipcMain.handle('style:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Load a style from Lightroom (.xmp)', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Lightroom settings (.xmp)', extensions: ['xmp'] }] });
    if (r.canceled) return [];
    const out = [];
    for (const f of r.filePaths.slice(0, 50)) {
      try { const st = await fs.promises.stat(f); if (st.size > 4 * 1024 * 1024) { out.push({ file: f, error: 'File too large' }); continue; } out.push({ file: f, text: await fs.promises.readFile(f, 'utf8') }); } catch (err) { out.push({ file: f, error: err.message }); }
    }
    return out;
  });
  // A finished JPEG rendered with a style: a new file in the chosen folder (never over an existing file).
  ipcMain.handle('edit:save', async (e, dest, name, bytes, src, values) => {
    await fs.promises.mkdir(dest, { recursive: true });
    let out = Buffer.from(bytes);
    if (src && allowed(src) && xmp.isJpeg(src)) { try { out = withExif(out, await fs.promises.readFile(src)); } catch (err) { /* keep the image without camera details */ } }
    const base = String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) || 'photo';
    let target = path.join(dest, base + '.jpg');
    for (let i = 1; fs.existsSync(target); i++) target = path.join(dest, `${base}_${i}.jpg`);
    await fs.promises.writeFile(target, out, { flag: 'wx' });
    if (values && (values.rating != null || values.label)) { try { await xmp.writeJpegXmp(target, { rating: values.rating, label: values.label, dev: null }); } catch (err) { /* rating is optional */ } }
    return target;
  });
  ipcMain.handle('export:copy', async (e, items, opts) => exporter.copyItems(items, opts, progress('export:progress')));
  ipcMain.handle('export:csv', async (e, file, header, rows) => exporter.writeCsv(file, header, rows));
  // Video Mode
  ipcMain.handle('video:available', () => video.available());
  ipcMain.handle('video:scan', async (e, folders) => video.scan(folders));
  ipcMain.handle('video:analyse', async (e, pid, clip) => { try { return await video.analyse(clip, store.cacheDir(pid), pc => win.webContents.send('video:progress', clip.id, pc)); } catch (err) { return { error: err.message, code: err.code || null }; } });
  ipcMain.handle('video:cancel', (e, id) => (id ? video.cancel(id) : video.cancelAll(), true));
  ipcMain.handle('video:poster', async (e, pid, clip, t) => { await video.poster(clip, store.cacheDir(pid), t); return true; });
  ipcMain.handle('video:preview', async (e, pid, clip, dur) => { const f = await video.preview(clip, store.cacheDir(pid), pc => win.webContents.send('video:pvprogress', clip.id, pc), dur); return `csp://video/prev/${pid}/${path.basename(f)}`; });
  ipcMain.handle('video:export', async (e, list, opts) => video.exportClips(list, opts, progress('export:progress')));
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:download', () => updater.download());
  ipcMain.handle('update:install', () => updater.install());
  ipcMain.handle('update:status', () => updater.status());
}

app.whenReady().then(() => {
  store.init(app.getPath('userData'));
  protocol.handle('csp', handle);
  registerIpc();
  createWindow();
});
app.on('window-all-closed', () => app.quit());
// Mac menu bar: the standard app / Edit / Window menus so Cmd+Q, Cmd+C / V, Cmd+H, Cmd+M work as Mac users expect.
if (process.platform === 'darwin') app.whenReady().then(() => Menu.setApplicationMenu(Menu.buildFromTemplate([
  { role: 'appMenu' }, { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'togglefullscreen' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
  { role: 'windowMenu' }
])));
