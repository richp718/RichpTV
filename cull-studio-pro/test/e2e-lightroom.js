// "Send to Lightroom Classic" with a stand-in for Lightroom.exe that records how it was started.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
(async () => {
  const fake = path.join(outDir, 'Lightroom.sh'), log = path.join(outDir, 'lr-args.txt');
  fs.writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\n`); fs.chmodSync(fake, 0o755);
  const before = {}; for (const f of fs.readdirSync(shoot)) if (fs.statSync(path.join(shoot, f)).isFile()) before[f] = sha(path.join(shoot, f));
  const ud = path.join(outDir, 'userdata'); fs.mkdirSync(ud, { recursive: true });
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: ud } });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 }); await w.waitForTimeout(1200);
  await w.evaluate(async ([fake, base]) => { window.__cull.S.settings = await window.api.settings.set({ lrPath: fake, lrDir: base }); }, [fake, path.join(outDir, 'lr')]);
  await w.evaluate(d => window.__cull.createProject([d], 'Smith / Jones: Wedding'), shoot);
  for (let t = 0; t < 300; t++) { await w.waitForTimeout(700); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  await w.evaluate(() => { const c = window.__cull; c.S.project.mode = 'auto'; c.rescore(); c.refresh(); });
  // one photo gets 4 stars from the photographer
  const picked = await w.evaluate(() => { const S = window.__cull.S; const it = S.items.find(i => i.flag === 1 && i.files.some(f => /\.nef$/i.test(f.path))); it.stars = 4; return { n: S.items.filter(i => i.flag === 1).length, name: it.files[0].path.split(/[\\/]/).pop() }; });
  await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(300);
  await w.evaluate(() => document.querySelector('#sExport') ? document.querySelector('#sExport').click() : null); await w.waitForTimeout(400);
  if (!await w.locator('#eSend').isVisible()) { await w.evaluate(() => window.__cull.showPage('home')); await w.waitForTimeout(400); await w.locator('[data-qa="export"]').click(); await w.waitForTimeout(400); }
  ok('export window shows "Send to Lightroom Classic"', await w.locator('#eSend').isVisible());
  await w.waitForTimeout(400);
  ok('it shows where the photos go: ' + await w.locator('#eLrWhere').textContent(), /new folder inside/.test(await w.locator('#eLrWhere').textContent()));
  await w.screenshot({ path: path.join(outDir, 'lr-window.png') });
  await w.locator('#eSend').click();
  for (let t = 0; t < 60 && !fs.existsSync(log); t++) await w.waitForTimeout(500);
  await w.waitForTimeout(500);
  const msg = await w.locator('#eOut').textContent();
  ok('result: ' + msg.slice(0, 120), /Lightroom Classic is opening/.test(msg));
  const args = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  ok('Lightroom was started with one folder: ' + args.join(' | '), args.length === 1 && fs.statSync(args[0]).isDirectory());
  const dest = args[0] || '';
  ok('folder named after the album, without unsafe characters: ' + path.basename(dest), /^Smith Jones Wedding \d{4}-\d\d-\d\d \d{4}$/.test(path.basename(dest)));
  const files = dest ? fs.readdirSync(dest) : [];
  const photos = files.filter(f => !/\.xmp$/i.test(f));
  ok(`${photos.length} photo files copied for ${picked.n} picks (RAW+JPEG pairs count twice)`, photos.length >= picked.n);
  const side = path.join(dest, picked.name.replace(/\.[^.]+$/, '.xmp'));
  const x = fs.existsSync(side) ? fs.readFileSync(side, 'utf8') : '';
  ok('the 4-star RAW has a sidecar with its rating', /xmp:Rating(="|>)4/.test(x));
  ok('and its pick label', /xmp:Label(="|>)[A-Za-z]+/.test(x));
  const after = {}; for (const f of fs.readdirSync(shoot)) if (fs.statSync(path.join(shoot, f)).isFile()) after[f] = sha(path.join(shoot, f));
  ok('originals unchanged', JSON.stringify(before) === JSON.stringify(after));
  // Lightroom missing: a clear message and a way to point at it
  await w.evaluate(async () => { window.__cull.S.settings = await window.api.settings.set({ lrPath: '/nonexistent/Lightroom.exe' }); });
  const f = await w.evaluate(() => window.api.lr.find());
  ok('when Lightroom is not installed, find() says so', f.exe === null);
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
