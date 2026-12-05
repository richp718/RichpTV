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
async function download(feed, exePath, onProgress) {
  const dir = path.dirname(exePath);
  if (!canWrite(dir)) throw new Error('The folder with the portable app is read-only, so it cannot replace itself.');
  const tmp = path.join(dir, 'CullStudioPro-Portable.update.exe.part'), out = path.join(dir, 'CullStudioPro-Portable.update.exe');
  const r = await fetch(BASE + encodeURIComponent(feed.file), { headers: { 'user-agent': 'CullStudioPro' } });
  if (!r.ok || !r.body) throw new Error('Download failed (HTTP ' + r.status + ')');
  const hash = crypto.createHash('sha512'), ws = fs.createWriteStream(tmp);
  let got = 0, last = -1;
  try {
    for await (const chunk of r.body) {
      const b = Buffer.from(chunk); hash.update(b); got += b.length;
      if (!ws.write(b)) await new Promise(res => ws.once('drain', res));
      const p = Math.floor(got * 100 / feed.size); if (p !== last) { last = p; onProgress(Math.min(100, p)); }
    }
    await new Promise((res, rej) => ws.end(err => err ? rej(err) : res()));
  } catch (e) { ws.destroy(); fs.rmSync(tmp, { force: true }); throw e; }
  if (got !== feed.size || hash.digest('base64') !== feed.sha512) { fs.rmSync(tmp, { force: true }); throw new Error('The download was damaged (checksum mismatch). Try again.'); }
  fs.rmSync(out, { force: true }); fs.renameSync(tmp, out);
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
