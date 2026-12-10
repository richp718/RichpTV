// Home screen: feature cards, welcome banner, albums grid, next-step assistant, quick actions,
// current album progress and recent activity. Everything here reflects real project data.
import { S, $, esc, icon, fmtN, fmtDate, fmtDur, toast, modal, on, emit } from './state.js';
import { albumSummary } from './actions.js';
import { newProject, openProject, renameProject, deleteProject, analyse } from './project.js';
import { applyUiMode } from './simple.js';
import { VS, openVideoAlbum, closeVideoAlbum, videoSummary, saveVideo } from './vmode.js';

const api = window.api;
let albums = [], q = '', loading = false;

const SORTS = {
  opened: ['Last opened', (a, b) => (b.lastOpened || 0) - (a.lastOpened || 0)],
  added: ['Date added', (a, b) => (b.created || 0) - (a.created || 0)],
  shoot: ['Shoot date', (a, b) => (b.shootDate || 0) - (a.shootDate || 0)],
  name: ['Name', (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })],
  size: ['Most photos', (a, b) => b.total - a.total]
};

function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString();
}
// Live numbers for the open album, saved numbers for the others.
function sumOf(a) {
  if (S.project && a.id === S.project.id) return { ...albumSummary(), live: true };
  if (VS.album && a.id === VS.album.id) return { ...videoSummary(), live: true };
  return a.summary || { total: a.total, analysed: a.analysed, selected: a.picks, rejected: a.rejects, maybe: 0, stacks: 0 };
}
function statusOf(a) {
  if (a.broken) return { cls: 'bad', txt: 'Unreadable' };
  const s = sumOf(a);
  if (!s.total) return { cls: 'new', txt: 'Empty' };
  if (VS.album && a.id === VS.album.id && VS.run.active) return { cls: 'run', txt: `Culling ${Math.floor(s.analysed / s.total * 100)}%` };
  if (S.project && a.id === S.project.id && S.run.active) return { cls: 'run', txt: `Culling ${Math.floor(s.analysed / s.total * 100)}%` };
  if (s.analysed >= s.total) return { cls: 'ok', txt: 'Culled' };
  if (s.analysed > 0) return { cls: 'run', txt: `${Math.floor(s.analysed / s.total * 100)}% culled` };
  if (a.waiting || (S.project && a.id === S.project.id && S.project.waiting) || (VS.album && a.id === VS.album.id && VS.album.waiting)) return { cls: 'new', txt: 'Ready to cull' };
  return { cls: 'new', txt: 'Not culled' };
}

export async function renderHome(reload = true) {
  const el = $('#pg-home');
  if (reload && !loading) { loading = true; try { albums = await api.projects.list(); } finally { loading = false; } }
  const sortKey = S.settings.albumSort in SORTS ? S.settings.albumSort : 'opened';
  const view = S.settings.albumView === 'list' ? 'list' : 'grid';
  const shown = albums.filter(a => !q || a.name.toLowerCase().includes(q) || (a.folders || []).some(f => f.toLowerCase().includes(q))).sort(SORTS[sortKey][1]);
  el.innerHTML = `
  <div class="htop">
    <div class="fcard"><div class="fic">${icon('sparkle')}</div><div><h3>Fast Culling</h3><p>Picks the best shots and sets aside duplicates, blurred photos and closed eyes.</p><button class="btn acc" id="hNew">${icon('plus')}Create New Album</button></div></div>
    <div class="fcard"><div class="fic">${icon('export')}</div><div><h3>Lightroom Export</h3><p>Send your selection to Lightroom Classic with ratings and colour labels.</p><button class="btn acc" id="hExp">${icon('export')}Export Album</button></div></div>
    <div class="fcard"><div class="fic">${icon('profile')}</div><div><h3>Culling Profiles</h3><p>Weddings, events, portraits, sports, real estate: tune what matters.</p><button class="btn acc" id="hProf">${icon('gear')}Open Profiles</button></div></div>
    <div class="hero"><svg class="lens" viewBox="0 0 400 400" aria-hidden="true"><use href="#i-lens"/></svg>
      <div class="htxt"><span>Welcome to</span><h1>Cull Studio <em>Pro</em></h1><p>Fast, private culling. Photos never leave your computer.</p></div></div>
  </div>
  <div class="hmain">
    <section class="albums">
      <div class="ahead"><h2>Albums <span>(${fmtN(albums.length)})</span></h2><div class="grow"></div>
        <div class="search ${q ? 'open' : ''}" id="aSearchBox"><button class="ib" id="aSearchBtn" aria-label="Search albums">${icon('search')}</button><input id="aSearch" placeholder="Search albums" value="${esc(q)}"></div>
        <div class="seg"><button id="aGrid" class="${view === 'grid' ? 'on' : ''}" aria-label="Grid">${icon('grid')}</button><button id="aList" class="${view === 'list' ? 'on' : ''}" aria-label="List">${icon('list')}</button></div>
        <div class="dd"><select id="aSort" aria-label="Sort albums">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === sortKey ? 'selected' : ''}>Sort: ${v[0]}</option>`).join('')}</select></div>
      </div>
      ${view === 'grid' ? `<div class="agrid">
        <button class="acard new" id="aNew"><div>${icon('plus')}<b>New album</b><span>Choose a shoot folder</span></div></button>
        ${shown.map(a => { const st = statusOf(a), s = sumOf(a); return `<div class="acard ${S.project && S.project.id === a.id ? 'cur' : ''}" data-open="${a.id}" tabindex="0">
          <div class="acv" style="${a.coverId ? `background-image:url('csp://cache/${a.id}/thumb/${a.coverId}.jpg')` : ''}">${a.coverId ? '' : icon(a.kind === 'video' ? 'video' : 'folder')}${a.kind === 'video' ? '<span class="akind">Video</span>' : ''}<span class="abadge ${st.cls}">${st.cls === 'ok' ? icon('check') : ''}${esc(st.txt)}</span></div>
          <div class="aft">${icon(a.kind === 'video' ? 'video' : 'folder')}<div><b title="${esc(a.name)}">${esc(a.name)}</b><span>${fmtN(s.total)} ${a.kind === 'video' ? 'clips' : 'images'}${s.analysed >= s.total && s.total ? ` · ${fmtN(s.selected)} selected` : ''}</span></div><button class="ib dots" data-menu="${a.id}" aria-label="Album actions">${icon('dots')}</button></div></div>`; }).join('')}
      </div>` : `<div class="alist"><div class="arow hd"><span></span><span>Album</span><span>Shoot date</span><span class="num">Photos</span><span class="num">Selected</span><span class="num">Rejected</span><span>Status</span><span></span></div>
        ${shown.map(a => { const st = statusOf(a), s = sumOf(a); return `<div class="arow ${S.project && S.project.id === a.id ? 'cur' : ''}" data-open="${a.id}" tabindex="0"><span class="th" style="${a.coverId ? `background-image:url('csp://cache/${a.id}/thumb/${a.coverId}.jpg')` : ''}"></span><b>${esc(a.name)}</b><span>${a.shootDate ? fmtDate(a.shootDate) : '—'}</span><span class="num">${fmtN(s.total)}</span><span class="num" style="color:var(--keep)">${fmtN(s.selected)}</span><span class="num" style="color:var(--rej)">${fmtN(s.rejected)}</span><span><span class="abadge inl ${st.cls}">${esc(st.txt)}</span></span><button class="ib dots" data-menu="${a.id}" aria-label="Album actions">${icon('dots')}</button></div>`; }).join('')}
        <button class="btn" id="aNew" style="margin-top:12px">${icon('plus')}New album</button></div>`}
      ${!albums.length ? '<p class="note" style="margin-top:14px">No albums yet. Create one from a shoot folder: the photos stay where they are.</p>' : !shown.length ? '<p class="note">No album matches your search.</p>' : ''}
    </section>
    <aside class="hside" id="hside"></aside>
  </div>`;
  bind(el);
  renderHomeSide();
}

function nextStepVideo() {
  const V = VS, go = () => emit('page', 'cull');
  if (!V.album) return { t: 'Choose your clips', d: 'Pick the folder with your video clips. Every clip is checked on this computer for shake, focus, light and closed eyes.', b: 'Create Video Album', go: newProject };
  const s = videoSummary();
  if (V.album.waiting) return { t: `Set up ${V.album.name}`, d: `${fmtN(s.total)} clips found. Choose how many to keep and the fine-tune, then press Start Cull.`, b: 'Set Up Cull', go };
  if (V.run.active) return { t: `Culling ${V.album.name}`, d: `Clip ${V.run.done + 1} of ${V.run.total}. You can start reviewing while it works.`, b: 'Watch Progress', go };
  if (s.selected) return { t: `${fmtN(s.selected)} clip${s.selected === 1 ? '' : 's'} ready`, d: `${V.album.name} is culled. Check the best moments, then export the clips.`, b: 'Review & Export', go };
  return { t: 'Review the clips', d: 'Nothing is selected yet. Go through the clips.', b: 'Start Review', go };
}
function nextStep() {
  if (S.settings.uiMode === 'video') return nextStepVideo();
  if (!albums.length && !S.project) return { t: 'Create your first album', d: 'Choose the folder from a shoot. Cull Studio Pro analyses every photo on this computer.', b: 'Create New Album', go: newProject };
  if (!S.project) return { t: 'Open an album', d: 'Pick an album below to continue culling.', b: 'Open Latest Album', go: () => albums[0] && open(albums[0].id) };
  const s = albumSummary();
  if (S.run.active) return { t: `Culling ${S.project.name}`, d: `${fmtN(s.analysed)} of ${fmtN(s.total)} photos analysed. You can start reviewing while it works.`, b: 'Watch Progress', go: () => emit('page', 'cull') };
  if (S.project.waiting) return { t: `Set up ${S.project.name}`, d: `${fmtN(s.total)} photos found. Choose the culling mode, profile and fine-tune, then press Start Cull.`, b: 'Set Up Cull', go: () => emit('page', 'cull') };
  if (s.analysed < s.total) return { t: 'Finish culling', d: `${fmtN(s.total - s.analysed)} photos in ${S.project.name} are not analysed yet.`, b: 'Continue Culling', go: () => { emit('page', 'cull'); analyse(S.items); } };
  if (s.maybe) return { t: `Check ${fmtN(s.maybe)} borderline photo${s.maybe === 1 ? '' : 's'}`, d: 'These were only just kept. A quick look decides them before you export.', b: 'Review Maybe', go: () => { emit('page', 'cull'); emit('cat', 'maybe'); } };
  if (s.selected) return { t: `${fmtN(s.selected)} photos ready`, d: `${S.project.name} is culled. Export the selection to a folder or to Lightroom Classic.`, b: 'Export Selection', go: () => emit('exportWindow') };
  return { t: 'Review the album', d: 'Nothing is selected yet. Go through the suggestions.', b: 'Start Review', go: () => { emit('page', 'cull'); emit('cat', 'review'); } };
}
const ACT_ICON = { cull: 'check', new: 'plus', export: 'export', lr: 'export' };
export function renderHomeSide() {
  const el = $('#hside'); if (!el) return;
  const ns = nextStep();
  const vid = S.settings.uiMode === 'video';
  const cur = vid ? VS.album : S.project;
  const s = cur ? (vid ? videoSummary() : albumSummary()) : null;
  const pct = s && s.total ? Math.floor(s.analysed / s.total * 100) : 0;
  const acts = (S.settings.activity || []).slice(0, 3);
  const dis = cur ? '' : 'disabled';
  el.innerHTML = `
    <div class="hcard assist"><div class="ah">${icon('sparkle')}<div><h3>${esc(ns.t)}</h3><p>${esc(ns.d)}</p></div></div><button class="btn acc wide" id="hNext">${icon('sparkle')}${esc(ns.b)}</button></div>
    <div class="hcard"><h3>Quick Actions</h3><div class="qa">
      <button data-qa="cull" ${dis}>${icon('check')}<span>Cull</span></button>
      <button data-qa="review" ${dis}>${icon('check-sq')}<span>Review</span></button>
      ${vid ? '' : `<button data-qa="compare" ${dis}>${icon('compare')}<span>Compare</span></button>`}
      <button data-qa="export" ${dis}>${icon('export')}<span>Export</span></button></div></div>
    <div class="hcard"><h3>Progress</h3>${s ? `<p class="sub">Current album: <b>${esc(cur.name)}</b></p>
      <div class="pbar"><span>Fast Culling</span><i><b style="width:${pct}%"></b></i><em>${pct}%</em>${pct === 100 ? `<span class="okc">${icon('check')}</span>` : ''}</div>
      <div class="ptab"><span>${vid ? 'Total clips' : 'Total images'}</span><b>${fmtN(s.total)}</b><span>Selected</span><b style="color:var(--keep)">${fmtN(s.selected)}</b><span>Maybe</span><b style="color:#93c5fd">${fmtN(s.maybe)}</b><span>Rejected</span><b style="color:var(--rej)">${fmtN(s.rejected)}</b>${vid ? '' : `<span>Duplicate stacks</span><b>${fmtN(s.stacks)}</b>`}${cur.analysisMs ? `<span>Culling time</span><b>${fmtDur(cur.analysisMs)}</b>` : ''}</div>` : '<p class="sub">No album open.</p>'}</div>
    <div class="hcard"><div class="rh"><h3>Recent Activity</h3>${(S.settings.activity || []).length > 3 ? '<button class="link" id="hAll">View all</button>' : ''}</div>
      ${acts.length ? acts.map(actHtml).join('') : '<p class="sub">Culling, exports and new albums will show here.</p>'}</div>`;
  $('#hNext').onclick = ns.go;
  el.querySelectorAll('[data-qa]').forEach(b => b.onclick = () => {
    const a = b.dataset.qa;
    if (vid) { emit('page', 'cull'); if (a === 'export') setTimeout(() => { const b = document.querySelector('#vExp'); b && !b.disabled && b.click(); }, 50); return; }
    if (a === 'cull') emit('page', 'cull');
    if (a === 'review') { emit('page', 'cull'); emit('cat', 'review'); }
    if (a === 'compare') { emit('page', 'cull'); emit('cat', 'dups'); }
    if (a === 'export') emit('exportWindow');
  });
  const all = $('#hAll'); all && (all.onclick = () => modal(`<h3>Recent activity</h3><div class="actall">${(S.settings.activity || []).map(actHtml).join('')}</div><div class="acts"><button class="btn" id="aClose">Close</button></div>`, (b, close) => { b.querySelector('#aClose').onclick = close; }));
}
function actHtml(a) { return `<div class="act"><span class="ai ${a.kind}">${icon(ACT_ICON[a.kind] || 'check')}</span><div><b>${esc(String(a.title || "").replace(/^AI culling/, "Culling"))}</b><span>${esc(a.detail || '')} · ${ago(a.at)}</span></div></div>`; }

async function open(id) {
  const a = albums.find(x => x.id === id);
  if (a && a.kind === 'video') { // video albums open in Video Mode
    if (S.settings.uiMode !== 'video') { S.settings = await api.settings.set({ uiMode: 'video', photoMode: S.settings.uiMode }); applyUiMode(); }
    if (!(VS.album && VS.album.id === id)) await openVideoAlbum(id);
    emit('page', 'cull'); return;
  }
  if (S.settings.uiMode === 'video') { await saveVideo(); S.settings = await api.settings.set({ uiMode: S.settings.photoMode || 'pro' }); applyUiMode(); }
  if (S.project && S.project.id === id) { emit('page', 'cull'); return; }
  if (await openProject(id)) emit('page', 'cull');
}
function bind(el) {
  $('#hNew').onclick = newProject; $('#aNew').onclick = newProject;
  $('#hExp').onclick = () => S.settings.uiMode === 'video' ? emit('page', 'cull') : S.project ? emit('exportWindow') : toast('Open an album first');
  $('#hProf').onclick = () => emit('page', 'profiles');
  const box = $('#aSearchBox'), inp = $('#aSearch');
  $('#aSearchBtn').onclick = () => { box.classList.add('open'); inp.focus(); };
  inp.oninput = () => { q = inp.value.trim().toLowerCase(); const pos = inp.selectionStart; renderHome(false); const n = $('#aSearch'); n.focus(); n.setSelectionRange(pos, pos); };
  $('#aGrid').onclick = async () => { S.settings = await api.settings.set({ albumView: 'grid' }); renderHome(false); };
  $('#aList').onclick = async () => { S.settings = await api.settings.set({ albumView: 'list' }); renderHome(false); };
  $('#aSort').onchange = async e => { S.settings = await api.settings.set({ albumSort: e.target.value }); renderHome(false); };
  el.querySelectorAll('[data-open]').forEach(c => {
    c.onclick = e => { if (e.target.closest('[data-menu]')) return; open(c.dataset.open); };
    c.onkeydown = e => { if (e.key === 'Enter') open(c.dataset.open); };
  });
  el.querySelectorAll('[data-menu]').forEach(b => b.onclick = e => { e.stopPropagation(); albumMenu(b, albums.find(a => a.id === b.dataset.menu)); });
}
function albumMenu(btn, a) {
  document.querySelectorAll('.amenu').forEach(m => m.remove());
  const m = document.createElement('div');
  m.className = 'menu amenu';
  m.innerHTML = `<button data-a="open">Open</button><button data-a="rename">Rename</button><button data-a="folder">Show folder</button><hr><button data-a="delete" class="danger-t">Delete album…</button>`;
  document.body.appendChild(m);
  const r = btn.getBoundingClientRect();
  m.style.left = Math.min(window.innerWidth - 230, r.right - 220) + 'px'; m.style.top = (r.bottom + 6) + 'px';
  const close = () => { m.remove(); document.removeEventListener('click', close); };
  setTimeout(() => document.addEventListener('click', close), 0);
  m.onclick = async e => {
    const act = e.target.closest('[data-a]'); if (!act) return;
    close();
    if (act.dataset.a === 'open') open(a.id);
    if (act.dataset.a === 'rename') { if (VS.album && VS.album.id === a.id) await saveVideo(true); await renameProject(a.id, a.name); if (VS.album && VS.album.id === a.id) VS.album.name = (await api.projects.load(a.id)).project.name; renderHome(); }
    if (act.dataset.a === 'folder') a.folders && a.folders[0] && api.shell.open(a.folders[0]);
    if (act.dataset.a === 'delete') { const was = VS.album && VS.album.id === a.id; await deleteProject(a.id, a.name); if (was && !(await api.projects.list()).some(x => x.id === a.id)) await closeVideoAlbum(a.id); renderHome(); }
  };
}

// Title bar: photos analysed in the open album, as a ring.
export function renderTitleProgress() {
  const el = $('#tProg'); if (!el) return;
  if (!S.project) { el.hidden = true; return; }
  const s = albumSummary();
  const pct = s.total ? Math.floor(s.analysed / s.total * 100) : 0;
  el.hidden = false;
  el.title = `${S.project.name}: ${fmtN(s.analysed)} of ${fmtN(s.total)} photos analysed`;
  el.innerHTML = `<span>${fmtN(s.analysed)} / ${fmtN(s.total)} Photos</span><i class="ring" style="--p:${pct}%"><b>${pct}%</b></i>`;
}

let tq = 0;
const later = () => { if (tq) return; tq = setTimeout(() => { tq = 0; renderTitleProgress(); if (S.page === 'home') renderHomeSide(); }, 400); };
on('progress', later); on('vprogress', later); on('scored', later); on('items', later); on('activity', later);
on('project', () => { renderTitleProgress(); });
on('projects', () => { if (S.page === 'home') renderHome(); });
