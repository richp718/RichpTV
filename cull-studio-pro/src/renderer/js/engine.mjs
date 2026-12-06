// Scoring, grouping and recommendations. Pure functions over analysis results, so the
// whole project can be re-scored instantly when a profile, mode or preference changes.
export const PREFS = {
  strict: { label: 'Strict', rejectBelow: 58, blur: 0.62, keep: 1, margin: 0 },
  balanced: { label: 'Balanced', rejectBelow: 46, blur: 0.5, keep: 2, margin: 4 },
  generous: { label: 'Generous', rejectBelow: 34, blur: 0.38, keep: 3, margin: 10 }
};
const PROTECT = 75; // a target count never trims photos scoring at or above this

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const area = f => (f.b[2] - f.b[0]) * (f.b[3] - f.b[1]);
function median(arr) { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

const embCache = new Map();
export function decodeEmb(b64) {
  if (!b64) return null;
  let v = embCache.get(b64);
  if (v) return v;
  const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  const q = new Int8Array(bin.length);
  for (let i = 0; i < bin.length; i++) q[i] = (bin.charCodeAt(i) << 24) >> 24;
  let n = 0; for (let i = 0; i < q.length; i++) n += q[i] * q[i];
  v = { q, n: Math.sqrt(n) || 1 };
  if (embCache.size > 50000) embCache.clear();
  embCache.set(b64, v);
  return v;
}
export function cosine(a, b) {
  if (!a || !b || a.q.length !== b.q.length) return null;
  let d = 0; for (let i = 0; i < a.q.length; i++) d += a.q[i] * b.q[i];
  return d / (a.n * b.n);
}
export function hamming(h1, h2) {
  if (!h1 || !h2) return 64;
  let d = 0;
  for (let i = 0; i < 16; i += 2) { let x = parseInt(h1.slice(i, i + 2), 16) ^ parseInt(h2.slice(i, i + 2), 16); while (x) { d += x & 1; x >>= 1; } }
  return d;
}

// Face signals for scoring: faces at least a quarter the size of the largest are "main" faces.
// Faces the photographer has not marked "Not a face" (f.nf).
export function realFaces(a) { return a && a.faces ? a.faces.filter(f => !f.nf) : []; }
export function mainFaces(a) {
  const fs = realFaces(a);
  if (!fs.length) return [];
  const big = Math.max(...fs.map(area));
  return fs.filter(f => area(f) >= big * 0.25);
}
export function eyeThreshold(sensitivity = 50) { return clamp(0.5 + (50 - sensitivity) / 250, 0.3, 0.7); }
export function faceEyes(f, t) {
  const closed = (Math.min(f.bl, f.br) > t) || (f.ear && f.ear[0] < 0.1 && f.ear[1] < 0.1);
  const half = !closed && Math.max(f.bl, f.br) > t;
  return { closed, half };
}

// Group visually similar frames in capture order. Visual similarity is always required,
// so unrelated photos taken seconds apart never merge.
export function buildGroups(items, embs, profile) {
  const list = items.filter(i => i.a).sort((x, y) => (x.capture - y.capture) || x.name.localeCompare(y.name));
  let gid = 0, cur = [], anchor = null, kindBurst = true, dup = true;
  const flush = () => {
    if (cur.length > 1) {
      gid++;
      const kind = profile.bracket ? 'bracket' : kindBurst ? 'burst' : dup ? 'duplicate' : 'similar';
      cur.forEach(i => { i.g = gid; i.gKind = kind; i.gSize = cur.length; });
    } else cur.forEach(i => { i.g = 0; i.gKind = null; i.gSize = 1; });
  };
  let prev = null;
  for (const it of list) {
    let link = false, burst = false, ident = false;
    if (prev) {
      const dt = Math.abs(it.capture - prev.capture) / 1000;
      const c = cosine(decodeEmb(embs[it.id]), decodeEmb(embs[prev.id]));
      const ca = cosine(decodeEmb(embs[it.id]), decodeEmb(embs[anchor.id]));
      const h = hamming(it.a.hash, prev.a.hash);
      ident = h <= 2 && (c == null || c > 0.97);
      if (ident) { link = true; burst = dt <= profile.burstGap; }
      else if (c == null) { link = dt <= profile.simWindow && h <= 10; burst = link && dt <= profile.burstGap; }
      else if (profile.bracket) link = dt <= profile.burstGap && c >= profile.simThreshold - 0.06;
      else if (dt <= profile.burstGap && c >= profile.simThreshold - 0.06) { link = true; burst = true; }
      else if (dt <= profile.simWindow && c >= profile.simThreshold) link = true;
      if (link && ca != null && ca < profile.simThreshold - 0.12) link = false; // stop slow drift along a long chain
    }
    if (link) { cur.push(it); kindBurst = kindBurst && burst; dup = dup && ident; }
    else { flush(); cur = [it]; anchor = it; kindBurst = true; dup = true; }
    prev = it;
  }
  flush();
  // Identical frames (copies, duplicate exports) group no matter when they were taken
  const byHash = new Map();
  for (const it of list) { if (!byHash.has(it.a.hash)) byHash.set(it.a.hash, []); byHash.get(it.a.hash).push(it); }
  for (const arr of byHash.values()) {
    if (arr.length < 2) continue;
    const same = arr.filter(x => x === arr[0] || (cosine(decodeEmb(embs[x.id]), decodeEmb(embs[arr[0].id])) ?? 1) > 0.985);
    if (same.length < 2) continue;
    const g = (same.find(x => x.g) || {}).g || ++gid;
    for (const x of same) if (!x.g) { x.g = g; x.gKind = x.gKind || 'duplicate'; }
  }
  const sizes = new Map();
  for (const it of list) if (it.g) sizes.set(it.g, (sizes.get(it.g) || 0) + 1);
  const kinds = new Map();
  for (const it of list) if (it.g && !kinds.has(it.g)) kinds.set(it.g, it.gKind || 'duplicate');
  for (const it of list) if (it.g) { it.gSize = sizes.get(it.g); it.gKind = kinds.get(it.g); }
  for (const it of items) if (!it.a) { it.g = 0; it.gKind = null; it.gSize = 1; }
  return gid;
}

function exposureOf(a, faces) {
  const out = { score: 1, over: false, under: false, severe: false, note: null };
  const silhouette = a.lo > 0.3 && a.hi > 0.1;         // dark subject against bright light
  const highKey = a.p50 > 165 && a.clipHi < 0.15 && a.p05 > 60;
  const lowKey = a.p50 < 55 && a.p95 > 190;              // dark scene with real highlights
  if (a.clipHi > 0.06 && a.p50 > 185 && !highKey) { out.over = true; out.score -= clamp((a.clipHi - 0.06) * 4, 0.15, 0.6); }
  if (a.clipHi > 0.25) { out.over = true; out.severe = true; }
  if (a.p95 < 95 && a.p50 < 45 && !silhouette) { out.under = true; out.score -= clamp((95 - a.p95) / 120, 0.15, 0.6); if (a.p95 < 55) out.severe = true; }
  if (faces.length && !silhouette) {
    const fl = faces.reduce((s, f) => s + (f.lum || 0) * area(f), 0) / faces.reduce((s, f) => s + area(f), 0);
    if (fl && fl < 45) { out.under = true; out.score -= 0.3; out.note = 'Faces underexposed'; }
    if (fl > 228) { out.over = true; out.score -= 0.3; out.note = 'Faces blown out'; }
  }
  if (!out.note) out.note = silhouette ? 'Silhouette (intentional, not penalised)' : highKey ? 'High-key' : lowKey ? 'Low-key scene' : null;
  out.score = clamp(out.score);
  return out;
}

/**
 * Score every analysed photo and recommend keep / reject.
 * opts: {preference, target, sensitivity, focusSens, eyeSens, dupSens, names}
 */
export function scoreProject(items, embs, profile, opts = {}) {
  const pref = PREFS[opts.preference] || PREFS.balanced;
  // Sensitivities 0–100 (50 = normal). Focus: higher calls photos soft sooner. Eyes: higher calls eyes
  // closed sooner. Duplicates: higher groups less-similar frames together.
  const sens = opts.sensitivity ?? 50;
  const focusS = opts.focusSens ?? sens, eyeS = opts.eyeSens ?? sens, dupS = opts.dupSens ?? 50;
  const blurLimit = pref.blur * (0.75 + focusS / 200);
  const eyeT = eyeThreshold(eyeS);
  if (dupS !== 50) profile = { ...profile, simThreshold: clamp(profile.simThreshold - (dupS - 50) * 0.0012, 0.5, 0.99) };
  const done = items.filter(i => i.a && !i.err);
  buildGroups(items, embs, profile);

  // Per-kind medians make sharpness relative to this shoot (lens, light, ISO)
  const sig = new Map();
  for (const it of done) {
    const faces = profile.useFaces ? mainFaces(it.a) : [];
    const wsum = faces.reduce((s, f) => s + area(f), 0);
    const fs = faces.length ? faces.reduce((s, f) => s + (f.fs || 0) * area(f), 0) / wsum : null;
    const es = faces.length ? faces.reduce((s, f) => s + (f.es || 0) * area(f), 0) / wsum : null;
    sig.set(it, { faces, wsum, fs, es });
  }
  const medFace = median(done.map(i => sig.get(i).fs).filter(v => v != null));
  const medEye = median(done.map(i => sig.get(i).es).filter(v => v != null));
  const medGlobal = median(done.map(i => i.a.sharp));

  for (const it of done) {
    const a = it.a, s = sig.get(it), w = profile.weights, comps = {}, reasons = [];
    const issues = {};
    const ratio = s.fs != null && medFace ? s.fs / medFace : medGlobal ? a.sharp / medGlobal : 1;
    const gRatio = medGlobal ? a.sharp / medGlobal : 1;
    comps.subject = clamp(ratio / 1.15);
    if (s.es != null && medEye) comps.eyes = clamp((s.es / medEye) / 1.15);
    issues.blurry = ratio < blurLimit || gRatio < blurLimit * 0.6;
    issues.blurSevere = ratio < blurLimit * 0.7;
    issues.motion = a.coh > 0.55 && ratio < 0.6;
    comps.motion = 1 - clamp((a.coh - 0.35) / 0.4) * (ratio < 1 ? 1 : 0.3);

    if (s.faces.length) {
      let closedA = 0, halfA = 0, mainClosed = false;
      const biggest = s.faces.reduce((m, f) => (area(f) > area(m) ? f : m));
      for (const f of s.faces) {
        const e = faceEyes(f, eyeT);
        if (e.closed) { closedA += area(f); if (f === biggest) mainClosed = true; }
        if (e.half) halfA += area(f);
      }
      comps.open = clamp(1 - closedA / s.wsum - 0.5 * halfA / s.wsum);
      issues.closed = closedA > 0;
      issues.mainClosed = mainClosed;
      issues.closedCount = s.faces.filter(f => faceEyes(f, eyeT).closed).length;
      issues.half = halfA > 0;
      comps.expression = clamp(s.faces.reduce((t, f) => t + f.sm * area(f), 0) / s.wsum / 0.7);
    }
    const ex = exposureOf(a, s.faces);
    comps.exposure = ex.score;
    issues.over = ex.over; issues.under = ex.under; issues.exposureSevere = ex.severe;
    comps.composition = a.comp;

    // Weighted mean of the signals this photo actually has
    let num = 0, den = 0;
    for (const k of Object.keys(comps)) { const wk = w[k] || 0; if (wk > 0) { num += comps[k] * wk; den += wk; } }
    let base = den ? num / den : 0.5;
    if (issues.blurSevere) base *= 0.6; else if (issues.blurry) base *= 0.8;
    if (issues.mainClosed) base *= 0.5;
    if (issues.exposureSevere) base *= 0.7;
    it._base = base; it._comps = comps; it.issues = issues; it._ratio = ratio;
    it._exNote = ex.note;
    void reasons;
  }

  // Best-of-group signal, then final score
  const groups = new Map();
  for (const it of done) if (it.g) { if (!groups.has(it.g)) groups.set(it.g, []); groups.get(it.g).push(it); }
  for (const g of groups.values()) { // motion blur shows as much more directional detail than its sharp siblings
    const minCoh = Math.min(...g.map(i => i.a.coh));
    for (const it of g) if (it.a.coh - minCoh > 0.15 && it._ratio < 0.85) { it.issues.motion = true; it._comps.motion = Math.min(it._comps.motion, 0.3); it._base *= 0.85; }
  }
  for (const g of groups.values()) {
    g.sort((x, y) => y._base - x._base);
    g.forEach((it, r) => { it.gRank = r + 1; it._comps.similar = r === 0 ? 1 : clamp(1 - 0.15 * r - (g[0]._base - it._base) * 2); it._gBest = g[0]; });
  }
  for (const it of done) {
    if (!it.g) { it.gRank = 0; it._gBest = null; }
    const wsim = profile.weights.similar || 0;
    const sim = it.g ? it._comps.similar : null;
    const final = sim == null || !wsim ? it._base : (it._base * 100 + sim * wsim) / (100 + wsim);
    it.score = Math.round(final * 100);
  }

  // Recommendations
  const keepPer = Math.max(1, pref.keep + (profile.groupBias || 0));
  for (const it of done) {
    const iss = it.issues, R = [];
    let rec = 'keep', conf;
    const hard = [];
    const onFaces = realFaces(it.a).length && profile.useFaces ? ' on faces' : '';
    if (iss.blurSevere) hard.push(['Out of focus' + onFaces, clamp((blurLimit * 0.7 - it._ratio) / (blurLimit * 0.7) + 0.6)]);
    else if (iss.blurry) hard.push(['Soft focus' + onFaces + ` (${Math.round(it._ratio * 100)}% of typical sharpness)`, clamp(0.45 + (blurLimit - it._ratio) / blurLimit)]);
    if (iss.motion && !iss.blurry && it._ratio < 0.85) hard.push(['Motion blur', 0.55]);
    if (iss.mainClosed) {
      const f = mainFaces(it.a).reduce((m, x) => (area(x) > area(m) ? x : m));
      hard.push([`Eyes closed (${iss.closedCount} of ${mainFaces(it.a).length} face${mainFaces(it.a).length > 1 ? 's' : ''})`, clamp(0.55 + (Math.min(f.bl, f.br) - eyeT) / (1 - eyeT) * 0.45)]);
    }
    if (iss.exposureSevere) hard.push([iss.over ? 'Severely overexposed' : 'Severely underexposed', 0.75]);
    if (hard.length) { rec = 'reject'; conf = Math.max(...hard.map(h => h[1])); hard.forEach(h => R.push({ t: h[0], s: -1 })); }
    else if (it.score < pref.rejectBelow) { rec = 'reject'; conf = clamp((pref.rejectBelow - it.score) / 25 + 0.3); R.push({ t: `Score ${it.score} is below the ${pref.label.toLowerCase()} cut-off (${pref.rejectBelow})`, s: -1 }); }
    else conf = clamp((it.score - pref.rejectBelow) / 30 + 0.3);
    // Supporting notes
    if (iss.motion && (iss.blurry || it._ratio >= 0.85)) R.push({ t: 'Possible motion blur', s: -1 });
    if (iss.closed && !iss.mainClosed) R.push({ t: `Eyes closed on ${iss.closedCount} smaller face${iss.closedCount > 1 ? 's' : ''}`, s: -1 });
    if (iss.half) R.push({ t: 'Mid-blink on at least one face', s: -1 });
    if ((iss.over || iss.under) && !iss.exposureSevere) R.push({ t: it._exNote || (iss.over ? 'Highlights clipped' : 'Underexposed'), s: -1 });
    if (it._exNote && !iss.over && !iss.under) R.push({ t: it._exNote, s: 0 });
    if (it._ratio >= 1.15) R.push({ t: profile.useFaces && realFaces(it.a).length ? 'Faces sharper than most of the shoot' : 'Sharper than most of the shoot', s: 1 });
    if (it._comps.open === 1) R.push({ t: 'All eyes open', s: 1 });
    if (it._comps.expression > 0.8) R.push({ t: 'Smiling', s: 1 });
    it.rec = rec; it.conf = conf; it.reasons = R;
  }

  // Similar groups: keep the strongest few, unless this is an exposure bracket
  for (const g of groups.values()) {
    if (profile.bracket) {
      g.forEach(it => { if (!it.issues.blurSevere && !it.issues.blurry) { it.rec = 'keep'; it.conf = Math.max(it.conf, 0.6); it.reasons = it.reasons.filter(r => r.s >= 0); it.reasons.unshift({ t: `Exposure bracket of ${g.length}, kept whole for merging`, s: 0 }); } });
      continue;
    }
    const best = g.find(i => i.rec === 'keep') || g[0];
    let kept = 0;
    const keptList = [];
    for (const it of g) {
      if (it.rec !== 'keep') continue;
      const twin = keptList.find(k => hamming(k.a.hash, it.a.hash) <= 3 && (cosine(decodeEmb(embs[k.id]), decodeEmb(embs[it.id])) ?? 1) > 0.985);
      if (twin) {
        it.rec = 'reject'; it.conf = 0.9;
        it.reasons.unshift({ t: `Duplicate of ${opts.names ? opts.names(twin) : 'a kept photo'}`, s: -1 });
        continue;
      }
      if (kept < keepPer && it.score >= best.score - pref.margin) {
        kept++; keptList.push(it);
        it.reasons.unshift({ t: it === best ? `Best of ${g.length} similar photos` : `Close second in a group of ${g.length}`, s: 1 });
      } else {
        it.rec = 'reject';
        it.conf = clamp((best.score - it.score) / 20 + 0.35);
        it.reasons.unshift({ t: `Similar to ${opts.names ? opts.names(best) : 'a stronger frame'}, which scored ${best.score}`, s: -1 });
      }
    }
  }

  // Optional target: trims only below the protect line, lowest score first
  let targetNote = null;
  if (opts.target > 0) {
    const keeps = done.filter(i => i.rec === 'keep').sort((x, y) => x.score - y.score);
    let excess = keeps.length - opts.target, trimmed = 0;
    for (const it of keeps) {
      if (excess <= 0) break;
      if (it.score >= PROTECT) break;
      it.rec = 'reject'; it.conf = 0.3; it.reasons.unshift({ t: `Trimmed toward your target of ${opts.target}`, s: -1 });
      excess--; trimmed++;
    }
    if (excess > 0) targetNote = `${excess} more photo${excess > 1 ? 's' : ''} than your target scored ${PROTECT}+ and were kept.`;
  }
  for (const it of done) {
    it.conf = +it.conf.toFixed(2); delete it._gBest;
    // "Maybe": kept, but only just. Worth a quick look before export.
    it.maybe = it.rec === 'keep' && it.conf < 0.5;
    if (it.maybe && !it.reasons.some(r => r.t.startsWith('Borderline'))) it.reasons.unshift({ t: 'Borderline keep: worth a quick look', s: 0 });
  }
  return { groups: groups.size, targetNote, medians: { face: medFace, eye: medEye, global: medGlobal } };
}

export function projectStats(items) {
  const a = items.filter(i => i.a);
  const faces = a.reduce((n, i) => n + realFaces(i.a).length, 0);
  const groupIds = new Set(a.filter(i => i.g).map(i => i.g));
  return {
    total: items.length, analysed: a.length, failed: items.filter(i => i.err).length,
    picks: items.filter(i => i.flag === 1).length, rejects: items.filter(i => i.flag === -1).length,
    unreviewed: items.filter(i => i.flag === 0).length,
    aiKeep: a.filter(i => i.rec === 'keep' && !i.maybe).length, maybe: a.filter(i => i.maybe).length, aiReject: a.filter(i => i.rec === 'reject').length,
    faces, withFaces: a.filter(i => realFaces(i.a).length).length,
    closed: a.filter(i => i.issues && i.issues.closed).length,
    blurry: a.filter(i => i.issues && (i.issues.blurry || i.issues.motion)).length,
    exposure: a.filter(i => i.issues && (i.issues.over || i.issues.under)).length,
    groups: groupIds.size,
    bursts: a.filter(i => i.gKind === 'burst' || i.gKind === 'similar').length,
    dupPhotos: a.filter(i => i.g).length
  };
}
