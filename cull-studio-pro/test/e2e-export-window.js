// Export window: every "Photos to export" choice is in the list, and Copy / Spreadsheet use the chosen photos.
// node test/e2e-export-window.js <photo folder> <out dir>
const { _electron: electron } = require('playwright'); const path = require('path'), fs = require('fs');
const [demo0, outDir] = process.argv.slice(2); const shots = path.resolve(outDir), ud = path.join(shots, 'profile'), out = path.join(shots, 'copies'), demo = path.join(shots, 'photos'); fs.mkdirSync(out, { recursive: true }); fs.cpSync(demo0, demo, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: ud, CSP_DEFAULT_UI: 'simple' } });
  const w = await app.firstWindow(); await w.setViewportSize({ width: 1440, height: 860 }); const errs = []; w.on('pageerror', e => errs.push(e.message));
  for (let i = 0; i < 40 && !(await w.evaluate(() => !!window.__cull)); i++) await w.waitForTimeout(500);
  await w.evaluate(d => window.__cull.createProject([d], 'Export test'), demo);
  for (let t = 0; t < 240; t++) { await w.waitForTimeout(500); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(500);
  await w.locator('#smExport').click(); await w.waitForTimeout(600);
  const optsT = await w.locator('#eWhich option').allTextContents();
  console.log(optsT.join(' | '));
  ok('all choices are in the list (8)', optsT.length === 8);
  await w.locator('#eWhich').click(); await w.waitForTimeout(200);
  await w.screenshot({ path: shots + '/exp-list.png' }); await w.keyboard.press('Escape');
  const counts = await w.evaluate(() => { const S = window.__cull.S; const e = it => it.flag || (it.rec === 'keep' && !it.maybe ? 1 : it.rec === 'reject' && !it.maybe ? -1 : 0); return { all: S.items.length, rej: S.items.filter(it => e(it) === -1).length }; });
  await w.locator('#eWhich').selectOption('rejects'); await w.waitForTimeout(200);
  ok('title follows the choice: ' + await w.locator('#eTitle').textContent(), new RegExp(`Export ${counts.rej} not selected photo`).test(await w.locator('#eTitle').textContent()));
  await app.evaluate(({ dialog }, o) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [o] }); dialog.showSaveDialog = async () => ({ canceled: false, filePath: o + '/report.csv' }); }, out);
  await w.locator('#eCopy').click(); for (let i = 0; i < 40 && !/copied/.test(await w.locator('#eOut').textContent()); i++) await w.waitForTimeout(300);
  const copied = new Set(fs.readdirSync(out).filter(f => !/\.(xmp|csv)$/i.test(f)).map(f => f.replace(/\.[^.]+$/, '').toLowerCase())).size;
  ok(`Copy exports the chosen photos (${copied} of ${counts.rej} not selected)`, copied === counts.rej);
  await w.locator('#eWhich').selectOption('all'); await w.waitForTimeout(200);
  await w.locator('#eCsv').click(); await w.waitForTimeout(1200);
  const rows = fs.readFileSync(out + '/report.csv', 'utf8').trim().split(/\r?\n/).length - 1;
  ok(`Spreadsheet saves straight from the window (${rows} rows of ${counts.all})`, rows === counts.all && /Spreadsheet saved/.test(await w.locator('#eOut').textContent()));
  ok('still open, no trip to another page', await w.locator('#eWhich').isVisible());
  ok('no page errors ' + JSON.stringify(errs), !errs.length);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
