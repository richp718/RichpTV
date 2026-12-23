// Boot, navigation and keyboard.
import { S, $, $$, on, emit, toast } from './state.js';
import { save, rescore, refresh, setFlag, setStars, setLabel, acceptRecs, undo, redo, current, targets, clearAiFlags, computeView } from './actions.js';
import { initView, renderGrid, resizeGrid, renderSide, renderStatus, renderRight, renderHw, setCur, gridCols, selectAll } from './view.js';
import { openLoupe, openCompare, closeViewer, viewerKey, V } from './viewer.js';
import { renderProjects, renderProfiles, renderSettings, renderHelp, renderExport } from './pages.js';
import { openProject, newProject, createProject, rescan, analyse, startWorkers } from './project.js';
import { DEFAULT_KEYS, comboOf } from './keys.js';
import { initUpdates } from './update.js';
import { renderHome, renderTitleProgress } from './home.js';
import { applyUiMode, renderSimpleBar } from './simple.js';
import { needsWelcome, showWelcome } from './welcome.js';
import { openFeedback } from './feedback.js';
import { initTester, isEnded } from './tester.js';
import { IS_MAC } from './keys.js';
import { initVideo, showVideo, videoKey, isVideo, saveVideo, VS, createVideoAlbum } from './vmode.js';

const api = window.api;

function showPage(page) {
  if (page === 'projects') page = 'home'; // albums live on the Home screen
  S.page = page;
  const tab = page === 'export' ? 'cull' : page;
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.page === tab));
  const vid = page === 'cull' && isVideo();
  for (const p of ['home', 'cull', 'projects', 'profiles', 'settings', 'help', 'export']) $('#pg-' + p).hidden = p !== page || vid;
  $('#pg-video').hidden = !vid;
  $('.body').classList.toggle('vid', vid);
  $('.body').classList.toggle('noright', !['cull', 'export'].includes(page));
  $('.body').classList.toggle('home', page === 'home');
  if (page === 'home') renderHome();
  if (page === 'projects') renderProjects();
  if (page === 'profiles') renderProfiles();
  if (page === 'settings') renderSettings();
  if (page === 'help') renderHelp();
  if (page === 'export') renderExport();
  if (page === 'cull' && !vid) { renderGrid(); renderSimpleBar(); }
  if (vid) showVideo();
  renderSide();
}
function setCat(cat) {
  if (cat === 'export') return emit('exportWindow');
  S.cat = cat; S.chip = null;
  if (cat === 'review') S.sort = 'conf';
  else if (S.sort === 'conf') S.sort = 'score';
  $('#sort').value = S.sort;
  renderChips();
  if (S.page !== 'cull') showPage('cull');
  refresh();
  $('#gridwrap').scrollTop = 0;
}
function renderChips() {
  const el = $('#chips');
  const sets = {
    rated: [['All rated', null], ['★ 1+', i => i.stars >= 1], ['★ 3+', i => i.stars >= 3], ['★ 5', i => i.stars === 5], ['Red', i => i.label === 'red'], ['Yellow', i => i.label === 'yellow'], ['Green', i => i.label === 'green'], ['Blue', i => i.label === 'blue'], ['Purple', i => i.label === 'purple']],
    blur: [['All', null], ['Blurry', i => i.issues.blurry], ['Motion blur', i => i.issues.motion]],
    closed: [['All', null], ['Eyes closed', i => i.issues.closed], ['Mid-blink', i => i.issues.half && !i.issues.closed]],
    exposure: [['All', null], ['Overexposed', i => i.issues.over], ['Underexposed', i => i.issues.under]],
    dups: [['All groups', null], ['Bursts', i => i.gKind === 'burst'], ['Similar', i => i.gKind === 'similar'], ['Duplicates', i => i.gKind === 'duplicate'], ['Brackets', i => i.gKind === 'bracket']],
    review: [['All to review', null], ['Suggested keep', i => i.rec === 'keep' && !i.maybe], ['Maybe', i => i.maybe], ['Suggested reject', i => i.rec === 'reject']]
  };
  const set = sets[S.cat];
  el.hidden = !set;
  if (!set) return;
  el.innerHTML = set.map(([l], i) => `<button class="chip ${(!S.chip && i === 0) || (S.chip && S.chip.label === l) ? 'on' : ''}" data-c="${i}">${l}</button>`).join('')
    + (S.cat === 'dups' ? '<button class="btn gold" id="grpGo" style="min-height:34px">Review groups one by one</button>' : '')
    + (S.cat === 'review' ? '<button class="btn" id="accView" style="min-height:34px">Accept all shown</button>' : '');
  el.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { const [l, t] = set[+b.dataset.c]; S.chip = t ? { label: l, test: t } : null; renderChips(); refresh(); });
  const g = $('#grpGo'); g && (g.onclick = () => { const first = S.view[0]; if (!first) return toast('No groups yet'); openCompare(S.items.filter(i => i.g === first.g)); });
  const a = $('#accView'); a && (a.onclick = () => { acceptRecs(S.view); refresh(); });
}

function keyActions() {
  const k = { ...DEFAULT_KEYS, ...S.settings.shortcuts };
  const m = {}; for (const [a, c] of Object.entries(k)) if (c) m[c] = a;
  return m;
}
function onKey(e) {
  if (!$('#modal').hidden || $('#welcome')) return;
  if (videoKey(e)) return;
  if (isVideo() && S.page === 'cull') return;
  if (e.target.matches('input, select, textarea') && !e.ctrlKey) { if (e.key === 'Escape') e.target.blur(); return; }
  const action = keyActions()[comboOf(e)];
  if (!action) return;
  if (action === 'selectAll' && e.target.matches('input, textarea')) return; // select the text, as usual
  e.preventDefault();
  if (action === 'save') { save(true).then(() => toast('Project saved')); return; }
  if (action === 'undo') return undo();
  if (action === 'redo') return redo();
  if (viewerKey(action)) return;
  if (S.page !== 'cull' || !S.view.length) return;
  const one = targets().length <= 1;
  const adv = () => { if (one && S.settings.advance !== false) setCur(S.cur + 1); };
  switch (action) {
    case 'next': return setCur(S.cur + 1);
    case 'prev': return setCur(S.cur - 1);
    case 'down': return setCur(S.cur + (S.layout === 'list' ? 1 : gridCols()));
    case 'up': return setCur(S.cur - (S.layout === 'list' ? 1 : gridCols()));
    case 'pick': if (setFlag(1) && current() && current().flag) adv(); return;
    case 'reject': if (setFlag(-1) && current() && current().flag) adv(); return;
    case 'unflag': return setFlag(0);
    case 'loupe': return openLoupe();
    case 'enter': return openLoupe();
    case 'compare': return openCompare();
    case 'grid': return setLayout(S.layout === 'grid' ? 'list' : 'grid');
    case 'accept': return acceptRecs(targets());
    case 'red': case 'yellow': case 'green': case 'blue': case 'purple': return setLabel(action);
    case 'selectAll': return selectAll();
    case 'escape': if (S.sel.size) { S.sel.clear(); setCur(S.cur); } return;
    default: if (/^star[0-5]$/.test(action)) setStars(+action.slice(4));
  }
}
function setLayout(l) {
  S.layout = l;
  $('#vGrid').classList.toggle('on', l === 'grid'); $('#vList').classList.toggle('on', l === 'list');
  $('#tSize').disabled = l === 'list';
  renderGrid(); setCur(S.cur);
}

export function applyAccent() { document.documentElement.classList.toggle('violet', (S.settings.accent || 'violet') === 'violet'); }
on('accent', applyAccent);
async function boot() {
  S.settings = await api.settings.get();
  S.sys = await api.sysInfo();
  applyAccent();
  applyUiMode();
  $('#uiMode').querySelectorAll('button:not([disabled])').forEach(b => b.onclick = async () => {
    const m = b.dataset.mode, cur = S.settings.uiMode;
    if (m === cur) return;
    if (cur === 'video') await saveVideo(); else await save();
    S.settings = await api.settings.set({ uiMode: m, ...(cur !== 'video' ? { photoMode: cur } : {}) }); applyUiMode();
  });
  document.documentElement.classList.toggle('light', S.settings.theme === 'light');
  S.mode = S.settings.mode;
  initView();
  initVideo();
  // Title bar
  $('#fbBtn').onclick = openFeedback;
  if (IS_MAC) { document.documentElement.classList.add('mac'); document.querySelectorAll('kbd').forEach(k => { k.textContent = k.textContent.replace(/Ctrl/g, '⌘'); }); }
  $('#wMin').onclick = () => api.win.min();
  $('#wMax').onclick = () => api.win.max();
  $('#wClose').onclick = async () => { await save(); await saveVideo(); api.win.close(); };
  api.win.onBeforeClose(async () => { try { await save(); await saveVideo(); } finally { api.win.close(); } });
  initUpdates();
  $$('#tabs button').forEach(b => b.onclick = () => showPage(b.dataset.page));
  $$('#snav button').forEach(b => b.onclick = () => setCat(b.dataset.cat));
  $$('.rtabs button').forEach(b => b.onclick = () => { S.rightTab = b.dataset.rt; renderRight(); });
  // Toolbar
  $('#vGrid').onclick = () => setLayout('grid');
  S.stack = S.settings.stack !== false; $('#vStack').classList.toggle('on', S.stack);
  $('#vStack').onclick = () => { S.stack = !S.stack; S.openStacks.clear(); $('#vStack').classList.toggle('on', S.stack); api.settings.set({ stack: S.stack }); refresh(); };
  $('#vList').onclick = () => setLayout('list');
  $('#tSize').oninput = e => { S.size = +e.target.value; resizeGrid(); };
  $('#sort').onchange = e => { S.sort = e.target.value; refresh(); };
  $('#filter').onchange = e => { S.filter = e.target.value; refresh(); };
  $('#searchBtn').onclick = () => { $('#searchBox').classList.toggle('open'); if ($('#searchBox').classList.contains('open')) $('#search').focus(); else { $('#search').value = ''; S.search = ''; refresh(); } };
  let st; $('#search').oninput = e => { clearTimeout(st); st = setTimeout(() => { S.search = e.target.value; refresh(); }, 150); };
  $('#cmpBtn').onclick = () => openCompare();
  $('#moreBtn').onclick = e => { e.stopPropagation(); $('#moreMenu').hidden = !$('#moreMenu').hidden; };
  document.addEventListener('click', () => { $('#moreMenu').hidden = true; });
  $('#moreMenu').onclick = e => {
    const a = e.target.closest('[data-act]'); if (!a) return;
    $('#moreMenu').hidden = true;
    ({
      accept: () => acceptRecs(S.view), acceptAll: () => acceptRecs(S.items), clearAi: clearAiFlags, undo, redo,
      reanalyse: () => { const f = S.items.filter(i => i.err); if (!f.length) return toast('No failed photos'); analyse(f, true); },
      rescan: () => rescan(),
      reveal: () => current() && api.shell.show(current().files[0].path)
    })[a.dataset.act]();
  };
  document.addEventListener('keydown', onKey);
  on('page', showPage);
  on('cat', setCat);
  on('layout', () => { if (S.settings.uiMode === 'simple' && S.layout === 'list') setLayout('grid'); showPage(S.page); if (S.project) refresh(); });
  on('loupe', openLoupe);
  on('project', () => { if (S.settings.uiMode === 'simple') { S.cat = 'selected'; S.chip = null; } renderChips(); showPage('cull'); refresh(); });
  api.win.onState(max => { $('#wMax').innerHTML = max ? '<svg viewBox="0 0 24 24"><rect x="7" y="4" width="13" height="13" rx="1"/><path d="M4 8v12h12"/></svg>' : '<svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="1"/></svg>'; });
  renderHw(); renderStatus(); renderSide(); renderRight(); renderGrid();
  await initTester();
  startWorkers();
  // Start on Home; the last album is opened in the background so its progress shows and culling resumes.
  if (S.settings.lastProject) await openProject(S.settings.lastProject).catch(() => false);
  if (S.settings.uiMode === 'video' && S.settings.lastVideo) await import('./vmode.js').then(m => m.openVideoAlbum(S.settings.lastVideo)).catch(() => false);
  showPage('home');
  renderTitleProgress();
  $('#tProg').onclick = () => showPage('cull');
  if (needsWelcome() && !isEnded()) showWelcome();
  setInterval(initTester, 3600000); // the countdown and the end date also apply to an app left open
  setInterval(() => { if (S.dirty && S.settings.autosave) save(); }, 30000);
  window.__cull = { S, VS, createVideoAlbum, showWelcome, createProject, setCat, setLayout, showPage, save, refresh, openProject, newProject, setCur, openCompare, openLoupe, closeViewer, V, computeView, rescore }; // used by automated tests
}
boot();
