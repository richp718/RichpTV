// Video Mode: albums of clips, culled on this computer. Measurements come from the main process
// (src/main/video.js, ffmpeg); decisions from vengine.mjs; faces / eyes from the same face model as photos.
// Original clips are only read. Nothing is written next to them.
import { S, $, esc, icon, fmtN, fmtDur, fmtBytes, toast, modal, uid, basename, promptBox, on, emit } from './state.js';
import { logActivity } from './actions.js';
import { testerEnded } from './tester.js';
import { judge, sharpRef, summary, timecode, fmtT, KEEP_NEED } from './vengine.mjs';

const api = window.api;
export const VS = { album: null, clips: [], byId: new Map(), J: new Map(), ref: 1, cur: null, cat: 'all', prob: null, fmt: null, view: [], run: { active: false, total: 0, done: 0, id: null, pct: 0 }, dirty: false };
export const isVideo = () => S.settings.uiMode === 'video';

// ---------- albums ----------
const lite = c => ({ id: c.id, name: c.name, path: c.path, files: c.files, raw: c.raw, proxy: c.proxy, ext: c.ext });
export async function newVideoAlbum() {
  if (await testerEnded()) return;
  const av = await api.video.available();
  if (!av.ok) { toast('Video tools are missing from this install (ffmpeg). Reinstall Cull Studio Pro.', 5000); return; }
  const dirs = await api.pickFolder({ title: 'Choose the folder(s) with your clips', defaultPath: S.settings.videoDir || undefined, multi: true });
  if (!dirs || !dirs.length) return;
  const name = await promptBox('New video album', 'Name this album. Your clips stay where they are; nothing is moved or copied.', basename(dirs[0]), 'Create album');
  if (!name) return;
  await createVideoAlbum(dirs, name, { setup: true });
}
// setup: hold the cull until the person has picked Keep and fine-tune and pressed Start Cull.
export async function createVideoAlbum(dirs, name, opts = {}) {
  if (await testerEnded()) return;
  await saveVideo();
  const now = Date.now();
  const p = { id: uid(), kind: 'video', name, folders: dirs, created: now, updated: now, lastOpened: now, status: opts.setup ? 'setup' : 'new', preference: 'balanced', sens: {}, analysisMs: 0 };
  if (opts.setup) p.waiting = true;
  await api.projects.save(p.id, JSON.stringify({ ...p, items: [] }));
  await openVideoAlbum(p.id);
  logActivity('new', 'Video album created', name);
}
export async function openVideoAlbum(id) {
  if (VS.album && VS.album.id !== id) { await saveVideo(); stopRun(); }
  let data;
  try { data = await api.projects.load(id); } catch (e) { toast('Could not open that album: ' + e.message); return false; }
  const p = data.project;
  VS.clips = p.items || []; delete p.items;
  VS.byId = new Map(VS.clips.map(c => [c.id, c]));
  VS.album = p; p.lastOpened = Date.now(); p.sens = p.sens || {};
  VS.cat = 'all'; VS.prob = null; VS.fmt = null; VS.cur = VS.clips[0] ? VS.clips[0].id : null;
  await roots();
  S.settings = await api.settings.set({ lastVideo: id });
  rescore(); render();
  await rescan(true);
  return true;
}
export async function roots() { await api.setRoots([...(S.project ? S.project.folders : []), ...(VS.album ? VS.album.folders : [])]); }
export async function rescan(quiet) {
  if (!VS.album) return;
  const found = await api.video.scan(VS.album.folders);
  const seen = new Set(); let added = 0;
  for (const c of found) {
    seen.add(c.id);
    const old = VS.byId.get(c.id);
    if (old) { Object.assign(old, { path: c.path, files: c.files, size: c.size, proxy: c.proxy, raw: c.raw, missing: false }); if (!old.a && old.code === 'NO_PROXY' && c.proxy) { old.err = null; old.code = null; } continue; }
    const n = { ...c, flag: 0, stills: [] }; VS.clips.push(n); VS.byId.set(n.id, n); added++;
  }
  for (const c of VS.clips) if (!seen.has(c.id)) c.missing = true;
  VS.clips.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
  if (!VS.cur && VS.clips[0]) VS.cur = VS.clips[0].id;
  if (added) markDirty();
  if (!quiet && added) toast(`${added} new clip${added === 1 ? '' : 's'} found`);
  rescore(); render();
  analyseAll();
}
function markDirty() { VS.dirty = true; }
export async function saveVideo(force) {
  if (!VS.album || (!VS.dirty && !force)) return;
  VS.album.updated = Date.now();
  VS.album.summary = sumNow();
  const cover = VS.clips.find(c => effOf(c) === 'keep' && c.a) || VS.clips.find(c => c.a);
  VS.album.coverId = cover ? cover.id : null;
  await api.projects.save(VS.album.id, JSON.stringify({ ...VS.album, items: VS.clips }));
  VS.dirty = false;
}
setInterval(() => { if (VS.dirty) saveVideo(); }, 20000);
export async function closeVideoAlbum(id) { if (VS.album && VS.album.id === id) { stopRun(); VS.album = null; VS.clips = []; VS.byId = new Map(); VS.cur = null; await api.settings.set({ lastVideo: null }); render(); } }

// ---------- decisions ----------
export function rescore() {
  VS.ref = sharpRef(VS.clips);
  VS.J.clear();
  for (const c of VS.clips) if (c.a) VS.J.set(c.id, judge(c, VS.ref, { pref: VS.album && VS.album.preference, sens: VS.album && VS.album.sens }));
}
export const effOf = c => c.flag === 1 ? 'keep' : c.flag === -1 ? 'reject' : (VS.J.get(c.id) || {}).decision || null;
export function videoSummary() { return sumNow(); }
function sumNow() { const rec = {}; for (const [id, j] of VS.J) rec[id] = j.decision; return summary(VS.clips, rec); }
const CATS = [['all', 'All clips', '#8b6cff'], ['keep', 'Selected', 'var(--keep)'], ['maybe', 'Maybe', '#F5B942'], ['reject', 'Not selected', 'var(--rej)']];
const PROBS = [['shaky', 'Shaky'], ['blur', 'Out of focus'], ['eyes', 'Closed eyes'], ['dark', 'Too dark'], ['short', 'Very short (< 2 s)'], ['noproxy', 'RAW without proxy'], ['failed', 'Could not read']];
const probOf = (c, k) => k === 'noproxy' ? c.code === 'NO_PROXY' : k === 'failed' ? !!c.err && c.code !== 'NO_PROXY' : !!(VS.J.get(c.id) && VS.J.get(c.id).issues[k]);
function computeView() {
  VS.view = VS.clips.filter(c => !c.missing && (VS.cat === 'all' || effOf(c) === VS.cat) && (!VS.prob || probOf(c, VS.prob)) && (!VS.fmt || c.ext === VS.fmt));
  if (VS.view.length && !VS.view.some(c => c.id === VS.cur)) VS.cur = VS.view[0].id;
}
const curClip = () => VS.byId.get(VS.cur) || null;

// ---------- analysis (one clip at a time; ffmpeg itself uses all cores) ----------
let faceW = null, faceReady = null, faceCb = new Map(), stopFlag = false;
function faceWorker() {
  if (faceReady) return faceReady;
  faceReady = new Promise(res => {
    faceW = new Worker('js/analyzer.worker.js', { type: 'module' });
    faceW.onmessage = e => { const m = e.data; if (m.type === 'ready') res(m.backend); else if (faceCb.has(m.id)) { faceCb.get(m.id)(m); faceCb.delete(m.id); } };
    faceW.onerror = () => res('failed');
    faceW.postMessage({ type: 'init', cfg: { gpu: S.settings.gpu, smallFaces: false, ml: true, faces: true } });
  });
  return faceReady;
}
let fseq = 0;
const facesOf = url => new Promise(res => { const id = 'f' + (++fseq); faceCb.set(id, res); faceW.postMessage({ type: 'faces', id, url }); });
async function eyesFor(c) {
  const be = await faceWorker();
  if (be === 'failed' || be === 'off' || be === 'none') return;
  const out = [];
  for (let k = 1; k <= (c.a.frames || 0); k++) {
    if (stopFlag) return;
    const m = await facesOf(`csp://cache/${VS.album.id}/vf/${c.id}-${String(k).padStart(5, '0')}.jpg`);
    if (m.faces && m.faces.length) out.push({ t: (k - 1) * (c.a.fstep || 2), faces: m.faces });
  }
  c.eyes = out; c.eyesDone = true;
}
export async function analyseAll() {
  if (VS.run.active || !VS.album || VS.album.waiting) return;
  if (await testerEnded()) return;
  const todo = () => VS.clips.filter(c => !c.missing && ((!c.a && !c.err) || (c.a && !c.eyesDone)));
  if (!todo().length) return;
  stopFlag = false;
  const album = VS.album, t0 = performance.now();
  VS.run = { active: true, total: todo().length, done: 0, id: null, pct: 0 };
  VS.album.status = 'analysing'; renderSide(); renderSteps(); renderStrip();
  for (let c; !stopFlag && VS.album === album && (c = todo()[0]);) {
    VS.run.id = c.id; VS.run.pct = 0; renderStrip(); renderSteps();
    if (!c.a) {
      const r = await api.video.analyse(album.id, lite(c));
      if (stopFlag || VS.album !== album) break;
      if (r.error) { c.err = r.error; c.code = r.code; }
      else {
        c.a = r.a; c.meta = r.meta; c.err = null; c.code = null;
        const j = judge(c, VS.ref, { pref: album.preference, sens: album.sens });
        try { await api.video.poster(album.id, lite(c), (j.best.in + j.best.out) / 2); c.tv = Date.now(); } catch (e) { /* poster is optional */ }
      }
    }
    if (c.a && !c.eyesDone) await eyesFor(c);
    VS.run.done++; album.analysisMs = (album.analysisMs || 0) + 0; markDirty();
    rescore(); render(true); emit('vprogress');
  }
  album.analysisMs = (album.analysisMs || 0) + (performance.now() - t0);
  VS.run = { active: false, total: 0, done: 0, id: null, pct: 0 };
  if (VS.album === album) {
    album.status = VS.clips.some(c => !c.a && !c.err) ? 'paused' : 'complete';
    markDirty(); await saveVideo();
    if (!stopFlag) { toast('Video culling finished'); logActivity('cull', 'Culling complete', `${VS.clips.length} clips · ${album.name}`); }
    render(); emit('vprogress');
  }
}
function stopRun() { stopFlag = true; api.video.cancel(null); }
api.video.onProgress((id, pc) => { if (VS.run.id === id) { VS.run.pct = pc; const el = document.querySelector(`.vclip[data-id="${id}"] .vprog`); if (el) el.textContent = pc + '%'; renderSteps(); } });

// ---------- actions ----------
export function setFlag(v) { const c = curClip(); if (!c) return; c.flag = c.flag === v ? 0 : v; markDirty(); rescore(); render(true); }
function step(d) { if (!VS.view.length) return; const i = VS.view.findIndex(c => c.id === VS.cur); VS.cur = VS.view[Math.max(0, Math.min(VS.view.length - 1, i + d))].id; render(); }
function grabStill() {
  const c = curClip(), v = $('#vplayer'); if (!c || !v || !c.a) return;
  const t = +v.currentTime.toFixed(2); c.stills = c.stills || [];
  if (c.stills.some(x => Math.abs(x - t) < 0.2)) return toast('A still is already marked here');
  c.stills.push(t); c.stills.sort((a, b) => a - b); markDirty();
  toast(`Still marked at ${fmtT(t)}. It is saved as a JPEG when you export.`); renderRight(); renderTimeline();
}
function setBest() {
  const c = curClip(), v = $('#vplayer'); if (!c || !v || !c.a) return;
  const j = VS.J.get(c.id), len = j ? j.best.out - j.best.in : 5, dur = c.meta.dur;
  const a = Math.max(0, Math.min(v.currentTime, dur - Math.min(len, dur)));
  c.best = { in: +a.toFixed(2), out: +Math.min(dur, a + len).toFixed(2), user: true }; markDirty(); rescore(); renderTimeline(); renderRight();
}

// ---------- rendering ----------
const fmtLabel = c => c.ext.toUpperCase();
const resLabel = w => w >= 7600 ? '8K' : w >= 5900 ? '6K' : w >= 4900 ? '5K' : w >= 3800 ? '4K' : w >= 2500 ? '2.7K' : w >= 1900 ? '1080p' : w >= 1200 ? '720p' : w + 'p';
const durOf = c => (c.meta && c.meta.dur) || 0;
export function render(soft) {
  if (!isVideo()) return;
  computeView();
  renderSide(); renderSteps(); renderStrip();
  if (!soft || !$('#vplayer') || $('#vplayer').dataset.id !== VS.cur) renderPlayer(); else renderTags();
  renderTimeline(); renderRight();
}
function renderSide() {
  const el = $('#vside'); if (!el) return;
  if (!VS.album) { el.innerHTML = `<h3>VIDEO</h3><p class="vnote">No video album open. Choose the folder with your clips to start.</p><button class="btn gold" id="vNew2">${icon('plus')}Choose clips</button>`; $('#vNew2').onclick = newVideoAlbum; return; }
  const sm = sumNow(), total = VS.clips.reduce((s, c) => s + durOf(c), 0);
  const pct = sm.total ? Math.floor(sm.analysed / sm.total * 100) : 0;
  const cnt = k => k === 'all' ? VS.clips.filter(c => !c.missing).length : VS.clips.filter(c => !c.missing && effOf(c) === k).length;
  const fmts = {}; VS.clips.forEach(c => { if (!c.missing) fmts[c.ext] = (fmts[c.ext] || 0) + 1; });
  el.innerHTML = `<h3>CURRENT ALBUM</h3>
    <div class="valb"><b title="${esc(VS.album.name)}">${esc(VS.album.name)}</b><span>${fmtN(sm.total)} clip${sm.total === 1 ? '' : 's'}${total ? ' · ' + fmtDur(total * 1000) : ''}</span><div class="pb"><i style="width:${pct}%"></i></div></div>
    <div class="vnav">${CATS.map(([k, l, col]) => `<button data-vcat="${k}" class="${VS.cat === k ? 'on' : ''}"><span class="dot" style="background:${col}"></span>${l}<b>${fmtN(cnt(k))}</b></button>`).join('')}</div>
    <h3>PROBLEMS FOUND</h3>
    <div class="vnav">${PROBS.map(([k, l]) => [k, l, VS.clips.filter(c => !c.missing && probOf(c, k)).length]).filter(x => x[2] || ['shaky', 'blur', 'eyes', 'dark', 'short'].includes(x[0])).map(([k, l, n]) => `<button data-vprob="${k}" class="${VS.prob === k ? 'on' : ''}" ${n ? '' : 'disabled'}>${l}<b>${fmtN(n)}</b></button>`).join('')}</div>
    <h3>FORMATS</h3>
    <div class="vfmt">${Object.entries(fmts).map(([k, n]) => `<button data-vfmt="${k}" class="${VS.fmt === k ? 'on' : ''}">${k.toUpperCase()}<b>${n}</b></button>`).join('') || '<span class="vnote">—</span>'}</div>
    <button class="btn vnew" id="vNew">${icon('plus')}New video album</button>`;
  el.querySelectorAll('[data-vcat]').forEach(b => b.onclick = () => { VS.cat = b.dataset.vcat; render(); });
  el.querySelectorAll('[data-vprob]').forEach(b => b.onclick = () => { VS.prob = VS.prob === b.dataset.vprob ? null : b.dataset.vprob; render(); });
  el.querySelectorAll('[data-vfmt]').forEach(b => b.onclick = () => { VS.fmt = VS.fmt === b.dataset.vfmt ? null : b.dataset.vfmt; render(); });
  $('#vNew').onclick = newVideoAlbum;
}
export async function startVideoCull() {
  if (!VS.album || await testerEnded()) return;
  delete VS.album.waiting; VS.album.status = 'new'; markDirty(); saveVideo();
  render(); analyseAll();
}
const VSENS = [['shake', 'Shake'], ['focus', 'Focus'], ['eyes', 'Closed eyes']];
const sensWord = v => (v === 50 ? 'Normal' : v > 50 ? 'Stricter' : 'Gentler');
function renderSteps() {
  const el = $('#vsteps'); if (!el) return;
  el.classList.toggle('setup', !!(VS.album && VS.album.waiting));
  if (VS.album && VS.album.waiting) {
    const n = VS.clips.filter(c => !c.missing).length;
    el.innerHTML = `<div class="vst done"><i>✓</i>Choose clips<span>${fmtN(n)} clips</span></div>
      <div class="vsetup"><b>Ready to cull</b><span class="vhint">Choose your options, then press Start Cull.</span>
        <div class="vkeep" title="How many clips are kept"><span>Keep</span>${[['strict', 'Fewer'], ['balanced', 'Balanced'], ['generous', 'More']].map(([k, l]) => `<button data-vkeep="${k}" class="${(VS.album.preference || 'balanced') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${VSENS.map(([k, l]) => `<label class="vsl"><span>${l}</span><input type="range" min="0" max="100" value="${VS.album.sens[k] ?? 50}" data-vssens="${k}"><b>${sensWord(VS.album.sens[k] ?? 50)}</b></label>`).join('')}
        <button class="btn gold" id="vStart" ${n ? '' : 'disabled'}>${icon('play')}Start Cull</button></div>`;
    el.querySelectorAll('[data-vkeep]').forEach(b => b.onclick = () => { VS.album.preference = b.dataset.vkeep; markDirty(); renderSteps(); });
    el.querySelectorAll('[data-vssens]').forEach(r => { r.oninput = () => { VS.album.sens[r.dataset.vssens] = +r.value; r.nextElementSibling.textContent = sensWord(+r.value); markDirty(); }; r.onchange = () => renderRight(); });
    $('#vStart').onclick = () => startVideoCull();
    return;
  }
  if (!VS.album) { el.innerHTML = `<div class="vst on"><i>1</i>Choose clips<span>MP4, MOV, R3D, BRAW…</span></div><div class="vst"><i>2</i>Culled fast</div><div class="vst"><i>3</i>Review &amp; export</div>`; return; }
  const sm = sumNow(), r = VS.run, done = !r.active && sm.analysed >= sm.total && sm.total;
  const s2 = r.active ? `Clip ${r.done + 1} of ${r.total} · ${r.pct}%` : done ? `Done${VS.album.analysisMs ? ' in ' + fmtDur(VS.album.analysisMs) : ''}` : sm.total ? 'Waiting' : 'No clips found';
  el.innerHTML = `<div class="vst done"><i>✓</i>Choose clips<span>${fmtN(sm.total)} clips</span></div>
    <div class="vst ${r.active ? 'on' : done ? 'done' : ''}"><i>${done ? '✓' : '2'}</i>Culled fast<span>${s2}</span></div>
    <div class="vst ${done ? 'on' : ''}"><i>3</i>Review &amp; export<span>${fmtN(sm.selected)} selected</span></div>
    <div class="vkeep" title="How many clips are kept"><span>Keep</span>${[['strict', 'Fewer'], ['balanced', 'Balanced'], ['generous', 'More']].map(([k, l]) => `<button data-vkeep="${k}" class="${(VS.album.preference || 'balanced') === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  el.querySelectorAll('[data-vkeep]').forEach(b => b.onclick = () => { VS.album.preference = b.dataset.vkeep; markDirty(); rescore(); render(true); });
}
function renderStrip() {
  const el = $('#vstrip'); if (!el) return;
  if (!VS.album) { el.innerHTML = ''; return; }
  if (!VS.view.length) { el.innerHTML = `<p class="vnote">${VS.clips.length ? 'No clips match this filter.' : 'No video files found in this folder.'}</p>`; return; }
  const sc = el.scrollLeft;
  el.innerHTML = VS.view.map(c => {
    const d = effOf(c), j = VS.J.get(c.id);
    const why = c.err ? (c.code === 'NO_PROXY' ? 'No proxy' : 'Could not read') : !c.a ? (VS.run.id === c.id ? '' : 'Waiting') : (j.reasons.find(x => x.s < 0) || j.reasons[0] || { t: '' }).t;
    const badge = d === 'keep' ? '<span class="fl fk">✓</span>' : d === 'maybe' ? '<span class="fl fm">?</span>' : d === 'reject' ? '<span class="fl fr">✕</span>' : '';
    return `<button class="vclip ${c.id === VS.cur ? 'on' : ''}" data-id="${c.id}" title="${esc(c.name)}">
      <span class="pic" style="${c.tv ? `background-image:url('csp://cache/${VS.album.id}/thumb/${c.id}.jpg?v=${c.tv}')` : ''}">${c.tv ? '' : icon('video')}</span>
      <span class="f">${fmtLabel(c)}</span>${badge}${durOf(c) ? `<span class="d">${fmtT(durOf(c))}</span>` : ''}
      ${VS.run.id === c.id ? `<span class="vprog">${VS.run.pct}%</span>` : ''}
      <span class="m"><b>${esc(c.name)}</b><em>${esc(why)}</em></span></button>`;
  }).join('');
  el.scrollLeft = sc;
  el.querySelectorAll('.vclip').forEach(b => b.onclick = () => { VS.cur = b.dataset.id; render(); });
  const on1 = el.querySelector('.vclip.on'); if (on1 && (on1.offsetLeft < el.scrollLeft || on1.offsetLeft + on1.offsetWidth > el.scrollLeft + el.clientWidth)) el.scrollLeft = on1.offsetLeft - 40;
}
function srcOf(c) {
  if (c.pv) return typeof c.pv === 'string' ? c.pv : `csp://video/prev/${VS.album.id}/${c.id}.webm`;
  return 'csp://video/file?p=' + encodeURIComponent(c.proxy || c.path);
}
function renderTags() {
  const c = curClip(), el = $('#vtags'); if (!el || !c) return;
  const d = effOf(c), m = c.meta;
  el.innerHTML = `${d === 'keep' ? '<span class="tag k">✓ Selected</span>' : d === 'maybe' ? '<span class="tag m">? Maybe</span>' : d === 'reject' ? '<span class="tag r">✕ Not selected</span>' : ''}
    ${c.raw ? `<span class="tag raw">${fmtLabel(c)}${c.proxy ? ' · from proxy' : ''}</span>` : ''}
    ${m && !c.raw ? `<span class="tag">${resLabel(m.w)} · ${m.fps} fps</span>` : ''}${c.pv ? '<span class="tag">Preview copy</span>' : ''}`;
}
let pvBusy = new Set();
const PLAYS = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']); // what Chromium's player can show
function renderPlayer() {
  const el = $('#vplay'); if (!el) return;
  const c = curClip();
  $('#vctl').hidden = !c; $('#vtl').hidden = !c;
  if (!VS.album || !c) {
    el.innerHTML = VS.album ? '' : `<div class="vempty"><div class="vic">${icon('video')}</div><h2>Video Mode</h2><p>Choose the folder with your clips. Cull Studio Pro checks every clip on this computer for shake, focus, light and closed eyes, and finds the best moment in each.</p><button class="btn gold" id="vNew3">${icon('plus')}Choose clips</button><p class="vnote">MP4 and MOV play directly. RED (.R3D) and Blackmagic RAW (.braw) clips are checked using their proxy files.</p></div>`;
    const b = $('#vNew3'); b && (b.onclick = newVideoAlbum);
    return;
  }
  if (c.raw && !c.proxy) {
    el.innerHTML = `<div class="vempty"><div class="vic">${icon('video')}</div><h2>${esc(c.name)}.${c.ext.toUpperCase()}</h2><p>No proxy file was found for this ${c.ext === 'r3d' ? 'RED' : 'Blackmagic'} RAW clip, so it cannot be played or checked automatically yet. You can still select it by hand and it will be exported with the others.</p><p class="vnote">Record proxies in camera (or put them in a "Proxy" folder next to the clips) and Cull Studio Pro finds them by name.</p></div><div class="vtags" id="vtags"></div>`;
    renderTags(); return;
  }
  el.innerHTML = `<video id="vplayer" data-id="${c.id}" preload="metadata" ${c.tv ? `poster="csp://cache/${VS.album.id}/thumb/${c.id}.jpg?v=${c.tv}"` : ''}></video>
    <div class="vtags" id="vtags"></div><div class="vtc" id="vtc">00:00:00:00</div><div class="vpv" id="vpv" hidden></div>`;
  renderTags();
  const v = $('#vplayer');
  const tryPreview = async () => {
    if (c.pv || pvBusy.has(c.id)) return;
    pvBusy.add(c.id);
    const pv = $('#vpv'); if (pv) { pv.hidden = false; pv.textContent = 'This format cannot be played directly. Making a preview copy… 0%'; }
    try { c.pv = await api.video.preview(VS.album.id, lite(c), durOf(c)); markDirty(); if (VS.cur === c.id) renderPlayer(); }
    catch (e) { const p2 = $('#vpv'); if (p2) p2.textContent = 'Could not make a preview: ' + e.message; }
    finally { pvBusy.delete(c.id); }
  };
  // Formats the built-in player never shows (ProRes, DNxHD, old MPEG-4...): straight to a preview copy.
  if (!c.pv && c.meta && c.meta.codec && !PLAYS.has(c.meta.codec)) { tryPreview(); return; }
  v.onerror = () => { if (!c.pv) tryPreview(); };
  v.onloadedmetadata = () => { if (!v.videoWidth && !c.pv) tryPreview(); };
  v.src = srcOf(c);
  const tick = () => { const tc = $('#vtc'); if (tc && c.meta) tc.textContent = timecode(v.currentTime, c.meta.fps, c.meta.tc); const ph = $('#vhead'); if (ph && durOf(c)) ph.style.left = (v.currentTime / durOf(c) * 100) + '%'; };
  v.ontimeupdate = tick;
  v.onplay = () => { $('#vPlay') && ($('#vPlay').innerHTML = '❚❚'); const f = () => { if (!v.paused && v.isConnected) { tick(); requestAnimationFrame(f); } }; requestAnimationFrame(f); };
  v.onpause = () => { $('#vPlay') && ($('#vPlay').innerHTML = '▶'); tick(); };
  v.onclick = () => (v.paused ? v.play() : v.pause());
  if (c.a && VS.J.get(c.id)) v.currentTime = VS.J.get(c.id).best.in; // open on the best moment
}
api.video.onPreviewProgress((id, pc) => { if (VS.cur === id) { const pv = $('#vpv'); if (pv) pv.textContent = `This format cannot be played directly. Making a preview copy… ${pc}%`; } });

function renderTimeline() {
  const el = $('#vtl'); if (!el) return;
  const c = curClip(), j = c && VS.J.get(c.id);
  if (!c || !j) { el.innerHTML = c ? `<div class="tlh"><b>${esc(c.name)}</b><span>${c.err ? esc(c.code === 'NO_PROXY' ? 'Not checked: no proxy file' : 'Could not read: ' + c.err) : 'Waiting to be checked…'}</span></div>` : ''; return; }
  const dur = durOf(c) || j.q.length, n = j.q.length;
  const runs = []; for (let i = 0; i < n; i++) { const r = runs[runs.length - 1]; if (r && r.v === j.q[i]) r.b = i + 1; else runs.push({ v: j.q[i], a: i, b: i + 1 }); }
  const pc = s => Math.min(100, s / dur * 100);
  const ticks = Array.from({ length: 7 }, (_, k) => `<span>${fmtT(dur * k / 6)}</span>`).join('');
  el.innerHTML = `<div class="tlh"><b>${esc(c.name)} · ${fmtT(dur)}</b><div class="lg"><span><i class="dot" style="background:var(--keep)"></i>Good</span><span><i class="dot" style="background:#F5B942"></i>Okay</span><span><i class="dot" style="background:var(--rej)"></i>Shaky / blurry / dark</span><span><i class="dot" style="background:#F5B942"></i>Closed eyes</span><span><i class="dot" style="background:var(--gold)"></i>Best moment</span>${(c.stills || []).length ? `<span>◆ Still</span>` : ''}</div></div>
    <div class="track" id="vtrack">${runs.map(r => `<div class="seg q${r.v}" style="left:${pc(r.a)}%;width:${pc(r.b) - pc(r.a)}%"></div>`).join('')}
      <div class="inout" id="vio" style="left:${pc(j.best.in)}%;width:${pc(j.best.out) - pc(j.best.in)}%" title="Best moment: drag to move, drag the edges to change"><i class="l"></i><i class="r"></i></div>
      ${j.closedAt.map(t => `<div class="eye" style="left:${pc(t)}%" title="Closed eyes at ${fmtT(t)}"></div>`).join('')}
      ${(c.stills || []).map(t => `<div class="stl" style="left:${pc(t)}%" title="Still at ${fmtT(t)} (click to remove)" data-still="${t}">◆</div>`).join('')}
      <div class="mk" id="vhead"></div></div>
    <div class="ticks">${ticks}</div>`;
  const tr = $('#vtrack'), v = () => $('#vplayer');
  const tAt = x => { const r = tr.getBoundingClientRect(); return Math.max(0, Math.min(dur, (x - r.left) / r.width * dur)); };
  tr.onpointerdown = e => {
    if (e.target.dataset.still) { c.stills = c.stills.filter(x => x !== +e.target.dataset.still); markDirty(); renderTimeline(); renderRight(); return; }
    const io = e.target.closest('#vio');
    if (!io) { const p = v(); if (p) p.currentTime = tAt(e.clientX); return; }
    const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move';
    const b0 = { ...j.best }, x0 = tAt(e.clientX);
    tr.setPointerCapture(e.pointerId);
    tr.onpointermove = m => {
      const dt = tAt(m.clientX) - x0, len = b0.out - b0.in;
      let a = b0.in, b = b0.out;
      if (mode === 'move') { a = Math.max(0, Math.min(dur - len, b0.in + dt)); b = a + len; }
      if (mode === 'l') a = Math.max(0, Math.min(b0.out - 1, b0.in + dt));
      if (mode === 'r') b = Math.min(dur, Math.max(b0.in + 1, b0.out + dt));
      c.best = { in: +a.toFixed(2), out: +b.toFixed(2), user: true };
      io.style.left = pc(a) + '%'; io.style.width = (pc(b) - pc(a)) + '%';
      const p = v(); if (p) p.currentTime = mode === 'r' ? b : a;
    };
    tr.onpointerup = () => { tr.onpointermove = null; tr.onpointerup = null; markDirty(); rescore(); renderRight(); };
  };
  const p = v(); if (p && durOf(c)) $('#vhead').style.left = (p.currentTime / dur * 100) + '%';
}
function renderRight() {
  const el = $('#vright'); if (!el) return;
  const c = curClip();
  if (!VS.album) { el.innerHTML = ''; return; }
  const sm = sumNow(), sel = VS.clips.filter(x => !x.missing && effOf(x) === 'keep');
  const stillsN = sel.reduce((s, x) => s + (x.stills || []).length, 0);
  const exportCard = `<div class="vcard ex"><h4>EXPORT</h4>
    <button class="btn gold wide" id="vExp" ${sel.length ? '' : 'disabled'}>${icon('export')}Export ${fmtN(sel.length)} selected clip${sel.length === 1 ? '' : 's'}</button>
    <button class="btn wide" id="vStills" ${stillsN ? '' : 'disabled'} title="${stillsN ? '' : 'Mark stills with the Grab still button first'}">Save ${fmtN(stillsN)} still${stillsN === 1 ? '' : 's'} as JPEG</button>
    <p class="vnote">Copies the original files (RAW included) to a folder you choose. The best-moment in / out times go in a CSV list.</p></div>`;
  if (!c) { el.innerHTML = exportCard; bindExport(); return; }
  const m = c.meta || {}, j = VS.J.get(c.id);
  const rows = [['File', basename(c.path)], ['Camera', m.camera], [c.raw ? 'Proxy size' : 'Resolution', m.w ? `${m.w} × ${m.h}` : null], ['Frame rate', m.fps ? m.fps + ' fps' : null], ['Codec', m.codec ? m.codec.toUpperCase() + (m.profile ? ' ' + m.profile : '') : null], ['Length', m.dur ? fmtT(m.dur) + (m.dur < 60 ? ` (${m.dur.toFixed(1)} s)` : '') : null], ['Size', fmtBytes(c.size || 0)], ['Start timecode', m.tc], ['Stills marked', (c.stills || []).length ? (c.stills || []).map(fmtT).join(', ') : null]].filter(r => r[1]);
  const ic = s => s > 0 ? `<span class="ok">${icon('check')}</span>` : s === 0 ? '<span class="wn">✕</span>' : '<span class="bd">✕</span>';
  el.innerHTML = `<div class="vcard"><h4>CLIP</h4><div class="kv">${rows.map(([k, v]) => `<span>${k}</span><b title="${esc(v)}">${esc(v)}</b>`).join('')}</div></div>
    ${c.raw ? `<div class="vcard"><h4>RAW FILE</h4><div class="raw"><div class="ic">${icon('link')}</div><div>${c.proxy ? `Checked using its proxy file<small>${esc(basename(c.proxy))}. The RAW file is never changed; it is what gets exported.</small>` : `No proxy file found<small>${c.files.length > 1 ? c.files.length + ' RAW segments. ' : ''}Select it by hand; automatic checks need a proxy for now.</small>`}</div></div></div>` : ''}
    ${j ? `<div class="vcard why"><h4>${effOf(c) === 'keep' ? 'WHY IT WAS SELECTED' : effOf(c) === 'maybe' ? 'WHY IT IS A MAYBE' : 'WHY IT WAS NOT SELECTED'}${c.flag ? ' <em>(you decided)</em>' : ''}</h4>${j.reasons.map(r => `<div>${ic(r.s)}${esc(r.t)}</div>`).join('')}<div class="bm">Best moment ${fmtT(j.best.in)}–${fmtT(j.best.out)}${c.best && c.best.user ? ' (set by you)' : ''}</div></div>` : ''}
    ${exportCard}
    ${VS.album.waiting ? '' : `<div class="vcard fine"><h4>FINE-TUNE</h4>${[['shake', 'Shake'], ['focus', 'Focus'], ['eyes', 'Closed eyes']].map(([k, l]) => `<label><span>${l}</span><input type="range" min="0" max="100" value="${VS.album.sens[k] ?? 50}" data-vsens="${k}"><b>${(VS.album.sens[k] ?? 50) === 50 ? 'Normal' : (VS.album.sens[k] > 50 ? 'Stricter' : 'Gentler')}</b></label>`).join('')}</div>`}`;
  bindExport();
  el.querySelectorAll('[data-vsens]').forEach(r => { r.oninput = () => { VS.album.sens[r.dataset.vsens] = +r.value; r.nextElementSibling.textContent = +r.value === 50 ? 'Normal' : +r.value > 50 ? 'Stricter' : 'Gentler'; markDirty(); rescore(); computeView(); renderSide(); renderSteps(); renderStrip(); renderTimeline(); renderTags(); }; r.onchange = () => renderRight(); });
}
function bindExport() {
  const e = $('#vExp'); e && (e.onclick = () => exportWindow('clips'));
  const s = $('#vStills'); s && (s.onclick = () => exportWindow('stills'));
}
async function exportWindow(what) {
  const sel = VS.clips.filter(x => !x.missing && effOf(x) === 'keep');
  const stillsN = sel.reduce((s, x) => s + (x.stills || []).length, 0);
  const hasProxy = sel.some(x => x.proxy);
  const res = await new Promise(resolve => modal(`<h3>${what === 'stills' ? 'Save stills' : 'Export selected clips'}</h3>
    <p class="sub">${what === 'stills' ? `${stillsN} still${stillsN === 1 ? '' : 's'} from ${sel.length} selected clip${sel.length === 1 ? '' : 's'}, saved as full-size JPEGs.` : `${sel.length} clip${sel.length === 1 ? '' : 's'} (${fmtBytes(sel.reduce((s, x) => s + (x.size || 0), 0))}). The originals are copied, never moved.`}</p>
    <div class="field"><span>Folder</span><div class="in"><input id="veDest" readonly placeholder="Choose a folder…" value="${esc(S.settings.videoExportDir || '')}"><button class="btn" id="vePick">Choose…</button></div></div>
    ${what === 'clips' ? `<label class="chk"><input type="checkbox" id="veStills" ${stillsN ? 'checked' : 'disabled'}> Also save the ${stillsN} marked still${stillsN === 1 ? '' : 's'} as JPEG</label>
    ${hasProxy ? '<label class="chk"><input type="checkbox" id="veProxy"> Also copy proxy files (into a "Proxies" folder)</label>' : ''}
    <label class="chk"><input type="checkbox" id="veCsv" checked> CSV list with best-moment in / out times and notes</label>` : ''}
    <div class="acts"><button class="btn" id="veCancel">Cancel</button><button class="btn gold" id="veGo">${what === 'stills' ? 'Save stills' : 'Export'}</button></div>`, (b, close) => {
    b.querySelector('#vePick').onclick = async () => { const d = await api.pickFolder({ title: 'Export to', defaultPath: S.settings.videoExportDir || undefined }); if (d && d[0]) b.querySelector('#veDest').value = d[0]; };
    b.querySelector('#veCancel').onclick = () => { close(); resolve(null); };
    b.querySelector('#veGo').onclick = () => {
      const dest = b.querySelector('#veDest').value; if (!dest) return toast('Choose a folder first');
      const g = id => b.querySelector(id);
      resolve({ dest, clips: what === 'clips', stills: what === 'stills' || !!(g('#veStills') && g('#veStills').checked), proxies: !!(g('#veProxy') && g('#veProxy').checked), csv: what === 'clips' ? g('#veCsv').checked : false });
      close();
    };
  }));
  if (!res) return;
  S.settings = await api.settings.set({ videoExportDir: res.dest });
  const list = sel.map(c => { const j = VS.J.get(c.id), m = c.meta || {}; return { clip: lite(c), decision: 'Selected', best: j ? j.best : null, stills: c.stills || [], reasons: j ? j.reasons.map(r => r.t) : [], dur: m.dur || 0, tcIn: j && m.fps ? timecode(j.best.in, m.fps, m.tc) : '', tcOut: j && m.fps ? timecode(j.best.out, m.fps, m.tc) : '' }; });
  toast('Exporting…', 60000);
  api.onExportProgress((n, t) => toast(`Exporting… ${n} of ${t}`, 60000));
  const r = await api.video.export(list, res);
  toast(r.errors.length ? `Done with ${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}: ${r.errors[0]}` : `Exported ${r.copied} file${r.copied === 1 ? '' : 's'}${r.stills ? ` and ${r.stills} still${r.stills === 1 ? '' : 's'}` : ''}`, 6000);
  logActivity('export', res.clips ? 'Clips exported' : 'Stills saved', `${res.clips ? r.copied + ' files' : r.stills + ' stills'} · ${VS.album.name}`);
  api.shell.open(r.dest);
}

export function videoKey(e) {
  if (!isVideo() || S.page !== 'cull' || !$('#modal').hidden) return false;
  if (e.target.matches('input, select, textarea')) return false;
  const v = $('#vplayer'), k = e.key.toLowerCase();
  if (k === ' ' || k === 'k') { if (v) v.paused ? v.play() : v.pause(); }
  else if (k === 'arrowright' || k === 'arrowdown') step(1);
  else if (k === 'arrowleft' || k === 'arrowup') step(-1);
  else if (k === 'j') { if (v) v.currentTime = Math.max(0, v.currentTime - 2); }
  else if (k === 'l') { if (v) v.currentTime = Math.min(v.duration || 0, v.currentTime + 2); }
  else if (k === 'p') setFlag(1);
  else if (k === 'x') setFlag(-1);
  else if (k === 'u') { const c = curClip(); if (c) { c.flag = 0; markDirty(); rescore(); render(true); } }
  else if (k === 's') grabStill();
  else if (k === 'b') setBest();
  else return false;
  e.preventDefault(); return true;
}

export function initVideo() {
  const el = $('#pg-video');
  el.innerHTML = `<aside class="vside" id="vside"></aside>
    <section class="vcentre"><div class="vsteps" id="vsteps"></div>
      <div class="vplay" id="vplay"></div>
      <div class="vctl" id="vctl"><button class="btn vb" id="vPlay" title="Play / pause (Space)">▶</button><button class="btn" id="vPrev" title="Previous clip (←)">◀ Prev</button><button class="btn" id="vNext" title="Next clip (→)">Next ▶</button><span class="grow"></span>
        <button class="btn" id="vStill" title="Mark this frame to save as a JPEG (S)">${icon('camera')}Grab still</button><button class="btn" id="vBest" title="Start the best moment here (B)">Set best moment</button>
        <button class="btn vk" id="vSel" title="Select (P)">${icon('check')}Select</button><button class="btn vr" id="vRej" title="Not selected (X)">✕ Not selected</button></div>
      <div class="vtl" id="vtl"></div>
      <div class="vstrip" id="vstrip"></div></section>
    <aside class="vright" id="vright"></aside>`;
  $('#vPlay').onclick = () => { const v = $('#vplayer'); if (v) v.paused ? v.play() : v.pause(); };
  $('#vPrev').onclick = () => step(-1); $('#vNext').onclick = () => step(1);
  $('#vStill').onclick = grabStill; $('#vBest').onclick = setBest;
  $('#vSel').onclick = () => setFlag(1); $('#vRej').onclick = () => setFlag(-1);
  on('newVideoAlbum', newVideoAlbum);
}
export async function showVideo() {
  await roots();
  if (!VS.album && S.settings.lastVideo) { if (await openVideoAlbum(S.settings.lastVideo).catch(() => false)) return; }
  render();
}
