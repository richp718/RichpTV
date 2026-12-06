// Large grid sizes use a sharp 1600 px thumbnail made from the full preview (not the stretched 480 px one).
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 }); await w.waitForTimeout(1200);
  await w.evaluate(d => window.__cull.createProject([d], 'Sharp'), shoot);
  for (let t = 0; t < 300; t++) { await w.waitForTimeout(700); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  const small = await w.evaluate(() => [...document.querySelectorAll('#cells .card .im')].map(e => e.style.backgroundImage).filter(Boolean));
  ok('new albums: normal grid size uses the 1024 px thumbnails', small.length > 0 && small.every(u => u.includes('/thumb/')));
  // simulate an album analysed by an older version (480 px thumbnails)
  await w.evaluate(() => { for (const it of window.__cull.S.items) if (it.a) it.a.te = 480; });
  // biggest grid size (the slider's maximum)
  await w.evaluate(() => { const s = document.querySelector('#tSize'); s.value = s.max; s.dispatchEvent(new Event('input')); });
  await w.waitForTimeout(6000);
  const big = await w.evaluate(() => [...document.querySelectorAll('#cells .card .im')].map(e => e.style.backgroundImage).filter(Boolean));
  const nBig = big.filter(u => u.includes('/big/')).length;
  ok(`large grid uses sharp thumbnails (${nBig} of ${big.length} cards)`, nBig >= Math.min(4, big.length) && nBig > 0);
  const dims = await w.evaluate(async () => { const el = [...document.querySelectorAll('#cells .card .im')].find(e => e.style.backgroundImage.includes('/big/')); const u = el.style.backgroundImage.slice(5, -2); const im = new Image(); im.src = u; await im.decode(); return [im.naturalWidth, im.naturalHeight, el.clientWidth]; });
  ok(`sharp thumbnail is ${dims[0]}x${dims[1]} for a ${dims[2]} px card`, Math.max(dims[0], dims[1]) > 1000);
  await w.screenshot({ path: path.join(outDir, 'sharp.png') });
  // a second open uses the cache, no re-decode
  const t0 = Date.now(); await w.evaluate(() => { document.querySelector('#gridwrap').scrollTop = 0; });
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
