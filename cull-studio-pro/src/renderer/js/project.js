// Projects (create, open, rescan, rename, delete) and the background analysis pool.
import { S, emit, toast, uid, hashId, basename, dirname, promptBox, confirmBox } from './state.js';
import { save, rescore, refresh, markDirty, computeView, logActivity } from './actions.js';
import { testerEnded, isEnded } from './tester.js';

const api = window.api;
const RAW = /\.(nef|nrw|cr2|cr3|arw|srf|sr2|raf|dng|rw2|orf|pef|srw|3fr|iiq|erf)$/i;
const extOf = p => (p.match(/\.([^.\\/]+)$/) || [, ''])[1].toLowerCase();

// ---------- analysis pool ----------
let workers = [], queue = [], uiT = null, scoreT = null, saveEvery = 0, tick = null;
function threadCount() {
  const cores = (S.sys && S.sys.cpus) || navigator.hardwareConcurrency || 4;
  return S.settings.threads > 0 ? S.settings.threads : Math.max(1, Math.min(4, cores - 1));
}
const RECYCLE_AFTER = 300; // fresh worker every N photos keeps decoder and model memory bounded on huge shoots
function spawn(res) {
  const cfg = { gpu: S.settings.gpu, smallFaces: S.settings.smallFaces, ml: true, faces: true };
  const w = new Worker('js/analyzer.worker.js', { type: 'module' });
  w.busy = true; w.ready = false; w.jobs = 0;
  w.onmessage = e => onWorker(w, e.data, res || (() => {}));
  w.onerror = e => { S.ml.error = e.message; w.ready = false; w.busy = false; (res || (() => {}))(); };
  w.postMessage({ type: 'init', cfg });
  return w;
}
export async function startWorkers() {
  stopWorkers();
  const n = threadCount();
  S.ml = { backend: 'starting', renderer: '', error: null, threads: n };
  emit('hw');
  await Promise.all(Array.from({ length: n }, () => new Promise(res => workers.push(spawn(res)))));
  emit('hw');
  pump();
}
function recycle(w) {
  const i = workers.indexOf(w);
  if (i < 0) return;
  w.terminate();
  workers[i] = spawn(() => pump());
}
export function stopWorkers() { workers.forEach(w => w.terminate()); workers = []; }

function onWorker(w, m, ready) {
  if (m.type === 'ready') {
    w.ready = true; w.busy = false;
    S.ml.backend = m.backend; S.ml.renderer = m.glRenderer; if (m.mlError) S.ml.error = m.mlError;
    ready(); return;
  }
  const it = S.byId.get(m.id);
  w.busy = false;
  if (++w.jobs >= RECYCLE_AFTER && queue.length > workers.length) recycle(w); // idle right now, so nothing is lost
  if (it) {
    if (m.type === 'result') {
      it.a = m.a; it.err = null; it.missing = false;
      it.meta = m.meta; if (m.meta && m.meta.capture) it.capture = m.meta.capture;
      if (m.emb) { S.embs[it.id] = m.emb; }
      it.tv = Date.now();
    } else {
      it.err = m.error || 'Could not read this file';
      it.a = null;
    }
    S.run.done++;
    emit('analysed', [it.id]);
    markDirty(true);
    if (++saveEvery % 150 === 0) save();
  }
  if (!uiT) uiT = setTimeout(() => { uiT = null; emit('progress'); }, 300);
  if (!scoreT) scoreT = setTimeout(() => { scoreT = null; rescore(); }, 2500);
  pump();
}

function pump() {
  if (!S.run.active || S.run.paused) return;
  for (const w of workers) {
    if (!w.ready || w.busy) continue;
    const it = queue.shift();
    if (!it) break;
    w.busy = true;
    w.postMessage({ type: 'job', job: { id: it.id, path: it.primary, projectId: S.project.id } });
  }
  if (!queue.length && workers.every(w => !w.busy)) finishRun();
}
function startTick() {
  clearInterval(tick);
  let last = performance.now();
  tick = setInterval(() => {
    const now = performance.now();
    if (S.run.active && !S.run.paused) { S.run.elapsed += now - last; if (S.project) S.project.analysisMs = (S.project.analysisMs || 0) + (now - last); }
    last = now;
    S.run.rate = S.run.elapsed > 2000 ? S.run.done / (S.run.elapsed / 1000) : 0;
    emit('progress');
  }, 1000);
}
export function analyse(list, force) {
  if (isEnded()) return; // tester period over: no new culling (albums still open and export)
  if (S.project && S.project.waiting) { emit('progress'); return; } // set up first; Start Cull begins it
  const todo = list.filter(it => !it.a && !it.missing && (force || !it.err));
  if (force) todo.forEach(it => { it.err = null; });
  if (!todo.length) { emit('progress'); return; }
  const ids = new Set(queue.map(i => i.id));
  for (const it of todo) if (!ids.has(it.id)) queue.push(it);
  if (!S.run.active) { S.run = { active: true, paused: false, total: queue.length, done: 0, started: Date.now(), elapsed: 0, rate: 0 }; startTick(); }
  else S.run.total = S.run.done + queue.length + workers.filter(w => w.busy).length;
  S.project.status = 'analysing';
  emit('progress');
  pump();
}
export async function startCull() {
  if (!S.project) return;
  if (await testerEnded()) return;
  delete S.project.waiting; S.project.status = 'new'; markDirty(true);
  rescore(); refresh();
  analyse(S.items);
  save();
}
export function pauseRun() { S.run.paused = true; S.project.status = 'paused'; emit('progress'); markDirty(); }
export function resumeRun() {
  if (!S.run.active) return analyse(S.items);
  S.run.paused = false; S.project.status = 'analysing'; emit('progress'); pump();
}
export function cancelRun() {
  queue = [];
  S.run.paused = false;
  toast('Analysis stopped. Finished photos keep their results; resume any time.');
  if (workers.every(w => !w.busy)) finishRun(true); else S.run.cancelling = true;
}
function finishRun(cancelled) {
  if (!S.run.active) return;
  clearInterval(tick);
  const wasCancel = cancelled || S.run.cancelling;
  S.run.active = false; S.run.cancelling = false;
  S.project.lastRun = { photos: S.run.done, ms: S.run.elapsed, at: Date.now(), threads: workers.length, backend: S.ml.backend };
  const left = S.items.filter(i => !i.a && !i.err && !i.missing).length;
  S.project.status = left ? 'paused' : 'complete';
  rescore();
  refresh();
  markDirty(true); save();
  if (!wasCancel) { toast(`Analysis finished: ${S.run.done} photos`); if (S.run.done) logActivity('cull', 'Culling complete', `${S.run.done} photos · ${S.project.name}`); }
}
export const queueSize = () => queue.length;

// ---------- projects ----------
function groupFiles(files, roots) {
  const map = new Map();
  for (const f of files) {
    const key = (dirname(f.path) + '/' + basename(f.path).replace(/\.[^.]+$/, '')).toLowerCase();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ path: f.path, ext: extOf(f.path), size: f.size, mtime: f.mtime, root: roots.find(r => f.path.startsWith(r)) || dirname(f.path) });
  }
  const items = [];
  for (const [key, fs] of map) {
    fs.sort((a, b) => (RAW.test(b.path) - RAW.test(a.path)) || a.path.localeCompare(b.path)); // RAW first (sidecar target)
    const jpg = fs.find(f => /^(jpe?g)$/.test(f.ext));
    const img = fs.find(f => /^(png|webp|tiff?)$/.test(f.ext));
    items.push({
      id: hashId(key), name: basename(fs[0].path).replace(/\.[^.]+$/, ''), files: fs,
      primary: (jpg || (RAW.test(fs[0].path) ? fs[0] : img || fs[0])).path,
      capture: Math.min(...fs.map(f => f.mtime)), flag: 0, flagSource: null, stars: 0, label: null
    });
  }
  return items;
}

export async function rescan(quiet) {
  if (!S.project) return;
  const files = await api.scan(S.project.folders);
  const fresh = groupFiles(files, S.project.folders);
  const have = new Map(S.items.map(i => [i.id, i]));
  let added = 0;
  const seen = new Set();
  for (const it of fresh) {
    seen.add(it.id);
    const old = have.get(it.id);
    if (old) { old.files = it.files; old.primary = it.primary; old.missing = false; continue; }
    S.items.push(it); S.byId.set(it.id, it); added++;
  }
  let missing = 0;
  for (const it of S.items) if (!seen.has(it.id)) { if (!it.missing) missing++; it.missing = true; }
  // Photos analysed before the face double-check (analysis v3) are looked at again if they had faces.
  let recheck = 0;
  for (const it of S.items) if (it.a && (it.a.v || 0) < 3 && it.a.faces && it.a.faces.length) { it.a = null; recheck++; }
  if (added || missing || recheck) markDirty();
  if (recheck) toast(`Checking faces again in ${recheck} photo${recheck === 1 ? '' : 's'} (improved face detection)`);
  refresh();
  if (!quiet) toast(`${added} new photo${added === 1 ? '' : 's'} found${missing ? `, ${missing} missing from disk` : ''}`);
  analyse(S.items);
}

export async function newProject() {
  if (S.settings.uiMode === 'video') return emit('newVideoAlbum');
  if (await testerEnded()) return;
  const dirs = await api.pickFolder({ title: 'Choose your shoot folder(s)', defaultPath: S.settings.importDir || undefined, multi: true });
  if (!dirs || !dirs.length) return;
  const name = await promptBox('New project', 'Name this project. Your photos stay where they are; nothing is moved or copied.', basename(dirs[0]), 'Create project');
  if (!name) return;
  await createProject(dirs, name, { setup: S.settings.uiMode !== 'simple' });
}
// setup: hold the cull until the person has picked culling mode, profile and fine-tune and pressed Start Cull.
export async function createProject(dirs, name, opts = {}) {
  if (await testerEnded()) return;
  await save();
  const now = Date.now();
  const p = { id: uid(), name, folders: dirs, created: now, updated: now, lastOpened: now, profileId: S.settings.defaultProfile, mode: S.settings.uiMode === 'simple' ? 'auto' : S.settings.mode, preference: S.settings.preference, target: 0, status: opts.setup ? 'setup' : 'new', analysisMs: 0 };
  if (opts.setup) p.waiting = true;
  await api.projects.save(p.id, JSON.stringify({ ...p, items: [] }));
  await openProject(p.id, true);
  logActivity('new', 'Album created', name);
}

export async function openProject(id, scanNow) {
  if (S.project && S.project.id !== id) { await save(); queue = []; S.run.active = false; clearInterval(tick); }
  let data;
  try { data = await api.projects.load(id); } catch (e) { toast('Could not open that project: ' + e.message); return false; }
  const p = data.project;
  S.items = p.items || []; delete p.items;
  for (const it of S.items) { it.flag = it.flag || 0; it.stars = it.stars || 0; }
  S.byId = new Map(S.items.map(i => [i.id, i]));
  S.embs = data.emb || {};
  S.project = p; p.lastOpened = Date.now();
  S.undo = []; S.redo = []; S.sel.clear(); S.selAll = null; S.cur = 0; S.cat = 'all'; S.filter = 'all'; S.search = ''; S.chip = null;
  S.profileDraft = null;
  await api.setRoots(p.folders);
  S.settings = await api.settings.set({ lastProject: id });
  rescore(); computeView();
  emit('project');
  markDirty();
  if (!workers.length) await startWorkers();
  if (scanNow || !S.items.length) await rescan(true);
  else { // pick up new files quietly, then continue any unfinished analysis
    rescan(true);
  }
  return true;
}

export async function renameProject(id, current) {
  const name = await promptBox('Rename project', 'New name', current, 'Rename');
  if (!name) return;
  if (S.project && S.project.id === id) { S.project.name = name; markDirty(); await save(true); emit('project'); }
  else { const d = await api.projects.load(id); d.project.name = name; await api.projects.save(id, JSON.stringify(d.project)); }
  emit('projects');
}
export async function deleteProject(id, name) {
  const ok = await confirmBox('Delete project?', `"${name}" and its cached thumbnails will be removed from Cull Studio Pro. Your photo files and any XMP sidecars you exported are not touched.`, 'Delete project', true);
  if (!ok) return;
  if (S.project && S.project.id === id) {
    queue = []; S.run.active = false; clearInterval(tick);
    S.project = null; S.items = []; S.byId = new Map(); S.embs = {}; S.view = [];
    S.settings = await api.settings.set({ lastProject: null });
    emit('project');
  }
  await api.projects.remove(id);
  toast('Project deleted. Photos untouched.');
  emit('projects');
}
