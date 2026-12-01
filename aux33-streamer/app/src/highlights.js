// Finds the best moments of a finished recording and turns them into captioned vertical shorts.
//
// Free scoring (no paid AI needed):
//   + people talking with energy (lots of words per second, few long pauses)
//   + the room reacting (applause / laughter = loudness jump right after the moment)
//   + "hook" phrases (the secret, biggest mistake, here's how, numbers and money, questions...)
//   + your own "Clip that" taps during the event (biggest boost)
//   - starting mid-sentence or with filler words
// A paid AI service can be added later to rank the moments even better.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config, paths } from './config.js';
import * as store from './store.js';
import * as ai from './ai.js';
import { log, warn } from './log.js';

export const shortsDir = path.join(config.recordingsDir, 'shorts');
const jobs = new Map(); // recording file -> { state, progress, note }
export const jobStatus = () => Object.fromEntries(jobs);

const HOOKS = [
  'secret', 'mistake', 'biggest', 'most important', 'the key', 'number one', 'never', 'always', 'how to', "here's how",
  'the truth', 'nobody', 'everyone', 'changed my life', 'lesson', 'story', 'imagine', 'incredible', 'amazing', 'love',
  'you need to', 'you have to', 'stop', 'start', 'why', 'what if', 'the reason', 'first time', 'best', 'worst',
  'money', 'dollars', 'million', 'percent', 'free', 'win', 'game', 'congratulations', 'thank you',
];
const FILLER = /^(and|so|um|uh|but|like|you know|okay|ok|well)\b/i;

// Loudness of every second of the recording (for applause / laughter detection).
function loudnessPerSecond(file) {
  return new Promise((resolve) => {
    const p = spawn(config.ffmpeg, ['-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const out = []; let acc = 0; let n = 0; let carry = null;
    p.stdout.on('data', (b) => {
      if (carry) { b = Buffer.concat([carry, b]); carry = null; }
      const even = b.length - (b.length % 2);
      if (even < b.length) carry = b.subarray(even);
      for (let i = 0; i < even; i += 2) {
        const v = b.readInt16LE(i) / 32768;
        acc += v * v; n++;
        if (n === 4000) { out.push(Math.sqrt(acc / n)); acc = 0; n = 0; }
      }
    });
    p.on('exit', () => resolve(out));
  });
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; }

// Turn speech segments into candidate moments of roughly `target` seconds that start and end on sentences.
export function findMoments(segments, loud, { target = 45, count = 5, marks = [] } = {}) {
  const minLen = Math.max(15, target * 0.55); const maxLen = target * 1.35;
  const baseLoud = median(loud.filter((x) => x > 0.001)) || 0.01;
  const cands = [];
  for (let i = 0; i < segments.length; i++) {
    const first = segments[i];
    if (FILLER.test(first.text) && i > 0) continue;
    let words = 0; let text = '';
    for (let j = i; j < segments.length; j++) {
      const s = segments[j];
      if (j > i && s.start - segments[j - 1].end > 4) break; // a long silence ends the moment
      words += s.words?.length || s.text.split(/\s+/).length;
      text += ' ' + s.text;
      const len = s.end - first.start;
      if (len > maxLen) break;
      if (len < minLen) continue;
      if (!/[.?!]$/.test(s.text.trim()) && j < segments.length - 1) continue; // end on a full sentence
      const start = first.start; const end = s.end;
      const reasons = [];
      // energy of speech
      const wps = words / len;
      let score = Math.min(wps / 3, 1) * 30;
      // the room reacting right after (applause / laughter)
      const during = loud.slice(Math.floor(start), Math.ceil(end));
      const after = loud.slice(Math.ceil(end), Math.ceil(end) + 5);
      const peakAfter = after.length ? Math.max(...after) : 0;
      const avgDuring = during.length ? during.reduce((x, y) => x + y, 0) / during.length : 0;
      if (peakAfter > baseLoud * 2.2) { score += 25; reasons.push('crowd reaction'); }
      if (avgDuring > baseLoud * 1.4) { score += 8; reasons.push('high energy'); }
      // hooks
      const lower = text.toLowerCase();
      const hooks = HOOKS.filter((h) => lower.includes(h));
      if (hooks.length) { score += Math.min(hooks.length, 4) * 5; reasons.push('hook: "' + hooks.slice(0, 2).join('", "') + '"'); }
      if (/\?/.test(text)) { score += 4; reasons.push('question'); }
      if (/\$|\d/.test(text)) { score += 4; reasons.push('numbers'); }
      // your Clip that taps
      if (marks.some((m) => m >= start - 5 && m <= end + 30)) { score += 40; reasons.unshift('you tapped Clip that'); }
      // closer to the target length is nicer
      score -= Math.abs(len - target) / target * 8;
      cands.push({ start, end, score: Math.round(score), text: text.trim(), reasons });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of cands) {
    if (picked.length >= count) break;
    if (picked.some((p) => c.start < p.end + 10 && c.end > p.start - 10)) continue;
    picked.push(c);
  }
  return picked;
}

function safe(s) { return (s || 'Event').replace(/[^\w\- ]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 50) || 'Event'; }

// Full pass over one finished recording. Results go to /recordings/shorts/<recording name>/
export async function run(recordingFile, { marks = [] } = {}) {
  const name = path.basename(recordingFile, '.mp4');
  if (jobs.get(name)?.state === 'working') return;
  const a = store.get().ai;
  const dir = path.join(shortsDir, safe(name));
  fs.mkdirSync(dir, { recursive: true });
  const set = (state, progress, note = '') => jobs.set(name, { state, progress, note });
  set('working', 0, 'Listening to the recording…');
  try {
    // 1) transcribe in 10-minute pieces so progress can be shown
    const dur = await duration(recordingFile);
    const piece = 600; const segments = [];
    for (let t = 0; t < dur; t += piece) {
      set('working', Math.round((t / dur) * 80), `Listening… ${Math.round(t / 60)} of ${Math.round(dur / 60)} minutes`);
      const r = await ai.transcribe(recordingFile, { from: t, length: Math.min(piece, dur - t) });
      for (const s of r.segments || []) {
        segments.push({ ...s, start: s.start + t, end: s.end + t, words: (s.words || []).map((w) => ({ ...w, start: w.start + t, end: w.end + t })) });
      }
    }
    fs.writeFileSync(path.join(dir, 'transcript.srt'), ai.buildSrt(segments));
    fs.writeFileSync(path.join(dir, 'transcript.txt'), segments.map((s) => s.text).join('\n'));
    // 2) score
    set('working', 82, 'Finding the best moments…');
    const loud = await loudnessPerSecond(recordingFile);
    // keep plenty of candidates so you can pick your own; make the top few straight away
    const moments = findMoments(segments, loud, { target: a.shortLength, count: Math.max(15, a.shortsCount * 3), marks });
    fs.writeFileSync(path.join(dir, 'segments.json'), JSON.stringify(segments));
    const results = moments.map((m, i) => ({ rank: i + 1, file: null, start: m.start, end: m.end, score: m.score, reasons: m.reasons, text: m.text }));
    const saveJson = () => fs.writeFileSync(path.join(dir, 'shorts.json'), JSON.stringify({ recording: path.basename(recordingFile), made: Date.now(), shorts: results }, null, 2));
    saveJson();
    // 3) render the top ones
    const top = results.slice(0, a.shortsCount);
    for (let i = 0; i < top.length; i++) {
      set('working', 85 + Math.round((i / top.length) * 15), `Making short ${i + 1} of ${top.length}…`);
      top[i].file = await renderOne(recordingFile, dir, top[i], segments);
      saveJson();
    }
    set('done', 100, results.length ? `${top.length} shorts made, ${results.length - top.length} more moments to pick from` : 'No good moments with speech were found');
    log(`best moments done for ${name}: ${top.length} shorts, ${results.length} moments`);
  } catch (e) {
    set('failed', 0, e.message);
    warn('best moments failed', name, e.message);
  }
}

async function renderOne(recordingFile, dir, m, segments) {
  const from = Math.max(0, m.start - 0.3); const length = m.end - from + 0.5;
  const file = `${String(m.rank).padStart(2, '0')} ${safe(m.text.split(/\s+/).slice(0, 6).join(' '))}${m.edited ? ' (edit ' + Date.now().toString().slice(-4) + ')' : ''}.mp4`;
  await ai.renderCaptioned(recordingFile, path.join(dir, file), ai.buildAss(segments, { offset: from, until: length }), { from, length });
  return file;
}

// Make (or re-make) one moment as a short, optionally with your own start/end (seconds into the recording).
export async function makeShort(folder, rank, { start, end } = {}) {
  const dir = path.join(shortsDir, folder);
  if (!/^[^/\\]+$/.test(folder) || !fs.existsSync(path.join(dir, 'shorts.json'))) throw new Error('Not found');
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'shorts.json'), 'utf8'));
  const m = j.shorts.find((x) => x.rank === Number(rank));
  if (!m) throw new Error('Moment not found');
  const recordingFile = path.join(paths.finishedDir, j.recording);
  if (!fs.existsSync(recordingFile)) throw new Error('The original recording was deleted, so this short cannot be made.');
  let segments = [];
  try { segments = JSON.parse(fs.readFileSync(path.join(dir, 'segments.json'), 'utf8')); } catch { /* older run: no captions source */ }
  if (Number.isFinite(start) && Number.isFinite(end) && end - start >= 3) { m.start = Math.max(0, start); m.end = end; m.edited = true; }
  const key = `${folder}#${m.rank}`;
  if (jobs.get(key)?.state === 'working') return;
  jobs.set(key, { state: 'working', progress: 50, note: 'Making the short…' });
  try {
    const old = m.file;
    m.file = await renderOne(recordingFile, dir, m, segments);
    if (old && old !== m.file) { try { fs.unlinkSync(path.join(dir, old)); } catch { /* gone */ } }
    // re-read in case another short finished meanwhile, then save
    const fresh = JSON.parse(fs.readFileSync(path.join(dir, 'shorts.json'), 'utf8'));
    fresh.shorts = fresh.shorts.map((x) => (x.rank === m.rank ? m : x));
    fs.writeFileSync(path.join(dir, 'shorts.json'), JSON.stringify(fresh, null, 2));
    jobs.set(key, { state: 'done', progress: 100, note: 'Short ready' });
  } catch (e) {
    jobs.set(key, { state: 'failed', progress: 0, note: e.message });
    throw e;
  }
}

function duration(file) {
  return new Promise((resolve) => {
    const p = spawn(config.ffmpeg.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('exit', () => resolve(Number(o) || 0));
  });
}

// What has been made so far, for the Recordings tab.
export function list() {
  let dirs = [];
  try { dirs = fs.readdirSync(shortsDir); } catch { return []; }
  return dirs.map((d) => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(shortsDir, d, 'shorts.json'), 'utf8'));
      // a deleted short becomes a moment you can make again
      j.shorts = j.shorts.map((x) => (x.file && !fs.existsSync(path.join(shortsDir, d, x.file)) ? { ...x, file: null } : x));
      j.shorts.forEach((x) => { const jb = jobs.get(`${d}#${x.rank}`); if (jb?.state === 'working') x.working = true; });
      return { folder: d, ...j };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.made - a.made);
}

export function resolveFile(folder, file) {
  if (!/^[^/\\]+$/.test(folder) || !/^[^/\\]+\.(mp4|srt|txt)$/.test(file)) return null;
  const f = path.join(shortsDir, folder, file);
  return fs.existsSync(f) ? f : null;
}

export { paths };
