// Starts the built app (not the source) and checks it opens, finds its own bundled ffmpeg and shows the
// welcome screen on a fresh profile. Used by the Mac CI job, where no person can click through it.
// node test/packaged-smoke.js <path to the app's executable> <out dir>
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), os = require('os');
const [exe, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-smoke-'));
  const env = { ...process.env, CSP_USER_DATA: ud }; delete env.CSP_FFMPEG_DIR; delete env.CSP_DEFAULT_UI;
  const app = await electron.launch({ executablePath: exe, env, args: process.platform === 'linux' ? ['--no-sandbox'] : [] });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.waitForTimeout(3000);
  ok('window opens: ' + await w.title(), /Cull Studio Pro/.test(await w.title()));
  ok('packaged (not running from source)', await app.evaluate(({ app }) => app.isPackaged));
  const lic = await w.evaluate(() => window.api.license());
  ok('published app is the tester version: ' + JSON.stringify(lic), lic.tester && lic.lastDay === '2027-01-02');
  ok('TESTER shows in the title bar: ' + await w.locator('#testerBadge').textContent(), await w.locator('#testerBadge').isVisible());
  if (lic.expired) { ok('after the tester period: the message instead of the welcome screen', /tester period has ended/.test(await w.locator('#mbox').textContent())); await w.screenshot({ path: path.join(outDir, 'packaged-ended.png') }); await app.close(); return; }
  ok('welcome screen on a fresh install', await w.locator('#welcome').isVisible());
  await w.screenshot({ path: path.join(outDir, 'packaged-welcome.png') });
  const v = await w.evaluate(() => window.api.video.available());
  ok('bundled ffmpeg found and runs: ' + JSON.stringify(v), v.ok && v.bundled);
  await w.locator('#welcome #wPro').click(); await w.waitForTimeout(800);
  ok('feedback button present', await w.locator('#fbBtn').isVisible());
  if (process.platform === 'darwin') ok('Mac window buttons in place of ours', await w.evaluate(() => document.documentElement.classList.contains('mac') && getComputedStyle(document.querySelector('.winctl')).display === 'none'));
  await w.screenshot({ path: path.join(outDir, 'packaged-home.png') });
  ok('no page errors ' + JSON.stringify(errs), !errs.length);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
