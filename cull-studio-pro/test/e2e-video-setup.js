// Video album setup: clips wait while you pick Keep and fine-tune, Start Cull runs it, options are shown once.
// node test/e2e-video-setup.js <clips folder> <out dir>
const { _electron: electron } = require('playwright'); const path = require('path');
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const [clips, out0] = process.argv.slice(2); const out = path.resolve(out0); require('fs').mkdirSync(out, { recursive: true });
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: out + '/vprof', CSP_DEFAULT_UI: 'video' } });
  const w = await app.firstWindow(); await w.setViewportSize({ width: 1600, height: 1000 }); const errs = []; w.on('pageerror', e => errs.push(e.message));
  for (let i = 0; i < 40 && !(await w.evaluate(() => !!window.__cull)); i++) await w.waitForTimeout(500);
  await w.keyboard.press('Escape');
  await w.evaluate(() => { const b = document.querySelector('#uiMode button[data-mode=video]'); b && b.click(); }); await w.waitForTimeout(600); await w.keyboard.press('Escape');
  await w.evaluate(d => window.__cull.createVideoAlbum([d], 'Clips', { setup: true }), clips);
  await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(3000);
  ok('clips wait for Start Cull', await w.evaluate(() => window.__cull.VS.clips.length > 0 && window.__cull.VS.clips.every(c => !c.a) && !window.__cull.VS.run.active));
  ok('fine-tune stays in the right panel', await w.locator('.vcard.fine').count() === 1);
  ok('Start Cull shown', await w.locator('#vStart').isVisible());
  await w.screenshot({ path: out + '/vsetup.png' });
  await w.locator('[data-vkeep=strict]').click(); await w.locator('[data-vsens=shake]').fill('80');
  await w.locator('#vStart').click();
  for (let t = 0; t < 120; t++) { await w.waitForTimeout(500); if (await w.evaluate(() => window.__cull.VS.clips.every(c => c.a || c.err) && !window.__cull.VS.run.active)) break; }
  const a = await w.evaluate(() => ({ n: window.__cull.VS.clips.length, done: window.__cull.VS.clips.filter(c => c.a || c.err).length, pref: window.__cull.VS.album.preference, shake: window.__cull.VS.album.sens.shake, waiting: !!window.__cull.VS.album.waiting }));
  ok('culled with your choices ' + JSON.stringify(a), a.done === a.n && a.pref === 'strict' && a.shake === 80 && !a.waiting);
  ok('fine-tune still in the right panel after Start', await w.locator('.vcard.fine').count() === 1 && await w.locator('#vStart').count() === 0);
  ok('no page errors ' + JSON.stringify(errs), !errs.length);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
