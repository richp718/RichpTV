'use strict';
// Video culling, main-process side. Everything goes through ffmpeg / ffprobe (bundled LGPL build on
// Windows). Original clips are only ever read; analysis frames, previews and stills go to the cache
// or to the export folder the photographer picks.
//
// Per clip we measure, for every second of footage:
//   sh  sharpness   (Laplacian spread of the sharpest tiles, 320 px wide frames, 4 per second)
//   j   shake       (camera jitter: frame-to-frame motion minus its 1-second average, % of frame width)
//   m   brightness  (mean luma 0-255)
// Decisions are made in the renderer (vengine.mjs) from these numbers, so sensitivity changes are instant.
const fs = require('fs'), path = require('path');
const { spawn, execFile } = require('child_process');

const VIDEO = /\.(mp4|mov|m4v|mxf|mts|m2ts|avi|mkv|webm|r3d|braw)$/i;
const RAWV = /\.(r3d|braw)$/i;
const AW = 320, MFPS = 12, SHARP_EVERY = 3, FRAME_STEP = 2; // analysis width, motion fps, sharpness every Nth frame, seconds between frame grabs

// ---------- ffmpeg location ----------
let bins = null;
function findBins() {
  if (bins) return bins;
  const exe = process.platform === 'win32' ? '.exe' : '';
  const dirs = [];
  if (process.env.CSP_FFMPEG_DIR) dirs.push(process.env.CSP_FFMPEG_DIR);
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'ffmpeg'));
  dirs.push(path.join(__dirname, '..', '..', 'vendor', 'ffmpeg'));
  for (const d of dirs) {
    const f = path.join(d, 'ffmpeg' + exe), p = path.join(d, 'ffprobe' + exe);
    if (fs.existsSync(f) && fs.existsSync(p)) return (bins = { ffmpeg: f, ffprobe: p, bundled: true });
  }
  return (bins = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', bundled: false }); // on PATH (development and tests)
}
function available() {
  const b = findBins();
  return new Promise(res => execFile(b.ffprobe, ['-version'], { windowsHide: true }, err => res(err ? { ok: false, error: 'ffmpeg was not found' } : { ok: true, bundled: b.bundled })));
}

// ---------- finding clips ----------
const SKIP_DIRS = /^(\.|\$RECYCLE\.BIN$|System Volume Information$|@eaDir$)/i;
async function walk(dir, out) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) await walk(p, out); }
    else if (e.isFile() && !e.name.startsWith('._') && VIDEO.test(e.name)) {
      try { const st = await fs.promises.stat(p); out.push({ path: p, size: st.size, mtime: st.mtimeMs }); } catch (err) { /* vanished */ }
    }
  }
  return out;
}
const stem = p => path.basename(p).replace(/\.[^.]+$/, '');
// A RED clip is split into A001_C001_xxxx_001.R3D, _002.R3D ...: one clip, first segment is the one to read.
const redBase = p => stem(p).replace(/_\d{3}$/, '');
// Proxy names cameras and people use: same name, or with _P / _proxy / -proxy / " proxy" added.
const proxyKey = p => stem(p).toLowerCase().replace(/([ _-]?(p|proxy|proxies|prx))$/i, '');
function idOf(s) { let h = 0xcbf29ce4 >>> 0, h2 = 0x84222325 >>> 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h = Math.imul(h ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ c, 0x01000193 + i) >>> 0; } return h.toString(36) + h2.toString(36); }
const common = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };

// Groups files into clips: R3D segments joined, RAW clips matched to a proxy file when there is one,
// and proxies not listed again as clips of their own.
function groupClips(files) {
  const raws = new Map(), plain = [];
  for (const f of files) {
    if (/\.r3d$/i.test(f.path)) {
      const key = path.join(path.dirname(f.path), redBase(f.path)).toLowerCase();
      if (!raws.has(key)) raws.set(key, { base: redBase(f.path), files: [] });
      raws.get(key).files.push(f);
    } else if (/\.braw$/i.test(f.path)) raws.set(f.path.toLowerCase(), { base: stem(f.path), files: [f] });
    else plain.push(f);
  }
  const used = new Set(), clips = [];
  for (const [, r] of raws) {
    r.files.sort((a, b) => a.path.localeCompare(b.path));
    const first = r.files[0], k = r.base.toLowerCase();
    // proxy: a plain video whose name (minus proxy suffix) is the clip name, or starts with it; nearest folder wins
    const cands = plain.filter(f => { const pk = proxyKey(f.path); return pk === k || (pk.startsWith(k) && pk.length - k.length <= 8) || (k.startsWith(pk) && pk.length >= 8 && k.length - pk.length <= 8); });
    cands.sort((a, b) => common(b.path.toLowerCase(), first.path.toLowerCase()) - common(a.path.toLowerCase(), first.path.toLowerCase()));
    const proxy = cands[0] || null;
    if (proxy) used.add(proxy.path);
    clips.push({
      id: idOf(first.path.toLowerCase()), name: r.base, path: first.path, ext: path.extname(first.path).slice(1).toLowerCase(),
      files: r.files.map(f => f.path), size: r.files.reduce((a, f) => a + f.size, 0), mtime: first.mtime, raw: true,
      proxy: proxy ? proxy.path : null
    });
  }
  for (const f of plain) {
    if (used.has(f.path)) continue;
    clips.push({ id: idOf(f.path.toLowerCase()), name: stem(f.path), path: f.path, ext: path.extname(f.path).slice(1).toLowerCase(), files: [f.path], size: f.size, mtime: f.mtime, raw: false, proxy: null });
  }
  return clips.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
}
async function scan(folders) {
  const files = [];
  for (const d of folders) await walk(path.resolve(d), files);
  return groupClips(files);
}

// ---------- metadata ----------
function run(bin, args, opts = {}) {
  return new Promise((res, rej) => {
    execFile(bin, args, { windowsHide: true, maxBuffer: 32 << 20, ...opts }, (err, out, errOut) => err ? rej(new Error((errOut || err.message).toString().trim().split('\n').pop())) : res(out));
  });
}
const frac = s => { const [a, b] = String(s || '0/1').split('/').map(Number); return b ? a / b : a || 0; };
async function probe(file) {
  const out = await run(findBins().ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out), v = (j.streams || []).find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  if (!v) throw new Error('No video stream');
  const tags = { ...(j.format && j.format.tags), ...(v.tags || {}) };
  let rot = 0;
  for (const sd of v.side_data_list || []) if (sd.rotation != null) rot = Math.abs(+sd.rotation);
  if (tags.rotate) rot = Math.abs(+tags.rotate);
  const turned = rot === 90 || rot === 270;
  const make = tags['com.apple.quicktime.make'] || tags.make || '', model = tags['com.apple.quicktime.model'] || tags.model || '';
  return {
    dur: +(v.duration || (j.format && j.format.duration) || 0), fps: +(frac(v.avg_frame_rate) || frac(v.r_frame_rate)).toFixed(3),
    w: turned ? v.height : v.width, h: turned ? v.width : v.height, codec: v.codec_name, profile: v.profile || '',
    audio: (j.streams || []).some(s => s.codec_type === 'audio'), tc: tags.timecode || null,
    camera: [make, model].filter(Boolean).join(' ').trim() || null, created: tags.creation_time || null
  };
}

// ---------- measurements ----------
function lapVar(g, w, x0, y0, x1, y1) {
  let s = 0, s2 = 0, n = 0;
  for (let y = Math.max(1, y0); y < Math.min(y1, (g.length / w) - 1); y++) {
    const r = y * w;
    for (let x = Math.max(1, x0); x < Math.min(x1, w - 1); x++) {
      const q = r + x, v = 4 * g[q] - g[q - 1] - g[q + 1] - g[q - w] - g[q + w];
      s += v; s2 += v * v; n++;
    }
  }
  return n ? s2 / n - (s / n) ** 2 : 0;
}
function sharpness(g, w, h) { // mean of the sharpest 20% of a 8x5 tile grid: the subject, not the background
  const cols = 8, rows = 5, t = [];
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) t.push(lapVar(g, w, Math.floor(tx * w / cols), Math.floor(ty * h / rows), Math.floor((tx + 1) * w / cols), Math.floor((ty + 1) * h / rows)));
  t.sort((a, b) => b - a);
  const top = t.slice(0, 8);
  return top.reduce((a, b) => a + b, 0) / top.length;
}
function profiles(g, w, h) {
  const col = new Float64Array(w), row = new Float64Array(h);
  for (let y = 0; y < h; y++) { const r = y * w; let s = 0; for (let x = 0; x < w; x++) { const v = g[r + x]; col[x] += v; s += v; } row[y] = s; }
  // gradient of the profile: shifts show as matching edges, insensitive to overall brightness changes
  const d = a => { const o = new Float64Array(a.length - 1); for (let i = 0; i < o.length; i++) o[i] = a[i + 1] - a[i]; return o; };
  return { col: d(col), row: d(row) };
}
function shift(a, b, R) { // best s with b[i] ≈ a[i - s], sub-pixel
  const n = a.length, cost = new Float64Array(2 * R + 1);
  for (let s = -R; s <= R; s++) {
    let c = 0, k = 0;
    for (let i = Math.max(R, s + R); i < Math.min(n - R, n + s - R); i++) { c += Math.abs(b[i] - a[i - s]); k++; }
    cost[s + R] = k ? c / k : Infinity;
  }
  let bi = 0; for (let i = 1; i < cost.length; i++) if (cost[i] < cost[bi]) bi = i;
  let s = bi - R;
  if (bi > 0 && bi < cost.length - 1) { const l = cost[bi - 1], m = cost[bi], r = cost[bi + 1], den = l - 2 * m + r; if (den > 0) s += 0.5 * (l - r) / den; }
  return s;
}

// Turns frames into per-second numbers, one frame at a time (an hour of footage never sits in memory).
function meter(w, h) {
  const mean = [], sh = [], dx = [0], dy = [0];
  let prev = null, n = 0;
  return {
    get count() { return n; },
    push(g) {
      let s = 0; for (let k = 0; k < g.length; k += 3) s += g[k]; mean.push(s / Math.ceil(g.length / 3));
      if (n % SHARP_EVERY === 0) sh.push([n, sharpness(g, w, h)]);
      const pr = profiles(g, w, h);
      if (prev) { dx.push(shift(prev.col, pr.col, 16)); dy.push(shift(prev.row, pr.row, 12)); }
      prev = pr; n++;
    },
    finish() {
      // camera path and its 1-second moving average; the difference is jitter (pans and tilts are smooth, shake is not)
      const px = [], py = []; let cx = 0, cy = 0;
      for (let i = 0; i < n; i++) { cx += dx[i]; cy += dy[i]; px.push(cx); py.push(cy); }
      // local straight-line fit over one second: a steady pan or tilt leaves no residual, even at the clip's ends
      const half = Math.round(MFPS / 2), jit = new Float64Array(n);
      const fit = (p, i, lo, hi) => {
        let st = 0, sp = 0, stt = 0, stp = 0, k = 0;
        for (let j = lo; j <= hi; j++) { st += j; sp += p[j]; stt += j * j; stp += j * p[j]; k++; }
        const den = k * stt - st * st, b = den ? (k * stp - st * sp) / den : 0, a = (sp - b * st) / k;
        return p[i] - (a + b * i);
      };
      for (let i = 0; i < n; i++) {
        const lo = Math.max(0, i - half), hi = Math.min(n - 1, i + half);
        jit[i] = Math.hypot(fit(px, i, lo, hi), fit(py, i, lo, hi));
      }
      const secs = Math.max(1, Math.ceil(n / MFPS));
      const out = { sh: [], j: [], m: [], mv: [] };
      let si = 0;
      for (let t = 0; t < secs; t++) {
        const a = t * MFPS, b = Math.min(n, a + MFPS);
        let jr = 0, mv = 0, m = 0, k = 0;
        for (let i = a; i < b; i++) { jr += jit[i] ** 2; mv += Math.hypot(dx[i], dy[i]); m += mean[i]; k++; }
        const ss = [];
        while (si < sh.length && sh[si][0] < b) { if (sh[si][0] >= a) ss.push(sh[si][1]); si++; }
        ss.sort((p, q) => p - q);
        out.sh.push(+(ss.length ? ss[Math.floor(ss.length / 2)] : 0).toFixed(1));
        out.j.push(+(k ? Math.sqrt(jr / k) / w * 100 : 0).toFixed(3));
        out.mv.push(+(k ? mv / k / w * 100 : 0).toFixed(2));
        out.m.push(Math.round(k ? m / k : 0));
      }
      return out;
    }
  };
}
function measure(frames, w, h) { const m = meter(w, h); for (const g of frames) m.push(g); return m.finish(); }

// ---------- analysis ----------
const running = new Map(); // clip id -> child process
function analyse(clip, cacheDir, onProgress = () => {}) {
  return (async () => {
    const src = clip.proxy || clip.path;
    if (clip.raw && !clip.proxy) throw Object.assign(new Error('RAW clip without a proxy file'), { code: 'NO_PROXY' });
    const info = await probe(src);
    const ah = Math.max(2, Math.round(AW * info.h / info.w / 2) * 2);
    const fdir = path.join(cacheDir, 'vf');
    await fs.promises.mkdir(fdir, { recursive: true });
    await fs.promises.mkdir(path.join(cacheDir, 'thumb'), { recursive: true });
    for (const f of await fs.promises.readdir(fdir)) if (f.startsWith(clip.id + '-')) await fs.promises.rm(path.join(fdir, f), { force: true });
    const args = ['-hide_banner', '-nostdin', '-v', 'error', '-i', src, '-an', '-sn', '-dn',
      '-filter_complex', `[0:v:0]split=2[m][s];[m]fps=${MFPS},scale=${AW}:${ah}:flags=area,format=gray[a];[s]fps=1/${FRAME_STEP},scale=-2:540:flags=bicubic[b]`,
      '-map', '[a]', '-f', 'rawvideo', 'pipe:1',
      '-map', '[b]', '-q:v', '4', '-f', 'image2', path.join(fdir, clip.id + '-%05d.jpg')];
    const frameSize = AW * ah, mt = meter(AW, ah);
    const total = Math.max(1, Math.round(info.dur * MFPS));
    await new Promise((res, rej) => {
      const p = spawn(findBins().ffmpeg, args, { windowsHide: true });
      running.set(clip.id, p);
      let buf = Buffer.alloc(0), err = '', last = -1;
      p.stdout.on('data', d => {
        buf = buf.length ? Buffer.concat([buf, d]) : d;
        while (buf.length >= frameSize) { mt.push(buf.subarray(0, frameSize)); buf = buf.subarray(frameSize); }
        const pc = Math.min(99, Math.floor(mt.count * 100 / total)); if (pc !== last) { last = pc; onProgress(pc); }
      });
      p.stderr.on('data', d => { err = (err + d).slice(-2000); });
      p.on('error', rej);
      p.on('close', code => { running.delete(clip.id); if (p.killed) rej(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })); else if (code) rej(new Error(err.trim().split('\n').pop() || 'ffmpeg failed (' + code + ')')); else res(); });
    });
    if (!mt.count) throw new Error('No frames could be read from this clip');
    const t0 = Date.now();
    const sec = mt.finish();
    const nFrames = (await fs.promises.readdir(fdir)).filter(f => f.startsWith(clip.id + '-')).length;
    onProgress(100);
    return { meta: info, a: { v: 1, src: clip.proxy ? 'proxy' : 'file', aw: AW, ah, fstep: FRAME_STEP, frames: nFrames, ...sec, ms: Date.now() - t0 } };
  })();
}
function cancel(id) { const p = running.get(id); if (p) p.kill(); }
function cancelAll() { for (const p of running.values()) p.kill(); }

// ---------- poster, preview, stills ----------
async function poster(clip, cacheDir, t) { // thumbnail for the grid / Home card, from the analysis frames when possible
  const n = Math.max(1, Math.round(t / FRAME_STEP) + 1);
  const f = path.join(cacheDir, 'vf', `${clip.id}-${String(n).padStart(5, '0')}.jpg`);
  const out = path.join(cacheDir, 'thumb', clip.id + '.jpg');
  if (fs.existsSync(f)) { await fs.promises.copyFile(f, out); return out; }
  await run(findBins().ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-ss', String(t), '-i', clip.proxy || clip.path, '-frames:v', '1', '-vf', 'scale=-2:360', '-q:v', '4', out]);
  return out;
}
// A small preview copy for clips the built-in player cannot play (ProRes, some HEVC, MXF...). Original untouched.
// WebM (VP8) first; if this ffmpeg lacks those encoders, H.264 through the Mac's or Windows' own encoder.
const PREVIEW_WAYS = [
  { ext: 'webm', args: ['-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '2M', '-c:a', 'libvorbis', '-q:a', '3', '-f', 'webm'] },
  { ext: 'webm', args: ['-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '2M', '-c:a', 'libopus', '-b:a', '128k', '-f', 'webm'] },
  { ext: 'mp4', args: ['-c:v', 'h264_videotoolbox', '-b:v', '4M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-f', 'mp4'] }, // Mac's own encoder
  { ext: 'mp4', args: ['-c:v', 'h264_mf', '-b:v', '4M', '-pix_fmt', 'nv12', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-f', 'mp4'] }
];
function previewOnce(src, tmp, way, onProgress, dur, key) {
  return new Promise((res, rej) => {
    const args = ['-hide_banner', '-nostdin', '-v', 'error', '-stats', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:540', ...way.args, tmp];
    const p = spawn(findBins().ffmpeg, args, { windowsHide: true });
    running.set(key, p);
    let err = '';
    p.stderr.on('data', d => {
      const s = String(d); err = (err + s).slice(-2000);
      const m = s.match(/time=(\d+):(\d+):(\d+\.?\d*)/); if (m && dur) onProgress(Math.min(99, Math.round((+m[1] * 3600 + +m[2] * 60 + +m[3]) / dur * 100)));
    });
    p.on('error', rej);
    p.on('close', code => { running.delete(key); if (p.killed) return rej(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })); code ? rej(new Error(err.trim().split('\n').filter(l => !/^frame=|^size=/.test(l)).pop() || 'preview failed')) : res(); });
  });
}
async function preview(clip, cacheDir, onProgress = () => {}, dur = 0) {
  const dir = path.join(cacheDir, 'vp');
  for (const ext of ['webm', 'mp4']) { const f = path.join(dir, clip.id + '.' + ext); if (fs.existsSync(f)) return f; }
  await fs.promises.mkdir(dir, { recursive: true });
  let last = null;
  for (const way of PREVIEW_WAYS) {
    const out = path.join(dir, clip.id + '.' + way.ext), tmp = out + '.part';
    try { await previewOnce(clip.proxy || clip.path, tmp, way, onProgress, dur, 'pv-' + clip.id); fs.renameSync(tmp, out); return out; }
    catch (e) { fs.rmSync(tmp, { force: true }); last = e; if (e.code === 'CANCELLED') throw e; }
  }
  throw last;
}
const safeName = s => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'clip';
const tcName = t => { const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = Math.floor(t % 60), f = Math.round((t % 1) * 100); return `${h ? h + 'h' : ''}${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s${String(f).padStart(2, '0')}`; };
async function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(p), base = p.slice(0, -ext.length);
  for (let i = 2; ; i++) { const q = `${base} (${i})${ext}`; if (!fs.existsSync(q)) return q; }
}
async function still(clip, t, outFile) { // full-resolution frame from the clip (from the proxy for RAW clips)
  await fs.promises.mkdir(path.dirname(outFile), { recursive: true });
  const out = await uniquePath(outFile);
  await run(findBins().ffmpeg, ['-hide_banner', '-v', 'error', '-ss', String(Math.max(0, t)), '-i', clip.proxy || clip.path, '-frames:v', '1', '-q:v', '2', out]);
  return out;
}

// ---------- export ----------
// Files that belong with a clip: its segments, plus sidecars with the same name in the same folder (.RMD, .sidecar, .xml, .wav ...).
async function clipFiles(clip) {
  const out = new Set(clip.files || [clip.path]);
  const dir = path.dirname(clip.path), base = (clip.raw && /\.r3d$/i.test(clip.path) ? redBase(clip.path) : stem(clip.path)).toLowerCase();
  try {
    for (const f of await fs.promises.readdir(dir)) {
      const p = path.join(dir, f);
      if (out.has(p) || VIDEO.test(f)) continue;
      if (f.toLowerCase().startsWith(base + '.') || stem(f).toLowerCase() === base) out.add(p);
    }
  } catch (e) { /* folder gone */ }
  return [...out];
}
async function copyFile(src, dest) {
  const out = await uniquePath(dest);
  await fs.promises.copyFile(src, out, fs.constants.COPYFILE_EXCL);
  const [a, b] = await Promise.all([fs.promises.stat(src), fs.promises.stat(out)]);
  if (a.size !== b.size) throw new Error('Copy of ' + path.basename(src) + ' is incomplete');
  return out;
}
// clips: [{clip, decision, best:{in,out}, stills:[t], reasons, tc}], opts: {dest, proxies, stills, csv}
async function exportClips(list, opts, onProgress = () => {}) {
  const dest = opts.dest;
  await fs.promises.mkdir(dest, { recursive: true });
  let copied = 0, stillsN = 0, bytes = 0; const errors = [];
  const jobs = [];
  for (const x of list) {
    if (opts.clips !== false) for (const f of await clipFiles(x.clip)) jobs.push({ x, src: f, dst: path.join(dest, path.basename(f)) });
    if (opts.proxies && x.clip.proxy) jobs.push({ x, src: x.clip.proxy, dst: path.join(dest, 'Proxies', path.basename(x.clip.proxy)) });
  }
  const stillJobs = opts.stills ? list.flatMap(x => (x.stills || []).map(t => ({ x, t }))) : [];
  const total = jobs.length + stillJobs.length; let done = 0;
  for (const j of jobs) {
    try { await fs.promises.mkdir(path.dirname(j.dst), { recursive: true }); await copyFile(j.src, j.dst); copied++; bytes += (await fs.promises.stat(j.src)).size; }
    catch (e) { errors.push(path.basename(j.src) + ': ' + e.message); }
    onProgress(++done, total);
  }
  for (const s of stillJobs) {
    try { await still(s.x.clip, s.t, path.join(dest, 'Stills', `${safeName(s.x.clip.name)}_${tcName(s.t)}.jpg`)); stillsN++; }
    catch (e) { errors.push(s.x.clip.name + ' still: ' + e.message); }
    onProgress(++done, total);
  }
  let csv = null;
  if (opts.csv !== false) {
    const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const rows = [['Clip', 'File', 'Decision', 'Best moment in (s)', 'Best moment out (s)', 'Best in (timecode)', 'Best out (timecode)', 'Length (s)', 'Stills (s)', 'Notes']];
    for (const x of list) rows.push([x.clip.name, path.basename(x.clip.path), x.decision, x.best ? x.best.in.toFixed(2) : '', x.best ? x.best.out.toFixed(2) : '', x.tcIn || '', x.tcOut || '', x.dur ? x.dur.toFixed(2) : '', (x.stills || []).map(t => t.toFixed(2)).join(' '), (x.reasons || []).join('; ')]);
    csv = await uniquePath(path.join(dest, 'Cull Studio Pro - clips.csv'));
    await fs.promises.writeFile(csv, '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n'));
  }
  return { dest, copied, stills: stillsN, bytes, errors, csv };
}

module.exports = { VIDEO, RAWV, available, scan, groupClips, probe, analyse, measure, cancel, cancelAll, poster, preview, still, exportClips, clipFiles, findBins, MFPS, AW };
