// Cull page export: one Export button (right panel) and the sidebar Export both open the export
// window with Send to Lightroom; the window offers Selected / Selected + Maybe / highlighted photos.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 }); await w.waitForTimeout(1200);
  await w.evaluate(d => window.__cull.createProject([d], 'Export test'), shoot);
  for (let t = 0; t < 300; t++) { await w.waitForTimeout(700); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(500);
  ok('old "Export to Lightroom" sidecar button is gone from the cull page', await w.locator('#xmpBtn').count() === 0);
  ok('right panel has one Export Selected button', await w.locator('#expOpen').isVisible());
  await w.screenshot({ path: path.join(outDir, 'panel.png') });
  await w.locator('#expOpen').click(); await w.waitForTimeout(500);
  ok('it opens the export window with Send to Lightroom', await w.locator('#eSend').isVisible());
  const opts = await w.locator('#eWhich option').allTextContents();
  ok('photo choices: ' + opts.join(' | '), /^Selected photos \(\d+\)$/.test(opts[0]));
  const t1 = await w.locator('#eTitle').textContent();
  ok('title: ' + t1, /^Export \d+ selected photos?$/.test(t1));
  await w.screenshot({ path: path.join(outDir, 'window.png') });
  await w.keyboard.press('Escape'); await w.waitForTimeout(300);
  ok('Escape closes it', await w.locator('#eSend').count() === 0);
  // sidebar Export
  await w.locator('#snav [data-cat=export]').click(); await w.waitForTimeout(500);
  ok('sidebar Export opens the same window', await w.locator('#eSend').isVisible());
  await w.keyboard.press('Escape'); await w.waitForTimeout(300);
  // highlight 3 photos with Ctrl-click, then export only those
  await w.locator('#cells [data-i="0"] .im').click(); await w.locator('#cells [data-i="1"] .im').click({ modifiers: ['ControlOrMeta'] }); await w.locator('#cells [data-i="2"] .im').click({ modifiers: ['ControlOrMeta'] });
  await w.locator('#expOpen').click(); await w.waitForTimeout(500);
  const o2 = await w.locator('#eWhich option').allTextContents();
  ok('highlighted photos offered: ' + o2.join(' | '), o2.some(o => /^Photos I highlighted .*\(3\)$/.test(o)));
  await w.locator('#eWhich').selectOption('hl'); await w.waitForTimeout(200);
  ok('title follows the choice: ' + await w.locator('#eTitle').textContent(), await w.locator('#eTitle').textContent() === 'Export 3 highlighted photos');
  await w.keyboard.press('Escape');
  // "More export options" page uses Selected wording
  await w.evaluate(() => window.__cull.showPage('export')); await w.waitForTimeout(400);
  const scope = await w.locator('#cScope option:checked').textContent();
  ok('copy page default: ' + scope, /^Selected photos/.test(scope));
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
