// Drag the grid-size slider on an album of large photos with old 480 px thumbnails (as albums made by
// earlier versions have) at 150 % Windows scaling, and measure how long the window stops responding.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--force-device-scale-factor=1.5'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.waitForTimeout(1200);
  await w.evaluate(d => window.__cull.createProject([d], 'Zoom'), shoot);
  for (let t = 0; t < 600; t++) { await w.waitForTimeout(1000); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  await w.evaluate(() => { for (const it of window.__cull.S.items) if (it.a) it.a.te = 480; window.__cull.refresh(); });
  await w.waitForTimeout(1500);
  const res = await w.evaluate(async () => {
    const gaps = []; let last = performance.now(), run = true;
    const tick = t => { gaps.push(t - last); last = t; if (run) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    const s = document.querySelector('#tSize'); const t0 = performance.now();
    // a 1-second drag from small to the biggest size, ~60 input events
    for (let v = 200; v <= 420; v += 4) { s.value = v; s.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 16)); }
    const dragMs = performance.now() - t0;
    await new Promise(r => setTimeout(r, 6000)); run = false;
    gaps.sort((a, b) => b - a);
    const big = [...document.querySelectorAll('#cells .card .im')].filter(e => e.style.backgroundImage.includes('/big/')).length;
    const cards = document.querySelectorAll('#cells .card').length;
    return { dragMs: Math.round(dragMs), worst: gaps.slice(0, 5).map(Math.round), over100: gaps.filter(g => g > 100).length, frames: gaps.length, big, cards };
  });
  console.log(JSON.stringify(res));
  ok(`drag takes ${res.dragMs} ms (should be about 1 s)`, res.dragMs < 2000);
  ok(`longest freeze ${res.worst[0]} ms`, res.worst[0] < 250);
  ok(`sharp thumbnails on ${res.big} of ${res.cards} cards after 6 s`, res.big >= Math.min(4, res.cards));
  await w.screenshot({ path: path.join(outDir, 'zoom.png') });
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs.slice(0, 3));
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
