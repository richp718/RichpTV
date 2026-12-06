// Mouse test: double-click opens the large view, the hover button opens it, stars on cards and in the viewer
// are clickable, Pick/Reject buttons in the viewer work. Uses real mouse events.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs');
const ROOT = path.join(__dirname, '..');
const [shoot, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (name, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [ROOT, '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'pro', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w = await app.firstWindow();
  const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 });
  await w.waitForTimeout(1500);
  await w.evaluate(([d]) => window.__cull.createProject([d], 'Clicks'), [shoot]);
  for (let t = 0; t < 300; t++) { await w.waitForTimeout(1000); const s = await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(i => i.a || i.err); }); if (s) break; }
  await w.evaluate(() => window.__cull.S.settings.advance = false);
  const st = () => w.evaluate(() => { const S = window.__cull.S; const it = S.view[S.cur]; return { cur: S.cur, stars: it.stars, flag: it.flag, open: !document.querySelector('#viewer').hidden && getComputedStyle(document.querySelector('#viewer')).display !== 'none' }; });
  const viewerOpen = () => w.evaluate(() => !document.querySelector('#viewer').hidden);
  // 1. stars on the 3rd card
  const card = w.locator('#cells .card[data-i="2"]');
  await card.locator('[data-star="3"]').click();
  let s = await st(); ok('click 3rd star on card sets 3 stars and selects that photo', s.cur === 2 && s.stars === 3);
  await w.locator('#cells .card[data-i="2"] [data-star="3"]').click();
  s = await st(); ok('clicking the same star again clears the rating', s.stars === 0);
  await w.locator('#cells .card[data-i="2"] [data-star="5"]').click();
  s = await st(); ok('5 stars', s.stars === 5);
  // 2. double-click a card that is NOT current
  await w.locator('#cells .card[data-i="4"] .im').dblclick();
  await w.waitForTimeout(800);
  ok('double-click on a photo opens the large view', await viewerOpen());
  s = await st(); ok('...on the photo that was double-clicked', s.cur === 4);
  await w.screenshot({ path: path.join(outDir, 'loupe.png') });
  // 3. viewer stars and pick/reject
  await w.locator('#vinfo [data-vs="4"]').click(); s = await st(); ok('viewer: click 4th star', s.stars === 4);
  await w.locator('#vinfo [data-vf="1"]').click(); s = await st(); ok('viewer: Pick button', s.flag === 1);
  await w.locator('#vinfo [data-vf="-1"]').click(); s = await st(); ok('viewer: Reject button', s.flag === -1);
  await w.locator('#vinfo [data-vf="-1"]').click(); s = await st(); ok('viewer: Reject again clears it', s.flag === 0);
  await w.screenshot({ path: path.join(outDir, 'loupe-rated.png') });
  await w.keyboard.press('Escape'); await w.waitForTimeout(400);
  ok('Escape closes the large view', !(await viewerOpen()));
  // 4. hover button
  await w.locator('#cells .card[data-i="1"] .im').hover();
  await w.waitForTimeout(200);
  await w.screenshot({ path: path.join(outDir, 'hover.png') });
  await w.locator('#cells .card[data-i="1"] [data-open]').click(); await w.waitForTimeout(600);
  s = await st(); ok('magnifier button opens the large view', (await viewerOpen()) && s.cur === 1);
  await w.keyboard.press('Escape'); await w.waitForTimeout(300);
  // 5. Enter key
  await w.locator('#cells .card[data-i="6"] .im').click(); await w.keyboard.press('Enter'); await w.waitForTimeout(500);
  s = await st(); ok('Enter opens the large view', (await viewerOpen()) && s.cur === 6);
  await w.keyboard.press('Escape'); await w.waitForTimeout(300);
  // 6. list view stars
  await w.locator('#vList').click(); await w.waitForTimeout(400);
  await w.locator('#cells .row[data-i="3"] [data-star="2"]').click(); s = await st(); ok('list view: star click', s.cur === 3 && s.stars === 2);
  await w.locator('#cells .row[data-i="5"]').dblclick(); await w.waitForTimeout(500);
  s = await st(); ok('list view: double-click opens', (await viewerOpen()) && s.cur === 5);
  // 7. ways out
  await w.locator('#vBack').click(); await w.waitForTimeout(300); ok('Back to photos button closes the large view', !(await viewerOpen()));
  await w.locator('#vGrid').click(); await w.waitForTimeout(300);
  await w.locator('#cells .card[data-i="3"] .im').dblclick(); await w.waitForTimeout(500);
  await w.screenshot({ path: path.join(outDir, 'loupe-top.png') });
  await w.locator('#vClose').click(); await w.waitForTimeout(300); ok('X button closes the large view', !(await viewerOpen()));
  await w.locator('#cells .card[data-i="3"] .im').dblclick(); await w.waitForTimeout(500);
  await w.locator('#vFull').click(); await w.waitForTimeout(800);
  const fsOn = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
  await w.locator('#vBack').click(); await w.waitForTimeout(800);
  const fsOff = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
  ok('Back also leaves window full screen (was ' + fsOn + ')', !(await viewerOpen()) && !fsOff);
  await w.keyboard.press('c'); await w.waitForTimeout(600);
  const cmp = await viewerOpen();
  await w.locator('#vBack').click(); await w.waitForTimeout(300); ok('Back works from Compare too', cmp && !(await viewerOpen()));
  // 8. Back button must not sit in a window-drag region (Windows swallows clicks there)
  await w.locator('#cells .card[data-i="3"] .im').dblclick(); await w.waitForTimeout(400);
  const region = await w.evaluate(() => getComputedStyle(document.querySelector('#vBack')).getPropertyValue('-webkit-app-region') || getComputedStyle(document.querySelector('#vBack')).webkitAppRegion);
  ok('Back button is outside the window-drag area (app-region: ' + region + ')', region === 'no-drag');
  await w.keyboard.press('Escape');
  // 9. "Not a face" in the large view
  const fi = await w.evaluate(() => { const S = window.__cull.S; return S.view.findIndex(i => i.a && i.a.faces && i.a.faces.length === 1 && i.a.faces[0].sm > 0.3); });
  await w.evaluate(i => window.__cull.setCur ? window.__cull.setCur(i) : null, fi);
  await w.locator('#vList').click(); await w.waitForTimeout(200); await w.locator('#vGrid').click(); await w.waitForTimeout(300);
  await w.evaluate(i => { document.querySelector('#gridwrap').scrollTop = 0; }, fi);
  const before = await w.evaluate(i => { const it = window.__cull.S.view[i]; return { why: it.reasons.map(r => r.t).join('; '), id: it.id }; }, fi);
  await w.evaluate(i => { const S = window.__cull.S; S.cur = i; }, fi);
  await w.keyboard.press('Enter'); await w.waitForTimeout(700);
  await w.locator('#vfaces [data-nfb="0"]').click(); await w.waitForTimeout(400);
  const after = await w.evaluate(id => { const it = window.__cull.S.byId.get(id); return { nf: it.a.faces[0].nf, why: it.reasons.map(r => r.t).join('; ') }; }, before.id);
  await w.screenshot({ path: path.join(outDir, 'notaface.png') });
  ok('clicking a face marks it "not a face" and re-scores (' + before.why + ' -> ' + after.why + ')', after.nf === 1 && before.why !== after.why);
  await w.locator('#vfaces [data-nfb="0"]').click(); await w.waitForTimeout(300);
  const back = await w.evaluate(id => { const it = window.__cull.S.byId.get(id); return { nf: it.a.faces[0].nf, why: it.reasons.map(r => r.t).join('; ') }; }, before.id);
  ok('clicking again counts it as a face again', !back.nf && back.why === before.why);
  await w.keyboard.press('Escape');
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
