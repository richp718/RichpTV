// Culling actions, undo/redo, scoring and the filtered view.
import { S, emit, toast, displayName } from './state.js';
import { scoreProject, realFaces } from './engine.mjs';
import { getProfile } from './profiles.mjs';

const api = window.api;

export const current = () => S.view[S.cur] || null;
export function targets() {
  if (S.sel.size > 1) return S.selAll || [...S.sel].map(id => S.byId.get(id)).filter(Boolean);
  const c = current();
  return c ? [c] : [];
}
export function activeProfile() {
  if (S.profileDraft && S.project && S.profileDraft.id === S.project.profileId) return S.profileDraft;
  return getProfile(S.project ? S.project.profileId : S.settings.defaultProfile, S.settings.customProfiles);
}

// ---------- persistence ----------
const KEEP = ['id', 'name', 'files', 'primary', 'capture', 'meta', 'a', 'err', 'flag', 'flagSource', 'stars', 'label', 'tv', 'missing', 'style'];
let saveT = null, embT = null;
export function markDirty(emb = false) {
  S.dirty = true; if (emb) S.embDirty = true;
  if (!S.settings.autosave) { emit('dirty'); return; }
  clearTimeout(saveT);
  saveT = setTimeout(() => save(), Math.max(1, S.settings.autosaveSec || 5) * 1000);
}
export async function save(force = false) {
  if (!S.project || (!S.dirty && !force)) return;
  clearTimeout(saveT);
  const p = S.project;
  p.updated = Date.now();
  const caps = S.items.filter(i => i.meta && i.meta.timeSource === 'exif').map(i => i.capture);
  p.shootDate = caps.length ? Math.min(...caps) : null;
  const items = S.items.map(it => { const o = {}; for (const k of KEEP) if (it[k] !== undefined) o[k] = it[k]; return o; });
  p.summary = albumSummary();
  await api.projects.save(p.id, JSON.stringify({ ...p, items }));
  if (S.embDirty) {
    clearTimeout(embT);
    await api.projects.saveEmb(p.id, JSON.stringify(S.embs));
    S.embDirty = false;
  }
  S.dirty = false;
  emit('dirty');
}

// Counts shown on the Home screen. "Selected" = your picks plus AI keeps you have not overruled.
export function albumSummary() {
  const it = S.items;
  return {
    total: it.length, analysed: it.filter(i => i.a || i.err).length,
    selected: it.filter(i => i.flag === 1 || (i.flag === 0 && i.rec === 'keep' && !i.maybe)).length,
    maybe: it.filter(i => i.flag === 0 && i.maybe).length,
    rejected: it.filter(i => i.flag === -1 || (i.flag === 0 && i.rec === 'reject')).length,
    stacks: new Set(it.filter(i => i.g).map(i => i.g)).size
  };
}
// Recent activity on the Home screen (kept in settings, newest first, 40 entries).
export async function logActivity(kind, title, detail) {
  const list = [{ kind, title, detail, at: Date.now(), project: S.project ? S.project.name : '' }, ...(S.settings.activity || [])].slice(0, 40);
  S.settings = await api.settings.set({ activity: list });
  emit('activity');
}

// ---------- scoring ----------
// Per-album sensitivities (0–100, 50 = normal). Focus and eyes start from the Settings value.
export function sensOf(p = S.project) {
  const g = S.settings.sensitivity ?? 50, s = (p && p.sens) || {};
  return { dup: s.dup ?? 50, focus: s.focus ?? g, eyes: s.eyes ?? g };
}
export function rescore() {
  if (!S.project) return;
  const prof = activeProfile();
  S.scoreInfo = scoreProject(S.items, S.embs, prof, {
    preference: S.project.preference, target: S.project.target || 0, sensitivity: S.settings.sensitivity,
    focusSens: sensOf().focus, eyeSens: sensOf().eyes, dupSens: sensOf().dup,
    names: it => displayName(it)
  });
  if (S.project.mode === 'auto' && !S.run.active) applyAi();
  emit('scored');
}
export function applyAi() {
  let n = 0;
  for (const it of S.items) {
    if (!it.rec || it.flagSource === 'user') continue;
    const f = it.rec === 'keep' ? 1 : -1;
    if (it.flag !== f || it.flagSource !== 'ai') { it.flag = f; it.flagSource = 'ai'; n++; }
  }
  if (n) markDirty();
  return n;
}
export function clearAiFlags() {
  let n = 0;
  for (const it of S.items) if (it.flagSource === 'ai') { it.flag = 0; it.flagSource = null; n++; }
  if (n) { markDirty(); refresh(); }
  toast(n ? `Cleared ${n} automatically applied flags` : 'No automatically applied flags');
}

// ---------- edits with undo ----------
const SNAP = it => ({ flag: it.flag, flagSource: it.flagSource, stars: it.stars, label: it.label });
function change(items, fn, msg) {
  const rec = [];
  for (const it of items) {
    const before = SNAP(it);
    fn(it);
    const after = SNAP(it);
    if (JSON.stringify(before) !== JSON.stringify(after)) rec.push({ id: it.id, before, after });
  }
  if (!rec.length) return 0;
  S.undo.push(rec); if (S.undo.length > 500) S.undo.shift();
  S.redo = [];
  markDirty();
  emit('items', rec.map(r => r.id));
  if (msg) toast(msg);
  return rec.length;
}
export function setFlag(v, list = targets()) {
  // Pressing Pick on a photo that is already picked (by you or by the AI) un-picks it; same for Reject.
  // A cleared photo is marked as your decision, so automatic culling won't flag it again.
  const all = v !== 0 && list.every(it => it.flag === v);
  const n = change(list, it => { it.flag = all ? 0 : v; it.flagSource = 'user'; });
  if (list.length > 1 && n) toast(`${v === 1 ? 'Picked' : v === -1 ? 'Rejected' : 'Cleared'} ${n} photos`);
  return n;
}
// "Not a face": the photographer overrides a wrong face detection; the photo is scored again.
export function toggleNotFace(it, i) {
  const f = it.a && it.a.faces && it.a.faces[i]; if (!f) return;
  if (f.nf) delete f.nf; else f.nf = 1;
  markDirty(); rescore(); emit('items', [it.id]);
  toast(f.nf ? 'Marked as not a face. The photo was scored again (click it again to undo).' : 'Counted as a face again');
}
// Clicking the stars a photo already has clears them; with several photos, only when they all have them.
export function setStars(n, list = targets()) {
  const same = n > 0 && list.every(it => it.stars === n);
  const c = change(list, it => { it.stars = same ? 0 : n; });
  if (list.length > 1 && c) toast(same || !n ? `Cleared the stars of ${c} photos` : `Gave ${c} photos ${n} star${n === 1 ? '' : 's'}`);
  return c;
}
export function setLabel(l, list = targets()) { const same = list.every(it => it.label === l); return change(list, it => { it.label = same ? null : l; }); }
export function acceptRecs(list) {
  const n = change(list.filter(i => i.rec), it => { it.flag = it.rec === 'keep' ? 1 : -1; it.flagSource = 'user'; });
  toast(n ? `Applied ${n} recommendations` : 'Nothing to apply: recommendations already match');
}
function replay(rec, key) {
  for (const r of rec) { const it = S.byId.get(r.id); if (it) Object.assign(it, r[key]); }
  markDirty();
  emit('items', rec.map(r => r.id));
}
export function undo() { const r = S.undo.pop(); if (!r) return toast('Nothing to undo'); S.redo.push(r); replay(r, 'before'); toast('Undone'); }
export function redo() { const r = S.redo.pop(); if (!r) return toast('Nothing to redo'); S.undo.push(r); replay(r, 'after'); toast('Redone'); }

// ---------- filtered, sorted view ----------
const CAT = {
  all: () => true,
  review: it => it.a && it.rec && it.flagSource !== 'user',
  selected: it => it.flag === 1 || (it.flag === 0 && it.rec === 'keep' && !it.maybe),
  maybe: it => it.flag !== -1 && it.maybe,
  rejected: it => it.flag === -1 || (it.flag === 0 && it.rec === 'reject'),
  singles: it => it.a && !it.g,
  grouped: it => it.g > 0,
  dups: it => it.g > 0,
  faces: it => realFaces(it.a).length > 0,
  blur: it => it.issues && (it.issues.blurry || it.issues.motion),
  closed: it => it.issues && (it.issues.closed || it.issues.half),
  exposure: it => it.issues && (it.issues.over || it.issues.under),
  rated: it => it.stars > 0 || !!it.label,
  export: () => true
};
export const catTest = CAT;
const FIL = {
  all: () => true, picks: it => it.flag === 1, rejects: it => it.flag === -1, unflagged: it => !it.flag,
  aikeep: it => it.rec === 'keep', aireject: it => it.rec === 'reject', maybe: it => it.maybe,
  s1: it => it.stars >= 1, s3: it => it.stars >= 3, s5: it => it.stars >= 5,
  red: it => it.label === 'red', yellow: it => it.label === 'yellow', green: it => it.label === 'green', blue: it => it.label === 'blue', purple: it => it.label === 'purple'
};
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
const SORT = {
  score: (a, b) => (b.score ?? -1) - (a.score ?? -1) || byName(a, b),
  scoreAsc: (a, b) => (a.score ?? 999) - (b.score ?? 999) || byName(a, b),
  time: (a, b) => (a.capture - b.capture) || byName(a, b),
  name: byName,
  rating: (a, b) => (b.stars || 0) - (a.stars || 0) || (b.score ?? -1) - (a.score ?? -1),
  conf: (a, b) => (a.conf ?? 2) - (b.conf ?? 2) || byName(a, b),
  group: (a, b) => (a.g - b.g) || (a.gRank - b.gRank)
};
// Stacks are a Professional-mode tool; Simple mode shows every photo on its own.
export const stacking = () => S.stack && S.settings.uiMode !== 'simple';
// Every photo in the current category, filter and search, including those inside closed stacks.
export function viewAll() {
  const q = S.search.trim().toLowerCase();
  const cat = CAT[S.cat] || CAT.all, fil = FIL[S.filter] || FIL.all;
  const chip = S.chip;
  return S.items.filter(it => cat(it) && fil(it) && (!chip || chip.test(it)) &&
    (!q || it.name.toLowerCase().includes(q) || it.files.some(f => f.path.toLowerCase().includes(q)) || (it.meta && ((it.meta.camera || '') + ' ' + (it.meta.lens || '')).toLowerCase().includes(q))));
}
export function computeView() {
  const keepId = current() && current().id;
  let v = viewAll();
  if (S.selAll) { const inView = new Set(v); S.selAll = S.selAll.filter(x => inView.has(x)); }
  // Stacks: each group of similar shots shows as its best photo, with a badge to open the stack.
  if (stacking() && S.cat !== 'dups') {
    const shown = new Map();
    for (const it of v) if (it.g) { const b = shown.get(it.g); if (!b || (it.gRank || 99) < (b.gRank || 99)) shown.set(it.g, it); }
    v = v.filter(it => !it.g || S.openStacks.has(it.g) || shown.get(it.g) === it);
  }
  v.sort(S.cat === 'dups' && S.sort === 'score' ? SORT.group : (SORT[S.sort] || SORT.score));
  if (stacking() && S.openStacks.size) { // an open stack sits together, right after its best photo
    const out = [], seen = new Set();
    for (const it of v) {
      if (seen.has(it)) continue;
      if (it.g && S.openStacks.has(it.g)) { for (const m of v.filter(x => x.g === it.g).sort((x, y) => (x.gRank || 99) - (y.gRank || 99))) { out.push(m); seen.add(m); } }
      else { out.push(it); seen.add(it); }
    }
    v = out;
  }
  S.view = v;
  const i = keepId ? v.findIndex(x => x.id === keepId) : -1;
  S.cur = i >= 0 ? i : Math.min(S.cur, Math.max(0, v.length - 1));
  for (const id of [...S.sel]) if (!v.some(x => x.id === id)) S.sel.delete(id);
}
export function refresh() { computeView(); emit('view'); }
