// Pre-cull setup: a new album waits while you pick culling mode, profile, keep and fine-tune in the right panel, then Start Cull (top bar) runs it.
// node test/e2e-setup.js <photo folder> <out dir>
const { _electron: electron } = require('playwright'); const path = require('path'), fs = require('fs');
const [demo0, outDir] = process.argv.slice(2); const shots = path.resolve(outDir), ud = path.join(shots, 'profile'), demo = path.join(shots, 'photos'); fs.mkdirSync(shots, { recursive: true }); fs.cpSync(demo0, demo, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: ud, CSP_DEFAULT_UI: 'pro' } });
  const w = await app.firstWindow(); await w.setViewportSize({ width: 1600, height: 1000 }); const errs = []; w.on('pageerror', e => errs.push(e.message));
  for (let i = 0; i < 40 && !(await w.evaluate(() => !!window.__cull)); i++) await w.waitForTimeout(500);
  await w.keyboard.press('Escape');
  await w.evaluate(() => { const b = document.querySelector('#uiMode button[data-mode=pro]'); b && b.click(); });
  await w.waitForTimeout(500); await w.keyboard.press('Escape');
  await w.evaluate(d => window.__cull.createProject([d], 'Setup test', { setup: true }), demo);
  await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(2500);
  const st0 = await w.evaluate(() => { const S = window.__cull.S; return { n: S.items.length, a: S.items.filter(i => i.a).length, run: S.run.active }; });
  ok(`photos are found but not culled yet (${st0.n} found, ${st0.a} analysed)`, st0.n > 0 && st0.a === 0 && !st0.run);
  ok('Start Cull button is at the top', await w.locator('#status #sStart').isVisible());
  ok('culling mode, profile, keep and fine-tune stay in the right panel', await w.locator('#modeBtn').isVisible() && await w.locator('#profSel').isVisible() && await w.locator('#rProject [data-pref]').count() === 3 && await w.locator('[data-sens]').count() === 3);
  ok('the top bar has only Start Cull (no second set of options)', await w.locator('#status select').count() === 0 && await w.locator('#status input').count() === 0);
  await w.screenshot({ path: shots + '/setup-pro.png' });
  await w.locator('#modeBtn').click(); await w.locator('#rProject [data-mode=manual]').click(); await w.waitForTimeout(300);
  const profs = await w.locator('#profSel option').evaluateAll(o => o.map(x => x.value)); await w.locator('#profSel').selectOption(profs[profs.length - 1]); await w.waitForTimeout(300);
  await w.locator('#rProject [data-pref=strict]').click(); await w.waitForTimeout(300);
  await w.locator('[data-sens=focus]').fill('80'); await w.locator('[data-sens=focus]').dispatchEvent('change');
  await w.waitForTimeout(3000);
  ok('nothing starts while choosing', await w.evaluate(() => window.__cull.S.items.every(i => !i.a)));
  await w.evaluate(() => window.__cull.save(true)); // saved and reopened: still waiting
  await w.locator('#sStart').click();
  for (let t = 0; t < 240; t++) { await w.waitForTimeout(500); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.every(x => x.a || x.err); })) break; }
  const p = await w.evaluate(() => { const p = window.__cull.S.project; return { mode: p.mode, prof: p.profileId, pref: p.preference, focus: (p.sens || {}).focus, waiting: !!p.waiting, done: window.__cull.S.items.filter(i => i.a || i.err).length }; });
  ok(`Start Cull culls every photo (${p.done} of ${st0.n})`, p.done === st0.n && !p.waiting);
  ok(`your choices are used: ${JSON.stringify(p)}`, p.mode === 'manual' && p.prof === profs[profs.length - 1] && p.pref === 'strict' && p.focus === 80);
  ok('options still in the right panel after Start Cull', await w.locator('#modeBtn').isVisible());
  ok('the top bar shows the result again', await w.locator('#status #sReview').isVisible() && !(await w.locator('#sStart').count()));
  await w.screenshot({ path: shots + '/setup-done.png' });
  ok('no page errors ' + JSON.stringify(errs), !errs.length);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
