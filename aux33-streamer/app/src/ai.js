// AI clips: captions on clips, and finding the best moments of an event.
//
// Speech-to-text is done by the "AI helper" (ai/worker.py). It can run in two free places:
//   * on the NAS / server itself (the "ai" container)    - slower, always there
//   * on the Windows PC with the RTX 3060                - much faster, when the PC is on
// The PC is used first when it answers; otherwise the built-in helper.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config, paths } from './config.js';
import * as store from './store.js';
import { log, warn } from './log.js';

const run = promisify(execFile);
const FONT = 'DejaVu Sans';

// ---------- which helper to use ----------
function helpers() {
  const a = store.get().ai;
  const list = [];
  if (a.pcUrl) list.push({ name: 'PC', url: normalise(a.pcUrl), token: a.pcToken || '' });
  if (a.useBuiltIn && config.aiUrl) list.push({ name: 'built-in', url: config.aiUrl, token: '' });
  return list;
}
function normalise(u) {
  let x = u.trim();
  if (!/^https?:\/\//.test(x)) x = 'http://' + x;
  if (!/:\d+(\/|$)/.test(x.replace(/^https?:\/\//, ''))) x = x.replace(/\/*$/, '') + ':8765';
  return x.replace(/\/*$/, '');
}

export async function health(h) {
  try {
    const r = await fetch(h.url + '/health', { headers: { 'X-Worker-Token': h.token }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) return { ok: false, error: r.status === 401 ? 'wrong token' : `error ${r.status}` };
    return await r.json();
  } catch (e) {
    return { ok: false, error: e.name === 'TimeoutError' ? 'no answer' : 'not reachable' };
  }
}

export async function status() {
  const out = [];
  for (const h of helpers()) out.push({ name: h.name, url: h.url, ...(await health(h)) });
  return out;
}

async function pickHelper() {
  for (const h of helpers()) {
    const s = await health(h);
    if (s.ok) return h;
  }
  return null;
}

// Speech -> words with timings. `file` is any video/audio file; `from`/`length` (seconds) pick a part.
export async function transcribe(file, { from = 0, length = 0 } = {}) {
  const h = await pickHelper();
  if (!h) throw new Error('No AI helper is available. Turn on the built-in helper in Settings, or start the PC helper.');
  // small, speech-only audio (about 11 MB per hour)
  const args = ['-loglevel', 'error', ...(from ? ['-ss', String(from)] : []), '-i', file, ...(length ? ['-t', String(length)] : []),
    '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '24k', '-f', 'ogg', 'pipe:1'];
  const audio = await new Promise((resolve, reject) => {
    const p = spawn(config.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let err = '';
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('Could not read the sound: ' + err.trim().split('\n').pop()))));
  });
  if (audio.length < 200) return { segments: [], engine: h.name };
  const r = await fetch(`${h.url}/transcribe?language=en`, {
    method: 'POST', body: audio,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Worker-Token': h.token },
    signal: AbortSignal.timeout(6 * 3600_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('AI helper: ' + (j.error || r.status));
  return { ...j, helper: h.name };
}

// ---------- captions ----------
const assTime = (t) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000); const m = Math.floor(cs / 6000) % 60; const s = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assEsc = (t) => t.replace(/\\/g, '').replace(/[{}]/g, '').replace(/\n/g, ' ');

// Short phrases (max 3 words) with the word being spoken in gold. No wipes, zooms or bouncing.
export function buildAss(segments, { w = 1080, h = 1920, offset = 0, until = Infinity } = {}) {
  const words = segments.flatMap((s) => s.words?.length ? s.words : [{ start: s.start, end: s.end, word: s.text }])
    .map((x) => ({ ...x, start: x.start - offset, end: x.end - offset }))
    .filter((x) => x.end > 0 && x.start < until && x.word);
  const phrases = [];
  let cur = [];
  for (const wd of words) {
    const gap = cur.length ? wd.start - cur[cur.length - 1].end : 0;
    const chars = cur.reduce((n, x) => n + x.word.length + 1, 0) + wd.word.length;
    if (cur.length && (cur.length >= 3 || chars > 17 || gap > 0.7 || /[.?!,]$/.test(cur[cur.length - 1].word))) { phrases.push(cur); cur = []; }
    cur.push(wd);
  }
  if (cur.length) phrases.push(cur);

  const size = Math.round(h * 0.056);
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${w}`, `PlayResY: ${h}`, 'WrapStyle: 0', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,${FONT},${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${Math.round(size / 9)},${Math.round(size / 14)},2,${Math.round(w * 0.08)},${Math.round(w * 0.08)},${Math.round(h * 0.24)},1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  phrases.forEach((ph, pi) => {
    const next = phrases[pi + 1];
    const phraseEnd = Math.min(next ? next[0].start : ph[ph.length - 1].end + 0.6, ph[ph.length - 1].end + 0.6);
    ph.forEach((wd, wi) => {
      const st = Math.max(0, wi === 0 ? wd.start : wd.start);
      const en = wi < ph.length - 1 ? ph[wi + 1].start : phraseEnd;
      if (en <= st) return;
      const text = ph.map((x, xi) => (xi === wi ? `{\\c&H4AB8E0&}${assEsc(x.word)}{\\c&HFFFFFF&}` : assEsc(x.word))).join(' ');
      lines.push(`Dialogue: 0,${assTime(st)},${assTime(en)},Cap,,0,0,0,,${text}`);
    });
  });
  return lines.join('\n') + '\n';
}

export function buildSrt(segments) {
  const t = (s) => {
    const ms = Math.round(s * 1000);
    const p = (n, l = 2) => String(n).padStart(l, '0');
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  return segments.map((s, i) => `${i + 1}\n${t(s.start)} --> ${t(s.end)}\n${s.text}\n`).join('\n');
}

// Burn captions (and optionally a logo) into a vertical video.
export async function renderCaptioned(input, output, ass, { from = 0, length = 0 } = {}) {
  const assFile = output + '.ass';
  fs.writeFileSync(assFile, ass);
  const logo = logoFile();
  const esc = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  const crop = "crop='min(iw,trunc(ih*9/32)*2)':ih,scale=1080:1920,setsar=1";
  const base = `${crop},ass='${esc(assFile)}'`;
  const filter = logo
    ? `[0:v]${base}[v];[1:v]scale=200:-1,format=rgba,colorchannelmixer=aa=0.85[l];[v][l]overlay=W-w-50:60[out]`
    : `[0:v]${base}[out]`;
  const tmp = path.join(path.dirname(output), '.r-' + path.basename(output));
  try {
    await run(config.ffmpeg, ['-y', '-loglevel', 'error', ...(from ? ['-ss', String(from)] : []), '-i', input, ...(logo ? ['-i', logo] : []),
      ...(length ? ['-t', String(length)] : []),
      '-filter_complex', filter, '-map', '[out]', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
      '-movflags', '+faststart', '-f', 'mp4', tmp], { maxBuffer: 10 * 1024 * 1024 });
    fs.renameSync(tmp, output);
  } finally {
    try { fs.unlinkSync(assFile); } catch { /* none */ }
    try { fs.unlinkSync(tmp); } catch { /* none */ }
  }
}

export const logoPath = () => path.join(paths.slateDir, 'clip-logo.png');
function logoFile() { return store.get().ai.useLogo && fs.existsSync(logoPath()) ? logoPath() : null; }

export async function setLogo(buffer) {
  const tmp = logoPath() + '.upload';
  fs.mkdirSync(paths.slateDir, { recursive: true });
  fs.writeFileSync(tmp, buffer);
  try {
    await run(config.ffmpeg, ['-y', '-loglevel', 'error', '-i', tmp, '-vf', 'scale=600:-1', '-frames:v', '1', logoPath()]);
  } finally { fs.unlinkSync(tmp); }
}

// Add captions to a "Clip that" clip (runs in the background after the clip is saved).
export async function captionClip(wideFile, outFile) {
  const t = await transcribe(wideFile);
  if (!t.segments?.length) { log('no speech found in clip — skipping captions'); return false; }
  await renderCaptioned(wideFile, outFile, buildAss(t.segments));
  log(`captions added (${t.helper}): ${path.basename(outFile)}`);
  return true;
}

export { warn };
