// Workspace rendering: status strip, sidebar, virtual grid / list, right panel.
import { S, $, $$, esc, icon, fmtN, pct, fmtDur, fmtTime, fmtShutter, fmtBytes, thumbUrl, previewUrl, displayName, on, emit, toast } from './state.js';
import { viewAll, albumSummary, current, computeView, refresh, setFlag, setStars, setLabel, activeProfile, catTest, markDirty, rescore, save, toggleNotFace } from './actions.js';
import { sensOf, stacking } from './actions.js';
import { projectStats, PREFS, mainFaces, eyeThreshold, faceEyes } from './engine.mjs';
import { allProfiles } from './profiles.mjs';
import { pauseRun, resumeRun, cancelRun, newProject, startCull } from './project.js';
import { CTRL } from './keys.js';

const GAP = 14, FOOT = 58, LIST_H = 58, HEAD_H = 34;
const LABEL_COL = { red: '#ef4444', yellow: '#facc15', green: '#22c55e', blue: '#3b82f6', purple: '#a855f7' };
const MODES = {
  auto: { name: 'Automatic', sub: 'Flags the strongest photos for you', ic: 'bolt' },
  assisted: { name: 'Assisted', sub: 'Recommends; you approve', ic: 'assist' },
  manual: { name: 'Manual', sub: 'No recommendations, fast keys', ic: 'hand' }
};
export const modeOf = () => (S.project ? S.project.mode : S.settings.mode);
const showRec = () => modeOf() !== 'manual';

// ---------- virtual grid ----------
const els = new Map(); // view index -> element
let idx = new Map();    // item id -> view index
let raf = 0;
function geom() {
  const wrap = $('#gridwrap');
  const W = Math.max(200, wrap.clientWidth - 44);
  if (S.layout === 'list') return { cols: 1, cw: W, ch: LIST_H, rowH: LIST_H, top: HEAD_H };
  const cols = Math.max(1, Math.floor((W + GAP) / (S.size + GAP)));
  const cw = (W - GAP * (cols - 1)) / cols;
  const ch = Math.round(cw * 0.7) + FOOT;
  return { cols, cw, ch, rowH: ch + GAP, top: 6 };
}
export const gridCols = () => geom().cols;

function starHtml(n) { let s = ''; for (let i = 1; i <= 5; i++) s += `<i class="${i <= n ? 'on' : ''}" data-star="${i}" title="${i} star${i > 1 ? 's' : ''} (click again to clear)">★</i>`; return s; }
function tagsHtml(it) {
  const t = [];
  if (it.err) t.push(`<span class="t-err">${it.missing ? 'Missing' : 'Unreadable'}</span>`);
  if (it.style) t.push('<span class="t-style" title="A style is applied (it goes to Lightroom with the photo)">Style</span>');
  if (it.issues) {
    if (it.issues.blurry || it.issues.motion) t.push(`<span class="t-blur">${it.issues.motion && !it.issues.blurry ? 'Motion?' : 'Blurry'}</span>`);
    if (it.issues.closed) t.push('<span class="t-eye">Eyes closed</span>');
    else if (it.issues.half) t.push('<span class="t-eye">Blink</span>');
    if (it.issues.over || it.issues.under) t.push(`<span class="t-exp">${it.issues.over ? 'Overexposed' : 'Underexposed'}</span>`);
  }
  if (it.g) t.push(`<span class="t-grp" title="${esc(it.gKind)} group">${it.gKind === 'bracket' ? 'Bracket' : it.gKind === 'burst' ? 'Burst' : it.gKind === 'duplicate' ? 'Duplicate' : 'Similar'} ${it.gRank}/${it.gSize}</span>`);
  return t.join('');
}
function flagBtns(it) {
  return `<span class="fbtns"><button class="fb k ${it.flag === 1 ? 'on' : ''}" data-flag="1" title="${it.flag === 1 ? 'Un-pick (P)' : 'Pick (P)'}">${icon('check')}</button><button class="fb r ${it.flag === -1 ? 'on' : ''}" data-flag="-1" title="${it.flag === -1 ? 'Un-reject (X)' : 'Reject (X)'}">${icon('x')}</button></span>`;
}
function cardHtml(it, i) {
  const url = thumbUrl(it);
  const flag = it.flag === 1 ? `<button class="badge b-flag k ${it.flagSource === 'ai' ? 'ai' : ''}" data-flag="1" title="${it.flagSource === 'ai' ? 'Picked automatically' : 'Picked'}: click to un-pick">${icon('check')}</button>`
    : it.flag === -1 ? `<button class="badge b-flag r ${it.flagSource === 'ai' ? 'ai' : ''}" data-flag="-1" title="${it.flagSource === 'ai' ? 'Rejected automatically' : 'Rejected'}: click to un-reject">${icon('x')}</button>` : '';
  const rec = showRec() && it.rec ? (it.maybe ? `<span class="badge b-rec m" title="Maybe: a borderline keep, worth a quick look">?</span>` : `<span class="badge b-rec ${it.rec === 'keep' ? 'k' : 'r'}" title="Recommendation: ${it.rec} (${Math.round(it.conf * 100)}% clear-cut)">${icon(it.rec === 'keep' ? 'sparkle' : 'x')}</span>`) : '';
  const stackB = stacking() && it.g && it.gSize > 1 && it.gRank === 1 && S.cat !== 'dups' ? `<button class="stackb ${S.openStacks.has(it.g) ? 'open' : ''}" data-stack="${it.g}" title="${S.openStacks.has(it.g) ? 'Close this stack' : `Open the stack: ${it.gSize} similar shots`}">${icon('copy')}${it.gSize}</button>` : '';
  const conf = showRec() && it.rec ? `<span class="conf"><i style="width:${Math.round(it.conf * 100)}%;background:${it.rec === 'keep' ? 'var(--keep)' : 'var(--rej)'}"></i></span>` : '';
  const lab = it.label ? `<span class="lb" style="background:${LABEL_COL[it.label]}"></span>` : '';
  return `<div class="im" style="${url ? `background-image:url('${url}')` : ''}">${url ? '' : `<span class="ph">${it.err ? esc(it.err).slice(0, 60) : it.missing ? 'File missing' : S.project && S.project.waiting ? 'Press Start Cull' : 'Analysing…'}</span>`}${rec}${stackB}${flag}<span class="tags">${tagsHtml(it)}</span>${showRec() && it.score != null ? `<span class="score">${it.score}</span>` : ''}${conf}<button class="open" data-open title="View large (double-click or Space)">${icon('search')}</button><button class="selc" data-selc title="Select this photo (to star or flag several at once)">${icon('check')}</button></div>
  <div class="ft"><div class="ftr"><div class="stars">${starHtml(it.stars)}</div>${flagBtns(it)}</div><div class="nm">${lab}<span>${esc(displayName(it))}</span></div></div>`;
}
function rowHtml(it) {
  const url = thumbUrl(it);
  const dec = flagBtns(it);
  const rec = showRec() && it.rec ? `<span class="pill ${it.rec === 'keep' ? 'k' : 'r'}">${it.rec}</span>` : '';
  return `<div class="th" style="${url ? `background-image:url('${url}')` : ''}"></div><div class="c">${esc(displayName(it))}</div><div class="c">${fmtTime(it.capture)}</div>
    <div class="c">${esc(it.meta && it.meta.camera || '—')}</div><div class="num">${showRec() && it.score != null ? it.score : '—'}</div><div class="stars rowstars">${starHtml(it.stars)}</div><div>${dec}</div><div>${rec}</div><div class="c" style="font-size:13px;color:var(--dim)">${tagsHtml(it).replace(/<[^>]+>/g, ' ').trim() || (it.reasons && it.reasons[0] ? esc(it.reasons[0].t) : '')}</div>`;
}
function place(el, i, g) {
  const r = Math.floor(i / g.cols), c = i % g.cols;
  el.style.cssText = S.layout === 'list'
    ? `top:${g.top + r * g.rowH}px;height:${g.ch}px`
    : `left:${c * (g.cw + GAP)}px;top:${g.top + r * g.rowH}px;width:${g.cw}px;height:${g.ch}px`;
}
function classOf(it, i) {
  return S.layout === 'list' ? 'row' + (i === S.cur ? ' cur' : '') + (S.sel.has(it.id) ? ' sel' : '')
    : 'card' + (i === S.cur ? ' cur' : '') + (S.sel.has(it.id) ? ' sel' : '') + (it.flag === -1 ? ' rj' : '');
}
function paint(el, i) {
  const it = S.view[i];
  el.dataset.i = i;
  el.className = classOf(it, i);
  el.innerHTML = S.layout === 'list' ? rowHtml(it) : cardHtml(it, i);
  sharpen(el, it);
}
function sharpen(el, it, need = needPx()) {
  if (S.layout === 'list' || !it || !it.a || it.err || need <= (it.a.te || 480)) return;
  const k = bigKey(it), u = BIG.get(k), im = el.querySelector('.im');
  if (typeof u === 'string' && u.startsWith('csp:')) { if (im && !im.style.backgroundImage.includes('/big/')) im.style.backgroundImage = `url('${u}')`; }
  else if (!u) { bigQ.add(k); queueMicrotask(pumpBig); }
}
// ---------- sharp thumbnails for big cards ----------
// The analysis keeps a 480 px thumbnail. When a card is shown wider than that on screen (large grid
// size, high-DPI monitor), a 1600 px version is made once from the full-size preview and cached, so
// photos stay sharp instead of being stretched.
const BIG_EDGE = 1600, BIG = new Map(), bigQ = new Set(); let bigBusy = 0;
// Long-edge pixels a thumbnail needs so it is not stretched: the card is filled edge to edge, and a
// portrait photo in a landscape card needs its short edge (2/3 of the long edge) to cover the width.
function needPx() { const g = geom(); return g.cw * (window.devicePixelRatio || 1) * 1.5; }
const bigKey = it => `${S.project.id}|${it.id}|${it.tv || 0}`;
// One background worker does the decoding and resizing, one photo at a time.
let bigWorker = null, bigSeq = 0, quietUntil = 0, quietTimer = 0;
const bigWait = new Map();
function makeBig(it, pid) {
  if (!bigWorker) {
    bigWorker = new Worker(new URL('./bigthumb.worker.js', import.meta.url));
    bigWorker.onmessage = e => { const w = bigWait.get(e.data.id); if (!w) return; bigWait.delete(e.data.id); e.data.url ? w.res(e.data.url) : w.rej(new Error(e.data.error)); };
  }
  const id = ++bigSeq;
  return new Promise((res, rej) => {
    bigWait.set(id, { res, rej });
    bigWorker.postMessage({ id, src: new URL(previewUrl(it), location.href).href, dst: `csp://cache/${pid}/big/${it.id}.jpg?v=${it.tv || 0}`, edge: BIG_EDGE });
  });
}
// While the grid is being scrolled or resized, wait; start once it has been still for a moment.
export function gridBusy(ms = 350) {
  quietUntil = performance.now() + ms;
  clearTimeout(quietTimer); quietTimer = setTimeout(pumpBig, ms + 20);
}
function pumpBig() {
  if (performance.now() < quietUntil) return;
  while (bigBusy < 1 && bigQ.size) {
    // only work on cards that are still on screen
    const shown = new Map(); for (const [i, el] of els) { const it = S.view[i]; if (it && S.project) shown.set(bigKey(it), [it, el]); }
    let k = null; for (const q of bigQ) { bigQ.delete(q); if (shown.has(q) && !BIG.has(q)) { k = q; break; } }
    if (!k) return;
    const [it] = shown.get(k), pid = S.project.id;
    bigBusy++; BIG.set(k, 'pending');
    makeBig(it, pid).then(u => {
      BIG.set(k, u);
      for (const [i, el] of els) { const x = S.view[i]; if (x && S.project && bigKey(x) === k && S.layout !== 'list') { const im = el.querySelector('.im'); if (im) im.style.backgroundImage = `url('${u}')`; } }
    }).catch(() => BIG.set(k, 'failed')).finally(() => { bigBusy--; pumpBig(); });
  }
}
// BIG holds 'pending' / 'failed' markers too; only a string starting with csp: is a usable URL

// Selection changes only touch classes, so the element under the mouse survives a double-click.
function paintSel(el, i) { if (S.view[i]) el.className = classOf(S.view[i], i); }
function drawGrid(full) {
  const wrap = $('#gridwrap'), cells = $('#cells');
  const g = geom();
  const rows = Math.ceil(S.view.length / g.cols);
  $('#spacer').style.height = (g.top + rows * g.rowH + 20) + 'px';
  if (full) { cells.innerHTML = S.layout === 'list' ? `<div class="row hd" style="top:0;height:${HEAD_H}px"><span></span><span>Name</span><span>Captured</span><span>Camera</span><span class="num">Score</span><span>Rating</span><span>Decision</span><span>Suggested</span><span>Notes</span></div>` : ''; els.clear(); }
  const r0 = Math.max(0, Math.floor((wrap.scrollTop - g.top) / g.rowH) - 2);
  const r1 = Math.min(rows, Math.ceil((wrap.scrollTop + wrap.clientHeight) / g.rowH) + 2);
  const lo = r0 * g.cols, hi = Math.min(S.view.length, r1 * g.cols);
  for (const [i, el] of els) if (i < lo || i >= hi) { el.remove(); els.delete(i); }
  for (let i = lo; i < hi; i++) {
    let el = els.get(i);
    if (!el) { el = document.createElement('div'); paint(el, i); cells.appendChild(el); els.set(i, el); }
    place(el, i, g);
  }
  if (S.layout !== 'list') { const need = needPx(); for (const [i, el] of els) sharpen(el, S.view[i], need); }
}
function repaintIds(ids) {
  for (const id of ids) { const i = idx.get(id); const el = i != null && els.get(i); if (el) paint(el, i); }
}
// Grid size slider: move and resize the cards that exist instead of rebuilding them on every step.
let sizeRaf = 0;
export function resizeGrid() {
  gridBusy();
  if (!sizeRaf) sizeRaf = requestAnimationFrame(() => { sizeRaf = 0; drawGrid(false); });
}
export function renderGrid() {
  idx = new Map(S.view.map((it, i) => [it.id, i]));
  $('#cells').classList.toggle('list', S.layout === 'list');
  drawGrid(true);
  const has = S.view.length > 0;
  $('#empty').hidden = has;
  if (!has) {
    $('#empty').innerHTML = !S.project
      ? `<div><svg class="logo" style="width:96px;height:96px"><use href="#i-aperture"/></svg><h2>Start a culling project</h2><p>Point Cull Studio Pro at a shoot folder. JPEG, TIFF and RAW files (NEF, CR2, CR3, ARW, RAF, DNG, RW2, ORF, PEF) are analysed on this computer; nothing is uploaded and originals are never changed.</p><div class="acts"><button class="btn gold" id="eNew">${icon('plus')}New project</button><button class="btn" id="eOpen">${icon('folder')}Open a project</button></div></div>`
      : S.items.length ? `<div><h2>Nothing here</h2><p>No photos match this view. Try another category, filter or search.</p><div class="acts"><button class="btn" id="eAll">Show all photos</button></div></div>`
        : `<div><h2>No photos found</h2><p>This project's folders contain no supported photos yet.</p></div>`;
    const n = $('#eNew'); n && (n.onclick = newProject);
    const o = $('#eOpen'); o && (o.onclick = () => emit('page', 'projects'));
    const a = $('#eAll'); a && (a.onclick = () => { S.cat = 'all'; S.filter = 'all'; S.search = ''; S.chip = null; $('#filter').value = 'all'; $('#search').value = ''; refresh(); });
  }
}
export function setCur(i, opts = {}) {
  if (!S.view.length) return;
  i = Math.max(0, Math.min(S.view.length - 1, i));
  const old = S.cur; S.cur = i;
  if (!opts.keepSel) { S.sel.clear(); S.selAll = null; }
  const o = els.get(old); o && paintSel(o, old);
  const n = els.get(i); n && paintSel(n, i);
  for (const [k, el] of els) paintSel(el, k);
  if (opts.scroll !== false) scrollTo(i);
  emit('cur');
}
function scrollTo(i) {
  const wrap = $('#gridwrap'), g = geom();
  const top = g.top + Math.floor(i / g.cols) * g.rowH;
  if (top < wrap.scrollTop + (S.layout === 'list' ? HEAD_H : 0)) wrap.scrollTop = top - (S.layout === 'list' ? HEAD_H : 8);
  else if (top + g.ch > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = top + g.ch - wrap.clientHeight + 10;
  drawGrid(false);
}

// ---------- status strip ----------
function statHtml(label, ic, value, color) { return `<div class="stat"><small>${ic ? icon(ic) : ''}${label}</small><b style="color:${color || 'inherit'}">${value}</b></div>`; }
export function renderStatus() {
  const el = $('#status');
  if (!S.project) { el.innerHTML = `<div class="big"><div><h2>No project open</h2><p>Create a project from a shoot folder to begin.</p></div></div><button class="btn gold" id="sNew">${icon('plus')}New project</button>`; $('#sNew').onclick = newProject; return; }
  if (S.project.waiting && !S.run.active) return renderSetup(el);
  const st = projectStats(S.items), r = S.run;
  let head;
  if (r.active) {
    const p = r.total ? Math.round(r.done / r.total * 100) : 0;
    const eta = r.rate > 0 ? fmtDur((r.total - r.done) / r.rate * 1000) : 'estimating';
    head = `<div class="big"><div class="ok run" style="--p:${p}%">${icon(r.paused ? 'pause' : 'sparkle')}</div><div><h2>${r.paused ? 'Analysis paused' : 'Analysing photos'} · ${p}%</h2><p>${fmtN(r.done)} of ${fmtN(r.total)}${r.rate ? ` · ${r.rate.toFixed(1)} photos/s · about ${eta} left` : ''}</p></div>
      <button class="btn" id="sPause">${icon(r.paused ? 'play' : 'pause')}${r.paused ? 'Resume' : 'Pause'}</button><button class="btn ghost" id="sCancel">${icon('stop')}Stop</button></div>`;
  } else {
    const left = S.items.filter(i => !i.a && !i.err && !i.missing).length;
    const t = S.project.lastRun ? fmtDur(S.project.analysisMs || S.project.lastRun.ms) : null;
    head = left
      ? `<div class="big"><div class="ok run" style="--p:${pct(st.analysed, st.total)}%">${icon('pause')}</div><div><h2>Analysis not finished</h2><p>${fmtN(st.analysed)} of ${fmtN(st.total)} photos analysed</p></div><button class="btn gold" id="sResume">${icon('play')}Resume analysis</button></div>`
      : `<div class="big"><div class="ok">${icon('check')}</div><div><h2>${modeOf() === 'manual' ? 'Analysis Complete' : 'Culling Complete'}</h2><p>${fmtN(st.analysed)} photos analysed${t ? ' in ' + t : ''}${st.failed ? ` · ${st.failed} unreadable` : ''}</p></div></div>`;
  }
  const sm0 = albumSummary(), keepN = sm0.selected, rejN = sm0.rejected; // same counts as the sidebar, panel and export
  el.innerHTML = head
    + statHtml('Selected', '', `${icon('check')}${fmtN(keepN)}`, '')
    + (modeOf() === 'manual' ? '' : statHtml('Maybe', '', `<span style="color:#93c5fd;display:flex;font-weight:800">?</span>${fmtN(sm0.maybe)}`))
    + statHtml('Not selected', '', `<span style="color:var(--rej);display:flex">${icon('x')}</span>${fmtN(rejN)}`)
    + statHtml('Duplicates', 'copy', `${icon('copy')}${fmtN(st.groups)}`)
    + statHtml('Blurry', '', `<span style="color:var(--blur);display:flex">${icon('focus')}</span>${fmtN(st.blurry)}`)
    + `<button class="btn outline" id="sReview">Review Results</button><button class="btn gold" id="sExport">${icon('export')}Export</button>`;
  $('#status .stat b svg') && ($('#status .stat b svg').style.color = 'var(--keep)');
  const b = id => el.querySelector(id);
  b('#sPause') && (b('#sPause').onclick = () => (S.run.paused ? resumeRun() : pauseRun()));
  b('#sCancel') && (b('#sCancel').onclick = cancelRun);
  b('#sResume') && (b('#sResume').onclick = resumeRun);
  b('#sReview').onclick = () => emit('cat', 'review');
  b('#sExport') && (b('#sExport').onclick = () => emit('exportWindow'));
}

// Before the first cull: options stay in the right panel; the top bar holds Start Cull.
function renderSetup(el) {
  const n = S.items.filter(i => !i.missing).length;
  el.innerHTML = `<div class="big sready"><div class="ok run" style="--p:0%">${icon('sparkle')}</div><div><h2>Ready to cull</h2><p>${fmtN(n)} photo${n === 1 ? '' : 's'} found. Set the culling mode, profile and fine-tune in the panel on the right, then press Start Cull.</p></div></div>
    <button class="btn gold sstart" id="sStart" ${n ? '' : 'disabled'}>${icon('play')}Start Cull</button>`;
  el.querySelector('#sStart').onclick = () => startCull();
}

// ---------- sidebar ----------
export function renderSide() {
  const p = S.project, pc = $('#pcard');
  if (!p) { pc.innerHTML = `<div class="cov">${icon('folder')}</div><div><b>No project</b><span>Create or open one</span></div>`; }
  else {
    const cover = S.byId.get(p.coverId) || S.items.find(i => i.flag === 1 && i.a) || S.items.find(i => i.a);
    pc.innerHTML = `<div class="cov" style="${cover ? `background-image:url('${thumbUrl(cover)}')` : ''}">${cover ? '' : icon('folder')}</div><div><b title="${esc(p.name)}">${esc(p.name)}</b><span>${fmtN(S.items.length)} photos</span></div>`;
  }
  pc.onclick = () => emit('page', 'home');
  for (const b of $$('#snav button')) {
    const c = b.dataset.cat;
    b.classList.toggle('on', S.page === 'cull' && S.cat === c || S.page === 'export' && c === 'export');
    const t = catTest[c];
    b.querySelector('b').textContent = p && c !== 'all' && c !== 'export' ? fmtN(S.items.filter(t).length) : '';
  }
}
export function renderHw() {
  const m = S.ml;
  const gpuName = (m.renderer || '').replace(/^ANGLE \(|\)$/g, '').replace(/, (Direct3D|D3D)\S*.*$/, '').replace(/\s+\(0x[0-9a-f]+\)/gi, '');
  let txt;
  if (m.backend === 'starting') txt = 'Loading face model…';
  else if (m.backend === 'GPU') txt = `GPU acceleration: ${esc(gpuName || 'WebGL')}`;
  else if (m.backend === 'CPU') txt = /swiftshader|software|llvmpipe/i.test(m.renderer) ? 'CPU (no GPU acceleration available)' : `CPU${S.settings.gpu ? ' (GPU unavailable)' : ' (GPU off in Settings)'}`;
  else txt = 'Face model unavailable: focus and exposure only';
  $('#hwText').innerHTML = `${txt}<br>${m.threads || 0} analysis threads · Photos stay on your computer`;
  $('#hw svg').style.color = m.backend === 'failed' ? 'var(--warn)' : 'var(--keep)';
}

// ---------- right panel ----------
let modesOpen = false;
export function renderRight() {
  $$('.rtabs button').forEach(b => b.classList.toggle('on', b.dataset.rt === S.rightTab));
  $('#rProject').hidden = S.rightTab !== 'project';
  $('#rPhoto').hidden = S.rightTab !== 'photo';
  if (S.rightTab === 'project') renderProjectPanel(); else renderPhotoPanel();
}
function renderProjectPanel() {
  const el = $('#rProject');
  if (!S.project) { el.innerHTML = '<h4>Project Summary</h4><p class="note">Open or create a project to see real statistics from your photos.</p>'; return; }
  const st = projectStats(S.items), p = S.project, prof = activeProfile();
  const done = st.analysed === st.total && !S.run.active;
  const row = (l, v) => `${done ? icon('check') : `<span></span>`}<span>${l}</span><b class="${st.analysed ? '' : 'na'}">${st.analysed ? fmtN(v) : '—'}</b>`;
  const m = MODES[p.mode] || MODES.assisted;
  const sm = albumSummary(); // same counts as the sidebar and the export window (AI suggestions included)
  const optsHtml = () => `  <h4>Culling Mode</h4>
  <button class="mode" id="modeBtn">${icon(m.ic)}<div><b>${m.name}</b><small>${m.sub}</small></div>${icon('chev', 'chev')}</button>
  ${modesOpen ? `<div class="modes">${Object.entries(MODES).map(([k, v]) => `<button data-mode="${k}">${icon(v.ic)}<div><b>${v.name}</b><small>${v.sub}</small></div></button>`).join('')}</div>` : ''}
  <div class="prefs">${Object.entries(PREFS).map(([k, v]) => `<button data-pref="${k}" class="${p.preference === k ? 'on' : ''}">${v.label}</button>`).join('')}</div>
  <div class="target"><span>Target keeps</span><input type="number" min="0" step="10" id="target" value="${p.target || ''}" placeholder="None"><span class="note">optional</span></div>
  ${S.scoreInfo && S.scoreInfo.targetNote ? `<p class="note">${esc(S.scoreInfo.targetNote)}</p>` : ''}
  <div class="target"><span>Profile</span><div class="dd" style="flex:1"><select id="profSel" style="width:100%;height:40px;font-size:15px">${allProfiles(S.settings.customProfiles).map(x => `<option value="${x.id}" ${x.id === p.profileId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div></div>
  <h4>Fine-tune</h4>
  <div class="fine">${SENS.map(([k, l, d]) => `<label>${l}<b data-sv="${k}">${sensOf()[k]}</b><small>${d}</small><input type="range" min="0" max="100" step="5" data-sens="${k}" value="${sensOf()[k]}"></label>`).join('')}
    <button class="btn" id="sensReset">Back to normal</button></div>`;
  el.innerHTML = `<h4>Project Summary</h4>
  <div class="kv"><span>Total Photos</span><b>${fmtN(st.total)}</b>
    <span class="g">Selected</span><b class="g">${fmtN(sm.selected)} (${pct(sm.selected, st.total)}%)</b>
    ${sm.maybe ? `<span>Maybe</span><b>${fmtN(sm.maybe)}</b>` : ''}
    <span>Not selected</span><b>${fmtN(sm.rejected)} (${pct(sm.rejected, st.total)}%)</b>
    <span title="Photos you selected or un-selected yourself (automatic choices don't count)">Checked by you</span><b>${fmtN(S.items.filter(i => i.flag && i.flagSource === 'user').length)}</b>
    <span>Analysed</span><b>${fmtN(st.analysed)}${st.failed ? ` · ${st.failed} failed` : ''}</b>
    <span>Processing time</span><b>${p.analysisMs ? fmtDur(p.analysisMs + (S.run.active ? S.run.elapsed : 0)) : S.run.active ? fmtDur(S.run.elapsed) : '—'}</b></div>
  <h4>Analysis</h4>
  <div class="ana">${row('Faces Detected', st.faces)}${row('Closed Eyes', st.closed)}${row('Blurred Photos', st.blurry)}${row('Duplicates (Groups)', st.groups)}${row('Similar Shots (Bursts)', st.bursts)}${row('Exposure Problems', st.exposure)}</div>
  ${optsHtml()}
  <button class="btn wide" id="styleOpen">${icon('palette')}Edit with a Style</button>
  <button class="btn gold wide" id="expOpen">${icon('export')}Export Selected</button>
  <p class="note" style="margin-top:10px">Send to Lightroom Classic, copy to a folder or write rating files. Originals are never modified.</p>`;
  $('#modeBtn').onclick = () => { modesOpen = !modesOpen; renderProjectPanel(); };
  el.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
  el.querySelectorAll('[data-pref]').forEach(b => b.onclick = () => { p.preference = b.dataset.pref; markDirty(); rescore(); refresh(); });
  $('#target').onchange = e => { p.target = Math.max(0, parseInt(e.target.value, 10) || 0); markDirty(); rescore(); refresh(); };
  $('#profSel').onchange = e => { p.profileId = e.target.value; S.profileDraft = null; markDirty(); rescore(); refresh(); toast('Profile: ' + e.target.selectedOptions[0].textContent); };
  $('#expOpen').onclick = () => emit('exportWindow');
  $('#styleOpen').onclick = () => emit('stylesWindow');
  el.querySelectorAll('[data-sens]').forEach(r => {
    r.oninput = () => { el.querySelector(`[data-sv="${r.dataset.sens}"]`).textContent = r.value; };
    r.onchange = () => { p.sens = { ...(p.sens || {}), [r.dataset.sens]: +r.value }; markDirty(); rescore(); refresh(); };
  });
  $('#sensReset').onclick = () => { delete p.sens; markDirty(); rescore(); refresh(); renderProjectPanel(); toast('Sensitivities back to normal'); };
}
const SENS = [
  ['dup', 'Duplicate sensitivity', 'Higher groups more look-alike shots together; lower groups only near-identical ones.'],
  ['focus', 'Focus sensitivity', 'Higher calls photos soft sooner; lower forgives slight softness.'],
  ['eyes', 'Closed-eye sensitivity', 'Higher counts half-closed eyes and blinks as closed.']
];
function setMode(mode) {
  const p = S.project; modesOpen = false;
  p.mode = mode; markDirty();
  rescore(); // automatic mode applies its flags here
  refresh();
  toast(mode === 'auto' ? 'Automatic: recommendations applied as flags (your own flags are kept)' : mode === 'assisted' ? 'Assisted: recommendations shown, press A to accept' : 'Manual: recommendations hidden');
}

const imgCache = new Map();
export function loadImg(url) {
  if (imgCache.has(url)) return imgCache.get(url);
  const pr = new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
  imgCache.set(url, pr);
  if (imgCache.size > 8) imgCache.delete(imgCache.keys().next().value);
  pr.catch(() => imgCache.delete(url));
  return pr;
}
export function drawFace(cv, im, f, pad = 0.35) {
  const W = im.naturalWidth, H = im.naturalHeight;
  const bw = (f.b[2] - f.b[0]) * W, bh = (f.b[3] - f.b[1]) * H, s = Math.max(bw, bh) * (1 + pad);
  const cx = (f.b[0] + f.b[2]) / 2 * W, cy = (f.b[1] + f.b[3]) / 2 * H;
  const dpr = window.devicePixelRatio || 1, size = cv.clientWidth * dpr || 172;
  cv.width = size; cv.height = size;
  const x = cv.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.drawImage(im, cx - s / 2, cy - s / 2, s, s, 0, 0, size, size);
}
function meter(label, v, note) { return `<div class="meter"><span>${label}</span><span class="bar"><i style="width:${Math.round(Math.max(0, Math.min(1, v)) * 100)}%"></i></span><b>${note ?? Math.round(v * 100)}</b></div>`; }
export function renderPhotoPanel() {
  const el = $('#rPhoto'), it = current();
  if (!it) { el.innerHTML = '<p class="note">Select a photo.</p>'; return; }
  if (S.sel.size > 1) return renderMultiPanel(el);
  const a = it.a, m = it.meta || {}, c = it._comps || {};
  const srcLine = !a ? (it.err ? `<span class="bad-t">${esc(it.err)}</span>` : 'Not analysed yet')
    : a.src === 'embedded-preview' ? `Analysed from the camera's embedded JPEG preview (${a.w}×${a.h}), not decoded RAW data`
      : /\.(jpe?g)$/i.test(it.primary) && it.files.length > 1 ? `Analysed from the paired camera JPEG (${a.w}×${a.h})` : `Analysed from the full image (${a.w}×${a.h})`;
  const recBox = showRec() && it.rec ? `<div class="recbox ${it.rec === 'keep' ? 'k' : 'r'}"><h5><span>${it.rec === 'keep' ? 'Recommended: Keep' : 'Recommended: Reject'}</span><span>${it.score}</span></h5>
    <div class="note" title="How clear-cut the recommendation is. Derived from distance to the cut-off, not a calibrated probability.">Confidence ${Math.round(it.conf * 100)}%</div>
    <ul>${(it.reasons || []).map(r => `<li class="${r.s > 0 ? 'p' : r.s < 0 ? 'n' : 'z'}">${esc(r.t)}</li>`).join('') || '<li class="z">No notable issues</li>'}</ul></div>` : '';
  const faces = a && a.faces ? a.faces : [];
  const t = eyeThreshold(sensOf().eyes);
  el.innerHTML = `<div class="photo"><div class="ttl">${esc(displayName(it))}</div><div class="src ${a && a.src === 'embedded-preview' ? 'emb' : ''}">${srcLine}</div>
  <div class="flagrow"><button class="btn k ${it.flag === 1 ? 'on' : ''}" data-f="1">${icon('check')}Pick</button><button class="btn r ${it.flag === -1 ? 'on' : ''}" data-f="-1">${icon('x')}Reject</button><button class="btn" data-f="0">Clear</button></div>
  <div style="display:flex;justify-content:space-between;align-items:center"><div class="starsel">${[1, 2, 3, 4, 5].map(n => `<button data-s="${n}" class="${n <= it.stars ? 'on' : ''}" aria-label="${n} stars">★</button>`).join('')}</div>
  <div class="labels"><button class="none ${!it.label ? 'on' : ''}" data-l="" title="No label"></button>${Object.entries(LABEL_COL).map(([k, v]) => `<button data-l="${k}" class="${it.label === k ? 'on' : ''}" style="background:${v}" title="${k}"></button>`).join('')}</div></div>
  ${recBox}
  ${faces.length ? `<h4>Faces (${faces.filter(f => !f.nf).length})</h4><p class="note" style="margin:-4px 0 8px">Not a face? Click it.</p><div class="faces" id="pFaces">${faces.slice(0, 12).map((f, i) => { const e = faceEyes(f, t); return `<figure class="${f.nf ? 'nf' : e.closed ? 'closed' : ''}" data-nf="${i}" title="${f.nf ? 'Marked as not a face: click to count it again' : 'Click if this is not a face'}"><canvas data-fi="${i}"></canvas>${f.nf ? 'Not a face' : e.closed ? 'Eyes closed' : e.half ? 'Blinking' : 'Eyes open'}${!f.nf && f.sm > 0.5 ? ' · smile' : ''}</figure>`; }).join('')}</div>` : ''}
  ${a ? `<h4>Scores</h4>${meter('Focus', c.subject ?? 0, it._ratio != null ? (it._ratio * 100).toFixed(0) + '%' : '')}${c.eyes != null ? meter('Eye sharpness', c.eyes) : ''}${c.open != null ? meter('Eyes open', c.open) : ''}${meter('Exposure', c.exposure ?? 0)}${c.expression != null ? meter('Expression', c.expression) : ''}${meter('Composition', c.composition ?? 0)}${meter('Motion', c.motion ?? 0)}
    <p class="note">Focus is relative to this shoot's median (100% = typical). Clipped highlights ${(a.clipHi * 100).toFixed(1)}%, shadows ${(a.clipLo * 100).toFixed(1)}%.</p>` : ''}
  <h4>Camera</h4><div class="kv"><span>Camera</span><b>${esc(m.camera || '—')}</b><span>Lens</span><b>${esc(m.lens || '—')}</b><span>ISO</span><b>${m.iso || '—'}</b><span>Aperture</span><b>${m.f ? 'f/' + m.f : '—'}</b><span>Shutter</span><b>${fmtShutter(m.shutter)}</b><span>Focal length</span><b>${m.focal ? Math.round(m.focal) + ' mm' : '—'}</b><span>Captured</span><b>${fmtTime(it.capture)}${m.timeSource === 'file' ? ' (file date)' : ''}</b><span>Files</span><b>${it.files.map(f => esc(f.ext.toUpperCase()) + ' ' + fmtBytes(f.size)).join('<br>')}</b></div>
  <p class="note" style="word-break:break-all">${esc(it.files[0].path)}</p>
  <div class="flagrow"><button class="btn" id="pCover">${S.project.coverId === it.id ? 'This is the project cover' : 'Use as project cover'}</button><button class="btn" id="pReveal">Show in folder</button></div></div>`;
  $('#pCover').onclick = () => { S.project.coverId = it.id; markDirty(); renderSide(); renderPhotoPanel(); toast('Project cover updated'); };
  $('#pReveal').onclick = () => window.api.shell.show(it.files[0].path);
  el.querySelectorAll('[data-f]').forEach(b => b.onclick = () => setFlag(+b.dataset.f, [it]));
  el.querySelectorAll('[data-s]').forEach(b => b.onclick = () => setStars(+b.dataset.s, [it]));
  el.querySelectorAll('[data-nf]').forEach(b => b.onclick = () => { toggleNotFace(it, +b.dataset.nf); renderPhotoPanel(); });
  el.querySelectorAll('[data-l]').forEach(b => b.onclick = () => setLabel(b.dataset.l || null, [it]));
  if (faces.length) loadImg(previewUrl(it)).then(im => { if (current() !== it) return; el.querySelectorAll('canvas[data-fi]').forEach(cv => drawFace(cv, im, faces[+cv.dataset.fi])); }).catch(() => {});
}

// ---------- several photos selected ----------
// Ctrl/⌘-click, Shift-click, the check mark on a card, or Ctrl/⌘+A. Stars, Pick/Reject and labels then
// change every selected photo.
// After Select all, S.selAll holds every photo of the view, also those inside closed stacks.
const selList = () => (S.selAll && S.sel.size > 1 ? S.selAll : [...S.sel].map(id => S.byId.get(id)).filter(Boolean));
const allSame = (l, f) => (l.length && l.every(x => f(x) === f(l[0])) ? f(l[0]) : undefined);
// keepCur: Ctrl-click keeps the current photo in the selection; the check mark selects only what is ticked
function toggleSel(i, keepCur) {
  const it = S.view[i]; if (!it) return;
  if (S.selAll) { S.selAll = null; }
  if (!S.sel.size && keepCur && current()) S.sel.add(current().id);
  S.sel.has(it.id) ? S.sel.delete(it.id) : S.sel.add(it.id);
  setCur(i, { keepSel: true, scroll: false });
}
export function selectAll() {
  if (S.page !== 'cull' || !S.view.length) return;
  for (const it of S.view) S.sel.add(it.id);
  const all = viewAll();
  S.selAll = all.length > S.view.length ? all : null;
  if (S.sel.size < 2) { S.selAll = null; return toast('Only one photo in this view'); }
  setCur(S.cur, { keepSel: true, scroll: false });
  toast(`All ${fmtN(selList().length)} photos selected: press a star, Pick or Reject to change them all (Esc or Unselect all to stop)`, 3500);
}
export function clearSel() { S.sel.clear(); S.selAll = null; setCur(S.cur, { scroll: false }); }
function starsRow(l, attr) {
  const s = allSame(l, x => x.stars || 0);
  return [1, 2, 3, 4, 5].map(n => `<button ${attr}="${n}" class="${s != null && n <= s ? 'on' : ''}" title="${n} star${n > 1 ? 's' : ''} for all selected" aria-label="${n} stars">★</button>`).join('');
}
function renderMultiPanel(el) {
  const l = selList(), n = l.length, f = allSame(l, x => x.flag || 0), lb = allSame(l, x => x.label || null);
  el.innerHTML = `<div class="photo"><div class="ttl">${fmtN(n)} photos selected</div>
  <p class="note">Stars, Pick, Reject and labels here change all ${fmtN(n)}. Click a photo without ${CTRL} to select just one again, or press Esc.</p>
  <div class="flagrow"><button class="btn k ${f === 1 ? 'on' : ''}" data-f="1">${icon('check')}Pick all</button><button class="btn r ${f === -1 ? 'on' : ''}" data-f="-1">${icon('x')}Reject all</button><button class="btn" data-f="0">Clear</button></div>
  <div style="display:flex;justify-content:space-between;align-items:center"><div class="starsel">${starsRow(l, 'data-s')}</div>
  <div class="labels"><button class="none ${lb === null ? 'on' : ''}" data-l="" title="No label"></button>${Object.entries(LABEL_COL).map(([k, v]) => `<button data-l="${k}" class="${lb === k ? 'on' : ''}" style="background:${v}" title="${k}"></button>`).join('')}</div></div>
  <div class="flagrow"><button class="btn" id="pSelAll">Select all</button><button class="btn" id="pSelNone">Clear selection</button></div></div>`;
  el.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { setFlag(+b.dataset.f, selList()); renderPhotoPanel(); });
  el.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { setStars(+b.dataset.s, selList()); renderPhotoPanel(); });
  el.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { setLabel(b.dataset.l || null, selList()); renderPhotoPanel(); });
  $('#pSelAll').onclick = selectAll; $('#pSelNone').onclick = clearSel;
}
// The bar over the grid while several photos are selected
export function renderSelBar() {
  const bar = $('#selbar'); if (!bar) return;
  if (S.sel.size < 2) S.selAll = null;
  const l = S.sel.size > 1 ? selList() : [];
  const sa = $('#selAllBtn');
  if (sa) { const on = l.length > 1 && l.length >= S.view.length; sa.classList.toggle('on', on); sa.querySelector('span').textContent = on ? 'Unselect all' : 'Select all'; }
  bar.hidden = !l.length || S.page !== 'cull';
  document.body.classList.toggle('selecting', S.sel.size > 0);
  if (bar.hidden) return;
  const f = allSame(l, x => x.flag || 0);
  bar.innerHTML = `<b>${fmtN(l.length)} selected${S.selAll ? ' <small>(with the photos in stacks)</small>' : ''}</b><span class="starsel">${starsRow(l, 'data-bs')}</span>
    <button class="btn k ${f === 1 ? 'on' : ''}" data-bf="1">${icon('check')}Pick</button><button class="btn r ${f === -1 ? 'on' : ''}" data-bf="-1">${icon('x')}Reject</button>
    ${l.length >= S.view.length ? '' : `<button class="btn" id="sbAll">Select all</button>`}<button class="btn" id="sbNone" title="Clear the selection (Esc)">${icon('x')}Done</button>`;
  bar.querySelectorAll('[data-bs]').forEach(b => b.onclick = () => setStars(+b.dataset.bs, selList()));
  bar.querySelectorAll('[data-bf]').forEach(b => b.onclick = () => setFlag(+b.dataset.bf, selList()));
  const sb = $('#sbAll'); if (sb) sb.onclick = selectAll; $('#sbNone').onclick = clearSel;
}

// ---------- wiring ----------
export function initView() {
  const wrap = $('#gridwrap');
  wrap.addEventListener('scroll', () => { gridBusy(); if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawGrid(false); }); });
  new ResizeObserver(() => drawGrid(false)).observe(wrap);
  $('#cells').addEventListener('click', e => {
    const el = e.target.closest('[data-i]'); if (!el) return;
    const i = +el.dataset.i, it = S.view[i];
    const star = e.target.closest('[data-star]');
    if (star) {
      e.stopPropagation();
      const n = +star.dataset.star;
      const list = S.sel.has(it.id) && S.sel.size > 1 ? selList() : [it];
      if (!S.sel.has(it.id)) setCur(i, { scroll: false });
      setStars(n, list);
      return;
    }
    const fb = e.target.closest('[data-flag]');
    if (fb) {
      e.stopPropagation();
      const list = S.sel.has(it.id) && S.sel.size > 1 ? selList() : [it];
      if (!S.sel.has(it.id)) setCur(i, { scroll: false });
      setFlag(+fb.dataset.flag, list);
      return;
    }
    if (e.target.closest('[data-selc]')) { e.stopPropagation(); toggleSel(i, false); return; }
    if (e.target.closest('[data-open]')) { setCur(i, { scroll: false }); emit('loupe'); return; }
    const sb = e.target.closest('[data-stack]');
    if (sb) { const g = +sb.dataset.stack; S.openStacks.has(g) ? S.openStacks.delete(g) : S.openStacks.add(g); refresh(); setCur(S.view.findIndex(x => x.id === it.id), { scroll: false }); return; }
    if (e.ctrlKey || e.metaKey) toggleSel(i, true);
    else if (e.shiftKey) { const a = Math.min(S.cur, i), b = Math.max(S.cur, i); S.sel.clear(); S.selAll = null; for (let k = a; k <= b; k++) S.sel.add(S.view[k].id); setCur(i, { keepSel: true, scroll: false }); }
    else setCur(i, { scroll: false });
  });
  $('#selAllBtn').onclick = () => { const on = S.sel.size > 1 && selList().length >= S.view.length; on ? clearSel() : selectAll(); };
  $('#cells').addEventListener('dblclick', e => { const el = e.target.closest('[data-i]'); if (el) emit('loupe'); });
  on('view', () => { renderGrid(); renderSide(); renderStatus(); renderRight(); renderSelBar(); });
  on('items', ids => { repaintIds(ids); renderSide(); renderStatus(); if (current() && ids.includes(current().id) || S.rightTab === 'project') renderRight(); });
  on('scored', () => { for (const [i, el] of els) paint(el, i); renderSide(); renderStatus(); renderRight(); });
  on('analysed', ids => repaintIds(ids));
  on('progress', () => { renderStatus(); renderSide(); if (S.rightTab === 'project') renderProjectPanel(); });
  on('cur', () => { if (S.rightTab === 'photo') renderPhotoPanel(); renderSelBar(); });
  on('items', () => { if (S.sel.size > 1) renderSelBar(); });
  on('hw', renderHw);
  on('dirty', () => { document.title = 'Cull Studio Pro' + (S.dirty && !S.settings.autosave ? ' • unsaved' : ''); });
}
export { save };
