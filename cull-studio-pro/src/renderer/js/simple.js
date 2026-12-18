// Simple Mode: one screen, three steps (choose photos → cull automatically → review & export).
// Same engine and the same grid as Professional Mode; only the controls around it change.
import { S, $, esc, icon, fmtN, fmtDur, on, emit } from './state.js';
import { albumSummary, markDirty, rescore, refresh } from './actions.js';
import { newProject, pauseRun, resumeRun, startCull } from './project.js';

export const isSimple = () => S.settings.uiMode === 'simple';

export function applyUiMode() {
  const simple = isSimple();
  document.documentElement.classList.toggle('simple', simple);
  const sw = $('#uiMode');
  const mode = S.settings.uiMode === 'video' ? 'video' : simple ? 'simple' : 'pro';
  document.documentElement.classList.toggle('video', mode === 'video');
  if (sw) sw.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  if (simple && S.page === 'profiles') emit('page', 'home');
  // Simple Mode starts on the Selected photos; Professional keeps whatever was open.
  if (simple && S.project && !['selected', 'maybe', 'rejected', 'all'].includes(S.cat)) emit('cat', 'selected');
  renderSimpleBar();
  emit('layout');
}

const KEEP = [['strict', 'Fewer'], ['balanced', 'Balanced'], ['generous', 'More']];
export function renderSimpleBar() {
  const el = $('#simplebar'); if (!el) return;
  if (!isSimple()) { el.innerHTML = ''; return; }
  const p = S.project, r = S.run;
  if (!p) {
    el.innerHTML = `<div class="steps">
      <div class="step on"><i>1</i><div><b>Choose photos</b><span>Pick the folder from your shoot or memory card</span></div><button class="btn gold" id="smNew">${icon('plus')}Choose photos</button></div>
      <div class="step"><i>2</i><div><b>Cull automatically</b><span>Best shots picked fast</span></div></div>
      <div class="step"><i>3</i><div><b>Review &amp; export</b><span>Check, then send to Lightroom</span></div></div></div>`;
    $('#smNew').onclick = newProject;
    return;
  }
  const sm = albumSummary();
  const running = r.active, done = !running && sm.total > 0 && sm.analysed >= sm.total - (sm.failed || 0);
  const pct = r.total ? Math.round(r.done / r.total * 100) : 0;
  const step2 = running
    ? `<div class="sprog"><div class="pbar"><i style="width:${pct}%"></i></div><span>${fmtN(r.done)} of ${fmtN(r.total)} photos${r.paused ? ' · paused' : ''}</span></div><button class="btn" id="smPause">${r.paused ? 'Resume' : 'Pause'}</button>`
    : `<span>${done ? `Done${p.analysisMs ? ' in ' + fmtDur(p.analysisMs) : ''}: ${fmtN(sm.selected)} best photos picked` : 'Waiting to start'}</span>${p.waiting ? `<button class="btn gold" id="smStart">${icon('play')}Start Cull</button>` : ''}`;
  const tabs = [['selected', 'Selected', sm.selected], ['maybe', 'Maybe', sm.maybe], ['rejected', 'Not selected', sm.rejected], ['all', 'All photos', sm.total]]
    .filter(t => t[0] !== 'maybe' || t[2] > 0);
  el.innerHTML = `<div class="steps">
    <div class="step done"><i>${icon('check')}</i><div><b>Choose photos</b><span title="${esc(p.name)}">${esc(p.name)} · ${fmtN(sm.total)} photos</span></div><button class="btn" id="smNew">New album</button></div>
    <div class="step ${running ? 'on' : done ? 'done' : ''}"><i>${done ? icon('check') : '2'}</i><div><b>Cull automatically</b>${running ? '' : step2}</div>${running ? step2 : ''}</div>
    <div class="step ${done ? 'on' : ''}"><i>3</i><div><b>Review &amp; export</b><span>Check the photos, then export</span></div><button class="btn" id="smStyle" ${sm.selected ? '' : 'disabled'} title="Edit the selected photos with a style">${icon('palette')}Style</button><button class="btn gold" id="smExport" ${sm.selected ? '' : 'disabled'}>${icon('export')}Export ${fmtN(sm.selected)}</button></div></div>
    <div class="srow">
      <div class="stabs">${tabs.map(([c, l, n]) => `<button data-scat="${c}" class="${S.cat === c ? 'on' : ''} ${c}">${l} <b>${fmtN(n)}</b></button>`).join('')}</div>
      <div class="skeep" title="How many photos are kept"><span>Keep</span>${KEEP.map(([k, l]) => `<button data-keep="${k}" class="${(p.preference || 'balanced') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>`;
  $('#smNew').onclick = newProject;
  const pb = $('#smPause'); if (pb) pb.onclick = () => (r.paused ? resumeRun() : pauseRun());
  $('#smExport').onclick = () => emit('exportWindow');
  $('#smStyle').onclick = () => emit('stylesWindow');
  const st = $('#smStart'); if (st) st.onclick = () => startCull();
  el.querySelectorAll('[data-scat]').forEach(b => b.onclick = () => emit('cat', b.dataset.scat));
  el.querySelectorAll('[data-keep]').forEach(b => b.onclick = () => { p.preference = b.dataset.keep; markDirty(); rescore(); refresh(); });
}

let raf = 0;
const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderSimpleBar(); }); };
on('progress', later); on('scored', later); on('items', later); on('view', later); on('project', later);
