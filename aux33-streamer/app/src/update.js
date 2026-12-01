// The "Update" button: downloads the newest AUX33 code from GitHub into /data/app-code and restarts.
// Settings, stream keys and recordings are not touched.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { log } from './log.js';

const run = promisify(execFile);
const REPO = process.env.AUX33_REPO || 'richp718/RichpTV';
const BRANCHES = (process.env.AUX33_BRANCHES || 'main,claude/new-session-vhavih').split(',');
const codeDir = path.join(config.dataDir, 'app-code');
const versionFile = path.join(codeDir, 'VERSION.json');
const here = path.dirname(fileURLToPath(import.meta.url));
const gh = (p) => fetch('https://api.github.com' + p, { headers: { 'User-Agent': 'aux33-streamer', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });

let cache = null; // { at, latest }

export function installed() {
  // downloaded code (quick update) keeps VERSION.json next to it; a full update writes it into src/
  const file = here.startsWith(codeDir) ? versionFile : path.join(here, 'VERSION.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// ---------- full updates (new parts, not just the control page) ----------
// Needs the NAS/server's Docker shared with the app (docker.sock) and the project folder's real path.
const SOCK = '/var/run/docker.sock';
const hostDir = process.env.HOST_PROJECT_DIR || '';
export const canFullUpdate = () => !!hostDir && fs.existsSync(SOCK);
const fullLog = path.join(config.dataDir, 'update-log.txt');

function docker(method, p, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCK, path: p, method, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; });
      res.on('end', () => (res.statusCode < 300 ? resolve(d ? (() => { try { return JSON.parse(d); } catch { return d; } })() : null) : reject(new Error(`Docker ${res.statusCode}: ${d.slice(0, 200)}`))));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

// Does going from the installed version to the newest one change more than the control page code?
async function needsFull(cur, lat) {
  if (!cur) return true;
  try {
    const r = await gh(`/repos/${REPO}/compare/${cur.sha}...${lat.sha}`);
    if (!r.ok) return true;
    const j = await r.json();
    return (j.files || []).some((f) => f.filename.startsWith('aux33-streamer/')
      && !/^aux33-streamer\/app\/(src|public)\//.test(f.filename) && !f.filename.endsWith('.md'));
  } catch { return true; }
}

// Start a small helper container that runs the full updater (it rebuilds and restarts AUX33, us included).
export async function startFull() {
  const image = 'docker:27-cli';
  await docker('POST', `/images/create?fromImage=docker&tag=27-cli`);
  try { await docker('DELETE', '/containers/aux33-updater?force=true'); } catch { /* none */ }
  const c = await docker('POST', '/containers/create?name=aux33-updater', {
    Image: image,
    Entrypoint: ['sh', '-c'],
    Cmd: [`AUX33_DIR="${hostDir}" DRI_CHECK=/host-dev/dri sh "${hostDir}/synology/update-nas.sh"`],
    HostConfig: {
      AutoRemove: true,
      Binds: [`${hostDir}:${hostDir}`, `${SOCK}:${SOCK}`, '/dev:/host-dev:ro'],
    },
  });
  await docker('POST', `/containers/${c.Id}/start`);
}

export function fullLogTail() {
  try { return fs.readFileSync(fullLog, 'utf8').trim().split('\n').slice(-6).join('\n'); } catch { return ''; }
}

// Newest change to the AUX33 app on GitHub (main once it is merged, otherwise the work branch).
export async function latest(force = false) {
  if (!force && cache && Date.now() - cache.at < 10 * 60_000) return cache.latest;
  let best = null;
  for (const branch of BRANCHES) {
    try {
      const r = await gh(`/repos/${REPO}/commits?sha=${encodeURIComponent(branch)}&path=aux33-streamer/app&per_page=1`);
      if (!r.ok) continue;
      const [c] = await r.json();
      if (!c) continue;
      const item = { branch, sha: c.sha, date: c.commit.committer.date, message: c.commit.message.split('\n')[0] };
      if (!best || item.date > best.date) best = item;
    } catch { /* offline */ }
  }
  cache = { at: Date.now(), latest: best };
  return best;
}

export async function check() {
  const cur = installed();
  const lat = await latest();
  const available = !!lat && (!cur || cur.sha !== lat.sha);
  const full = available ? await needsFull(cur, lat) : false;
  return { current: cur, latest: lat, available, full, canFull: canFullUpdate(), lastLog: fullLogTail() };
}

// The Update button: quick update when only the control page changed, otherwise the full one.
export async function update() {
  const c = await check();
  if (!c.available) return { mode: 'none' };
  if (c.full && canFullUpdate()) { await startFull(); return { mode: 'full', ...c.latest }; }
  const r = await apply();
  return { mode: 'quick', ...r, needsFull: c.full };
}

export async function apply() {
  const lat = await latest(true);
  if (!lat) throw new Error('Could not reach GitHub. Check the internet connection.');
  const tmp = path.join(config.dataDir, '.update');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const tarFile = path.join(tmp, 'code.tar.gz');
  const r = await fetch(`https://codeload.github.com/${REPO}/tar.gz/${lat.sha}`, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error('Download failed (' + r.status + ').');
  fs.writeFileSync(tarFile, Buffer.from(await r.arrayBuffer()));
  const out = path.join(tmp, 'app');
  fs.mkdirSync(out);
  await run('tar', ['-xzf', tarFile, '-C', out, '--strip-components=3', '--wildcards', '*/aux33-streamer/app/*']);
  // sanity check before switching over
  const srcDir = path.join(out, 'src');
  if (!fs.existsSync(path.join(srcDir, 'server.js'))) throw new Error('The download looked wrong; nothing was changed.');
  for (const f of fs.readdirSync(srcDir).filter((x) => x.endsWith('.js'))) {
    await run(process.execPath, ['--check', path.join(srcDir, f)]);
  }
  // Does the new version need new system software (a rebuild in Container Manager)?
  let needsRebuild = false;
  try { needsRebuild = fs.readFileSync(path.join(out, 'Dockerfile'), 'utf8') !== fs.readFileSync('/app/Dockerfile', 'utf8'); } catch { /* unknown */ }
  fs.writeFileSync(path.join(out, 'VERSION.json'), JSON.stringify({ ...lat, installedAt: Date.now() }, null, 2));
  const old = codeDir + '.old';
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(codeDir)) fs.renameSync(codeDir, old);
  fs.renameSync(out, codeDir);
  fs.rmSync(tmp, { recursive: true, force: true });
  log(`updated to ${lat.sha.slice(0, 7)}: ${lat.message} — restarting`);
  return { ...lat, needsRebuild };
}
