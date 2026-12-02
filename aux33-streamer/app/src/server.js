// AUX33 Streamer control app: web page + API.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config, streams } from './config.js';
import * as store from './store.js';
import * as engine from './engine.js';
import * as rec from './recordings.js';
import * as alerts from './alerts.js';
import * as updater from './update.js';
import * as ai from './ai.js';
import * as highlights from './highlights.js';
import * as chat from './chat.js';
import * as youtube from './youtube.js';
import * as facebook from './facebook.js';
import * as conns from './connections.js';
import * as preview from './preview.js';
import { ensureSlates, setCustomSlate, resetSlate, slateFile } from './slate.js';
import { log, warn } from './log.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const COOKIE = 'aux33';
const SESSION_DAYS = 30;

if (!config.adminPassword) { console.error('ADMIN_PASSWORD is not set in .env'); process.exit(1); }

// ---------- login ----------
const signKey = crypto.createHash('sha256').update(config.internalSecret + '|' + config.adminPassword).digest();
const sign = (v) => crypto.createHmac('sha256', signKey).update(v).digest('base64url');
function makeToken() { const t = String(Date.now()); return `${t}.${sign(t)}`; }
function validToken(tok) {
  if (!tok) return false;
  const [t, sig] = tok.split('.');
  if (!t || !sig) return false;
  const good = sign(t);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return false;
  return Date.now() - Number(t) < SESSION_DAYS * 86400_000;
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2));
}
const loggedIn = (req) => validToken(cookies(req)[COOKIE]);
function samePassword(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
const failedLogins = new Map(); // ip -> [times]
// Cookies are marked secure when the page is opened over HTTPS (the cloud server). A home NAS uses plain http.
const secureFlag = (req) => (req.headers['x-forwarded-proto'] === 'https' ? ' Secure;' : '');
function clientIp(req) { return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress; }

// ---------- helpers ----------
function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('That file is too big.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function json(req) { const b = await readBody(req); return b.length ? JSON.parse(b.toString()) : {}; }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, urlPath) {
  const file = path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
  return true;
}

function sendFile(req, res, file, { download = false, type = 'video/mp4' } = {}) {
  const size = fs.statSync(file).size;
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${path.basename(file).replace(/"/g, '')}"`;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const start = m[1] ? Number(m[1]) : size - Number(m[2]);
    const end = m[1] && m[2] ? Number(m[2]) : size - 1;
    if (start >= size || end >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': size });
    fs.createReadStream(file).pipe(res);
  }
}

// Stream keys are shown as "••••1234" so nobody can read them over your shoulder.
const mask = (k) => (k ? '••••' + k.slice(-4) : '');
function publicDest(d) { return { ...d, key: mask(d.key), hasKey: !!d.key }; }

function publicSettings() {
  const s = store.get();
  return {
    destinations: s.destinations.map(publicDest),
    quality: s.quality,
    backupSlate: s.backupSlate,
    slateAfterSeconds: s.slateAfterSeconds,
    verticalSource: s.verticalSource,
    featureSeconds: s.featureSeconds,
    graphics: { ...s.graphics, hasLogo: fs.existsSync(engine.logoBugFile()) },
    publicAddress: s.publicAddress,
    presets: s.presets,
    schedule: [...s.schedule].sort((a, b) => a.at - b.at),
    ai: { ...s.ai, pcToken: s.ai.pcToken ? mask(s.ai.pcToken) : '', hasLogo: fs.existsSync(ai.logoPath()), builtInAvailable: !!config.aiUrl },
    alerts: { ...s.alerts, pushoverToken: s.alerts.pushoverToken ? mask(s.alerts.pushoverToken) : '' },
  };
}

function setupInfo(req) {
  // On a home NAS there is no fixed address: use the one the page was opened with.
  const seen = (req.headers.host || 'localhost').replace(/:\d+$/, '');
  const host = store.get().publicAddress || config.publicIp || seen;
  const page = config.publicHost ? `https://${config.publicHost}` : `http://${req.headers.host}`;
  return {
    srtUrl: `srt://${host}:8890?streamid=publish:${streams.live()}`,
    srtVerticalUrl: `srt://${host}:8890?streamid=publish:${streams.vertical()}`,
    rtmpServer: `rtmp://${host}:1935/live`,
    rtmpVerticalServer: `rtmp://${host}:1935/vertical`,
    streamKey: config.ingestKey,
    controlPage: page,
    nasUrl: config.nasPassword && config.publicHost ? `https://${config.publicHost}/nas/` : null,
    nasUser: config.nasUser,
    nasPassword: config.nasPassword,
  };
}

// ---------- client delivery pages ----------
// Each event gets a private link (no login) where the client can download their recording, shorts and clips.
const deliverKey = (id) => crypto.createHmac('sha256', config.internalSecret).update('deliver:' + id).digest('hex').slice(0, 24);
const safeEv = (s) => (s || 'Event').replace(/[^\w\- ]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Event';
function deliveryFiles(ev) {
  const out = [];
  for (const f of ev.files || []) {
    const full = rec.resolve('finished', f);
    if (full) out.push({ kind: 'finished', name: f, label: f.includes('(vertical)') ? 'Full recording (vertical)' : 'Full recording', size: fs.statSync(full).size, full });
  }
  for (const g of highlights.list()) {
    if (!(ev.files || []).includes(g.recording)) continue;
    for (const x of g.shorts.filter((y) => y.file)) {
      const full = highlights.resolveFile(g.folder, x.file);
      if (full) out.push({ kind: 'short', name: `${g.folder}/${x.file}`, label: `Short #${x.rank}: “${x.text.split(/[.?!]/)[0].slice(0, 70)}”`, size: fs.statSync(full).size, full });
    }
  }
  const tag = safeEv(ev.name);
  for (const c of rec.clips()) {
    if (!c.file.includes(tag) || c.modified < ev.start - 60_000 || c.modified > (ev.end || Date.now()) + 3 * 3600_000) continue;
    if (!/ vertical captions\.mp4$/.test(c.file) && /vertical\.mp4$/.test(c.file)) continue; // offer the captioned vertical + landscape
    out.push({ kind: 'clip', name: c.file, label: /captions/.test(c.file) ? 'Clip (vertical, captions)' : 'Clip (landscape)', size: c.size, full: rec.resolve('clips', c.file) });
  }
  return out.filter((x) => x.full);
}
async function deliver(req, res, url) {
  const m = /^\/deliver\/([\w-]+)\/([0-9a-f]{24})(\/data|\/file)?$/.exec(url.pathname);
  if (!m) return send(res, 404, 'not found');
  const ev = engine.events().find((e) => e.id === m[1]);
  const good = Buffer.from(deliverKey(m[1]));
  if (!ev || !crypto.timingSafeEqual(Buffer.from(m[2]), good)) return send(res, 404, 'This link is not valid any more.');
  if (!m[3]) return serveStatic(req, res, '/deliver.html') || send(res, 404, 'not found');
  const files = deliveryFiles(ev);
  if (m[3] === '/data') {
    return send(res, 200, { name: ev.name, start: ev.start, end: ev.end,
      files: files.map((f, i) => ({ i, kind: f.kind, label: f.label, size: f.size, url: `${url.pathname.replace(/\/data$/, '/file')}?i=${i}` })) });
  }
  const f = files[Number(url.searchParams.get('i'))];
  if (!f) return send(res, 404, 'not found');
  return sendFile(req, res, f.full, { download: url.searchParams.has('download') });
}

const overlayKey = crypto.createHmac('sha256', config.internalSecret).update('overlay').digest('hex').slice(0, 20);

const cleanPreset = (b, old = {}) => ({
  id: old.id || crypto.randomUUID(),
  name: String(b.name ?? old.name ?? '').slice(0, 40) || 'Preset',
  eventName: String(b.eventName ?? old.eventName ?? '').slice(0, 60),
  destinationIds: Array.isArray(b.destinationIds) ? b.destinationIds.map(String) : old.destinationIds || [],
  title: String(b.title ?? old.title ?? '').slice(0, 100),
  description: String(b.description ?? old.description ?? '').slice(0, 5000),
});

const cleanDest = (b, old = {}) => ({
  id: old.id || crypto.randomUUID(),
  name: String(b.name ?? old.name ?? '').slice(0, 40) || 'Destination',
  platform: ['youtube', 'facebook', 'instagram', 'custom'].includes(b.platform) ? b.platform : old.platform || 'custom',
  url: String(b.url ?? old.url ?? '').trim(),
  // a key that still looks masked means "unchanged"
  key: b.key === undefined || String(b.key).startsWith('••••') ? old.key || '' : String(b.key).trim(),
  feed: b.feed === 'vertical' ? 'vertical' : b.feed === 'main' ? 'main' : old.feed || 'main',
  enabled: b.enabled ?? old.enabled ?? true,
});

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const m = req.method;

  // Media server asks us: "may this connection publish/read?" (internal only, never via the public site)
  if (p === '/internal/mediamtx-auth' && m === 'POST') {
    if (req.headers['x-forwarded-for']) return send(res, 404, 'not found');
    const a = await json(req);
    const isApp = a.user === 'app' && samePassword(a.password || '', config.internalSecret);
    if (isApp) return send(res, 200, 'ok');
    if (a.action === 'publish' && (a.path === streams.live() || a.path === streams.vertical())) return send(res, 200, 'ok');
    return send(res, 401, 'no');
  }

  if (p === '/api/login' && m === 'POST') {
    const ip = clientIp(req);
    const recent = (failedLogins.get(ip) || []).filter((t) => Date.now() - t < 15 * 60_000);
    if (recent.length >= 10) return send(res, 429, { error: 'Too many wrong passwords. Wait 15 minutes.' });
    const { password } = await json(req);
    if (!samePassword(password || '', config.adminPassword)) {
      recent.push(Date.now()); failedLogins.set(ip, recent);
      return send(res, 401, { error: 'Wrong password.' });
    }
    failedLogins.delete(ip);
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${makeToken()}; Path=/; HttpOnly;${secureFlag(req)} SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}` });
  }
  if (p === '/api/logout' && m === 'POST') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly;${secureFlag(req)} SameSite=Lax; Max-Age=0` });
  }

  // Browser-source page with the featured comment (for OBS etc.) — protected by a secret link instead of a login.
  if (p === '/overlay' || p === '/overlay/state') {
    if (url.searchParams.get('k') !== overlayKey) return send(res, 404, 'not found');
    if (p === '/overlay/state') return send(res, 200, { featured: engine.featuredMessage() });
    return serveStatic(req, res, '/overlay.html') || send(res, 404, 'not found');
  }

  if (p.startsWith('/deliver/') && m === 'GET') return deliver(req, res, url);

  if (p.startsWith('/api/')) {
    if (!loggedIn(req)) return send(res, 401, { error: 'Please log in.' });
    return api(req, res, url, p, m);
  }

  if (m === 'GET' && serveStatic(req, res, p)) return;
  if (m === 'GET') return serveStatic(req, res, '/');
  return send(res, 404, 'not found');
}

async function api(req, res, url, p, m) {
  let mm;
  if (p === '/api/status' && m === 'GET') return send(res, 200, engine.status());
  if (p === '/api/settings' && m === 'GET') return send(res, 200, publicSettings());
  if (p === '/api/update' && m === 'GET') return send(res, 200, await updater.check());
  if (p === '/api/update' && m === 'POST') {
    if (store.get().live) return send(res, 409, { error: 'Update after the event — you are live right now.' });
    try {
      const r = await updater.update();
      send(res, 200, r);
      if (r.mode === 'quick') setTimeout(() => process.exit(0), 800); // the NAS/server starts it again with the new code
      return;
    } catch (e) { return send(res, 500, { error: e.message }); }
  }
  if (p === '/api/setup' && m === 'GET') return send(res, 200, setupInfo(req));

  if (p === '/api/settings' && m === 'PUT') {
    const b = await json(req);
    const s = store.get();
    if (s.live && (('quality' in b && b.quality !== s.quality) || ('backupSlate' in b && b.backupSlate !== s.backupSlate) || ('verticalSource' in b && b.verticalSource !== s.verticalSource))) {
      return send(res, 409, { error: 'Change quality, backup slate and vertical source when you are not live.' });
    }
    store.update((st) => {
      if (b.quality && store.QUALITY[b.quality]) st.quality = b.quality;
      if (typeof b.backupSlate === 'boolean') st.backupSlate = b.backupSlate;
      if (b.slateAfterSeconds) st.slateAfterSeconds = Math.min(30, Math.max(1, Number(b.slateAfterSeconds) || 2));
      if (['crop', 'separate'].includes(b.verticalSource)) st.verticalSource = b.verticalSource;
      if (b.graphics) {
        const g = b.graphics;
        if (typeof g.logoOn === 'boolean') st.graphics.logoOn = g.logoOn;
        if (['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(g.logoCorner)) st.graphics.logoCorner = g.logoCorner;
        if (g.logoSize) st.graphics.logoSize = Math.min(30, Math.max(4, Number(g.logoSize) || 12));
        if (g.logoOpacity) st.graphics.logoOpacity = Math.min(100, Math.max(20, Number(g.logoOpacity) || 85));
        if (g.lowerSeconds !== undefined) st.graphics.lowerSeconds = Math.min(600, Math.max(0, Number(g.lowerSeconds) || 0));
      }
      if (b.featureSeconds !== undefined) st.featureSeconds = Math.min(600, Math.max(0, Number(b.featureSeconds) || 0));
      if (typeof b.publicAddress === 'string') st.publicAddress = b.publicAddress.trim().replace(/^[a-z]+:\/\//i, '').replace(/[/:].*$/, '');
      if (b.ai) {
        const a = b.ai;
        for (const k of ['useBuiltIn', 'captionClips', 'autoHighlights', 'useLogo']) if (typeof a[k] === 'boolean') st.ai[k] = a[k];
        if (typeof a.pcUrl === 'string') st.ai.pcUrl = a.pcUrl.trim();
        if (typeof a.pcToken === 'string' && !a.pcToken.startsWith('••••')) st.ai.pcToken = a.pcToken.trim();
        if (a.shortsCount) st.ai.shortsCount = Math.min(10, Math.max(1, Number(a.shortsCount) || 5));
        if (a.shortLength) st.ai.shortLength = Math.min(90, Math.max(15, Number(a.shortLength) || 45));
      }
      if (b.alerts) {
        const a = b.alerts;
        for (const k of ['ntfyTopic', 'ntfyServer', 'pushoverUser']) if (typeof a[k] === 'string') st.alerts[k] = a[k].trim();
        if (typeof a.pushoverToken === 'string' && !a.pushoverToken.startsWith('••••')) st.alerts.pushoverToken = a.pushoverToken.trim();
        if (a.lowBitrateKbps) st.alerts.lowBitrateKbps = Math.max(100, Number(a.lowBitrateKbps) || 1500);
        for (const k of ['onInputDrop', 'onLowBitrate', 'onDestinationFail']) if (typeof a[k] === 'boolean') st.alerts[k] = a[k];
      }
    });
    if (b.graphics || b.quality) await engine.refreshLogoBug().catch(() => {});
    return send(res, 200, publicSettings());
  }

  if (p === '/api/destinations' && m === 'POST') {
    const d = cleanDest(await json(req));
    store.update((st) => st.destinations.push(d));
    await engine.destinationsChanged();
    return send(res, 200, publicSettings());
  }
  if ((mm = /^\/api\/destinations\/([\w-]+)$/.exec(p))) {
    const id = mm[1];
    const old = store.get().destinations.find((d) => d.id === id);
    if (!old) return send(res, 404, { error: 'Not found' });
    if (m === 'PUT') {
      const d = cleanDest(await json(req), old);
      store.update((st) => { st.destinations = st.destinations.map((x) => (x.id === id ? d : x)); });
    } else if (m === 'DELETE') {
      store.update((st) => { st.destinations = st.destinations.filter((x) => x.id !== id); });
    } else return send(res, 405, { error: 'no' });
    await engine.destinationsChanged();
    return send(res, 200, publicSettings());
  }

  // ----- presets -----
  if (p === '/api/presets' && m === 'POST') {
    const b = await json(req);
    store.update((st) => st.presets.push(cleanPreset(b)));
    return send(res, 200, publicSettings());
  }
  if ((mm = /^\/api\/presets\/([\w-]+)(\/apply)?$/.exec(p))) {
    const id = mm[1];
    const old = store.get().presets.find((x) => x.id === id);
    if (!old) return send(res, 404, { error: 'Preset not found' });
    if (mm[2] && m === 'POST') { engine.applyPreset(id); await engine.destinationsChanged(); return send(res, 200, publicSettings()); }
    if (m === 'PUT') { const b = await json(req); store.update((st) => { st.presets = st.presets.map((x) => (x.id === id ? cleanPreset(b, old) : x)); }); }
    else if (m === 'DELETE') store.update((st) => { st.presets = st.presets.filter((x) => x.id !== id); });
    return send(res, 200, publicSettings());
  }

  // ----- schedule -----
  if (p === '/api/schedule' && m === 'POST') {
    const b = await json(req);
    const at = Number(b.at);
    if (!at || at < Date.now() - 60_000) return send(res, 400, { error: 'Pick a start time in the future.' });
    const endAt = b.endAt ? Number(b.endAt) : null;
    if (endAt && endAt <= at) return send(res, 400, { error: 'The end time must be after the start time.' });
    if (b.source === 'video' && !rec.resolve('videos', String(b.videoFile || ''))) return send(res, 400, { error: 'Pick a video to play.' });
    store.update((st) => st.schedule.push({
      id: crypto.randomUUID(), at, endAt, status: 'waiting', note: '',
      eventName: String(b.eventName || '').slice(0, 60),
      presetId: b.presetId || null,
      source: b.source === 'video' ? 'video' : 'venue',
      videoFile: b.source === 'video' ? String(b.videoFile) : '',
    }));
    return send(res, 200, publicSettings());
  }
  if ((mm = /^\/api\/schedule\/([\w-]+)$/.exec(p)) && m === 'DELETE') {
    store.update((st) => { st.schedule = st.schedule.filter((x) => x.id !== mm[1]); });
    return send(res, 200, publicSettings());
  }

  // ----- videos to play as live -----
  if (p === '/api/videos' && m === 'POST') {
    try {
      const name = await rec.saveUpload(req, url.searchParams.get('name'));
      return send(res, 200, { ok: true, file: name });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }

  // ----- graphics: lower thirds, countdown, logo bug -----
  if (p === '/api/graphics/lower' && m === 'POST') {
    const b = await json(req);
    if (!String(b.name || '').trim()) return send(res, 400, { error: 'Type a name first.' });
    return send(res, 200, { lower: await engine.showLower({ name: String(b.name).trim(), title: String(b.title || '').trim() }) });
  }
  if (p === '/api/graphics/lower/hide' && m === 'POST') { engine.hideLower(); return send(res, 200, { ok: true }); }
  if (p === '/api/graphics/saved' && m === 'DELETE') {
    const b = await json(req);
    store.update((st) => { st.graphics.saved = st.graphics.saved.filter((x) => x.name !== b.name || x.title !== b.title); });
    return send(res, 200, publicSettings());
  }
  if (p === '/api/graphics/countdown' && m === 'POST') {
    const b = await json(req);
    try { return send(res, 200, { countdown: await engine.startCountdown({ minutes: b.minutes, title: b.title, autoSwitch: b.autoSwitch !== false }) }); }
    catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (p === '/api/graphics/countdown/stop' && m === 'POST') { engine.stopCountdown(); return send(res, 200, { ok: true }); }
  if (p === '/api/graphics/logo' && m === 'POST') {
    const buf = await readBody(req, 20_000_000);
    const tmp = engine.logoBugFile() + '.upload';
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    fs.writeFileSync(tmp, buf);
    try {
      await new Promise((resolve, reject) => execFile(config.ffmpeg, ['-y', '-loglevel', 'error', '-i', tmp, '-vf', "scale='min(800,iw)':-2,format=rgba", '-frames:v', '1', engine.logoBugFile()], (e) => (e ? reject(e) : resolve())));
    } catch { return send(res, 400, { error: 'That picture could not be read. Use a PNG (see-through background works best).' }); }
    finally { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
    store.update((st) => { st.graphics.logoOn = true; });
    await engine.refreshLogoBug().catch(() => {});
    return send(res, 200, publicSettings());
  }
  if (p === '/api/graphics/logo.png' && m === 'GET') {
    if (!fs.existsSync(engine.logoBugFile())) return send(res, 404, { error: 'none' });
    return sendFile(req, res, engine.logoBugFile(), { type: 'image/png' });
  }

  // ----- live preview -----
  if (p === '/api/preview/start' && m === 'POST') {
    const b = await json(req);
    try { return send(res, 200, await preview.start(b.quality === 'full' ? 'full' : 'low', engine.programActive())); }
    catch (e) { return send(res, 503, { error: e.message }); }
  }
  if (p.startsWith('/api/preview/hls/') && m === 'GET') return preview.proxy(req, res, p.slice('/api/preview/hls/'.length), url.search.slice(1));

  // ----- chat -----
  if (p === '/api/chat' && m === 'GET') {
    return send(res, 200, { messages: chat.list(Number(url.searchParams.get('since')) || 0), state: chat.state(), featured: engine.featuredMessage(), overlayUrl: `/overlay?k=${overlayKey}` });
  }
  if (p === '/api/chat/send' && m === 'POST') {
    const b = await json(req);
    try { return send(res, 200, await chat.send(b.text, b.target)); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (p === '/api/chat/feature' && m === 'POST') {
    const b = await json(req);
    const msg = chat.find(String(b.id)) || (b.text ? { id: 'custom-' + Date.now(), author: String(b.author || ''), platform: '', text: String(b.text) } : null);
    if (!msg) return send(res, 404, { error: 'Message not found' });
    return send(res, 200, { featured: await engine.feature(msg) });
  }
  if (p === '/api/chat/hide' && m === 'POST') { engine.hideFeatured(); return send(res, 200, { ok: true }); }

  // ----- platform connections -----
  if (p === '/api/connections' && m === 'GET') return send(res, 200, { youtube: youtube.publicState(), facebook: facebook.publicState(), youtubeClientId: conns.get().youtube.clientId || '', facebookAppId: conns.get().facebook.appId || '' });
  if (p === '/api/connections/youtube' && m === 'POST') {
    const b = await json(req);
    youtube.setClient(b.clientId, b.clientSecret);
    try { return send(res, 200, { youtube: await youtube.startSignIn() }); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (p === '/api/connections/youtube/disconnect' && m === 'POST') { youtube.disconnect(); return send(res, 200, { ok: true }); }
  if (p === '/api/connections/facebook' && m === 'POST') {
    const b = await json(req);
    try { return send(res, 200, { facebook: await facebook.connect(b.appId, b.appSecret, b.token) }); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (p === '/api/connections/facebook/watch' && m === 'POST') { facebook.setWatch((await json(req)).ids || []); return send(res, 200, { facebook: facebook.publicState() }); }
  if (p === '/api/connections/facebook/disconnect' && m === 'POST') { facebook.disconnect(); return send(res, 200, { ok: true }); }

  // ----- post a short / clip -----
  if (p === '/api/post' && m === 'POST') {
    const b = await json(req);
    const file = b.kind === 'clips' ? rec.resolve('clips', String(b.file || '')) : highlights.resolveFile(String(b.folder || ''), String(b.file || ''));
    if (!file || !file.endsWith('.mp4')) return send(res, 404, { error: 'Video not found' });
    const title = String(b.title || '').trim() || path.basename(file, '.mp4');
    try {
      const r = b.platform === 'facebook'
        ? await facebook.uploadReel(b.pageId, file, title)
        : await youtube.uploadShort(file, title, String(b.description || ''), b.privacy === 'unlisted' ? 'unlisted' : 'public');
      log(`posted ${path.basename(file)} to ${b.platform}: ${r.url}`);
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }

  // ----- AI -----
  if (p === '/api/ai/status' && m === 'GET') return send(res, 200, { helpers: await ai.status() });
  if (p === '/api/ai/highlights' && m === 'POST') {
    const b = await json(req);
    const file = rec.resolve('finished', String(b.file || ''));
    if (!file) return send(res, 404, { error: 'Recording not found' });
    highlights.run(file);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/ai/logo' && m === 'POST') {
    try { await ai.setLogo(await readBody(req, 20_000_000)); } catch { return send(res, 400, { error: 'That picture could not be read. Use a PNG (see-through background works best).' }); }
    store.update((st) => { st.ai.useLogo = true; });
    return send(res, 200, publicSettings());
  }
  if (p === '/api/ai/logo.png' && m === 'GET') {
    if (!fs.existsSync(ai.logoPath())) return send(res, 404, { error: 'none' });
    return sendFile(req, res, ai.logoPath(), { type: 'image/png' });
  }
  if (p === '/api/shorts/make' && m === 'POST') {
    const b = await json(req);
    highlights.makeShort(String(b.folder || ''), b.rank, { start: Number(b.start), end: Number(b.end) }).catch((e) => warn('make short failed:', e.message));
    return send(res, 200, { ok: true });
  }
  if ((mm = /^\/api\/shorts\/([^/]+)\/([^/]+)$/.exec(p))) {
    const file = highlights.resolveFile(decodeURIComponent(mm[1]), decodeURIComponent(mm[2]));
    if (!file) return send(res, 404, { error: 'Not found' });
    if (m === 'GET') return sendFile(req, res, file, { download: url.searchParams.has('download'), type: file.endsWith('.mp4') ? 'video/mp4' : 'text/plain; charset=utf-8' });
    if (m === 'DELETE') { fs.unlinkSync(file); return send(res, 200, { ok: true }); }
  }

  // ----- Clip that -----
  if (p === '/api/clip' && m === 'POST') {
    try { const file = await engine.clipThat((await json(req)).seconds); return send(res, 200, { ok: true, file }); }
    catch (e) { return send(res, 400, { error: e.message }); }
  }

  if (p === '/api/live' && m === 'POST') {
    const b = await json(req);
    try {
      await engine.goLive(b.eventName, { source: b.source, videoFile: b.videoFile, endWhenVideoEnds: b.endWhenVideoEnds });
      if (Number(b.countdownMinutes) > 0) await engine.startCountdown({ minutes: b.countdownMinutes, title: b.eventName });
    } catch (e) { return send(res, 400, { error: e.message }); }
    return send(res, 200, engine.status());
  }
  if (p === '/api/end' && m === 'POST') { await engine.end(); return send(res, 200, engine.status()); }
  if (p === '/api/slate' && m === 'POST') { engine.setForceSlate((await json(req)).on); return send(res, 200, engine.status()); }

  if (p === '/api/slate-image' && m === 'POST') {
    const buf = await readBody(req, 25_000_000);
    try { await setCustomSlate(buf); } catch { return send(res, 400, { error: 'That picture could not be read. Use a PNG or JPG.' }); }
    await engine.slateChanged();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/slate-image/reset' && m === 'POST') { await resetSlate(); await engine.slateChanged(); return send(res, 200, { ok: true }); }
  if ((mm = /^\/api\/slate-image\/(main|vertical)\.png$/.exec(p)) && m === 'GET') {
    return sendFile(req, res, slateFile(mm[1]), { type: 'image/png' });
  }

  if (p === '/api/alerts/test' && m === 'POST') {
    const results = await alerts.send('Test alert', 'If you can read this on your phone, alerts are working.', { key: 'test-' + Date.now(), priority: 'default', tags: 'bell' });
    const ok = (results || []).some((r) => r.status === 'fulfilled' && r.value.ok);
    return send(res, ok ? 200 : 400, ok ? { ok: true } : { error: 'Could not send. Check the topic name / Pushover keys.' });
  }

  if (p === '/api/recordings' && m === 'GET') {
    const strip = (x) => ({ file: x.file, size: x.size, start: x.start, modified: x.modified });
    return send(res, 200, {
      finished: rec.finished(),
      clips: rec.clips(),
      shorts: highlights.list(),
      shortsJobs: highlights.jobStatus(),
      videos: rec.videos(),
      pieces: [...rec.pieces('live').map(strip).map((x) => ({ ...x, kind: 'live' })), ...rec.pieces('vertical').map(strip).map((x) => ({ ...x, kind: 'vertical' }))].sort((a, b) => b.start - a.start),
      events: engine.events().slice(0, 50).map((e) => {
        const files = deliveryFiles(e);
        return { ...e, deliverUrl: `/deliver/${e.id}/${deliverKey(e.id)}`, counts: { shorts: files.filter((f) => f.kind === 'short').length, clips: files.filter((f) => f.kind === 'clip').length } };
      }),
      joining: rec.jobStatus(),
      disk: await rec.diskFree(),
    });
  }
  if (p === '/api/recordings/join' && m === 'POST') {
    const b = await json(req);
    rec.joinEvent({ name: b.name || 'Joined', from: Number(b.from) || 0, to: Number(b.to) || Date.now() });
    return send(res, 200, { ok: true });
  }
  if ((mm = /^\/api\/recordings\/(finished|live|vertical|clips|videos)\/(.+)$/.exec(p))) {
    const file = rec.resolve(mm[1], decodeURIComponent(mm[2]));
    if (!file) return send(res, 404, { error: 'Not found' });
    if (m === 'GET') return sendFile(req, res, file, { download: url.searchParams.has('download') });
    if (m === 'DELETE') { fs.unlinkSync(file); return send(res, 200, { ok: true }); }
  }
  return send(res, 404, { error: 'Unknown request' });
}

// ---------- start ----------
store.load();
await ensureSlates();
http.createServer((req, res) => {
  handle(req, res).catch((e) => { warn('request failed', req.url, e.message); if (!res.headersSent) send(res, 500, { error: e.message }); });
}).listen(config.port, () => log(`AUX33 Streamer control page listening on ${config.port}`));
engine.startMonitor();
// switch on browser video in the media server as soon as it answers
const hlsTimer = setInterval(async () => { if (await preview.ensureHls()) clearInterval(hlsTimer); }, 5000);
engine.resume();
