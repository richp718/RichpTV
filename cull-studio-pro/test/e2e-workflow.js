// Workflow test: stacks, Maybe, sidebar categories, Key faces panel and the Export window.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 }); await w.waitForTimeout(1500);
  await w.evaluate(([d]) => window.__cull.createProject([d], 'Workflow'), [shoot]);
  for (let t = 0; t < 300; t++) { await w.waitForTimeout(1000); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(i => i.a || i.err); })) break; }
  await w.waitForTimeout(600);
  const counts = () => w.evaluate(() => { const S = window.__cull.S; return { view: S.view.length, items: S.items.length, groups: new Set(S.items.filter(i => i.g).map(i => i.g)).size, grouped: S.items.filter(i => i.g).length, maybe: S.items.filter(i => i.maybe).length }; });
  let c = await counts();
  ok(`stacks on: ${c.view} tiles for ${c.items} photos (${c.groups} stacks hide ${c.grouped - c.groups})`, c.view === c.items - (c.grouped - c.groups));
  await w.screenshot({ path: path.join(outDir, '1-stacks.png') });
  const badge = w.locator('.stackb').first(); const n = +(await badge.textContent());
  await badge.click(); await w.waitForTimeout(300);
  const c2 = await counts(); ok(`open a stack shows its ${n} photos`, c2.view === c.view + n - 1);
  await w.screenshot({ path: path.join(outDir, '2-stack-open.png') });
  await w.locator('.stackb.open').first().click(); await w.waitForTimeout(300);
  ok('close the stack', (await counts()).view === c.view);
  await w.locator('#vStack').click(); await w.waitForTimeout(300);
  ok('Stacks off shows every photo', (await counts()).view === c.items);
  await w.locator('#vStack').click(); await w.waitForTimeout(300);
  for (const cat of ['selected', 'maybe', 'rejected']) { await w.locator(`#snav [data-cat="${cat}"]`).click(); await w.waitForTimeout(250); const cnt = await w.locator(`#snav [data-cat="${cat}"] b`).textContent(); ok(`sidebar ${cat}: ${cnt}`, cnt !== ''); }
  await w.screenshot({ path: path.join(outDir, '3-maybe.png') });
  await w.locator('#snav [data-cat="all"]').click(); await w.waitForTimeout(300);
  // key faces
  const fi = await w.evaluate(() => window.__cull.S.view.findIndex(i => i.a && i.a.faces && i.a.faces.length));
  await w.evaluate(i => { window.__cull.S.cur = i; }, fi);
  await w.keyboard.press('Enter'); await w.waitForTimeout(900);
  ok('Key faces panel shows in the large view', await w.locator('#vfaces').isVisible());
  await w.screenshot({ path: path.join(outDir, '4-keyfaces.png') });
  await w.locator('#vfaces [data-kf]').first().click(); await w.waitForTimeout(600);
  ok('click a key face zooms to 100%', await w.evaluate(() => document.querySelector('#vtop [data-z="1"]').classList.contains('on')));
  await w.screenshot({ path: path.join(outDir, '5-face-zoom.png') });
  await w.locator('#vBack').click(); await w.waitForTimeout(300);
  // export window
  await w.locator('#sExport').click(); await w.waitForTimeout(400);
  const title = await w.locator('#eTitle').textContent();
  ok('Export window opens: ' + title, /Export \d+ selected/.test(title));
  await w.screenshot({ path: path.join(outDir, '6-export.png') });
  await w.locator('#eLr').click(); await w.waitForTimeout(1500);
  const res = await w.locator('#eOut').textContent(); ok('Lightroom sidecars: ' + res.slice(0, 90), /sidecars written/.test(res));
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
