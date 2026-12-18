'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('api', {
  win: { min: () => inv('win:min'), max: () => inv('win:max'), close: () => inv('win:close'), fullscreen: v => inv('win:fullscreen', v), onBeforeClose: cb => ipcRenderer.on('app:before-close', cb), onState: cb => ipcRenderer.on('win:state', (e, m) => cb(m)) },
  pickFolder: opts => inv('dialog:folder', opts),
  saveDialog: opts => inv('dialog:save', opts),
  scan: folders => inv('fs:scan', folders),
  exists: p => inv('fs:exists', p),
  setRoots: roots => inv('roots:set', roots),
  settings: { get: () => inv('settings:get'), set: patch => inv('settings:set', patch), reset: () => inv('settings:reset') },
  projects: { list: () => inv('proj:list'), load: id => inv('proj:load', id), save: (id, json) => inv('proj:save', id, json), saveEmb: (id, json) => inv('proj:saveEmb', id, json), remove: id => inv('proj:delete', id) },
  cache: { size: () => inv('cache:size'), clear: () => inv('cache:clear') },
  shell: { show: p => inv('shell:show', p), open: p => inv('shell:open', p) },
  sysInfo: () => inv('sys:info'),
  license: () => inv('license:status'),
  feedback: { mail: (t, s, b) => inv('feedback:mail', t, s, b), gmail: (t, s, b) => inv('feedback:gmail', t, s, b), copy: t => inv('feedback:copy', t) },
  exportXmp: (items, map, opts) => inv('export:xmp', items, map, opts),
  style: { pick: () => inv('style:pick'), save: (dest, name, bytes, src, values) => inv('edit:save', dest, name, bytes, src, values) },
  exportCopy: (items, opts) => inv('export:copy', items, opts),
  exportCsv: (file, header, rows) => inv('export:csv', file, header, rows),
  video: {
    available: () => inv('video:available'), scan: folders => inv('video:scan', folders), analyse: (pid, clip) => inv('video:analyse', pid, clip),
    cancel: id => inv('video:cancel', id), poster: (pid, clip, t) => inv('video:poster', pid, clip, t), preview: (pid, clip, dur) => inv('video:preview', pid, clip, dur),
    export: (list, opts) => inv('video:export', list, opts),
    onProgress: cb => { ipcRenderer.removeAllListeners('video:progress'); ipcRenderer.on('video:progress', (e, id, pc) => cb(id, pc)); },
    onPreviewProgress: cb => { ipcRenderer.removeAllListeners('video:pvprogress'); ipcRenderer.on('video:pvprogress', (e, id, pc) => cb(id, pc)); }
  },
  lr: { find: () => inv('lr:find'), pick: () => inv('lr:pick'), send: (items, opts) => inv('lr:send', items, opts) },
  onExportProgress: cb => { ipcRenderer.removeAllListeners('export:progress'); ipcRenderer.on('export:progress', (e, n, t) => cb(n, t)); },
  update: { check: () => inv('update:check'), download: () => inv('update:download'), install: () => inv('update:install'), status: () => inv('update:status'), onStatus: cb => ipcRenderer.on('update:status', (e, s) => cb(s)) }
});
