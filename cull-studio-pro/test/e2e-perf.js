// Performance and recovery test on a large folder.
// node test/e2e-perf.js <folder> <outDir> [killAtFraction]
// Records throughput, memory of every Electron process, UI frame times while analysing
// and while scrolling, and (optionally) kills the app mid-analysis to test recovery.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const ROOT = path.join(__dirname, '..');
const [folder, outDir, killAt] = [process.argv[2], process.argv[3], parseFloat(process.argv[4] || '0')];
const userData = path.join(outDir, 'userdata');
fs.mkdirSync(outDir, { recursive: true });
const launch = () => electron.launch({ executablePath: require('electron'), args: [ROOT, '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: userData } });
const log = (...a) => { const s = a.join(' '); console.log(s); fs.appendFileSync(path.join(outDir, 'perf.log'), s + '\n'); };
async function mem(app) {
  const m = await app.evaluate(({ app }) => app.getAppMetrics().map(p => ({ type: p.type, mb: Math.round(p.memory.workingSetSize / 1024), cpu: Math.round(p.cpu.percentCPUUsage) })));
  return { totalMB: m.reduce((a, p) => a + p.mb, 0), byType: m.reduce((o, p) => (o[p.type] = (o[p.type] || 0) + p.mb, o), {}) };
}
async function frames(w, scroll) {
  return w.evaluate(async scroll => {
    const g = document.querySelector('#gridwrap'); const ts = [];
    let last = performance.now();
    for (let i = 0; i < 60; i++) {
      if (scroll) g.scrollTop += g.clientHeight * 0.6;
      await new Promise(r => requestAnimationFrame(r));
      const now = performance.now(); ts.push(now - last); last = now;
    }
    ts.sort((a, b) => a - b);
    return { median: +ts[30].toFixed(1), p95: +ts[57].toFixed(1), max: +ts[59].toFixed(1) };
  }, scroll);
}
(async () => {
  let app = await launch(), w = await app.firstWindow();
  await w.setViewportSize({ width: 1672, height: 941 });
  await w.waitForTimeout(1500);
  const t0 = Date.now();
  await w.evaluate(([d]) => window.__cull.createProject([d], 'Scale test'), [folder]);
  let peak = 0, killed = false, lastLog = 0;
  const state = () => w.evaluate(() => { const S = window.__cull.S; return { active: S.run.active, n: S.items.length, a: S.items.filter(i => i.a).length, e: S.items.filter(i => i.err).length, rate: +S.run.rate.toFixed(2), ml: S.ml.backend, threads: S.ml.threads }; });
  for (;;) {
    await w.waitForTimeout(2000);
    const s = await state(); const m = await mem(app); peak = Math.max(peak, m.totalMB);
    if (Date.now() - lastLog > 20000) { lastLog = Date.now(); log(`t=${((Date.now() - t0) / 1000).toFixed(0)}s analysed ${s.a}/${s.n} rate ${s.rate}/s mem ${m.totalMB} MB ${JSON.stringify(m.byType)} ui-idle-frames ${JSON.stringify(await frames(w, false))}`); }
    if (killAt && !killed && s.n && s.a / s.n >= killAt) {
      log(`KILL at ${s.a}/${s.n} (simulated crash / power loss)`);
      app.process().kill('SIGKILL'); killed = true;
      await new Promise(r => setTimeout(r, 1000));
      app = await launch(); w = await app.firstWindow(); await w.setViewportSize({ width: 1672, height: 941 });
      await w.waitForTimeout(4000);
      const r = await state();
      log(`RESTART: project reopened with ${r.a}/${r.n} already analysed; resuming automatically: ${r.active}`);
      continue;
    }
    if (!s.active && s.n && s.a + s.e >= s.n) { log(`DONE ${s.a} analysed, ${s.e} failed, wall ${((Date.now() - t0) / 1000).toFixed(1)}s, backend ${s.ml}, threads ${s.threads}`); break; }
  }
  const info = await w.evaluate(() => { const S = window.__cull.S; return { ms: S.project.analysisMs, last: S.project.lastRun, groups: new Set(S.items.filter(i => i.g).map(i => i.g)).size, faces: S.items.reduce((n, i) => n + (i.a && i.a.faces ? i.a.faces.length : 0), 0), keep: S.items.filter(i => i.rec === 'keep').length, avg: (() => { const a = S.items.filter(i => i.a && i.a.ms); const s = k => Math.round(a.reduce((t, i) => t + i.a.ms[k], 0) / a.length); return { decode: s('decode'), measure: s('measure'), ml: s('ml') }; })() }; });
  log('analysis time (active)', (info.ms / 1000).toFixed(1) + 's', 'per-photo avg ms', JSON.stringify(info.avg), 'groups', info.groups, 'faces', info.faces, 'AI keep', info.keep);
  const t1 = Date.now(); await w.evaluate(() => window.__cull.rescore()); log('re-score whole project', Date.now() - t1, 'ms');
  log('scroll frames', JSON.stringify(await frames(w, true)), 'peak memory', peak, 'MB', 'final', JSON.stringify(await mem(app)));
  await w.evaluate(() => window.__cull.setLayout('list')); log('list scroll frames', JSON.stringify(await frames(w, true)));
  const t2 = Date.now(); await w.evaluate(() => window.__cull.save(true)); log('save project', Date.now() - t2, 'ms', 'file', (fs.readdirSync(path.join(userData, 'projects')).map(f => f + ':' + Math.round(fs.statSync(path.join(userData, 'projects', f)).size / 1024) + 'KB')).join(' '));
  await w.screenshot({ path: path.join(outDir, 'final.png') });
  await app.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
