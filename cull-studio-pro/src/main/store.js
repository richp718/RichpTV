'use strict';
// Projects, settings and the thumbnail cache, all on the local disk.
const fs = require('fs');
const path = require('path');

let base, settingsFile, projDir;
const DEFAULT_SETTINGS = {
  importDir: '', exportDir: '', lrPath: '', lrDir: '', cacheDir: '', cacheLimitMB: 4096,
  gpu: true, threads: 0, sensitivity: 50, defaultProfile: 'wedding',
  theme: 'dark', autosave: true, autosaveSec: 5, smallFaces: true,
  autoUpdate: true, accent: 'violet', activity: [], stack: true, albumSort: 'opened', albumView: 'grid', shortcuts: {}, xmp: { pickLabel: 'green', rejectMode: 'label', rejectLabel: 'red' },
  customProfiles: [], lastProject: null, mode: 'assisted', preference: 'balanced'
};

function init(userData) {
  base = userData;
  settingsFile = path.join(base, 'settings.json');
  projDir = path.join(base, 'projects');
  fs.mkdirSync(projDir, { recursive: true });
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function getSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch (e) { s = {}; }
  const out = { ...DEFAULT_SETTINGS, ...s, xmp: { ...DEFAULT_SETTINGS.xmp, ...(s.xmp || {}) } };
  // Simple / Professional mode: new installs start Simple; people already using the app keep the full screen.
  if (!s.uiMode) out.uiMode = process.env.CSP_DEFAULT_UI || (Object.keys(s).length ? 'pro' : 'simple'); // the variable is for automated tests
  // The first-launch chooser: `welcomed` is kept for older versions; `welcomeShown` decides.
  if (s.welcomed === undefined) out.welcomed = !!process.env.CSP_DEFAULT_UI || !!s.uiMode || Object.keys(s).length > 0;
  // 0.9.31: people who updated never saw the chooser, so it is shown to everyone once (tests skip it).
  if (s.welcomeShown === undefined) out.welcomeShown = !!process.env.CSP_DEFAULT_UI;
  if (!out.cacheDir) out.cacheDir = path.join(base, 'cache');
  return out;
}
function setSettings(patch) {
  const s = { ...getSettings(), ...patch };
  atomicWrite(settingsFile, JSON.stringify(s, null, 1));
  return s;
}
function resetSettings() { try { fs.unlinkSync(settingsFile); } catch (e) { /* none */ } return getSettings(); }

const safeId = id => { if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('bad id'); return id; };
const projFile = id => path.join(projDir, safeId(id) + '.json');
const embFile = id => path.join(projDir, safeId(id) + '.emb.json');

function listProjects() {
  const out = [];
  for (const f of fs.readdirSync(projDir)) {
    if (!/^[a-z0-9-]+\.json$/i.test(f) || f.endsWith('.emb.json')) continue;
    try {
      const p = JSON.parse(fs.readFileSync(path.join(projDir, f), 'utf8'));
      const items = p.items || [];
      const cover = items.find(i => i.id === p.coverId) || items.find(i => i.flag === 1) || items[0];
      out.push({
        id: p.id, name: p.name, folders: p.folders, created: p.created, updated: p.updated, lastOpened: p.lastOpened,
        shootDate: p.shootDate || null, status: p.status, total: items.length, summary: p.summary || null, analysisMs: p.analysisMs || 0,
        picks: items.filter(i => i.flag === 1).length, rejects: items.filter(i => i.flag === -1).length,
        analysed: items.filter(i => i.a || (p.kind === 'video' && i.err)).length, coverId: cover && (p.kind !== 'video' || cover.a) ? cover.id : null, profileId: p.profileId, kind: p.kind || 'photo', waiting: !!p.waiting
      });
    } catch (e) { out.push({ id: f.replace(/\.json$/, ''), name: f + ' (unreadable)', broken: true, total: 0 }); }
  }
  return out.sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
}
function loadProject(id) {
  const p = JSON.parse(fs.readFileSync(projFile(id), 'utf8'));
  let emb = {};
  try { emb = JSON.parse(fs.readFileSync(embFile(id), 'utf8')); } catch (e) { emb = {}; }
  return { project: p, emb };
}
function saveProject(id, json) { atomicWrite(projFile(id), json); return true; }
function saveEmb(id, json) { atomicWrite(embFile(id), json); return true; }
function deleteProject(id) {
  for (const f of [projFile(id), embFile(id)]) { try { fs.unlinkSync(f); } catch (e) { /* none */ } }
  try { fs.rmSync(path.join(getSettings().cacheDir, safeId(id)), { recursive: true, force: true }); } catch (e) { /* none */ }
  return true;
}

function cacheDir(projectId) { return path.join(getSettings().cacheDir, safeId(projectId)); }
function dirSize(d) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    }
  } catch (e) { /* missing */ }
  return n;
}
function cacheSize() { return dirSize(getSettings().cacheDir); }
function clearCache() { const d = getSettings().cacheDir; fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); return true; }

module.exports = { init, getSettings, setSettings, resetSettings, listProjects, loadProject, saveProject, saveEmb, deleteProject, cacheDir, cacheSize, clearCache, atomicWrite };
