// Video decisions: from the per-second numbers measured in the main process (video.js) to
// good / okay / bad seconds, the best moment, and Selected / Maybe / Not selected for each clip.
// Plain rules on measured values; nothing is guessed. Pure functions (unit tested).
import { eyeThreshold, faceEyes } from './engine.mjs';

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const KEEP_NEED = { strict: 6, balanced: 4, generous: 2 }; // seconds of good footage a clip needs to be Selected
export const MIN_LEN = 2; // seconds; shorter clips are usually accidental

// sens: 0-100, 50 = normal. Higher = stricter (flags sooner).
export function limits(sens = {}) {
  const s = k => (sens[k] ?? 50) - 50;
  return {
    shakeOk: 0.25 * Math.pow(0.985, s('shake')), shakeBad: 0.55 * Math.pow(0.985, s('shake')), // % of frame width of jitter
    blurOk: clamp(0.6 + s('focus') * 0.004, 0.3, 0.85), blurBad: clamp(0.35 + s('focus') * 0.003, 0.15, 0.6), // share of the shoot's typical sharpness
    darkBad: 32, darkOk: 52, brightBad: 232,
    eyeT: eyeThreshold(sens.eyes ?? 50)
  };
}

const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
// Typical sharpness of the shoot: steady, normally exposed seconds of every analysed clip.
export function sharpRef(clips) {
  const v = [];
  for (const c of clips) if (c.a) for (let i = 0; i < c.a.sh.length; i++) if (c.a.j[i] < 0.25 && c.a.m[i] > 52 && c.a.m[i] < 232 && c.a.sh[i] > 0) v.push(c.a.sh[i]);
  if (v.length < 3) for (const c of clips) if (c.a) v.push(...c.a.sh.filter(x => x > 0));
  return median(v) || 1;
}

export const fmtT = t => { t = Math.max(0, Math.round(t)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`; };
const list = a => a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];

// clip: { a: {sh, j, m}, meta: {dur}, eyes: [{t, faces:[{bl, br, ear}]}] }
export function judge(clip, ref, opts = {}) {
  const L = limits(opts.sens), a = clip.a, dur = (clip.meta && clip.meta.dur) || a.sh.length;
  const n = a.sh.length;
  const q = [], why = [];
  const shakyS = [], blurS = [], darkS = [], brightS = [];
  for (let i = 0; i < n; i++) {
    const rel = a.sh[i] / ref, j = a.j[i], m = a.m[i];
    let v = 2;
    if (j >= L.shakeBad) { v = 0; shakyS.push(i); } else if (j >= L.shakeOk) v = Math.min(v, 1);
    if (m < L.darkBad) { v = 0; darkS.push(i); } else if (m < L.darkOk) v = Math.min(v, 1);
    if (m > L.brightBad) { v = Math.min(v, 1); brightS.push(i); }
    if (m >= L.darkBad) { if (rel < L.blurBad) { v = 0; blurS.push(i); } else if (rel < L.blurOk) v = Math.min(v, 1); }
    q.push(v); why.push(0);
  }
  // closed eyes (from the face check on frames taken every few seconds): that second is only "okay"
  const closedAt = [];
  for (const e of clip.eyes || []) {
    if (!e.faces || !e.faces.length) continue;
    if (e.faces.some(f => faceEyes(f, L.eyeT).closed)) { closedAt.push(e.t); const i = Math.min(n - 1, Math.floor(e.t)); if (i >= 0 && q[i] === 2) q[i] = 1; }
  }
  // best moment: the stretch with the most good seconds
  const len = Math.max(1, Math.min(n, 10, Math.max(3, Math.round(n * 0.3))));
  let bestI = 0, bestV = -1;
  for (let i = 0; i + len <= n; i++) {
    let v = 0; for (let k = i; k < i + len; k++) v += q[k] === 2 ? 2 : q[k];
    if (v > bestV) { bestV = v; bestI = i; }
  }
  const best = clip.best && clip.best.user ? clip.best : { in: bestI, out: Math.min(dur, bestI + len) };
  const good = q.filter(v => v === 2).length, ok = q.filter(v => v === 1).length;
  const need = Math.min(KEEP_NEED[opts.pref] || KEEP_NEED.balanced, Math.max(1, Math.ceil(n * 0.6)));
  let decision;
  if (dur < MIN_LEN) decision = 'reject';
  else if (good >= need) decision = 'keep';
  else if (good + ok >= need) decision = 'maybe';
  else decision = 'reject';

  // plain-language reasons, good news first
  const R = [];
  const steady = a.j.filter(j => j < L.shakeOk).length;
  if (dur < MIN_LEN) R.push({ t: `Very short (${dur.toFixed(1)} s)`, s: -1 });
  else {
    if (steady === n) R.push({ t: 'Steady all the way through', s: 1 });
    else if (steady) R.push({ t: `Steady for ${steady} of ${n} seconds`, s: steady >= n / 2 ? 1 : 0 });
    const bi = [], b0 = Math.floor(best.in), b1 = Math.min(n, Math.ceil(best.out));
    for (let i = b0; i < b1; i++) bi.push(i);
    if (decision !== 'reject' && bi.length && bi.every(i => a.sh[i] / ref >= L.blurOk || a.m[i] < L.darkBad)) R.push({ t: 'In focus through the best moment', s: 1 });
  }
  if (closedAt.length) R.push({ t: `Closed eyes at ${list(closedAt.slice(0, 3).map(fmtT))}${closedAt.length > 3 ? ` (+${closedAt.length - 3} more)` : ''}`, s: 0 });
  const where = s => {
    if (s.length >= n * 0.7) return 'for most of the clip';
    // stretches of consecutive seconds: one touching the first second is "the start", the last second "the end"
    const runs = []; for (const i of s) { const r = runs[runs.length - 1]; if (r && i === r[1] + 1) r[1] = i; else runs.push([i, i]); }
    const start = runs.some(r => r[0] === 0), end = runs.some(r => r[1] === n - 1), mid = runs.some(r => r[0] !== 0 && r[1] !== n - 1);
    if (start && end && !mid) return 'at the start and the end';
    if (start && !end && !mid) return 'at the start';
    if (end && !start && !mid) return 'at the end';
    return `in places (${s.length} s)`;
  };
  if (shakyS.length) R.push({ t: `Shaky ${where(shakyS)}`, s: -1 });
  if (blurS.length) R.push({ t: `Out of focus ${where(blurS)}`, s: -1 });
  if (darkS.length) R.push({ t: `Too dark ${where(darkS)}`, s: -1 });
  if (brightS.length >= n * 0.5) R.push({ t: 'Very bright (may be overexposed)', s: 0 });
  if (decision === 'reject' && dur >= MIN_LEN && !good && !ok) R.push({ t: 'No usable stretch found', s: -1 });

  const issues = {
    shaky: shakyS.length >= Math.max(2, n * 0.3), blur: blurS.length >= Math.max(2, n * 0.3),
    eyes: closedAt.length > 0, dark: darkS.length >= n * 0.5, short: dur < MIN_LEN
  };
  const score = Math.round(100 * q.reduce((s, v) => s + v, 0) / (2 * Math.max(1, n)));
  return { q, best, decision, reasons: R, issues, score, good, ok, closedAt };
}

// Timecode from seconds, starting at the clip's own timecode when the camera wrote one.
export function timecode(t, fps, start) {
  const nom = Math.round(fps || 25) || 25, drop = !!(start && start.includes(';')) && (nom === 30 || nom === 60);
  let base = 0;
  if (start) { const p = start.split(/[:;.]/).map(Number); if (p.length === 4 && p.every(x => !isNaN(x))) base = ((p[0] * 60 + p[1]) * 60 + p[2]) * nom + p[3]; if (drop) base -= dropFrames(p[0] * 60 + p[1], nom); }
  let f = base + Math.round(t * (fps || nom));
  if (drop) { // frame count -> drop-frame display (skip frame numbers 0,1 (or 0-3) each minute except every tenth)
    const d = nom === 60 ? 4 : 2, perMin = nom * 60 - d, per10 = perMin * 10 + d;
    const tens = Math.floor(f / per10), rem = f % per10;
    f += 9 * d * tens + (rem > d ? d * Math.floor((rem - d) / perMin) : 0);
  }
  const ff = f % nom, s = Math.floor(f / nom) % 60, m = Math.floor(f / (nom * 60)) % 60, h = Math.floor(f / (nom * 3600)) % 24;
  const p2 = x => String(x).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}${drop ? ';' : ':'}${p2(ff)}`;
}
function dropFrames(totalMin, nom) { const d = nom === 60 ? 4 : 2; return d * (totalMin - Math.floor(totalMin / 10)); }

export function summary(clips, rec) { // rec: id -> decision (automatic); user flags win
  let selected = 0, maybe = 0, rejected = 0, analysed = 0;
  for (const c of clips) {
    if (c.a || c.err) analysed++;
    const d = c.flag === 1 ? 'keep' : c.flag === -1 ? 'reject' : (rec[c.id] || null);
    if (d === 'keep') selected++; else if (d === 'maybe') maybe++; else if (d === 'reject') rejected++;
  }
  return { total: clips.length, analysed, selected, maybe, rejected, stacks: 0 };
}
