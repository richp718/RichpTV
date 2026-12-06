// Un-pick / reject straight from the photo grid (card buttons, the corner badge, list view, keyboard).
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 }); await w.waitForTimeout(1200);
  await w.evaluate(d => window.__cull.createProject([d], 'Flags'), shoot);
  for (let t = 0; t < 300; t++) { await w.waitForTimeout(700); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  // Auto mode, like the user's screenshot: AI sets picks and rejects
  await w.evaluate(() => { const c = window.__cull; c.S.project.mode = 'auto'; c.rescore(); c.refresh(); });
  await w.waitForTimeout(500);
  const st = i => w.evaluate(i => { const it = window.__cull.S.view[i]; return { f: it.flag, s: it.flagSource }; }, i);
  const idx = await w.evaluate(() => window.__cull.S.view.findIndex(i => i.flag === 1 && i.flagSource === 'ai'));
  const card = w.locator(`#cells [data-i="${idx}"]`);
  await w.screenshot({ path: path.join(outDir, 'flags-before.png') });
  ok('AI-picked photo shows a lit Pick button', await card.locator('.fb.k.on').count() === 1);
  await card.locator('.fb.k').click(); await w.waitForTimeout(250);
  let s = await st(idx); ok('click Pick on an AI pick un-picks it ' + JSON.stringify(s), s.f === 0 && s.s === 'user');
  await w.evaluate(() => { const c = window.__cull; c.rescore(); c.refresh(); }); await w.waitForTimeout(250);
  s = await st(idx); ok('auto culling does not re-pick it after a re-score', s.f === 0);
  await card.locator('.fb.r').click(); await w.waitForTimeout(250);
  s = await st(idx); ok('Reject button rejects', s.f === -1);
  await card.locator('.fb.r').click(); await w.waitForTimeout(250);
  s = await st(idx); ok('Reject again clears it', s.f === 0);
  await card.locator('.fb.k').click(); await w.waitForTimeout(250);
  s = await st(idx); ok('Pick button picks', s.f === 1 && s.s === 'user');
  await card.locator('.b-flag').click(); await w.waitForTimeout(250);
  s = await st(idx); ok('clicking the corner badge un-picks', s.f === 0);
  await w.keyboard.press('Control+z'); await w.waitForTimeout(250);
  s = await st(idx); ok('Ctrl+Z brings the pick back', s.f === 1);
  // keyboard P on an AI pick
  const j = await w.evaluate(() => window.__cull.S.view.findIndex(i => i.flag === 1 && i.flagSource === 'ai'));
  await w.evaluate(j => window.__cull.setCur(j), j); await w.keyboard.press('p'); await w.waitForTimeout(250);
  s = await st(j); ok('P on an AI pick un-picks it', s.f === 0);
  // AI reject → un-reject from the corner badge
  const r = await w.evaluate(() => window.__cull.S.view.findIndex(i => i.flag === -1 && i.flagSource === 'ai'));
  await w.locator(`#cells [data-i="${r}"]`).scrollIntoViewIfNeeded();
  await w.locator(`#cells [data-i="${r}"] .b-flag`).click(); await w.waitForTimeout(250);
  s = await st(r); ok('clicking a reject badge un-rejects', s.f === 0);
  await w.screenshot({ path: path.join(outDir, 'flags-after.png') });
  // list view
  await w.locator('#vList').click(); await w.waitForTimeout(300);
  await w.evaluate(() => { document.querySelector('#gridwrap').scrollTop = 0; }); await w.waitForTimeout(200);
  const k = await w.evaluate(() => window.__cull.S.view.findIndex(i => i.flag === 1));
  await w.locator(`#cells [data-i="${k}"] .fb.k`).click(); await w.waitForTimeout(250);
  s = await st(k); ok('list view: Pick button un-picks', s.f === 0);
  await w.screenshot({ path: path.join(outDir, 'flags-list.png') });
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
