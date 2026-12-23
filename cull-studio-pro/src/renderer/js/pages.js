// Projects, Culling Profiles, Settings, Help and Export pages.
import { checkForUpdates } from './update.js';
import { showWelcome } from './welcome.js';
import { S, $, esc, icon, fmtN, fmtDate, fmtBytes, fmtTime, fmtShutter, displayName, toast, modal, confirmBox, promptBox, uid, on, emit } from './state.js';
import { save, rescore, refresh, markDirty, activeProfile, logActivity } from './actions.js';
import { newProject, openProject, renameProject, deleteProject, startWorkers } from './project.js';
import { BUILTIN_PROFILES, WEIGHT_KEYS, allProfiles, getProfile } from './profiles.mjs';
import { DEFAULT_KEYS, keyLabel, comboOf, CTRL } from './keys.js';
import { devFor, openStylesWindow, styleById } from './styles.js';

const api = window.api;

// ---------- Projects ----------
export async function renderProjects() {
  const el = $('#pg-projects');
  el.innerHTML = '<h1 class="ph1">Projects</h1><p class="lead">Loading…</p>';
  const list = await api.projects.list();
  const statusTxt = p => p.broken ? 'Unreadable' : p.status === 'complete' ? 'Analysed' : p.status === 'analysing' || p.status === 'paused' ? `In progress ${p.analysed}/${p.total}` : 'New';
  el.innerHTML = `<h1 class="ph1">Projects</h1><p class="lead">Each project remembers its photos, analysis, flags and ratings. Projects save automatically; reopening one resumes where you left off.</p>
  <div class="pgrid"><div class="proj new" id="pNew" tabindex="0"><div>${icon('plus')}<h3 style="color:var(--ink);margin-top:8px">New project</h3><p>Choose a shoot folder</p></div></div>
  ${list.map(p => `<div class="proj ${S.project && S.project.id === p.id ? 'cur' : ''}">
    <div class="cv" style="${p.coverId ? `background-image:url('csp://cache/${p.id}/thumb/${p.coverId}.jpg')` : ''}"><span class="st">${esc(statusTxt(p))}</span></div>
    <div class="bd"><h3>${esc(p.name)}</h3><div class="dt">${p.shootDate ? 'Shot ' + fmtDate(p.shootDate) : 'Shoot date unknown'} · opened ${p.lastOpened ? new Date(p.lastOpened).toLocaleDateString() : '—'}</div>
      <div class="nums"><div><b>${fmtN(p.total)}</b>photos</div><div><b style="color:var(--keep)">${fmtN(p.picks)}</b>selected</div><div><b style="color:var(--rej)">${fmtN(p.rejects)}</b>rejected</div></div></div>
    <div class="acts"><button class="btn gold" data-open="${p.id}" ${p.broken ? 'disabled' : ''}>${S.project && S.project.id === p.id ? 'Continue' : 'Open'}</button><button class="btn" data-ren="${p.id}" data-name="${esc(p.name)}" ${p.broken ? 'disabled' : ''}>${icon('edit')}Rename</button><button class="btn danger" data-del="${p.id}" data-name="${esc(p.name)}">${icon('trash')}Delete</button></div></div>`).join('')}</div>`;
  $('#pNew').onclick = newProject;
  el.querySelectorAll('[data-open]').forEach(b => b.onclick = async () => { if (await openProject(b.dataset.open)) emit('page', 'cull'); });
  el.querySelectorAll('[data-ren]').forEach(b => b.onclick = () => renameProject(b.dataset.ren, b.dataset.name));
  el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => deleteProject(b.dataset.del, b.dataset.name));
}
on('projects', () => { if (S.page === 'projects') renderProjects(); });

// ---------- Culling Profiles ----------
let editId = null;
export function renderProfiles() {
  const el = $('#pg-profiles');
  const profs = allProfiles(S.settings.customProfiles);
  if (!editId || !profs.some(p => p.id === editId)) editId = S.project ? S.project.profileId : S.settings.defaultProfile;
  const base = getProfile(editId, S.settings.customProfiles);
  if (!S.profileDraft || S.profileDraft.id !== base.id) S.profileDraft = JSON.parse(JSON.stringify(base));
  const d = S.profileDraft;
  const live = S.project && S.project.profileId === d.id;
  const wsum = Object.values(d.weights).reduce((a, b) => a + b, 0) || 1;
  el.innerHTML = `<h1 class="ph1">Culling Profiles</h1><p class="lead">A profile decides what matters when photos are scored. Changes to the profile used by the open project re-score it instantly; save them to keep them.</p>
  <div class="plist">${profs.map(p => `<button data-p="${p.id}" class="${p.id === d.id ? 'on' : ''}">${esc(p.name)}${p.builtin ? '' : ' ·  custom'}</button>`).join('')}</div>
  <div class="card2"><h3>${esc(d.name)}</h3><p class="note">${esc(d.note || '')}${d.builtin ? ' Built-in profiles cannot be overwritten; save your changes as a new profile.' : ''}</p>
    <div style="margin-top:12px">${WEIGHT_KEYS.map(([k, l]) => `<div class="wrow"><span>${l}</span><input type="range" min="0" max="50" value="${d.weights[k] || 0}" data-w="${k}"><b>${Math.round((d.weights[k] || 0) / wsum * 100)}%</b></div>`).join('')}</div></div>
  <div class="card2"><h3>Grouping and subjects</h3>
    <div class="field"><span>Use faces and eyes<small>Off for architecture and products</small></span><div class="in"><input type="checkbox" id="pf-faces" ${d.useFaces ? 'checked' : ''}></div></div>
    <div class="field"><span>Exposure brackets<small>Group bracketed frames and keep them whole</small></span><div class="in"><input type="checkbox" id="pf-br" ${d.bracket ? 'checked' : ''}></div></div>
    <div class="field"><span>Burst gap<small>Max seconds between frames of a burst</small></span><div class="in"><input type="range" id="pf-gap" min="0.2" max="6" step="0.1" value="${d.burstGap}"><b id="pf-gapv">${d.burstGap}s</b></div></div>
    <div class="field"><span>Similar-shot window<small>Max seconds apart for "similar" grouping</small></span><div class="in"><input type="range" id="pf-win" min="5" max="900" step="5" value="${d.simWindow}"><b id="pf-winv">${d.simWindow}s</b></div></div>
    <div class="field"><span>Similarity needed<small>Higher groups only near-identical frames</small></span><div class="in"><input type="range" id="pf-sim" min="0.7" max="0.98" step="0.01" value="${d.simThreshold}"><b id="pf-simv">${d.simThreshold}</b></div></div>
    <div class="field"><span>Photos kept per group<small>Relative to the selection preference</small></span><div class="in"><select id="pf-gb"><option value="-1" ${d.groupBias === -1 ? 'selected' : ''}>Fewer</option><option value="0" ${!d.groupBias ? 'selected' : ''}>Normal</option><option value="1" ${d.groupBias === 1 ? 'selected' : ''}>More variety</option></select></div></div>
  </div>
  <div style="display:flex;gap:10px;flex-wrap:wrap">
    ${S.project ? `<button class="btn gold" id="pfUse" ${live ? 'disabled' : ''}>${live ? 'In use for this project' : 'Use for current project'}</button>` : ''}
    ${d.builtin ? '' : '<button class="btn gold" id="pfSave">Save changes</button>'}
    <button class="btn" id="pfSaveAs">Save as new profile</button>
    <button class="btn" id="pfDefault">${S.settings.defaultProfile === d.id ? 'Default for new projects' : 'Make default for new projects'}</button>
    <button class="btn" id="pfReset">Discard changes</button>
    ${d.builtin ? '' : '<button class="btn danger" id="pfDel">Delete profile</button>'}
  </div>`;
  el.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { editId = b.dataset.p; S.profileDraft = null; renderProfiles(); });
  const changed = () => { if (live) { rescore(); refresh(); } };
  el.querySelectorAll('[data-w]').forEach(r => r.oninput = () => { d.weights[r.dataset.w] = +r.value; const s = Object.values(d.weights).reduce((a, b) => a + b, 0) || 1; el.querySelectorAll('[data-w]').forEach(x => { x.nextElementSibling.textContent = Math.round(d.weights[x.dataset.w] / s * 100) + '%'; }); });
  el.querySelectorAll('[data-w]').forEach(r => r.onchange = changed);
  $('#pf-faces').onchange = e => { d.useFaces = e.target.checked; changed(); };
  $('#pf-br').onchange = e => { d.bracket = e.target.checked; changed(); };
  const rng = (id, key, fmt) => { $(id).oninput = e => { d[key] = +e.target.value; $(id + 'v').textContent = fmt(d[key]); }; $(id).onchange = changed; };
  rng('#pf-gap', 'burstGap', v => v + 's'); rng('#pf-win', 'simWindow', v => v + 's'); rng('#pf-sim', 'simThreshold', v => v.toFixed(2));
  $('#pf-gb').onchange = e => { d.groupBias = +e.target.value; changed(); };
  const persist = async list => { S.settings = await api.settings.set({ customProfiles: list }); };
  const u = $('#pfUse'); u && (u.onclick = () => { S.project.profileId = d.id; markDirty(); rescore(); refresh(); renderProfiles(); toast('Profile applied: ' + d.name); });
  const sv = $('#pfSave'); sv && (sv.onclick = async () => { await persist(S.settings.customProfiles.map(p => (p.id === d.id ? JSON.parse(JSON.stringify(d)) : p))); toast('Profile saved'); renderProfiles(); });
  $('#pfSaveAs').onclick = async () => {
    const name = await promptBox('Save profile', 'Name for the new profile', d.builtin ? d.name + ' (custom)' : d.name + ' copy');
    if (!name) return;
    const np = { ...JSON.parse(JSON.stringify(d)), id: 'c-' + uid(), name, builtin: false };
    await persist([...S.settings.customProfiles, np]);
    editId = np.id; S.profileDraft = null; renderProfiles(); toast('Saved "' + name + '"');
  };
  $('#pfDefault').onclick = async () => { S.settings = await api.settings.set({ defaultProfile: d.id }); renderProfiles(); };
  $('#pfReset').onclick = () => { S.profileDraft = null; renderProfiles(); changed(); };
  const del = $('#pfDel'); del && (del.onclick = async () => {
    if (!await confirmBox('Delete profile?', `"${d.name}" will be removed. Projects using it switch to Weddings.`, 'Delete', true)) return;
    await persist(S.settings.customProfiles.filter(p => p.id !== d.id));
    if (S.project && S.project.profileId === d.id) { S.project.profileId = 'wedding'; markDirty(); rescore(); refresh(); }
    editId = null; S.profileDraft = null; renderProfiles();
  });
}

// ---------- Settings ----------
let listening = null;
export async function renderSettings() {
  const el = $('#pg-settings'), s = S.settings;
  const size = await api.cache.size();
  const keys = { ...DEFAULT_KEYS, ...s.shortcuts };
  const NAMES = { pick: 'Pick', reject: 'Reject', unflag: 'Unflag', star0: 'Clear rating', star1: '1 star', star2: '2 stars', star3: '3 stars', star4: '4 stars', star5: '5 stars', prev: 'Previous', next: 'Next', up: 'Row up', down: 'Row down', loupe: 'Full-screen preview', zoom: 'Zoom', compare: 'Compare', grid: 'Grid / list', accept: 'Accept suggestion', red: 'Red label', yellow: 'Yellow label', green: 'Green label', blue: 'Blue label', purple: 'Purple label', undo: 'Undo', redo: 'Redo', save: 'Save project', nextGroup: 'Next group (compare)', selectAll: 'Select all photos shown', fullscreen: 'Window full screen (viewer)', enter: 'View large', escape: 'Close' };
  el.innerHTML = `<h1 class="ph1">Settings</h1><p class="lead">Stored on this computer.</p>
  <div class="card2"><h3>Folders and cache</h3>
    <div class="field"><span>Default import folder</span><div class="in"><input type="text" id="sImp" value="${esc(s.importDir)}" placeholder="Not set"><button class="btn" data-pick="importDir">Choose…</button></div></div>
    <div class="field"><span>Default export folder</span><div class="in"><input type="text" id="sExp" value="${esc(s.exportDir)}" placeholder="Not set"><button class="btn" data-pick="exportDir">Choose…</button></div></div>
    <div class="field"><span>Cache location<small>Thumbnails and large previews</small></span><div class="in"><input type="text" id="sCache" value="${esc(s.cacheDir)}"><button class="btn" data-pick="cacheDir">Choose…</button></div></div>
    <div class="field"><span>Cache size</span><div class="in"><b>${fmtBytes(size)}</b><button class="btn" id="sClear">Clear cache</button><span class="note">Thumbnails are rebuilt by re-analysis when needed.</span></div></div>
  </div>
  <div class="card2"><h3>Processing</h3>
    <div class="field"><span>GPU acceleration<small>Face model on the graphics card (WebGL)</small></span><div class="in"><input type="checkbox" id="sGpu" ${s.gpu ? 'checked' : ''}><span class="note">${esc(gpuLine())}</span></div></div>
    <div class="field"><span>Analysis threads<small>0 = automatic (${Math.max(1, Math.min(4, (S.sys.cpus || 4) - 1))} on this PC)</small></span><div class="in"><input type="number" id="sThr" min="0" max="${S.sys.cpus || 16}" value="${s.threads}"></div></div>
    <div class="field"><span>Small-face search<small>Extra passes to find faces in group photos (slower)</small></span><div class="in"><input type="checkbox" id="sSmall" ${s.smallFaces ? 'checked' : ''}></div></div>
    <div class="field"><span>Sensitivity<small>Higher flags closed eyes and softness sooner</small></span><div class="in"><input type="range" id="sSens" min="0" max="100" value="${s.sensitivity}"><b id="sSensV">${s.sensitivity}</b></div></div>
    <div class="field"><span>Default photography profile</span><div class="in"><select id="sProf">${allProfiles(s.customProfiles).map(p => `<option value="${p.id}" ${p.id === s.defaultProfile ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></div>
    <div class="field"><span>Default culling mode</span><div class="in"><select id="sMode"><option value="auto" ${s.mode === 'auto' ? 'selected' : ''}>Automatic</option><option value="assisted" ${s.mode === 'assisted' ? 'selected' : ''}>Assisted</option><option value="manual" ${s.mode === 'manual' ? 'selected' : ''}>Manual</option></select></div></div>
  </div>
  <div class="card2"><h3>Workspace</h3>
    <div class="field"><span>Theme</span><div class="in"><select id="sTheme"><option value="dark" ${s.theme !== 'light' ? 'selected' : ''}>Dark</option><option value="light" ${s.theme === 'light' ? 'selected' : ''}>Light</option></select></div></div>
    <div class="field"><span>Accent colour</span><div class="in"><select id="sAccent"><option value="violet" ${(s.accent || 'violet') === 'violet' ? 'selected' : ''}>Purple</option><option value="gold" ${s.accent === 'gold' ? 'selected' : ''}>Gold</option></select></div></div>
    <div class="field"><span>Automatic saving</span><div class="in"><input type="checkbox" id="sAuto" ${s.autosave ? 'checked' : ''}><span>every</span><input type="number" id="sAutoS" min="1" max="120" value="${s.autosaveSec}" style="max-width:90px"><span>seconds after a change</span></div></div>
    <div class="field"><span>Next photo after flagging</span><div class="in"><input type="checkbox" id="sAdv" ${s.advance !== false ? 'checked' : ''}></div></div>
    <div class="field"><span>Welcome screen<small>Choose between Simple, Pro and Video Mode</small></span><div class="in"><button class="btn" id="sWelcome">Show welcome screen</button></div></div>
  </div>
  <div class="card2"><h3>Keyboard shortcuts</h3><p class="note">Click a key, then press the new key. Esc cancels.</p>
    <div class="keys" style="margin-top:10px">${Object.keys(NAMES).map(a => `<div class="k"><span>${NAMES[a]}</span><button data-k="${a}">${esc(keyLabel(keys[a]))}</button></div>`).join('')}</div>
    <div style="margin-top:12px"><button class="btn" id="sKeysReset">Restore default keys</button></div></div>
  <div class="card2"><h3>Updates</h3>
    <div class="field"><span>Updates<small>New versions come from the Cull Studio Pro releases page on GitHub</small></span><div class="in"><input type="checkbox" id="sAutoUpd" ${s.autoUpdate !== false ? 'checked' : ''}><span style="margin:0 12px 0 8px">Check when the app starts</span><button class="btn" id="sCheck">Check for updates</button></div></div>
    <p class="note" id="sUpdMsg">You have version ${esc(S.sys.version)}.</p></div>
  <div class="card2"><h3>Reset</h3><p class="note">Restores every setting to its default, including keyboard shortcuts and custom profiles. Projects are not affected.</p><button class="btn danger" id="sReset">Reset all settings</button></div>`;
  const set = async (patch, restart) => { S.settings = await api.settings.set(patch); if (restart) await startWorkers(); };
  el.querySelectorAll('[data-pick]').forEach(b => b.onclick = async () => { const r = await api.pickFolder({ title: 'Choose folder' }); if (r) { await set({ [b.dataset.pick]: r[0] }); renderSettings(); } });
  $('#sImp').onchange = e => set({ importDir: e.target.value.trim() });
  $('#sExp').onchange = e => set({ exportDir: e.target.value.trim() });
  $('#sCache').onchange = e => set({ cacheDir: e.target.value.trim() });
  $('#sClear').onclick = async () => { if (!await confirmBox('Clear cache?', 'Thumbnails for every project will be deleted. Analysis results are kept; thumbnails come back when photos are re-analysed.', 'Clear cache', true)) return; await api.cache.clear(); toast('Cache cleared'); renderSettings(); };
  $('#sGpu').onchange = e => set({ gpu: e.target.checked }, true);
  $('#sThr').onchange = e => set({ threads: Math.max(0, parseInt(e.target.value, 10) || 0) }, true);
  $('#sSmall').onchange = e => set({ smallFaces: e.target.checked }, true);
  $('#sSens').oninput = e => { $('#sSensV').textContent = e.target.value; };
  $('#sSens').onchange = async e => { await set({ sensitivity: +e.target.value }); rescore(); refresh(); };
  $('#sProf').onchange = e => set({ defaultProfile: e.target.value });
  $('#sMode').onchange = e => set({ mode: e.target.value });
  $('#sAccent').onchange = async e => { await set({ accent: e.target.value }); emit('accent'); };
  $('#sTheme').onchange = async e => { await set({ theme: e.target.value }); document.documentElement.classList.toggle('light', e.target.value === 'light'); };
  $('#sAuto').onchange = e => set({ autosave: e.target.checked });
  $('#sAutoS').onchange = e => set({ autosaveSec: Math.max(1, parseInt(e.target.value, 10) || 5) });
  $('#sAdv').onchange = e => set({ advance: e.target.checked });
  el.querySelectorAll('[data-k]').forEach(b => b.onclick = () => {
    if (listening) listening.classList.remove('listening');
    listening = b; b.classList.add('listening'); b.textContent = 'Press a key…';
    const onKey = async ev => {
      ev.preventDefault(); ev.stopPropagation();
      document.removeEventListener('keydown', onKey, true);
      b.classList.remove('listening'); listening = null;
      if (ev.key === 'Escape') return renderSettings();
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key)) return renderSettings();
      const combo = comboOf(ev);
      const cur = { ...DEFAULT_KEYS, ...S.settings.shortcuts };
      const clash = Object.keys(cur).find(k => k !== b.dataset.k && cur[k] === combo);
      if (clash) toast(`${keyLabel(combo)} was used by "${NAMES[clash]}"; that action is now unassigned`);
      const sc = { ...S.settings.shortcuts, [b.dataset.k]: combo };
      if (clash) sc[clash] = '';
      await set({ shortcuts: sc }); renderSettings();
    };
    document.addEventListener('keydown', onKey, true);
  });
  $('#sWelcome').onclick = () => showWelcome({ again: true });
  $('#sKeysReset').onclick = async () => { await set({ shortcuts: {} }); renderSettings(); };
  $('#sAutoUpd').onchange = e => set({ autoUpdate: e.target.checked });
  $('#sCheck').onclick = () => { $('#sUpdMsg').textContent = 'Checking…'; checkForUpdates(true); };
  $('#sReset').onclick = async () => { if (!await confirmBox('Reset settings?', 'All settings, shortcuts and custom profiles return to defaults. Projects are not affected.', 'Reset', true)) return; S.settings = await api.settings.reset(); document.documentElement.classList.remove('light'); await startWorkers(); renderSettings(); toast('Settings reset'); };
}
function gpuLine() {
  const m = S.ml;
  if (m.backend === 'GPU') return 'In use: ' + (m.renderer || 'WebGL');
  if (m.backend === 'CPU') return /swiftshader|software|llvmpipe/i.test(m.renderer) ? 'No hardware GPU available to WebGL on this PC; running on CPU' : 'Running on CPU';
  return m.backend === 'failed' ? 'Face model failed to load: ' + (m.error || '') : 'Starting…';
}

// ---------- Help ----------
export function renderHelp() {
  const el = $('#pg-help');
  const keys = { ...DEFAULT_KEYS, ...S.settings.shortcuts };
  const L = a => `<kbd>${esc(keyLabel(keys[a]))}</kbd>`;
  el.innerHTML = `<h1 class="ph1">Help</h1><p class="lead">Cull Studio Pro ${esc(S.sys.version)} · ${esc(S.sys.license.name)} · Electron ${esc(S.sys.electron)}</p>
  <div class="card2"><h3>Fast culling</h3><table class="t">
    <tr><td>${L('pick')} ${L('reject')} ${L('unflag')}</td><td>Pick, reject, clear the flag (applies to every selected photo)</td></tr>
    <tr><td>${L('star1')}–${L('star5')}, ${L('star0')}</td><td>Star rating, clear rating</td></tr>
    <tr><td>${L('red')} ${L('yellow')} ${L('green')} ${L('blue')} ${L('purple')}</td><td>Colour labels</td></tr>
    <tr><td>${L('prev')} ${L('next')} ${L('up')} ${L('down')}</td><td>Move between photos</td></tr>
    <tr><td>${L('loupe')}</td><td>Full-screen preview; click or ${L('zoom')} to zoom (Fit, 50%, 100%, 200%), drag to pan, wheel to zoom</td></tr>
    <tr><td>${L('selectAll')}</td><td>Select every photo shown. You can also tick the check mark on a photo, ${CTRL}+click, or Shift+click a range. Stars, Pick, Reject and labels then change all the selected photos (the bar at the bottom, the right panel, the keys or a card's stars); Esc or a plain click goes back to one photo</td></tr>
    <tr><td>${L('compare')}</td><td>Compare the selection (${CTRL}+click several) or the current photo's similar group; ${L('nextGroup')} jumps to the next group</td></tr>
    <tr><td>${L('accept')}</td><td>Accept the suggestion for the selected photos (Assisted mode)</td></tr>
    <tr><td>${L('grid')}</td><td>Switch grid / list</td></tr>
    <tr><td>${L('undo')} ${L('redo')} ${L('save')}</td><td>Undo, redo, save now</td></tr></table></div>
  <div class="card2"><h3>What is machine learning and what is not</h3><table class="t">
    <tr><th>Signal</th><th>How it is measured</th></tr>
    <tr><td>Faces, eyes, blinks, smiles</td><td>MediaPipe Face Landmarker (Google, Apache-2.0): a neural network that finds faces and 478 landmarks and estimates eye-blink and smile blendshapes. Runs locally on the GPU through WebGL, or on the CPU.</td></tr>
    <tr><td>Similar photos</td><td>MobileNet-V3 image embedder (MediaPipe, Apache-2.0) gives each photo a visual fingerprint; similarity plus capture time forms bursts and groups. A 64-bit difference hash catches exact duplicates.</td></tr>
    <tr><td>Focus and eye sharpness</td><td>Classic image processing: Laplacian contrast measured per region, and on full-resolution face and eye crops. Compared with the rest of the shoot, so a shallow depth of field is not penalised when the subject is sharp.</td></tr>
    <tr><td>Motion blur</td><td>Heuristic: strongly one-directional gradients in the sharpest regions together with low sharpness.</td></tr>
    <tr><td>Exposure</td><td>Histogram analysis with exceptions for silhouettes, high-key and low-key scenes; faces too dark or too bright are flagged.</td></tr>
    <tr><td>Composition</td><td>Basic rule: main subject near a third or the centre, faces not cut by the frame edge.</td></tr>
    <tr><td>Score and recommendation</td><td>A weighted sum of the signals above using the active profile, then group rules and your selection preference. Confidence shows how clear-cut a call is; it is not a calibrated probability.</td></tr></table></div>
  <div class="card2"><h3>Files and Lightroom</h3><p>RAW files are previewed and analysed from the JPEG the camera embedded in them (shown as "embedded preview" in the photo panel). When a RAW has a matching camera JPEG, the pair is treated as one photo. TIFFs are decoded fully.</p>
    <p>Export to Lightroom writes an XMP sidecar (DSC_0001.xmp) beside each RAW with the star rating and a colour label. An existing sidecar is merged: only Rating and Label change, and a backup copy is kept in the app's data folder. In Lightroom Classic, select the photos and choose Metadata › Read Metadata from Files, or import the folder fresh. Lightroom reads sidecars for RAW files only: for JPEGs, Send to Lightroom and Copy write the rating, label and style inside the JPEG copies instead (the original JPEG is never changed).</p>
    <p><b>Styles.</b> A style is a set of Lightroom Classic develop settings: one of the built-in styles, or your own, loaded from a Lightroom .xmp (an edited photo's sidecar, saved with Ctrl+S / ⌘S, or an exported preset). The crop, masks, spot removal and lens corrections belong to one photo and are not copied. With "Set the brightness for each photo", the exposure is set from each photo's measured brightness; white balance stays as the camera set it unless you choose the style's. Applied styles go to Lightroom with Send to Lightroom, Copy, or Write sidecars (RAW), and Lightroom shows them exactly; photos you already edited in Lightroom keep your edits. The before/after and the JPEGs this app saves are a close approximation, not Lightroom's exact processing; JPEGs made from RAW files use the preview picture inside the RAW.</p>
    <p><b>Your own presets.</b> In the Styles window, the Adjust sliders (Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Warmth, Tint, Vibrance, Saturation, Texture, Clarity, Dehaze, Vignette, Grain, Black &amp; white) change the chosen style, or start from "No style". Name it and press Save as preset; it is listed under Your styles. Change one of yours and press Update to change it in place (photos that have it change too). Exposure is added to each photo's own brightness. Warmth and Tint are Lightroom's settings for JPEG and TIFF photos: Lightroom keeps a RAW photo's white balance as the camera set it, so set that in Lightroom.</p>
    <p>Originals are only ever read. Copy exports never overwrite: a clash gets a numbered name.</p></div>
  <div class="card2"><h3>System</h3><table class="t">
    <tr><td>Processor</td><td>${esc(S.sys.cpuModel || '')} (${S.sys.cpus} threads), ${S.sys.memGB} GB memory</td></tr>
    <tr><td>Face model</td><td>${esc(gpuLine())}</td></tr>
    <tr><td>Platform</td><td>${esc(S.sys.platform)} ${esc(S.sys.arch)}</td></tr>
    <tr><td>Data folder</td><td style="word-break:break-all">${esc(S.sys.userData)}</td></tr>
    <tr><td>Licence</td><td>${esc(S.sys.license.name)}${S.sys.license.tester ? `: works until ${esc(new Date(S.sys.license.lastDay + 'T12:00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }))}; after that, albums still open and export, new culling stops` : ''}. Licence activation is not built yet.</td></tr></table></div>`;
}

// ---------- Export ----------
const SCOPES = {
  flagged: ['Every photo with a decision, rating or label', it => effFlag(it) || it.stars || it.label],
  picks: ['Selected photos', it => effFlag(it) === 1],
  rejects: ['Not selected photos', it => effFlag(it) === -1],
  keep: ['Everything except not selected', it => effFlag(it) !== -1],
  stars3: ['Rated 3 stars or more', it => it.stars >= 3],
  all: ['All photos', () => true],
  selection: [`Photos I highlighted (${CTRL}-click)`, it => S.sel.size ? S.sel.has(it.id) : false]
};
// The AI's recommendation counts as the decision until the photographer sets one (same as the export window).
const wire = it => ({ files: it.files.map(f => ({ path: f.path, root: f.root })), flag: effFlag(it), stars: it.stars, label: it.label, dev: devFor(it) });
function scopeOpts(sel) { return Object.entries(SCOPES).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v[0]} (${fmtN(S.items.filter(v[1]).length)})</option>`).join(''); }
const LBL = ['red', 'yellow', 'green', 'blue', 'purple'];
export function renderExport() {
  const el = $('#pg-export');
  if (!S.project) { el.innerHTML = '<h1 class="ph1">Export</h1><p class="lead">Open a project first.</p>'; return; }
  const x = S.settings.xmp;
  el.innerHTML = `<h1 class="ph1">Export</h1><p class="lead">Your original photos are never modified, moved or deleted. Sidecars are small separate .xmp files; copies go to a folder you choose.</p>
  <div class="card2"><h3>Lightroom Classic (XMP sidecars)</h3><p class="note">Writes star ratings and colour labels into .xmp files beside the RAWs. Existing sidecars are merged, keeping Lightroom edits and keywords.</p>
    <div class="field"><span>Photos</span><div class="in"><div class="dd"><select id="xScope">${scopeOpts('flagged')}</select></div></div></div>
    <div class="field"><span>Selected photos get label</span><div class="in"><div class="dd"><select id="xPick"><option value="">No label</option>${LBL.map(l => `<option ${x.pickLabel === l ? 'selected' : ''}>${l}</option>`).join('')}</select></div><span class="note">A label you set yourself always wins.</span></div></div>
    <div class="field"><span>Not selected photos get</span><div class="in"><div class="dd"><select id="xRej"><option value="label" ${x.rejectMode === 'label' ? 'selected' : ''}>Colour label</option><option value="rating" ${x.rejectMode === 'rating' ? 'selected' : ''}>Rating −1 (Bridge "Reject")</option><option value="none" ${x.rejectMode === 'none' ? 'selected' : ''}>Nothing</option></select></div><div class="dd"><select id="xRejL">${LBL.map(l => `<option ${x.rejectLabel === l ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div></div>
    <button class="btn gold" id="xGo">${icon('tag')}Write XMP sidecars</button><div id="xOut"></div></div>
  <div class="card2"><h3>Copy photos to a folder</h3><p class="note">RAW and JPEG pairs are copied together. Existing sidecars come along; new ones can be written into the copies only.</p>
    <div class="field"><span>Photos</span><div class="in"><div class="dd"><select id="cScope">${scopeOpts('picks')}</select></div></div></div>
    <div class="field"><span>Destination</span><div class="in"><input type="text" id="cDest" value="${esc(S.settings.exportDir)}" placeholder="Choose a folder"><button class="btn" id="cPick">Choose…</button></div></div>
    <div class="field"><span>Options</span><div class="in" style="flex-direction:column;align-items:flex-start;gap:6px">
      <label><input type="checkbox" id="cTree"> Keep the folder structure</label>
      <label><input type="checkbox" id="cXmp" checked> Write rating / label sidecars into the copies</label>
      <label><input type="checkbox" id="cSide" checked> Bring existing sidecars along</label></div></div>
    <button class="btn gold" id="cGo">${icon('export')}Copy photos</button><div id="cOut"></div></div>
  <div class="card2"><h3>CSV report</h3><p class="note">One row per photo: files, capture data, decision, rating, label, score, confidence, issues and reasons.</p>
    <button class="btn" id="rGo">Save CSV report…</button><div id="rOut"></div></div>`;
  const saveMap = () => api.settings.set({ xmp: { pickLabel: $('#xPick').value || null, rejectMode: $('#xRej').value, rejectLabel: $('#xRejL').value } }).then(s => { S.settings = s; });
  ['#xPick', '#xRej', '#xRejL'].forEach(id => $(id).onchange = saveMap);
  $('#xGo').onclick = async () => { await saveMap(); runXmp($('#xScope').value, $('#xOut')); };
  $('#cPick').onclick = async () => { const r = await api.pickFolder({ title: 'Copy photos to…', defaultPath: S.settings.exportDir || undefined }); if (r) $('#cDest').value = r[0]; };
  $('#cGo').onclick = async () => {
    const dest = $('#cDest').value.trim(); if (!dest) return toast('Choose a destination folder');
    if (S.project.folders.some(f => dest === f || dest.startsWith(f + '\\') || dest.startsWith(f + '/'))) return toast('Pick a destination outside the shoot folder');
    const list = S.items.filter(SCOPES[$('#cScope').value][1]);
    if (!list.length) return toast('No photos in that selection');
    const out = $('#cOut'); out.innerHTML = '<div class="prog"><i></i></div>';
    api.onExportProgress((n, t) => { out.querySelector('i').style.width = Math.round(n / t * 100) + '%'; });
    const r = await api.exportCopy(list.map(wire), { dest, keepStructure: $('#cTree').checked, writeXmp: $('#cXmp').checked, includeSidecars: $('#cSide').checked, xmpMap: S.settings.xmp });
    logActivity('export', 'Exported to a folder', `${fmtN(r.copied)} files · ${dest.split(/[\\/]/).pop()}`);
    out.innerHTML = `<p class="${r.errors.length ? 'bad-t' : 'ok-t'}">Copied ${fmtN(r.copied)} files${r.errors.length ? `, ${r.errors.length} failed: ${esc(r.errors.slice(0, 3).map(e => e.file + ' (' + e.error + ')').join('; '))}` : ''}.</p><button class="btn" id="cShow">Open folder</button>`;
    $('#cShow').onclick = () => api.shell.open(dest);
  };
  $('#rGo').onclick = async () => {
    const r = await saveCsv(S.items); if (!r) return;
    $('#rOut').innerHTML = `<p class="ok-t">Saved ${fmtN(r.rows)} rows.</p>`;
  };
}
// CSV report: one row per photo. Used by the Export page and the Export window.
async function saveCsv(list, suffix = '') {
  const file = await api.saveDialog({ title: 'Save CSV report', defaultPath: (S.settings.exportDir ? S.settings.exportDir + '/' : '') + S.project.name.replace(/[\\/:*?"<>|]/g, '_') + (suffix ? ' ' + suffix : '') + ' report.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (!file) return null;
    const H = ['File', 'Other files', 'Folder', 'Captured', 'Camera', 'Lens', 'ISO', 'Aperture', 'Shutter', 'Focal length', 'Decision', 'Decided by', 'Stars', 'Label', 'Suggestion', 'Score', 'Confidence', 'Group', 'Group rank', 'Faces', 'Issues', 'Reasons', 'Analysed from'];
    const rows = list.map(it => {
      const m = it.meta || {}, iss = it.issues || {};
      return [it.files[0].path.split(/[\\/]/).pop(), it.files.slice(1).map(f => f.path.split(/[\\/]/).pop()).join(' '), it.files[0].path.replace(/[\\/][^\\/]*$/, ''), fmtTime(it.capture), m.camera, m.lens, m.iso, m.f, m.shutter ? fmtShutter(m.shutter) : '', m.focal,
        it.flag === 1 ? 'Pick' : it.flag === -1 ? 'Reject' : '', it.flag ? (it.flagSource === 'ai' ? 'Automatic' : 'Photographer') : '', it.stars || '', it.label || '', it.rec || '', it.score ?? '', it.conf ?? '', it.g || '', it.gRank || '',
        it.a && it.a.faces ? it.a.faces.filter(f => !f.nf).length : '', Object.keys(iss).filter(k => iss[k] === true).join(' '), (it.reasons || []).map(r => r.t).join('; '), it.err ? 'Error: ' + it.err : it.a ? it.a.src : 'Not analysed'];
    });
  return api.exportCsv(file, H, rows);
}
export async function runXmp(scope, out) {
  const list = S.items.filter(SCOPES[scope][1]);
  if (!list.length) return toast('No photos to write');
  const jpegOnly = list.filter(it => !/\.(nef|nrw|cr2|cr3|arw|srf|sr2|raf|dng|rw2|orf|pef|srw|3fr|iiq|erf)$/i.test(it.files[0].path)).length;
  const ok = await confirmBox('Write XMP sidecars?', `${fmtN(list.length)} photos (${SCOPES[scope][0].toLowerCase()}). A .xmp file is written or updated beside each one; the photos themselves are not changed.${jpegOnly ? ` ${jpegOnly} are JPEG/TIFF only: Lightroom does not read sidecars for those.` : ''}`, 'Write sidecars');
  if (!ok) return;
  const target = out || document.createElement('div');
  if (!out) modal('<h3>Writing sidecars…</h3><div id="xm"></div>', b => b.querySelector('#xm').appendChild(target));
  target.innerHTML = '<div class="prog"><i></i></div>';
  api.onExportProgress((n, t) => { const i = target.querySelector('i'); if (i) i.style.width = Math.round(n / t * 100) + '%'; });
  const r = await api.exportXmp(list.map(wire), S.settings.xmp);
  logActivity('lr', 'Exported to Lightroom', `${fmtN(r.written + r.skipped)} photos rated · ${S.project.name}`);
  target.innerHTML = `<p class="${r.errors.length ? 'bad-t' : 'ok-t'}">${fmtN(r.written)} sidecars written (${fmtN(r.merged)} merged into existing files), ${fmtN(r.skipped)} unchanged${r.errors.length ? `, ${r.errors.length} failed: ${esc(r.errors[0].file)} (${esc(r.errors[0].error)})` : ''}.</p><p class="note">In Lightroom Classic: select the photos, then Metadata › Read Metadata from Files.</p>${out ? '' : '<div class="acts"><button class="btn gold" id="xmClose">Done</button></div>'}`;
  const c = document.getElementById('xmClose'); c && (c.onclick = () => { $('#modal').hidden = true; });
}
on('xmp', scope => runXmp(scope));

// ---------- Export window (opened from the Cull screen) ----------
// "Selected" means what you picked, plus the AI's keeps you have not overruled; Maybe is optional.
const effFlag = it => it.flag || (it.rec === 'keep' && !it.maybe ? 1 : it.rec === 'reject' && !it.maybe ? -1 : 0);
const RAW_RE = /\.(nef|nrw|cr2|cr3|arw|srf|sr2|raf|dng|rw2|orf|pef|srw|3fr|iiq|erf)$/i;
// Which photos: shared by the Export and Styles windows. [label, test, word used in titles]
export function photoChoices() {
  const isMaybe = it => it.flag === 0 && it.maybe;
  return {
    sel: ['Selected photos', it => effFlag(it) === 1, 'selected'],
    maybe: ['Selected + Maybe photos', it => effFlag(it) === 1 || isMaybe(it), 'selected + maybe'],
    maybeOnly: ['Maybe photos only', isMaybe, 'maybe'],
    keep: ['Everything except Not selected', it => effFlag(it) !== -1, ''],
    rejects: ['Not selected photos', it => effFlag(it) === -1, 'not selected'],
    stars3: ['Rated 3 stars or more', it => it.stars >= 3, 'rated'],
    all: ['All photos', () => true, ''],
    hl: [`Photos I highlighted (${CTRL}-click)`, it => S.sel.has(it.id), 'highlighted']
  };
}
export function openExportWindow() {
  if (!S.project) return toast('Open a project first');
  // Which photos: every choice is right here (no trip to "More export options"). Selected is the default.
  const isMaybe = it => it.flag === 0 && it.maybe;
  const WHICH = photoChoices();
  const which = () => ($('#eWhich') && $('#eWhich').value) || 'sel';
  const sel = () => S.items.filter(WHICH[which()][1]);
  // Copies keep each photo's own decision, except that Selected / Maybe choices are exported as picks.
  const asPick = () => ['sel', 'maybe', 'maybeOnly'].includes(which());
  const flagOf = it => (asPick() ? 1 : effFlag(it));
  const opts = Object.entries(WHICH).map(([k, v]) => { const n = S.items.filter(v[1]).length; return `<option value="${k}" ${n ? '' : 'disabled'}>${v[0]} (${fmtN(n)})</option>`; }).join('');
  modal(`<h3 id="eTitle"></h3>
    <p class="note">Your original photos are never changed, moved or deleted.</p>
    <div class="field ewhich"><span>Photos to export</span><div class="in"><div class="dd"><select id="eWhich">${opts}</select></div></div></div>
    <div class="field ewhich"><span>Labels written</span><div class="in elabels"><span>Selected</span><div class="dd"><select id="ePick"><option value="">No label</option>${LBL.map(l => `<option ${(S.settings.xmp.pickLabel || '') === l ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <span>Not selected</span><div class="eline"><div class="dd"><select id="eRej"><option value="label" ${S.settings.xmp.rejectMode === 'label' ? 'selected' : ''}>Colour label</option><option value="rating" ${S.settings.xmp.rejectMode === 'rating' ? 'selected' : ''}>Reject (−1)</option><option value="none" ${S.settings.xmp.rejectMode === 'none' ? 'selected' : ''}>Nothing</option></select></div><div class="dd"><select id="eRejL">${LBL.map(l => `<option ${S.settings.xmp.rejectLabel === l ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div></div></div>
    <div class="xopt"><div><b>Style</b><span id="eStyle"></span></div><button class="btn" id="eStyleBtn">${icon('palette')}Choose style…</button></div>
    <div class="xopt lr"><div><b>Send to Lightroom Classic</b><span>Copies these photos (RAW and JPEG together, with their star ratings, colour labels and style) into a new folder, then opens Lightroom Classic's Import window on it: just click Import there. <em id="eLrWhere"></em></span></div><button class="btn gold" id="eSend">Send to Lightroom</button></div>
    <div class="xopt"><div><b>Copy to a folder</b><span>Copies these photos (RAW and JPEG together) into a folder you choose, with ratings and labels written alongside.</span><label class="chk"><input type="checkbox" id="eTree"> Keep the folder structure</label></div><button class="btn" id="eCopy">Choose folder…</button></div>
    <div class="xopt"><div><b>Photos already in Lightroom</b><span>Writes ratings and colour labels (as set above) into .xmp sidecars beside your RAW files. Then in Lightroom: select the folder's photos › Metadata › Read Metadata from Files, and filter by label.</span></div><button class="btn" id="eLr">Write sidecars</button></div>
    <div class="xopt"><div><b>Spreadsheet</b><span>A CSV list of these photos with their decision, score and reasons.</span></div><button class="btn" id="eCsv">Save CSV…</button></div>
    <div id="eOut"></div>
    <div class="acts"><button class="btn" id="eMore">More export options</button><button class="btn" id="eClose">Close</button></div>`, (b, close) => {
    const title = () => { const n = sel().length, w = WHICH[which()][2]; b.querySelector('#eTitle').textContent = `Export ${fmtN(n)} ${w ? w + ' ' : ''}photo${n === 1 ? '' : 's'}`; };
    const saveLabels = async () => { S.settings = await api.settings.set({ xmp: { pickLabel: b.querySelector('#ePick').value || null, rejectMode: b.querySelector('#eRej').value, rejectLabel: b.querySelector('#eRejL').value } }); b.querySelector('#eRejL').disabled = b.querySelector('#eRej').value !== 'label'; };
    ['#ePick', '#eRej', '#eRejL'].forEach(id => { b.querySelector(id).onchange = saveLabels; });
    b.querySelector('#eRejL').disabled = b.querySelector('#eRej').value !== 'label';
    const ws = b.querySelector('#eWhich');
    if (ws.selectedOptions[0] && ws.selectedOptions[0].disabled) { const f = [...ws.options].find(o => !o.disabled); if (f) ws.value = f.value; }
    const styleLine = () => {
      const l = sel(), n = l.filter(it => it.style && styleById(it.style.id)).length, names = [...new Set(l.filter(it => it.style && styleById(it.style.id)).map(it => styleById(it.style.id).name))];
      b.querySelector('#eStyle').textContent = n ? `${fmtN(n)} of these photos have a style (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}); it goes to Lightroom with them.` : 'No style on these photos. Pick one to edit them automatically, with a before/after preview.';
    };
    title(); styleLine();
    ws.onchange = () => { title(); styleLine(); };
    b.querySelector('#eStyleBtn').onclick = () => { const w = which(); close(); openStylesWindow(w); };
    const out = b.querySelector('#eOut');
    const progress = () => { out.innerHTML = '<div class="prog"><i></i></div>'; api.onExportProgress((n, t) => { const i = out.querySelector('i'); if (i) i.style.width = Math.round(n / t * 100) + '%'; }); };
    b.querySelector('#eClose').onclick = close;
    b.querySelector('#eMore').onclick = () => { close(); emit('page', 'export'); };
    b.querySelector('#eCopy').onclick = async () => {
      const list = sel(); if (!list.length) return toast('No photos in that choice');
      const r0 = await api.pickFolder({ title: `Copy ${fmtN(list.length)} photos to…`, defaultPath: S.settings.exportDir || undefined }); if (!r0) return;
      const dest = r0[0]; progress();
      const r = await api.exportCopy(list.map(it => ({ ...wire(it), flag: flagOf(it) })), { dest, keepStructure: b.querySelector('#eTree').checked, writeXmp: true, includeSidecars: true, xmpMap: S.settings.xmp });
      await api.settings.set({ exportDir: dest });
      logActivity('export', 'Exported to a folder', `${fmtN(r.copied)} photos · ${dest.split(/[\\/]/).pop()}`);
      out.innerHTML = `<p class="${r.errors.length ? 'bad-t' : 'ok-t'}">${fmtN(r.copied)} photo${r.copied === 1 ? '' : 's'} copied${r.errors.length ? `, ${r.errors.length} failed: ${esc(r.errors[0].error)}` : ''}.</p><button class="btn" id="eShow">Open the folder</button>`;
      out.querySelector('#eShow').onclick = () => api.shell.open(dest);
    };
    b.querySelector('#eLr').onclick = async () => {
      // Sidecars for the chosen photos; Maybe photos count as selected when a Maybe choice is picked.
      const list = sel(); if (!list.length) return toast('No photos in that choice');
      const raws = list.filter(it => it.files.some(f => RAW_RE.test(f.path))).length;
      progress();
      const r = await api.exportXmp(list.map(it => ({ ...wire(it), flag: isMaybe(it) && asPick() ? 1 : effFlag(it) })), S.settings.xmp);
      logActivity('lr', 'Exported to Lightroom', `${fmtN(r.written + r.skipped)} photos rated · ${S.project.name}`);
      out.innerHTML = `<p class="${r.errors.length ? 'bad-t' : 'ok-t'}">${fmtN(r.written)} sidecars written (${fmtN(r.merged)} merged into existing ones, your Lightroom edits kept), ${fmtN(r.skipped)} already up to date${r.errors.length ? `, ${r.errors.length} failed` : ''}.</p>${r.styled ? `<p class="note">The style went into ${fmtN(r.styled)} RAW photo${r.styled === 1 ? '' : 's'}.</p>` : ''}${r.keptEdits ? `<p class="note">${fmtN(r.keptEdits)} photo${r.keptEdits === 1 ? ' was' : 's were'} already edited in Lightroom: your edits were kept and the style was not added.</p>` : ''}${r.needCopy ? `<p class="note">${fmtN(r.needCopy)} JPEG/TIFF photo${r.needCopy === 1 ? '' : 's'} with a style: Lightroom reads a JPEG's settings from inside the file, and originals are never changed, so use Send to Lightroom or Copy to a folder for ${r.needCopy === 1 ? 'it' : 'them'}.</p>` : ''}${raws < list.length ? `<p class="note">${fmtN(list.length - raws)} photos are JPEG/TIFF only; Lightroom does not read sidecars for those, so use "Copy to a folder" for them.</p>` : ''}<p class="note">In Lightroom Classic: open the folder, select all photos (${CTRL}+A), then Metadata › Read Metadata from Files.</p>`;
    };
    const where = b.querySelector('#eLrWhere');
    const showWhere = async () => {
      const f = await api.lr.find();
      where.innerHTML = (f.exe ? '' : `Lightroom Classic was not found on this computer. <a href="#" id="eLrFind">Show me where it is</a>. `) + `Photos go into a new folder inside ${esc(f.base)} <a href="#" id="eLrDir">Change</a>`;
      const fl = where.querySelector('#eLrFind'); if (fl) fl.onclick = async ev => { ev.preventDefault(); if (await api.lr.pick()) showWhere(); };
      where.querySelector('#eLrDir').onclick = async ev => { ev.preventDefault(); const r = await api.pickFolder({ title: 'Where should photos for Lightroom go?', defaultPath: f.base }); if (r) { S.settings = await api.settings.set({ lrDir: r[0] }); showWhere(); } };
      return f;
    };
    showWhere();
    b.querySelector('#eSend').onclick = async () => {
      const list = sel(); if (!list.length) return toast('No photos in that choice');
      const f = await api.lr.find();
      if (!f.exe && !await api.lr.pick()) return;
      progress();
      const r = await api.lr.send(list.map(it => ({ ...wire(it), flag: flagOf(it) })), { album: S.project.name, xmpMap: S.settings.xmp });
      logActivity('lr', 'Sent to Lightroom Classic', `${fmtN(r.copied)} photos · ${S.project.name}`);
      out.innerHTML = `<p class="${r.errors.length || !r.opened ? 'bad-t' : 'ok-t'}">${fmtN(r.copied)} photo${r.copied === 1 ? '' : 's'} copied${r.errors.length ? `, ${r.errors.length} failed: ${esc(r.errors[0].error)}` : ''}.${r.opened ? ' Lightroom Classic is opening: in its Import window, check the photos and click <b>Import</b>.' : r.copied ? ` Lightroom could not be started${r.openError ? ' (' + esc(r.openError) + ')' : ''}: in Lightroom, use File › Import and choose this folder.` : ''}</p>
        <p class="note">Tip: in Lightroom's Import window, "Add" keeps the photos in this folder. Ratings, labels${r.styled ? ' and the style' : ''} come in with them${r.styled ? ' (if an import preset in Lightroom applies develop settings, set it to None)' : ''}.</p>${r.keptEdits ? `<p class="note">${fmtN(r.keptEdits)} photo${r.keptEdits === 1 ? ' was' : 's were'} already edited in Lightroom: your edits were kept.</p>` : ''}<button class="btn" id="eShow">Open the folder</button>`;
      out.querySelector('#eShow').onclick = () => api.shell.open(r.dest);
    };
    b.querySelector('#eCsv').onclick = async () => {
      const list = sel(); if (!list.length) return toast('No photos in that choice');
      const r = await saveCsv(list, WHICH[which()][2]); if (!r) return;
      out.innerHTML = `<p class="ok-t">Spreadsheet saved: ${fmtN(r.rows)} photo${r.rows === 1 ? '' : 's'}.</p>`;
    };
  });
}
on('exportWindow', openExportWindow);
export { activeProfile, BUILTIN_PROFILES, save, displayName };
