// End-to-end smoke test: launches the real Electron app headless (xvfb), creates a project
// from a fixture folder, waits for analysis, exercises views and exports, restarts.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
const userData = path.join(outDir, 'userdata');
fs.mkdirSync(outDir, { recursive: true });
const hashAll = d => { const h = {}; const walk = p => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) walk(f); else if (!/\.xmp$/i.test(f)) h[f] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } }; walk(d); return h; };
const before = hashAll(shoot);
const launch = () => electron.launch({ executablePath: require('electron'), args: [ROOT, '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: userData } });
const shot = (w, n) => w.screenshot({ path: path.join(outDir, n + '.png') });
(async () => {
  let app = await launch();
  let w = await app.firstWindow();
  const errs = []; w.on('pageerror', e => errs.push(e.message)); w.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await w.setViewportSize({ width: 1672, height: 941 });
  await w.waitForTimeout(1500);
  await shot(w, '01-empty');
  const t0 = Date.now();
  await w.evaluate(([d]) => window.__cull.createProject([d], 'Johnson Wedding'), [shoot]);
  for (;;) {
    await w.waitForTimeout(1000);
    const s = await w.evaluate(() => { const S = window.__cull.S; return { active: S.run.active, n: S.items.length, a: S.items.filter(i => i.a).length, e: S.items.filter(i => i.err).length, ml: S.ml.backend }; });
    if (!s.active && s.n && s.a + s.e >= s.n) { console.log('analysis done', s, ((Date.now() - t0) / 1000).toFixed(1) + 's'); break; }
    if (Date.now() - t0 > 30 * 60000) { console.log('TIMEOUT', s); break; }
  }
  await w.waitForTimeout(800);
  await shot(w, '02-grid');
  const report = await w.evaluate(() => {
    const S = window.__cull.S;
    return S.items.map(i => ({ n: i.files.map(f => f.path.split('/').slice(-2).join('/')).join('+'), src: i.a && i.a.src, wh: i.a && i.a.w + 'x' + i.a.h, err: i.err, faces: i.a && i.a.faces && i.a.faces.length, blink: i.a && i.a.faces && i.a.faces.map(f => [f.bl, f.br].join('/')).join(' '), sharp: i.a && i.a.sharp, ratio: i._ratio && +i._ratio.toFixed(2), coh: i.a && i.a.coh, clip: i.a && [i.a.clipHi, i.a.p50, i.a.p95].join('/'), g: i.g ? i.gKind + i.g + ':' + i.gRank + '/' + i.gSize : '', score: i.score, rec: i.rec, conf: i.conf, why: (i.reasons || []).map(r => r.t).join('; '), cam: i.meta && i.meta.camera, iso: i.meta && i.meta.iso, ms: i.a && i.a.ms }));
  });
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  // Photo panel, list, loupe, compare
  await w.click('.rtabs [data-rt=photo]'); await w.waitForTimeout(600); await shot(w, '03-photo-panel');
  await w.click('#vList'); await w.waitForTimeout(400); await shot(w, '04-list'); await w.click('#vGrid');
  await w.keyboard.press('Space'); await w.waitForTimeout(1500); await shot(w, '05-loupe');
  await w.keyboard.press('z'); await w.keyboard.press('z'); await w.waitForTimeout(500); await shot(w, '06-loupe-100');
  await w.keyboard.press('Escape'); await w.waitForTimeout(300);
  await w.evaluate(() => window.__cull.setCat('dups')); await w.waitForTimeout(400); await shot(w, '07-dups');
  await w.click('#grpGo'); await w.waitForTimeout(2000); await shot(w, '08-compare');
  await w.keyboard.press('Escape');
  await w.evaluate(() => window.__cull.setCat('all'));
  // Keyboard culling
  await w.keyboard.press('ArrowRight'); await w.keyboard.press('p'); await w.keyboard.press('3'); await w.keyboard.press('x'); await w.keyboard.press('Control+z');
  const kb = await w.evaluate(() => { const S = window.__cull.S; return S.view.slice(0, 4).map(i => [i.name, i.flag, i.flagSource, i.stars]); });
  console.log('keyboard', JSON.stringify(kb), 'undo stack', await w.evaluate(() => window.__cull.S.undo.length));
  for (const p of ['home', 'profiles', 'settings', 'help']) { await w.click(`#tabs [data-page=${p}]`); await w.waitForTimeout(700); await shot(w, '09-' + p); }
  await w.click('#tabs [data-page=cull]');
  await w.click('#snav [data-cat=export]'); await w.waitForTimeout(500); await shot(w, '10-export'); await w.keyboard.press('Escape'); await w.evaluate(() => window.__cull.showPage('export')); await w.waitForTimeout(300);
  // Switch to automatic mode, then export sidecars and copies through the same API the UI uses
  await w.evaluate(() => { const c = window.__cull; c.S.project.mode = 'auto'; c.rescore(); c.refresh(); });
  const ex = await w.evaluate(async dest => {
    const S = window.__cull.S;
    const wire = it => ({ files: it.files.map(f => ({ path: f.path, root: f.root })), flag: it.flag, stars: it.stars, label: it.label });
    const flagged = S.items.filter(i => i.flag || i.stars);
    const x = await window.api.exportXmp(flagged.map(wire), S.settings.xmp);
    const c = await window.api.exportCopy(S.items.filter(i => i.flag === 1).map(wire), { dest, keepStructure: true, writeXmp: true, includeSidecars: true, xmpMap: S.settings.xmp });
    const r = await window.api.exportCsv(dest + '/report.csv', ['a', 'b'], S.items.map(i => [i.name, i.score]));
    return { xmp: x, copy: c, csv: r, picks: S.items.filter(i => i.flag === 1).length, rejects: S.items.filter(i => i.flag === -1).length };
  }, path.join(outDir, 'export'));
  console.log('export', JSON.stringify(ex));
  await w.evaluate(() => window.__cull.save(true));
  const flagsBefore = await w.evaluate(() => window.__cull.S.items.map(i => i.id + i.flag + i.stars).join());
  await app.close();
  // Restart: last project should reopen with every flag intact
  app = await launch(); w = await app.firstWindow(); await w.setViewportSize({ width: 1672, height: 941 });
  await w.waitForTimeout(3000);
  const flagsAfter = await w.evaluate(() => window.__cull.S.items.map(i => i.id + i.flag + i.stars).join());
  console.log('restart: project restored =', flagsBefore === flagsAfter, await w.evaluate(() => window.__cull.S.project && window.__cull.S.project.name));
  await shot(w, '11-after-restart');
  await app.close();
  const after = hashAll(shoot);
  const changed = Object.keys(before).filter(f => before[f] !== after[f]);
  console.log('originals unchanged =', changed.length === 0, changed);
  console.log('xmp files beside originals:', fs.readdirSync(path.join(shoot, 'reception')).filter(f => f.endsWith('.xmp')).length + fs.readdirSync(path.join(shoot, 'ceremony')).filter(f => f.endsWith('.xmp')).length);
  console.log('errors', errs.slice(0, 20));
})().catch(e => { console.error('FAILED', e); process.exit(1); });
