// Tester version: TESTER badge, countdown in the last week, and after the last day (Jan 2 2027)
// new albums / culling stop while existing albums still open. Runs the source with a fixed date.
// node test/e2e-tester.js <photo folder> <out dir>
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const [shoot, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
const ud = path.resolve(outDir, 'profile');
const launch = now => electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: ud, CSP_DEFAULT_UI: 'pro', CSP_EDITION: 'tester', CSP_NOW: now } });
const badge = w => w.evaluate(() => { const b = document.querySelector('#testerBadge'); return b && !b.hidden ? b.textContent : null; });
(async () => {
  let app = await launch('2026-12-10T10:00:00'); let w = await app.firstWindow(); await w.setViewportSize({ width: 1600, height: 940 }); await w.waitForTimeout(1500);
  ok('TESTER shows in the title bar: ' + await badge(w), await badge(w) === 'TESTER');
  ok('no message while there is time left', !await w.locator('#modal:not([hidden])').count());
  await w.evaluate(d => window.__cull.createProject([d], 'Tester album'), shoot);
  for (let t = 0; t < 200; t++) { await w.waitForTimeout(500); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  const n = await w.evaluate(() => window.__cull.S.items.filter(x => x.a).length);
  ok(`culling works before the end date (${n} photos)`, n > 0);
  await w.evaluate(() => window.__cull.save()); await app.close();

  app = await launch('2026-12-30T12:00:00'); w = await app.firstWindow(); await w.waitForTimeout(1500);
  ok('countdown in the last week: ' + await badge(w), await badge(w) === 'TESTER · 4 days left');
  await app.close();
  app = await launch('2027-01-02T23:30:00'); w = await app.firstWindow(); await w.waitForTimeout(1500);
  ok('still works late on Jan 2: ' + await badge(w), await badge(w) === 'TESTER · last day');
  await app.close();

  app = await launch('2027-01-03T00:30:00'); w = await app.firstWindow(); await w.setViewportSize({ width: 1600, height: 940 }); await w.waitForTimeout(2000);
  ok('after Jan 2: ' + await badge(w), await badge(w) === 'TESTER · ENDED');
  const msg = await w.locator('#mbox').textContent().catch(() => '');
  ok('it explains that the tester period has ended', /tester period has ended/.test(msg) && /January 2, 2027/.test(msg));
  await w.screenshot({ path: path.join(outDir, 'tester-ended.png') });
  await w.locator('#mbox [data-a=ok]').click();
  ok('the album made earlier still opens', await w.evaluate(() => window.__cull.S.project && window.__cull.S.project.name) === 'Tester album' && await w.evaluate(() => window.__cull.S.items.filter(x => x.a).length) === n);
  const before = await w.evaluate(async () => (await window.api.projects.list()).length);
  await w.evaluate(d => window.__cull.createProject([d], 'Too late'), shoot); await w.waitForTimeout(800);
  ok('no new albums after the end', await w.evaluate(async () => (await window.api.projects.list()).length) === before && /tester period has ended/.test(await w.locator('#mbox').textContent()));
  await w.keyboard.press('Escape');
  await w.evaluate(() => window.__cull.createVideoAlbum(['/'], 'Too late video')); await w.waitForTimeout(800);
  ok('no new video albums either', await w.evaluate(async () => (await window.api.projects.list()).length) === before);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
