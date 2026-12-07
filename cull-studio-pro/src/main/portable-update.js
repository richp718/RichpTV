// Self-update for the portable .exe (electron-updater only handles the installed app).
// 1. portable.yml on the release says the newest version, its size and SHA-512.
// 2. The new exe is downloaded next to the running one and checked against that hash.
// 3. On "Restart to update" a small batch file waits until the running exe is unlocked,
//    moves the new file over it and starts it again. If anything fails the old exe is untouched.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const { spawn } = require('child_process');
const BASE = 'https://github.com/richp718/RichpTV/releases/download/cull-studio-latest/';

function parseYml(t) {
  const g = k => ((t.match(new RegExp('^' + k + ':\\s*[\'"]?([^\'"\\r\\n]+)', 'm')) || [])[1] || '').trim();
  return { version: g('version'), size: +g('size') || 0, sha512: g('sha512'), file: g('path') || 'CullStudioPro-Portable.exe' };
}
async function latest() {
  const r = await fetch(BASE + 'portable.yml', { headers: { 'user-agent': 'CullStudioPro' } });
  if (!r.ok) throw new Error(r.status === 404 ? 'no-portable-feed' : 'HTTP ' + r.status);
  const y = parseYml(await r.text());
  if (!y.version || !y.sha512 || !y.size) throw new Error('no-portable-feed');
  return y;
}
function canWrite(dir) { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } }

// Download to <exe folder>\CullStudioPro-Portable.update.exe; resolves with that path once the hash matches.
// Big file over home internet: a dropped or stalled connection resumes where it stopped (HTTP Range),
// up to 8 tries, and a half-finished .part from an earlier run of the app is picked up again.
const STALL_MS = 45000, TRIES = 8;
async function sha512File(p) {
  const h = crypto.createHash('sha512');
  for await (const c of fs.createReadStream(p)) h.update(c);
  return h.digest('base64');
}
async function download(feed, exePath, onProgress, opts = {}) {
  const base = opts.base || BASE, wait = opts.retryWait ?? 3000, stallMs = opts.stallMs || STALL_MS;
  const dir = path.dirname(exePath);
  if (!canWrite(dir)) throw new Error('The folder with the portable app is read-only, so it cannot replace itself.');
  const tmp = path.join(dir, 'CullStudioPro-Portable.update.exe.part'), out = path.join(dir, 'CullStudioPro-Portable.update.exe');
  const info = tmp + '.json'; // which version the .part belongs to
  let same = false;
  try { const j = JSON.parse(fs.readFileSync(info, 'utf8')); same = j.sha512 === feed.sha512 && j.size === feed.size; } catch { same = false; }
  if (!same) { fs.rmSync(tmp, { force: true }); fs.writeFileSync(info, JSON.stringify({ version: feed.version, sha512: feed.sha512, size: feed.size })); }
  if (fs.existsSync(out)) { // already downloaded earlier and complete?
    try { if (fs.statSync(out).size === feed.size && await sha512File(out) === feed.sha512) { fs.rmSync(info, { force: true }); onProgress(100); return out; } } catch { /* download again */ }
    fs.rmSync(out, { force: true });
  }
  let last = -1, lastErr = null;
  const report = got => { const p = Math.min(100, Math.floor(got * 100 / feed.size)); if (p !== last) { last = p; onProgress(p); } };
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    let got = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
    if (got > feed.size) { fs.rmSync(tmp, { force: true }); got = 0; }
    report(got);
    if (got === feed.size) break;
    const ac = new AbortController(); let stall = setTimeout(() => ac.abort(), stallMs);
    let ws = null;
    try {
      const headers = { 'user-agent': 'CullStudioPro', ...(got ? { range: `bytes=${got}-` } : {}) };
      const r = await fetch(base + encodeURIComponent(feed.file), { headers, signal: ac.signal });
      if (!r.ok || !r.body) throw new Error('Download failed (HTTP ' + r.status + ')');
      if (got && r.status !== 206) got = 0; // server ignored the range: start over
      ws = fs.createWriteStream(tmp, { flags: got ? 'a' : 'w' });
      for await (const chunk of r.body) {
        clearTimeout(stall); stall = setTimeout(() => ac.abort(), stallMs);
        const b = Buffer.from(chunk); got += b.length;
        if (!ws.write(b)) await new Promise(res => ws.once('drain', res));
        report(got);
      }
      await new Promise((res, rej) => ws.end(err => err ? rej(err) : res())); ws = null;
      if (got >= feed.size) break;
      throw new Error('connection closed early');
    } catch (e) {
      lastErr = ac.signal.aborted ? new Error('The download stalled') : e;
      if (ws) await new Promise(res => ws.end(res));
    } finally { clearTimeout(stall); }
    if (attempt < TRIES) await new Promise(res => setTimeout(res, wait * Math.min(attempt, 4)));
  }
  const size = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
  if (size !== feed.size) throw new Error(`Download did not finish (${Math.floor(size * 100 / feed.size)}%). ${lastErr ? lastErr.message + '. ' : ''}Click Update to continue where it stopped.`);
  if (await sha512File(tmp) !== feed.sha512) { fs.rmSync(tmp, { force: true }); throw new Error('The download was damaged (checksum mismatch). Click Update to try again.'); }
  fs.rmSync(out, { force: true }); fs.renameSync(tmp, out); fs.rmSync(info, { force: true });
  onProgress(100);
  return out;
}

// Batch file: retry the move for up to ~2 minutes (the old exe stays locked until the app has quit),
// then start the new version. Paths arrive as arguments, so no path is pasted into the script.
const SWAP_CMD = [
  '@echo off',
  'setlocal',
  'set "SRC=%~1"',
  'set "DST=%~2"',
  'for /L %%i in (1,1,120) do (',
  '  move /Y "%SRC%" "%DST%" >nul 2>&1 && goto moved',
  '  ping -n 2 127.0.0.1 >nul',
  ')',
  'exit /b 1',
  ':moved',
  'if "%~3"=="norun" exit /b 0',
  'start "" "%DST%"',
  'exit /b 0',
  ''
].join('\r\n');
function swapLater(src, dst, { run = true, wait = false } = {}) {
  const script = path.join(os.tmpdir(), 'cullstudio-swap-' + process.pid + '.cmd');
  fs.writeFileSync(script, SWAP_CMD);
  // /s keeps the inner quotes, so paths with spaces or brackets survive cmd's parsing.
  const line = `/d /s /c ""${script}" "${src}" "${dst}"${run ? '' : ' norun'}"`;
  const child = spawn(process.env.ComSpec || 'cmd.exe', [line], { detached: !wait, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  if (wait) return new Promise(res => { child.on('error', e => res('spawn error: ' + e.message)); child.on('exit', code => res(code)); });
  child.on('error', () => {});
  child.unref();
  return Promise.resolve(null);
}
module.exports = { latest, download, swapLater, parseYml };
