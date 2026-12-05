// Dev helper: analyse a folder and print every detected face with its measurements.
const { _electron: electron } = require('playwright');
const path = require('path');
const [dir, ud] = [process.argv[2], process.argv[3]];
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: ud } });
  const w = await app.firstWindow(); await w.waitForTimeout(1500);
  await w.evaluate(([d]) => window.__cull.createProject([d], 'faces'), [dir]);
  for (let t = 0; t < 300; t++) { await w.waitForTimeout(1000); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(i => i.a || i.err); })) break; }
  const r = await w.evaluate(() => window.__cull.S.items.map(i => ({ n: i.files[0].path.split('/').pop(), w: i.a.w, h: i.a.h, why: (i.reasons || []).map(r => r.t).join('; '), fdrop: i.a.fdrop, faces: (i.a.faces || []).map(f => ({ b: f.b.map(v => +v.toFixed(3)), bl: f.bl, br: f.br, ear: f.ear, fs: f.fs, es: f.es, lum: f.lum, v: f.v })) })));
  console.log(JSON.stringify(r, null, 1));
  await app.close();
})();
