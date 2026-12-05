// Shared state, helpers and small UI primitives.
export const S = {
  settings: null, sys: null, ml: { backend: 'starting', renderer: '', error: null, threads: 0 },
  project: null, items: [], byId: new Map(), embs: {},
  view: [], cur: 0, sel: new Set(), stack: true, openStacks: new Set(), cat: 'all', filter: 'all', sort: 'score', search: '', chip: null,
  layout: 'grid', size: 200, page: 'cull', rightTab: 'project',
  undo: [], redo: [], dirty: false, embDirty: false, scoreInfo: null,
  run: { active: false, paused: false, total: 0, done: 0, started: 0, elapsed: 0, rate: 0 },
  profileDraft: null
};

export const $ = s => document.querySelector(s);
export const $$ = s => [...document.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const icon = (id, cls = '') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;
export const fmtN = n => (n ?? 0).toLocaleString('en-US');
export const pct = (a, b) => (b ? Math.round(a / b * 100) : 0);
export function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return `${m} min ${r} sec`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
export function fmtTime(ts) { // capture times are stored as wall-clock UTC fields
  if (!ts) return '—';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}${d.getUTCMilliseconds() ? '.' + String(d.getUTCMilliseconds()).padStart(3, '0').slice(0, 2) : ''}`;
}
export function fmtDate(ts) { if (!ts) return 'No date'; const d = new Date(ts); return d.toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }); }
export function fmtShutter(t) { if (!t) return '—'; return t >= 1 ? `${+t.toFixed(1)}s` : `1/${Math.round(1 / t)}s`; }
export function fmtBytes(n) { if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(0) + ' KB'; if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB'; return (n / 1073741824).toFixed(2) + ' GB'; }
export const basename = p => p.split(/[\\/]/).pop();
export const dirname = p => p.replace(/[\\/][^\\/]*$/, '');
export function hashId(s) { // FNV-1a 53-bit, stable across sessions
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
export const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
export const thumbUrl = it => (it.a && S.project ? `csp://cache/${S.project.id}/thumb/${it.id}.jpg?v=${it.tv || 0}` : '');
export const previewUrl = it => (/\.tiff?$/i.test(it.primary) ? `csp://cache/${S.project.id}/mid/${it.id}.jpg?v=${it.tv || 0}` : `csp://img/preview?p=${encodeURIComponent(it.primary)}&o=${(it.meta && it.meta.orientation) || 1}`);
export const displayName = it => basename(it.files[0].path) + (it.files.length > 1 ? ' + ' + it.files.slice(1).map(f => f.ext.toUpperCase()).join(' + ') : '');

let toastT;
export function toast(msg, ms = 2800) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }

// Modal dialogs built into the page (system dialogs only for folders and save paths)
export function modal(html, bind) {
  const m = $('#modal'), b = $('#mbox');
  b.innerHTML = html; m.hidden = false;
  const close = () => { m.hidden = true; b.innerHTML = ''; document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  m.onclick = e => { if (e.target === m) close(); };
  bind && bind(b, close);
  const f = b.querySelector('input,button.gold,button'); f && f.focus();
  return close;
}
export function confirmBox(title, text, okLabel = 'OK', danger = false) {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="acts"><button class="btn" data-a="no">Cancel</button><button class="btn ${danger ? 'danger' : 'gold'}" data-a="ok">${esc(okLabel)}</button></div>`, (b, close) => {
      b.querySelector('[data-a=no]').onclick = () => { close(); res(false); };
      b.querySelector('[data-a=ok]').onclick = () => { close(); res(true); };
    });
  });
}
export function promptBox(title, label, value = '', okLabel = 'Save') {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><p>${esc(label)}</p><input type="text" id="pv" value="${esc(value)}"><div class="acts"><button class="btn" data-a="no">Cancel</button><button class="btn gold" data-a="ok">${esc(okLabel)}</button></div>`, (b, close) => {
      const inp = b.querySelector('#pv');
      const ok = () => { const v = inp.value.trim(); if (!v) return; close(); res(v); };
      b.querySelector('[data-a=no]').onclick = () => { close(); res(null); };
      b.querySelector('[data-a=ok]').onclick = ok;
      inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
      setTimeout(() => { inp.focus(); inp.select(); });
    });
  });
}

// Tiny event bus so modules can ask each other to redraw
const subs = {};
export const on = (ev, fn) => (subs[ev] = subs[ev] || []).push(fn);
export const emit = (ev, ...a) => (subs[ev] || []).forEach(f => f(...a));
