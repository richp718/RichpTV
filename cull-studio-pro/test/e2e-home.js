// Home screen test: several albums, live progress, assistant, quick actions, album menu, sort / list view.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const outDir = process.argv[2], folders = process.argv.slice(3);
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  let w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 }); await w.waitForTimeout(1500);
  ok('starts on Home', await w.evaluate(() => window.__cull.S.page === 'home'));
  await w.screenshot({ path: path.join(outDir, '0-home-empty.png') });
  const names = ['K.Grant Vet Breakfast 2026', 'Johnson Wedding', 'Vernley Family', 'Twins Senior Pictures'];
  for (let i = 0; i < folders.length; i++) {
    await w.evaluate(([d, n]) => window.__cull.createProject([d], n), [folders[i], names[i]]);
    for (let t = 0; t < 300; t++) { await w.waitForTimeout(700); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
    await w.evaluate(() => window.__cull.save(true));
  }
  await w.locator('#tabs [data-page="home"]').click(); await w.waitForTimeout(1200);
  const cards = await w.locator('.acard[data-open]').count();
  ok(`Home lists ${cards} albums`, cards === folders.length);
  const badges = await w.locator('.acard[data-open] .abadge').allTextContents();
  ok('albums show "Culled": ' + badges.join(', '), badges.every(b => /Culled/.test(b)));
  const prog = await w.locator('#tProg').textContent();
  ok('title bar progress: ' + prog, /\d+ \/ \d+ Photos/.test(prog) && /100%/.test(prog));
  ok('activity shows culling', /Culling complete/.test(await w.locator('#hside').textContent()));
  ok('the word "AI" is not shown on Home', !/\bAI\b/.test(await w.evaluate(() => document.body.innerText)));
  await w.screenshot({ path: path.join(outDir, '1-home.png') });
  // open another album from its card
  await w.locator('.acard[data-open]').nth(2).click(); await w.waitForTimeout(1500);
  ok('clicking an album opens it in Cull', await w.evaluate(() => window.__cull.S.page === 'cull'));
  await w.screenshot({ path: path.join(outDir, '2-cull.png') });
  await w.locator('#tabs [data-page="home"]').click(); await w.waitForTimeout(900);
  // album menu → rename
  await w.locator('.acard[data-open] [data-menu]').first().click(); await w.waitForTimeout(200);
  ok('album menu opens', await w.locator('.amenu').isVisible());
  await w.keyboard.press('Escape'); await w.mouse.click(5, 300); await w.waitForTimeout(200);
  // list view + sort
  await w.locator('#aList').click(); await w.waitForTimeout(500);
  ok('list view', await w.locator('.alist .arow[data-open]').count() === folders.length);
  await w.screenshot({ path: path.join(outDir, '3-list.png') });
  await w.locator('#aSort').selectOption('name'); await w.waitForTimeout(400);
  const order = await w.locator('.alist .arow[data-open] b').allTextContents();
  ok('sort by name: ' + order.join(' | '), order.join() === [...order].sort((a, b) => a.localeCompare(b)).join());
  await w.locator('#aGrid').click(); await w.waitForTimeout(400);
  // quick action: export opens the export window
  await w.locator('[data-qa="export"]').click(); await w.waitForTimeout(400);
  ok('Quick action Export opens the export window', await w.locator('#eTitle').isVisible());
  await w.keyboard.press('Escape');
  // gold accent still works
  await w.evaluate(async () => { window.__cull.S.settings = await window.api.settings.set({ accent: 'gold' }); document.documentElement.classList.remove('violet'); });
  await w.waitForTimeout(300); await w.screenshot({ path: path.join(outDir, '4-home-gold.png') });
  await w.evaluate(async () => { window.__cull.S.settings = await window.api.settings.set({ accent: 'violet' }); document.documentElement.classList.add('violet'); });
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
