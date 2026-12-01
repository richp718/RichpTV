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
    const moments = findMoments(segments, loud, { target: a.shortLength, count: a.shortsCount, marks });
    // 3) render
    const results = [];
    for (let i = 0; i < moments.length; i++) {
      const m = moments[i];
      set('working', 85 + Math.round((i / moments.length) * 15), `Making short ${i + 1} of ${moments.length}…`);
      const from = Math.max(0, m.start - 0.3); const length = m.end - from + 0.5;
      const file = `${String(i + 1).padStart(2, '0')} ${safe(m.text.split(/\s+/).slice(0, 6).join(' '))}.mp4`;
      await ai.renderCaptioned(recordingFile, path.join(dir, file), ai.buildAss(segments, { offset: from, until: length }), { from, length });
      results.push({ rank: i + 1, file, start: m.start, end: m.end, score: m.score, reasons: m.reasons, text: m.text });
    }
    fs.writeFileSync(path.join(dir, 'shorts.json'), JSON.stringify({ recording: path.basename(recordingFile), made: Date.now(), shorts: results }, null, 2));
    set('done', 100, results.length ? `${results.length} shorts ready` : 'No good moments with speech were found');
    log(`best moments done for ${name}: ${results.length} shorts`);
  } catch (e) {
    set('failed', 0, e.message);
    warn('best moments failed', name, e.message);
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
      j.shorts = j.shorts.filter((x) => fs.existsSync(path.join(shortsDir, d, x.file)));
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
