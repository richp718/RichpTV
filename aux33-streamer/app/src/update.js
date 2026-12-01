// The "Update" button: downloads the newest AUX33 code from GitHub into /data/app-code and restarts.
// Settings, stream keys and recordings are not touched.
import fs from 'node:fs';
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
  // only meaningful when we are running the downloaded code
  if (!here.startsWith(codeDir)) return null;
  try { return JSON.parse(fs.readFileSync(versionFile, 'utf8')); } catch { return null; }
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
  return { current: cur, latest: lat, available: !!lat && (!cur || cur.sha !== lat.sha) };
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
