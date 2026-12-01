// Lists recordings and joins the pieces of one event into a single MP4.
//
// The media server records everything the YoloBox sends, automatically, into
//   /recordings/live/<key>/<date_time>.mp4       (a new piece every hour or every reconnect)
//   /recordings/vertical/<key>/<date_time>.mp4   (only if the YoloBox sends a vertical feed)
// When an event ends we join that event's pieces into
//   /recordings/finished/<date> <event name>.mp4

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config, paths } from './config.js';
import { log, warn } from './log.js';

const run = promisify(execFile);

// "2026-12-01_14-05-09-123456.mp4" -> time. The media server names files in UTC.
function pieceTime(file) {
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/.exec(file);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

function pieceDir(kind) { return path.join(config.recordingsDir, kind, config.ingestKey); }

export function pieces(kind = 'live') {
  const dir = pieceDir(kind);
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return []; }
  return files.filter((f) => f.endsWith('.mp4')).map((f) => {
    const full = path.join(dir, f);
    const st = fs.statSync(full);
    return { kind, file: f, full, start: pieceTime(f) ?? st.mtimeMs, modified: st.mtimeMs, size: st.size };
  }).sort((a, b) => a.start - b.start);
}

export function finished() {
  let files = [];
  try { files = fs.readdirSync(paths.finishedDir); } catch { return []; }
  return files.filter((f) => f.endsWith('.mp4') && !f.startsWith('.')).map((f) => {
    const st = fs.statSync(path.join(paths.finishedDir, f));
    return { file: f, size: st.size, modified: st.mtimeMs };
  }).sort((a, b) => b.modified - a.modified);
}

function safeName(s) {
  return (s || 'Event').replace(/[^\w\- ]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Event';
}

function dateLabel(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  let h = d.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${h}.${pad(d.getMinutes())}${ampm}`;
}

const jobs = new Map(); // output file -> 'working' | 'done' | 'failed: ...'
export function jobStatus() { return Object.fromEntries(jobs); }

// Join every piece recorded between `from` and `to` (ms) into one MP4.
export async function joinEvent({ name, from, to }) {
  fs.mkdirSync(paths.finishedDir, { recursive: true });
  const results = [];
  for (const kind of ['live', 'vertical']) {
    const list = pieces(kind).filter((p) => p.modified >= from && p.start <= to && p.size > 100_000);
    if (!list.length) continue;
    const base = `${dateLabel(list[0].start)} ${safeName(name)}${kind === 'vertical' ? ' (vertical)' : ''}`;
    let out = path.join(paths.finishedDir, base + '.mp4');
    for (let i = 2; fs.existsSync(out); i++) out = path.join(paths.finishedDir, `${base} (${i}).mp4`);
    const tmp = path.join(paths.finishedDir, '.' + path.basename(out));
    const listFile = tmp + '.txt';
    fs.writeFileSync(listFile, list.map((p) => `file '${p.full.replace(/'/g, "'\\''")}'`).join('\n'));
    const label = path.basename(out);
    jobs.set(label, 'working');
    try {
      await run(config.ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
        '-map', '0', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', tmp], { maxBuffer: 10 * 1024 * 1024 });
      fs.renameSync(tmp, out);
      jobs.set(label, 'done');
      log(`recording saved: ${label} (${list.length} piece${list.length > 1 ? 's' : ''})`);
      results.push(label);
    } catch (e) {
      jobs.set(label, 'failed: ' + String(e.stderr || e.message).trim().split('\n').pop());
      warn('could not join recording', label, e.message);
      try { fs.unlinkSync(tmp); } catch { /* none */ }
    } finally {
      try { fs.unlinkSync(listFile); } catch { /* none */ }
    }
  }
  return results;
}

// Resolve a download/delete request to a real file, refusing anything outside the recordings folder.
export function resolve(kind, file) {
  if (!/^[^/\\]+\.mp4$/.test(file) || file.startsWith('.')) return null;
  const dir = kind === 'finished' ? paths.finishedDir : kind === 'live' || kind === 'vertical' ? pieceDir(kind) : null;
  if (!dir) return null;
  const full = path.join(dir, file);
  return fs.existsSync(full) ? full : null;
}

export async function diskFree() {
  try {
    const s = await fs.promises.statfs(config.recordingsDir);
    return { freeGB: +(s.bavail * s.bsize / 1e9).toFixed(1), totalGB: +(s.blocks * s.bsize / 1e9).toFixed(1) };
  } catch { return null; }
}
