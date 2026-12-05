// Windows-only check of the portable self-update swap: the batch file must wait while the target is
// locked, then replace it, with a path containing spaces and brackets. Run by the Windows CI job.
const fs = require('fs'), path = require('path'), os = require('os');
const { swapLater, parseYml } = require('../src/main/portable-update');
let ran = 0;
const ok = (n, c) => { ran++; console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
// Every check must run: a silent early exit counts as a failure.
process.on('exit', () => { if (process.platform === 'win32' && ran < 6) { console.log(`FAIL only ${ran} of 6 checks ran`); process.exitCode = 1; } });
ok('portable.yml parses', JSON.stringify(parseYml("version: 0.9.12\npath: CullStudioPro-Portable.exe\nsha512: abc+/=\nsize: 123\n")) === JSON.stringify({ version: '0.9.12', size: 123, sha512: 'abc+/=', file: 'CullStudioPro-Portable.exe' }));
if (process.platform !== 'win32') { console.log('skip  swap test (Windows only)'); process.exit(); }
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cull swap (test) '));
  const dst = path.join(dir, 'Cull Studio Pro.exe'), src = path.join(dir, 'CullStudioPro-Portable.update.exe');
  fs.writeFileSync(dst, 'old'); fs.writeFileSync(src, 'new');
  // Hold the target open with exclusive sharing (like a running exe) for 3 s
  const { spawn } = require('child_process');
  const locker = spawn('powershell', ['-NoProfile', '-Command', `$f=[System.IO.File]::Open('${dst.replace(/'/g, "''")}','Open','Read','None'); Start-Sleep -Seconds 4; $f.Close()`], { stdio: 'ignore' });
  const lockerDone = new Promise(r => locker.on('exit', r));
  // wait until PowerShell really holds the file (opening it ourselves fails with EBUSY then)
  let locked = false;
  for (let i = 0; i < 300 && !locked; i++) { try { fs.closeSync(fs.openSync(dst, 'r+')); await new Promise(r => setTimeout(r, 100)); } catch { locked = true; } }
  ok('test file is locked like a running exe', locked);
  console.log('swapping…');
  const t0 = Date.now();
  const code = await swapLater(src, dst, { run: false, wait: true });
  const waited = Date.now() - t0;
  await lockerDone;
  ok(`swap exit code 0 (got ${code})`, code === 0);
  ok(`waited for the lock (${waited} ms)`, waited > 800);
  ok('target replaced', fs.readFileSync(dst, 'utf8') === 'new');
  ok('downloaded file moved away', !fs.existsSync(src));
})().catch(e => { console.error(e); process.exit(1); });
