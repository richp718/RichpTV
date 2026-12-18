// Styles window: pick a built-in style or one loaded from Lightroom (.xmp), see it before/after on a
// photo from the shoot, then apply it to the chosen photos (Lightroom gets the exact settings when they
// are sent there) or save finished JPEGs. Originals are never changed.
import { S, $, esc, icon, fmtN, toast, modal, uid, previewUrl, displayName, emit, on } from './state.js';
import { save, markDirty, refresh, logActivity } from './actions.js';
import { BUILTIN, builtinById, parseStyleXmp, settingsFor, autoEv, totalEv, isRawPath, render, previewLimits, SLIDERS, sliderValue, setSlider } from './develop.mjs';
import { photoChoices } from './pages.js';

const api = window.api;
export const userStyles = () => S.settings.styles || [];
export const allStyles = () => [...BUILTIN, ...userStyles()];
export const styleById = id => builtinById(id) || userStyles().find(s => s.id === id) || null;

// The Lightroom settings for one photo (null when it has no style). Used by every export.
export function devFor(it) {
  if (!it.style) return null;
  const st = styleById(it.style.id); if (!st) return null;
  return settingsFor(st, { ev: totalEv(st, it.style.auto ? it.style.ev || 0 : null), wb: !!it.style.wb, raw: isRawPath(it.files[0].path) });
}
// The per-photo brightness (stored with the photo), and the exposure written (with a preset's own change).
const autoFor = (it, st, auto) => (auto ? autoEv(it.a, st.evBias || 0) : null);
const evFor = (it, st, auto) => totalEv(st, autoFor(it, st, auto));
const NONE = { id: '', name: 'No style', crs: {}, el: {} };
const fmtV = (k, v) => (k === 'ev' ? (v > 0 ? '+' : '') + v.toFixed(2) : (v > 0 && k !== 'GrainAmount' ? '+' : '') + Math.round(v));

async function loadFromLightroom() {
  const files = await api.style.pick();
  if (!files.length) return [];
  const added = [], bad = [];
  for (const f of files) {
    if (f.error) { bad.push(f.file.split(/[\\/]/).pop() + ': ' + f.error); continue; }
    const st = parseStyleXmp(f.text, f.file);
    if (!st) { bad.push(f.file.split(/[\\/]/).pop() + ': no Lightroom edit settings in this file'); continue; }
    added.push({ id: 'u-' + uid(), name: st.name, crs: st.crs, el: st.el, notes: st.notes, from: f.file.split(/[\\/]/).pop(), added: Date.now() });
  }
  if (added.length) S.settings = await api.settings.set({ styles: [...userStyles(), ...added] });
  if (bad.length) toast(bad.join(' · '), 6000);
  return added;
}

export function openStylesWindow(preset) {
  if (!S.project) return toast('Open an album first');
  const CH = photoChoices();
  let which = preset && CH[preset] ? preset : 'sel';
  const list = () => S.items.filter(it => !it.missing && !it.err && CH[which][1](it));
  const cur0 = S.items[S.cur];
  let sid = (cur0 && cur0.style && cur0.style.id) || (S.settings.lastStyle && styleById(S.settings.lastStyle) ? S.settings.lastStyle : 'b-clean');
  let auto = true, wb = false, idx = 0, split = 50, busy = false;
  const opts = () => Object.entries(CH).map(([k, v]) => { const n = S.items.filter(it => !it.missing && !it.err && v[1](it)).length; return `<option value="${k}" ${n ? '' : 'disabled'} ${k === which ? 'selected' : ''}>${v[0]} (${fmtN(n)})</option>`; }).join('');
  modal(`<h3>Edit with a style</h3>
    <p class="note">Pick a style, check it on a photo, then apply it. Your original photos are never changed.</p>
    <div class="stw">
      <div class="stlist" id="stList"></div>
      <div class="stmain">
        <div class="ba" id="stBA"><canvas id="stB"></canvas><canvas id="stA"></canvas><div class="bah" id="stH"><i></i></div><span class="bal l">Before</span><span class="bal r">After</span><span class="bawait" id="stWait">Loading…</span></div>
        <div class="stnav"><button class="btn" id="stPrev" title="Previous photo">‹</button><span id="stName"></span><button class="btn" id="stNext" title="Next photo">›</button></div>
        <div class="stopts">
          <label class="chk"><input type="checkbox" id="stAuto" checked> Set the brightness for each photo <small>(the style's own exposure is replaced)</small></label>
          <label class="chk" id="stWbL"><input type="checkbox" id="stWb"> Use the style's white balance <small>(RAW photos; otherwise each photo keeps the camera's)</small></label>
          <p class="note" id="stLim"></p>
        </div>
      </div>
      <div class="stadj" id="stAdj">
        <div class="stadjh"><b>Adjust</b><button class="lnk" id="stReset" title="Back to the style's own settings">Reset</button></div>
        <div id="stSl"></div>
        <label class="chk"><input type="checkbox" id="stGray"> Black &amp; white</label>
        <p class="note" id="stWbNote" hidden></p>
        <div class="stsave">
          <input id="stPName" maxlength="60" placeholder="Preset name" spellcheck="false">
          <button class="btn gold" id="stSaveNew">Save as preset</button>
          <button class="btn" id="stUpd" hidden></button>
        </div>
        <p class="note">Double-click a slider to put it back.</p>
      </div>
    </div>
    <div class="field ewhich"><span>Photos</span><div class="in"><div class="dd"><select id="stWhich">${opts()}</select></div></div></div>
    <div id="stOut"></div>
    <div class="acts"><button class="btn" id="stJpeg">${icon('download')}Save edited JPEGs…</button><button class="btn gold" id="stApply"></button><button class="btn" id="stClose">Close</button></div>`, (b, close) => {
    const q = s => b.querySelector(s), out = q('#stOut');
    const ws = q('#stWhich');
    if (ws.selectedOptions[0] && ws.selectedOptions[0].disabled) { const f = [...ws.options].find(o => !o.disabled); if (f) { ws.value = f.value; which = f.value; } }
    const startIdx = () => { const l = list(), c = S.items[S.cur]; const i = c ? l.indexOf(c) : -1; return i >= 0 ? i : 0; };
    idx = startIdx();
    // work: slider changes not saved yet ({crs, el, evAdj, adjWb}), on top of the chosen style
    let work = null, dropArmed = null;
    const base = () => (sid ? styleById(sid) : null) || NONE;
    const style = () => (work ? { ...base(), ...work, id: base().id, name: base().name } : sid ? styleById(sid) : null);
    const isUser = () => !!sid && sid.startsWith('u-');

    function drawList() {
      const u = userStyles();
      const item = s => `<button class="stitem ${s.id === sid ? 'on' : ''}" data-sid="${s.id}"><b>${esc(s.name)}</b><small>${esc(s.desc || ('From Lightroom' + (s.from ? ': ' + s.from : '')))}</small>${s.builtin === false || s.id.startsWith('u-') ? `<span class="strm" data-rm="${s.id}" title="Remove this style">✕</span>` : ''}</button>`;
      q('#stList').innerHTML = `<h5>Built-in styles</h5>${BUILTIN.map(item).join('')}
        <h5>Your styles</h5>${u.length ? u.map(item).join('') : '<p class="note">Load an edited photo\'s .xmp from Lightroom Classic (select it, press Ctrl+S / ⌘S to save it next to the photo) or a preset you exported.</p>'}
        <button class="btn wide" id="stLoad">${icon('plus')}Load from Lightroom (.xmp)…</button>
        <button class="stitem none ${sid === '' ? 'on' : ''}" data-sid=""><b>No style</b><small>Remove the style from these photos</small></button>`;
      q('#stList').querySelectorAll('[data-sid]').forEach(x => x.onclick = e => {
        if (e.target.dataset.rm) return;
        if (work && x.dataset.sid !== sid && dropArmed !== x.dataset.sid) { dropArmed = x.dataset.sid; toast('Your slider changes are not saved: press "Save as preset", or click that style again to drop them', 5000); return; }
        if (x.dataset.sid !== sid) work = null;
        dropArmed = null; sid = x.dataset.sid; drawList(); update();
      });
      q('#stList').querySelectorAll('[data-rm]').forEach(x => x.onclick = async e => {
        e.stopPropagation();
        const id = x.dataset.rm, used = S.items.filter(it => it.style && it.style.id === id).length;
        if (used) { toast(`That style is on ${fmtN(used)} photo${used === 1 ? '' : 's'}: apply another style or "No style" to them first`, 5000); return; }
        S.settings = await api.settings.set({ styles: userStyles().filter(s => s.id !== id) });
        if (sid === id) { sid = 'b-clean'; work = null; }
        drawList(); update();
      });
      q('#stLoad').onclick = async () => { const a = await loadFromLightroom(); if (a.length) { sid = a[a.length - 1].id; work = null; drawList(); update(); toast(`Loaded ${a.length === 1 ? '"' + a[0].name + '"' : a.length + ' styles'}`); } };
    }

    // ----- before / after -----
    let photo = null, token = 0;
    const B = q('#stB'), A = q('#stA');
    async function loadPhoto() {
      const l = list(), it = l[idx];
      q('#stName').textContent = it ? `${displayName(it)} · ${idx + 1} of ${fmtN(l.length)}` : 'No photos in that choice';
      q('#stPrev').disabled = q('#stNext').disabled = l.length < 2;
      photo = null; q('#stWait').hidden = false; q('#stWait').textContent = it ? 'Loading…' : 'No photos';
      if (!it) { B.width = A.width = 1; return; }
      const t = ++token;
      try {
        const res = await fetch(previewUrl(it)); if (!res.ok) throw new Error('read');
        const img = await createImageBitmap(await res.blob(), { imageOrientation: 'from-image' });
        if (t !== token) { img.close(); return; }
        const box = q('#stBA'), r = Math.min(1, 1400 / Math.max(img.width, img.height));
        const w = Math.round(img.width * r), h = Math.round(img.height * r);
        B.width = A.width = w; B.height = A.height = h;
        const g = B.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h); img.close();
        const sw = Math.max(1, Math.round(w / 2)), sh = Math.max(1, Math.round(h / 2)), sc = new OffscreenCanvas(sw, sh), sg = sc.getContext('2d');
        sg.drawImage(B, 0, 0, sw, sh);
        photo = { it, data: g.getImageData(0, 0, w, h), small: sg.getImageData(0, 0, sw, sh) };
        box.style.aspectRatio = `${w} / ${h}`;
        drawAfter();
      } catch (e) { if (t === token) q('#stWait').textContent = 'This photo could not be shown'; }
    }
    // fast: the half-size copy, while a slider moves
    function drawAfter(fast) {
      if (!photo) return;
      const st = style(), g = A.getContext('2d'), src = fast ? photo.small : photo.data;
      const d = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
      if (st) { const s = settingsFor(st, { ev: evFor(photo.it, st, auto), wb, raw: isRawPath(photo.it.files[0].path) }); render(d.data, d.width, d.height, s.crs, s.el, { seed: 7 }); }
      if (fast) { const c = new OffscreenCanvas(d.width, d.height); c.getContext('2d').putImageData(d, 0, 0); g.drawImage(c, 0, 0, A.width, A.height); }
      else g.putImageData(d, 0, 0);
      wbNote();
      q('#stWait').hidden = true;
      setSplit(split);
    }
    function setSplit(p) { split = Math.max(0, Math.min(100, p)); A.style.clipPath = `inset(0 0 0 ${split}%)`; q('#stH').style.left = split + '%'; }
    const ba = q('#stBA');
    ba.onpointerdown = e => { ba.setPointerCapture(e.pointerId); const mv = ev => { const r = ba.getBoundingClientRect(); setSplit((ev.clientX - r.left) / r.width * 100); }; mv(e); ba.onpointermove = mv; ba.onpointerup = () => { ba.onpointermove = null; }; };
    q('#stPrev').onclick = () => { const n = list().length; if (n) { idx = (idx - 1 + n) % n; loadPhoto(); } };
    q('#stNext').onclick = () => { const n = list().length; if (n) { idx = (idx + 1) % n; loadPhoto(); } };

    function update() {
      const st = style(), n = list().length;
      q('#stWbL').hidden = !(st && st.notes && st.notes.wb);
      const lim = st ? previewLimits(st) : [];
      const n2 = st && st.notes ? [st.notes.local ? 'masks and spot removal' : '', st.notes.crop ? 'the crop' : ''].filter(Boolean) : [];
      q('#stLim').innerHTML = !st ? 'The style is taken off these photos; their own Lightroom settings are not touched.'
        : `The preview is close, not exact: Lightroom shows the style exactly once the photos are sent there.${lim.length ? ` Lightroom only: ${esc(lim.join(', '))}.` : ''}${n2.length ? ` Not copied (they belong to one photo): ${esc(n2.join(' and '))}.` : ''}`;
      q('#stApply').textContent = st ? `Apply to ${fmtN(n)} photo${n === 1 ? '' : 's'}` : `Remove the style from ${fmtN(n)} photo${n === 1 ? '' : 's'}`;
      q('#stApply').disabled = !n; q('#stJpeg').disabled = !n || !st;
      drawSliders();
      drawAfter();
    }

    // ----- sliders and presets -----
    function drawSliders() {
      const st = style();
      q('#stSl').innerHTML = SLIDERS.map(([g, l]) => `<h5>${g}</h5>` + l.map(d => { const v = sliderValue(st, d.k); return `<div class="sl" data-k="${d.k}"><label><span>${d.label}</span><output>${fmtV(d.k, v)}</output></label><input type="range" min="${d.min}" max="${d.max}" step="${d.step}" value="${v}"></div>`; }).join('')).join('');
      q('#stSl').querySelectorAll('.sl').forEach(row => {
        const k = row.dataset.k, inp = row.querySelector('input');
        inp.oninput = () => { change(k, +inp.value); row.querySelector('output').textContent = fmtV(k, +inp.value); };
        inp.onchange = () => drawAfter();
        row.ondblclick = () => { const v = sliderValue(sid ? styleById(sid) : null, k); inp.value = v; change(k, v); row.querySelector('output').textContent = fmtV(k, v); drawAfter(); };
      });
      q('#stGray').checked = !!st && String(st.crs.ConvertToGrayscale).toLowerCase() === 'true';
      const b = base();
      q('#stReset').disabled = !work;
      q('#stUpd').hidden = !(isUser() && work);
      q('#stUpd').textContent = `Update "${b.name}"`;
      const nm = q('#stPName');
      if (!nm.dataset.typed) nm.value = isUser() ? b.name : sid ? 'My ' + b.name : 'My style';
    }
    let pend = false;
    function change(k, v) {
      if (!work) { const b = base(); work = { crs: { ...b.crs }, el: { ...b.el }, evAdj: b.evAdj || 0, adjWb: !!b.adjWb }; }
      setSlider(work, k, v);
      refreshButtons();
      if (!pend) { pend = true; requestAnimationFrame(() => { pend = false; drawAfter(true); }); }
    }
    function refreshButtons() {
      const n = list().length;
      q('#stReset').disabled = !work; q('#stUpd').hidden = !(isUser() && work);
      q('#stApply').textContent = style() ? `Apply to ${fmtN(n)} photo${n === 1 ? '' : 's'}` : `Remove the style from ${fmtN(n)} photo${n === 1 ? '' : 's'}`;
      q('#stJpeg').disabled = !n || !style();
    }
    function wbNote() {
      const st = style(), it = photo && photo.it, el = q('#stWbNote');
      const on = !!(st && st.adjWb && it && isRawPath(it.files[0].path));
      el.hidden = !on;
      if (on) el.textContent = 'This is a RAW photo: Lightroom keeps a RAW photo\'s white balance as the camera set it, so Warmth and Tint are used on JPEG and TIFF photos only. Set a RAW photo\'s white balance in Lightroom.';
    }
    q('#stPName').oninput = e => { e.target.dataset.typed = e.target.value ? '1' : ''; };
    q('#stGray').onchange = e => { change('ConvertToGrayscale', 0); if (e.target.checked) work.crs.ConvertToGrayscale = 'True'; else delete work.crs.ConvertToGrayscale; drawAfter(); };
    q('#stReset').onclick = () => { work = null; dropArmed = null; update(); };
    // Save the sliders as a preset of your own (a new one, or over the chosen one of yours)
    async function savePreset(over) {
      const st = style(); if (!st) return null;
      const name = (q('#stPName').value.trim() || 'My style').slice(0, 60);
      const rec = { name, crs: { ...st.crs }, el: { ...st.el }, evAdj: st.evAdj || 0, evBias: st.evBias || 0, adjWb: !!st.adjWb, notes: st.notes || {}, desc: 'Your preset' + (sid && !over ? ' · from ' + base().name : ''), made: Date.now() };
      let id;
      if (over && isUser()) { id = sid; S.settings = await api.settings.set({ styles: userStyles().map(s => (s.id === sid ? { ...s, ...rec, desc: s.desc && s.desc.startsWith('Your preset') ? s.desc : rec.desc } : s)) }); }
      else { id = 'u-' + uid(); S.settings = await api.settings.set({ styles: [...userStyles(), { id, ...rec, added: Date.now() }] }); }
      const used = S.items.filter(it => it.style && it.style.id === id).length;
      sid = id; work = null; dropArmed = null; q('#stPName').dataset.typed = '';
      drawList(); update();
      toast(over ? `"${name}" updated${used ? `: the ${fmtN(used)} photo${used === 1 ? '' : 's'} with it change too` : ''}` : `Saved as your preset "${name}"`, 4000);
      return id;
    }
    q('#stSaveNew').onclick = () => savePreset(false);
    q('#stUpd').onclick = () => savePreset(true);
    q('#stAuto').onchange = e => { auto = e.target.checked; drawAfter(); };
    q('#stWb').onchange = e => { wb = e.target.checked; drawAfter(); };
    ws.onchange = () => { which = ws.value; idx = startIdx(); update(); loadPhoto(); };
    q('#stClose').onclick = close;

    q('#stApply').onclick = async () => {
      const l = list(); if (!l.length) return;
      if (work) await savePreset(false); // a style on photos is always a saved one
      const st = style();
      for (const it of l) { if (st) it.style = { id: st.id, auto, ev: autoFor(it, st, auto), wb }; else delete it.style; }
      markDirty(); await save(true); refresh();
      if (st) S.settings = await api.settings.set({ lastStyle: st.id });
      logActivity('style', st ? 'Style applied' : 'Style removed', `${st ? st.name + ' · ' : ''}${fmtN(l.length)} photos · ${S.project.name}`);
      const raws = l.filter(it => isRawPath(it.files[0].path)).length;
      out.innerHTML = st ? `<p class="ok-t">"${esc(st.name)}" applied to ${fmtN(l.length)} photo${l.length === 1 ? '' : 's'}.</p>
        <p class="note">To see it in Lightroom Classic, use <b>Send to Lightroom</b> (or Copy to a folder) in the Export window: the copies carry the style${raws ? `, and for RAW photos already in Lightroom, "Write sidecars" adds it next to them` : ''}. Photos you already edited in Lightroom keep your edits.</p>
        <button class="btn gold" id="stExport">${icon('export')}Open Export</button>`
        : `<p class="ok-t">Style removed from ${fmtN(l.length)} photo${l.length === 1 ? '' : 's'}.</p>`;
      const ex = out.querySelector('#stExport'); if (ex) ex.onclick = () => { close(); emit('exportWindow'); };
    };

    // ----- finished JPEGs -----
    q('#stJpeg').onclick = async () => {
      const st = style(), l = list(); if (!st || !l.length || busy) return;
      const r0 = await api.pickFolder({ title: `Save ${fmtN(l.length)} edited JPEGs to…`, defaultPath: S.settings.editDir || S.settings.exportDir || undefined }); if (!r0) return;
      const dest = r0[0]; busy = true;
      S.settings = await api.settings.set({ editDir: dest });
      const n = Math.max(1, Math.min(4, ((S.sys && S.sys.cpus) || navigator.hardwareConcurrency || 4) - 1));
      const workers = Array.from({ length: n }, () => new Worker('js/edit.worker.js', { type: 'module' }));
      let done = 0, failed = 0, firstErr = '', next = 0, stop = false;
      out.innerHTML = `<div class="prog"><i></i></div><p class="note" id="stProg">Saving 0 of ${fmtN(l.length)}…</p><button class="btn" id="stStop">Stop</button>`;
      out.querySelector('#stStop').onclick = () => { stop = true; };
      const one = (w, it) => new Promise(res => {
        const s = settingsFor(st, { ev: evFor(it, st, auto), wb, raw: isRawPath(it.files[0].path) });
        w.onmessage = async e => {
          if (e.data.error) { failed++; firstErr = firstErr || `${displayName(it)}: ${e.data.error}`; return res(); }
          try { await api.style.save(dest, it.name, e.data.buf, it.primary, { rating: it.stars > 0 ? it.stars : null, label: null }); } catch (err) { failed++; firstErr = firstErr || `${displayName(it)}: ${err.message}`; }
          res();
        };
        w.postMessage({ id: it.id, url: previewUrl(it), crs: s.crs, el: s.el, seed: (parseInt(it.id.slice(0, 6), 36) || 1) });
      });
      await Promise.all(workers.map(async w => {
        while (!stop && next < l.length) {
          const it = l[next++];
          await one(w, it); done++;
          const i = out.querySelector('.prog i'); if (i) i.style.width = Math.round(done / l.length * 100) + '%';
          const p = out.querySelector('#stProg'); if (p) p.textContent = `Saving ${fmtN(done)} of ${fmtN(l.length)}…`;
        }
      }));
      workers.forEach(w => w.terminate()); busy = false;
      const ok = done - failed, rawN = l.slice(0, done).filter(it => isRawPath(it.primary)).length, tifN = l.slice(0, done).filter(it => /\.tiff?$/i.test(it.primary)).length;
      logActivity('style', 'Edited JPEGs saved', `${fmtN(ok)} photos · ${st.name}`);
      out.innerHTML = `<p class="${failed ? 'bad-t' : 'ok-t'}">${fmtN(ok)} edited JPEG${ok === 1 ? '' : 's'} saved${stop ? ' (stopped)' : ''}${failed ? `, ${failed} failed: ${esc(firstErr)}` : ''}.</p>
        ${rawN ? `<p class="note">${fmtN(rawN)} were RAW photos: those JPEGs are made from the preview picture inside the RAW file. For full RAW quality, use Send to Lightroom.</p>` : ''}${tifN ? `<p class="note">TIFF photos are saved at preview size.</p>` : ''}
        <button class="btn" id="stShow">Open the folder</button>`;
      out.querySelector('#stShow').onclick = () => api.shell.open(dest);
    };

    drawList(); update(); loadPhoto();
  });
}

on('stylesWindow', openStylesWindow);
