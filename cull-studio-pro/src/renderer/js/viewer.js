// Loupe (one photo) and Compare (side by side, synchronised zoom), with a filmstrip.
import { S, $, esc, icon, thumbUrl, previewUrl, displayName, toast, on } from './state.js';
import { setFlag, setStars, current, toggleNotFace } from './actions.js';
import { CTRL } from './keys.js';
import { sensOf } from './actions.js';
import { setCur, loadImg, drawFace } from './view.js';
import { eyeThreshold, faceEyes, realFaces } from './engine.mjs';

export const V = { open: false, mode: 'loupe', items: [], pane: 0, zoom: 'fit', cx: 0.5, cy: 0.5, peak: false, groupId: null };
const ZOOMS = [['fit', 'Fit'], [0.5, '50%'], [1, '100%'], [2, '200%']];
let panes = [];

export function openLoupe() {
  if (!current()) return;
  V.open = true; V.mode = 'loupe'; V.items = [current()]; V.pane = 0; V.zoom = 'fit';
  show();
}
export function openCompare(list) {
  let items = list;
  if (!items) {
    const c = current();
    if (S.sel.size > 1) items = [...S.sel].map(id => S.byId.get(id)).filter(Boolean);
    else if (c && c.g) items = S.items.filter(i => i.g === c.g);
    else if (c) items = [c, S.view[S.cur + 1]].filter(Boolean);
  }
  if (!items || items.length < 2) return toast(`Select two or more photos (${CTRL}+click), or pick a photo in a similar group`);
  items = [...items].sort((a, b) => (b.score ?? -1) - (a.score ?? -1)).slice(0, 8);
  V.open = true; V.mode = 'compare'; V.items = items; V.pane = 0; V.zoom = 'fit'; V.cx = 0.5; V.cy = 0.5;
  V.groupId = items[0].g || null;
  show();
}
export function closeViewer() {
  V.open = false; $('#viewer').hidden = true; panes = []; $('#vstage').innerHTML = '';
  window.api.win.fullscreen(false); // leave window full screen if the viewer put it there (no-op otherwise)
}
// Mouse "back" button (the side button on many mice) also leaves the viewer.
window.addEventListener('mouseup', e => { if (e.button === 3 && V.open) { e.preventDefault(); closeViewer(); } });

function show() {
  $('#viewer').hidden = false;
  buildStage();
  renderTop(); renderInfo(); renderFilm();
}
function renderTop() {
  const it = V.items[V.pane];
  const z = ZOOMS.map(([v, l]) => `<button data-z="${v}" class="${String(V.zoom) === String(v) ? 'on' : ''}">${l}</button>`).join('');
  $('#vtop').innerHTML = `<button class="btn backbtn" id="vBack" title="Back to all photos (Esc)">${icon('back')}Back to photos</button>
    <div><div class="t">${V.mode === 'compare' ? `Compare ${V.items.length} photos${V.groupId ? ' · ' + (V.items[0].gKind || 'similar') + ' group' : ''}` : esc(displayName(it))}</div>
    <div class="d">${V.mode === 'loupe' ? `${S.cur + 1} of ${S.view.length}` : 'Zoom and pan are synchronised · P / X on the highlighted photo · N for next group'}</div></div>
    <div class="grow"></div><div class="zoom">${z}</div>
    <button class="btn ghost" id="vFull" title="Full screen (F11)">Full screen</button>
    <button class="btn ghost" id="vPeak" title="Shade the in-focus areas (focus map from analysis)">${V.peak ? 'Hide' : 'Show'} focus map</button>
    ${V.mode === 'loupe' ? `<button class="btn ghost" id="vCmp">${icon('compare')}Compare</button>` : `<button class="btn gold" id="vNext">Next group ${icon('next')}</button>`}
    <button class="ib vclose" id="vClose" title="Close (Esc)">${icon('x')}</button>`;
  $('#vBack').onclick = closeViewer;
  $('#vClose').onclick = closeViewer;
  $('#vtop').querySelectorAll('[data-z]').forEach(b => b.onclick = () => setZoom(b.dataset.z === 'fit' ? 'fit' : +b.dataset.z));
  $('#vFull').onclick = () => window.api.win.fullscreen().then(() => setTimeout(() => panes.forEach(apply), 300));
  $('#vPeak').onclick = () => { V.peak = !V.peak; panes.forEach(drawPeak); renderTop(); };
  const c = $('#vCmp'); c && (c.onclick = () => openCompare());
  const n = $('#vNext'); n && (n.onclick = nextGroup);
}
function buildStage() {
  const st = $('#vstage');
  const n = V.items.length;
  st.style.gridTemplateColumns = n === 1 ? '1fr' : n === 2 ? '1fr 1fr' : n <= 5 ? '1.4fr 1fr 1fr' : '1.4fr 1fr 1fr 1fr';
  st.style.gridTemplateRows = n > 3 ? '1fr 1fr' : '1fr';
  st.innerHTML = V.items.map((it, i) => `<div class="pane ${i === V.pane && n > 1 ? 'cur' : ''} ${it.flag === -1 ? 'rj' : ''}" data-p="${i}" style="${n > 3 && i === 0 ? 'grid-row:span 2' : ''}">
      <img alt="" draggable="false"><canvas class="peak"></canvas>${n > 1 && i === 0 ? '<span class="bestmark">Highest score</span>' : ''}${n > 1 ? `<div class="cap">${capHtml(it)}</div>` : ''}</div>`).join('');
  panes = [...st.querySelectorAll('.pane')].map((el, i) => ({ el, img: el.querySelector('img'), peak: el.querySelector('canvas'), it: V.items[i], nw: 0, nh: 0 }));
  for (const p of panes) {
    p.img.onload = () => { p.nw = p.img.naturalWidth; p.nh = p.img.naturalHeight; apply(p); drawPeak(p); };
    p.img.onerror = () => { p.el.insertAdjacentHTML('beforeend', `<div class="ph">${esc(p.it.err || 'This photo could not be displayed')}</div>`); };
    p.img.src = thumbUrl(p.it) || '';
    loadImg(previewUrl(p.it)).then(im => { if (!p.img.isConnected) return; p.img.src = im.src; drawEyes(p, im); }).catch(() => {});
    bindPane(p);
  }
  st.querySelectorAll('.cap [data-f]').forEach(b => b.onclick = e => { e.stopPropagation(); const it = V.items[+b.closest('.pane').dataset.p]; setFlag(+b.dataset.f, [it]); refreshCaps(); });
}
function capHtml(it) {
  const a = it.a, c = it._comps || {};
  const eyes = realFaces(a).length ? '<span class="eyes"><canvas title="Main face"></canvas><canvas class="wide" title="Eyes at full resolution"></canvas></span>' : '';
  return `${eyes}<b>${esc(displayName(it))}</b><span>Score ${it.score ?? '—'}</span>${a ? `<span>Focus ${it._ratio != null ? Math.round(it._ratio * 100) + '%' : '—'}</span>${c.eyes != null ? `<span>Eyes ${Math.round(c.eyes * 100)}</span>` : ''}<span>Exposure ${Math.round((c.exposure ?? 0) * 100)}</span>${it.issues && it.issues.closed ? '<span style="color:#fdba74">Eyes closed</span>' : ''}` : ''}
    <span class="grow"></span><button class="btn k ${it.flag === 1 ? 'on' : ''}" data-f="1">${icon('check')}Keep</button><button class="btn r ${it.flag === -1 ? 'on' : ''}" data-f="-1">${icon('x')}Reject</button>`;
}
// Main face and both eyes, cropped from the full-resolution preview
function drawEyes(p, im) {
  const box = p.el.querySelector('.eyes');
  const fs = realFaces(p.it.a);
  if (!box || !fs.length) return;
  const f = fs.reduce((m, x) => ((x.b[2] - x.b[0]) > (m.b[2] - m.b[0]) ? x : m));
  const closed = faceEyes(f, eyeThreshold(sensOf().eyes)).closed;
  const [fc, ec] = box.querySelectorAll('canvas');
  drawFace(fc, im, f, 0.15);
  const e0 = f.e[0], e1 = f.e[1];
  const x0 = Math.min(e0[0], e1[0]), x1 = Math.max(e0[2], e1[2]), y0 = Math.min(e0[1], e1[1]), y1 = Math.max(e0[3], e1[3]);
  const W = im.naturalWidth, H = im.naturalHeight, w = (x1 - x0) * W * 1.25, h = w / 2, cx = (x0 + x1) / 2 * W, cy = (y0 + y1) / 2 * H;
  const dpr = window.devicePixelRatio || 1;
  ec.width = 108 * dpr; ec.height = 54 * dpr;
  const x = ec.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.drawImage(im, cx - w / 2, cy - h / 2, w, h, 0, 0, ec.width, ec.height);
  fc.classList.toggle('closed', closed); ec.classList.toggle('closed', closed);
}
function refreshCaps() {
  panes.forEach((p, i) => { p.el.classList.toggle('rj', p.it.flag === -1); p.el.classList.toggle('cur', i === V.pane && panes.length > 1); const cap = p.el.querySelector('.cap'); if (cap) { cap.innerHTML = capHtml(p.it); loadImg(previewUrl(p.it)).then(im => drawEyes(p, im)).catch(() => {}); cap.querySelectorAll('[data-f]').forEach(b => b.onclick = e => { e.stopPropagation(); setFlag(+b.dataset.f, [p.it]); refreshCaps(); }); } });
  renderInfo(); renderFilm();
}

// Zoom state is shared by all panes: same centre (as a fraction of each image) and same
// pixel scale, so 100% compares the same detail in every frame.
function fitScale(p) { const r = p.el.getBoundingClientRect(); return Math.min(r.width / p.nw, r.height / p.nh); }
function apply(p) {
  if (!p.nw) return;
  const r = p.el.getBoundingClientRect();
  const s = V.zoom === 'fit' ? fitScale(p) : V.zoom / (window.devicePixelRatio || 1);
  const w = p.nw * s, h = p.nh * s;
  let x = r.width / 2 - V.cx * w, y = r.height / 2 - V.cy * h;
  if (w <= r.width) x = (r.width - w) / 2; else x = Math.min(0, Math.max(r.width - w, x));
  if (h <= r.height) y = (r.height - h) / 2; else y = Math.min(0, Math.max(r.height - h, y));
  const t = `translate(${x}px,${y}px)`;
  p.img.style.width = w + 'px'; p.img.style.height = h + 'px'; p.img.style.transform = t;
  p.peak.style.width = w + 'px'; p.peak.style.height = h + 'px'; p.peak.style.transform = t;
}
function setZoom(z, cx, cy) {
  V.zoom = z;
  if (cx != null) { V.cx = cx; V.cy = cy; }
  if (z === 'fit') { V.cx = 0.5; V.cy = 0.5; }
  panes.forEach(apply); renderTop();
}
function bindPane(p) {
  let drag = null, moved = false;
  p.el.addEventListener('mousedown', e => {
    if (e.target.closest('.cap')) return;
    drag = { x: e.clientX, y: e.clientY, cx: V.cx, cy: V.cy }; moved = false; p.el.classList.add('drag');
    if (V.pane !== +p.el.dataset.p) { V.pane = +p.el.dataset.p; refreshCaps(); renderTop(); }
  });
  window.addEventListener('mousemove', e => {
    if (!drag || V.zoom === 'fit') return;
    const s = V.zoom / (window.devicePixelRatio || 1);
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    V.cx = drag.cx - dx / (p.nw * s); V.cy = drag.cy - dy / (p.nh * s);
    panes.forEach(apply);
  });
  window.addEventListener('mouseup', () => { if (drag) { p.el.classList.remove('drag'); drag = null; } });
  p.el.addEventListener('click', e => {
    if (moved || e.target.closest('.cap') || !p.nw) return;
    const r = p.img.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    setZoom(V.zoom === 'fit' ? 1 : 'fit', Math.max(0, Math.min(1, fx)), Math.max(0, Math.min(1, fy)));
  });
  p.el.addEventListener('wheel', e => {
    e.preventDefault();
    if (!p.nw) return;
    const cur = V.zoom === 'fit' ? fitScale(p) * (window.devicePixelRatio || 1) : V.zoom;
    const next = Math.max(fitScale(p) * (window.devicePixelRatio || 1), Math.min(2, cur * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
    const r = p.img.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    setZoom(next <= fitScale(p) * (window.devicePixelRatio || 1) * 1.001 ? 'fit' : +next.toFixed(3), Math.max(0, Math.min(1, fx)), Math.max(0, Math.min(1, fy)));
  }, { passive: false });
}
function drawPeak(p) {
  const a = p.it.a;
  p.peak.hidden = !V.peak || !a || !a.tiles;
  if (p.peak.hidden) return;
  const { c, r, v } = a.tiles;
  p.peak.width = c; p.peak.height = r;
  const x = p.peak.getContext('2d'), id = x.createImageData(c, r);
  v.forEach((val, i) => { const k = val / 255; id.data.set([0, Math.round(255 * k), Math.round(120 * k), Math.round(200 * Math.max(0, k - 0.35))], i * 4); });
  x.putImageData(id, 0, 0);
  p.peak.style.imageRendering = 'auto';
}

function renderInfo() {
  const p = panes[V.pane]; if (!p) return;
  const it = p.it, a = it.a;
  const t = eyeThreshold(sensOf().eyes);
  const faces = a && a.faces ? a.faces.slice(0, 8) : [];
  $('#vinfo').innerHTML = `<b>${esc(displayName(it))}</b>${it.rec && S.project.mode !== 'manual' ? `<span class="pill ${it.rec === 'keep' ? 'k' : 'r'}">Suggested: ${it.rec} · ${it.score}</span><span>${esc((it.reasons || []).slice(0, 3).map(r => r.t).join(' · '))}</span>` : ''}
    <span class="vstars">${[1, 2, 3, 4, 5].map(n => `<i data-vs="${n}" class="${n <= it.stars ? 'on' : ''}" title="${n} star${n > 1 ? 's' : ''}">★</i>`).join('')}</span>
    <button class="vbtn k ${it.flag === 1 ? 'on' : ''}" data-vf="1" title="Pick (P)">✓ Pick</button><button class="vbtn r ${it.flag === -1 ? 'on' : ''}" data-vf="-1" title="Reject (X)">✕ Reject</button>
    <span class="grow"></span>${faces.length && V.mode !== 'loupe' ? `<span>Faces <small style="color:var(--dim)">(click one that isn't a face)</small></span><div class="fc">${faces.map((f, i) => `<canvas data-fi="${i}" class="${f.nf ? 'nf' : faceEyes(f, t).closed ? 'closed' : ''}" title="${f.nf ? 'Not a face (click to count it again)' : (faceEyes(f, t).closed ? 'Eyes closed' : 'Eyes open') + ': click if this is not a face'}"></canvas>`).join('')}</div>` : ''}`;
  $('#vinfo').querySelectorAll('canvas[data-fi]').forEach(cv => cv.onclick = () => { toggleNotFace(it, +cv.dataset.fi); renderInfo(); refreshCaps(); });
  $('#vinfo').querySelectorAll('[data-vs]').forEach(b => b.onclick = () => { const n = +b.dataset.vs; setStars(it.stars === n ? 0 : n, [it]); renderInfo(); });
  $('#vinfo').querySelectorAll('[data-vf]').forEach(b => b.onclick = () => { const f = +b.dataset.vf; setFlag(it.flag === f ? 0 : f, [it]); renderInfo(); refreshCaps(); });
  if (faces.length) loadImg(previewUrl(it)).then(im => $('#vinfo').querySelectorAll('canvas[data-fi]').forEach(cv => drawFace(cv, im, faces[+cv.dataset.fi], 0.15))).catch(() => {});
  renderKeyFaces(it);
}
function renderFilm() {
  const f = $('#film');
  const list = V.mode === 'compare' ? V.items : S.view;
  const center = V.mode === 'compare' ? V.pane : S.cur;
  const lo = Math.max(0, center - 40), hi = Math.min(list.length, center + 41);
  let html = '';
  for (let i = lo; i < hi; i++) { const it = list[i]; html += `<div data-fi="${i}" class="${i === center ? 'cur' : ''} ${it.flag === 1 ? 'k' : it.flag === -1 ? 'r' : ''}" style="background-image:url('${thumbUrl(it)}')" title="${esc(displayName(it))}"></div>`; }
  f.innerHTML = html;
  const c = f.querySelector('.cur'); c && c.scrollIntoView({ inline: 'center', block: 'nearest' });
  f.onclick = e => { const d = e.target.closest('[data-fi]'); if (!d) return; const i = +d.dataset.fi; if (V.mode === 'compare') { V.pane = i; refreshCaps(); renderTop(); } else go(i); };
}
function go(i) {
  setCur(i);
  V.items = [current()]; V.zoom = V.zoom === 'fit' ? 'fit' : V.zoom;
  buildStage(); renderTop(); renderInfo(); renderFilm();
}
export function nextGroup() {
  const ids = [...new Set(S.items.filter(i => i.g).sort((a, b) => a.capture - b.capture).map(i => i.g))];
  if (!ids.length) return toast('No similar groups in this project');
  const at = ids.indexOf(V.groupId);
  const g = ids[(at + 1) % ids.length];
  openCompare(S.items.filter(i => i.g === g));
}

// Keys while the viewer is open. Returns true when handled.
export function viewerKey(action) {
  if (!V.open) return false;
  const p = panes[V.pane];
  switch (action) {
    case 'escape': case 'loupe': closeViewer(); return true;
    case 'next': if (V.mode === 'loupe') go(S.cur + 1); else { V.pane = (V.pane + 1) % panes.length; refreshCaps(); renderTop(); } return true;
    case 'prev': if (V.mode === 'loupe') go(S.cur - 1); else { V.pane = (V.pane - 1 + panes.length) % panes.length; refreshCaps(); renderTop(); } return true;
    case 'zoom': { const i = ZOOMS.findIndex(z => String(z[0]) === String(V.zoom)); setZoom(ZOOMS[(i + 1) % ZOOMS.length][0]); return true; }
    case 'compare': if (V.mode === 'loupe') openCompare(); else closeViewer(); return true;
    case 'nextGroup': if (V.mode === 'compare') nextGroup(); return true;
    case 'fullscreen': $('#vFull').click(); return true;
    case 'pick': case 'reject': case 'unflag': {
      if (!p) return true;
      setFlag(action === 'pick' ? 1 : action === 'reject' ? -1 : 0, [p.it]);
      if (V.mode === 'loupe' && S.settings.advance !== false && action !== 'unflag' && p.it.flag !== 0) go(S.cur + 1); else refreshCaps();
      return true;
    }
    default:
      if (/^star[0-5]$/.test(action) && p) { setStars(+action.slice(4), [p.it]); renderInfo(); return true; }
      return false;
  }
}
on('items', () => { if (V.open) { panes.forEach(p => p.el.classList.toggle('rj', p.it.flag === -1)); renderInfo(); renderFilm(); } });
window.addEventListener('resize', () => panes.forEach(apply));

// Key faces: every face in the photo, large, with its eyes at full resolution. Click a face to
// zoom the photo to 100% on it; "Not a face" removes a wrong detection from the scoring.
function renderKeyFaces(it) {
  const el = $('#vfaces');
  const faces = it && it.a && it.a.faces ? it.a.faces : [];
  if (V.mode !== 'loupe' || !faces.length) { el.hidden = true; el.innerHTML = ''; requestAnimationFrame(() => panes.forEach(apply)); return; }
  const t = eyeThreshold(sensOf().eyes);
  const order = faces.map((f, i) => i).sort((a, b) => (faces[b].b[2] - faces[b].b[0]) - (faces[a].b[2] - faces[a].b[0])).slice(0, 12);
  const real = faces.filter(f => !f.nf).length;
  const wasHidden = el.hidden;
  el.hidden = false;
  el.innerHTML = `<h4>Key faces (${real})</h4><p class="note">Click a face to zoom in on it.</p><div class="kf ${order.length === 1 ? 'one' : ''}">${order.map(i => {
    const f = faces[i], e = faceEyes(f, t);
    const st = f.nf ? '<span class="st">Not a face</span>' : e.closed ? '<span class="st closed">Eyes closed</span>' : e.half ? '<span class="st closed">Blinking</span>' : '<span class="st open">Eyes open</span>';
    return `<figure data-kf="${i}" class="${f.nf ? 'nf' : e.closed ? 'closed' : ''}"><canvas class="face"></canvas><canvas class="eyes"></canvas><figcaption>${st}<button data-nfb="${i}" title="${f.nf ? 'Count this as a face again' : 'This is not a face (balloon, picture, statue…)'}">${f.nf ? 'Undo' : 'Not a face'}</button></figcaption></figure>`;
  }).join('')}</div>`;
  if (wasHidden) requestAnimationFrame(() => panes.forEach(apply));
  loadImg(previewUrl(it)).then(im => {
    if (!V.open || panes[V.pane]?.it !== it) return;
    el.querySelectorAll('[data-kf]').forEach(fig => {
      const f = faces[+fig.dataset.kf];
      drawFace(fig.querySelector('canvas.face'), im, f, 0.2);
      const ec = fig.querySelector('canvas.eyes'), e0 = f.e[0], e1 = f.e[1];
      const x0 = Math.min(e0[0], e1[0]), x1 = Math.max(e0[2], e1[2]), y0 = Math.min(e0[1], e1[1]), y1 = Math.max(e0[3], e1[3]);
      const W = im.naturalWidth, H = im.naturalHeight, w = (x1 - x0) * W * 1.3, h = w / 2.4, cx = (x0 + x1) / 2 * W, cy = (y0 + y1) / 2 * H;
      const dpr = window.devicePixelRatio || 1;
      ec.width = Math.max(60, ec.clientWidth * dpr); ec.height = Math.round(ec.width / 2.4);
      const x = ec.getContext('2d'); x.imageSmoothingQuality = 'high';
      x.drawImage(im, cx - w / 2, cy - h / 2, w, h, 0, 0, ec.width, ec.height);
    });
  }).catch(() => {});
  el.querySelectorAll('[data-kf]').forEach(fig => fig.onclick = e => {
    if (e.target.closest('[data-nfb]')) return;
    const f = faces[+fig.dataset.kf];
    setZoom(1, (f.b[0] + f.b[2]) / 2, (f.b[1] + f.b[3]) / 2);
  });
  el.querySelectorAll('[data-nfb]').forEach(b => b.onclick = e => { e.stopPropagation(); toggleNotFace(it, +b.dataset.nfb); renderInfo(); });
}
