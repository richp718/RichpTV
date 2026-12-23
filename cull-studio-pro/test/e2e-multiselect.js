// Selecting several photos and starring, picking or labelling them all at once.
// node test/e2e-multiselect.js <photo folder> <out dir>
const { _electron: electron } = require('playwright'); const path = require('path'), fs = require('fs');
const [demo0, outDir] = process.argv.slice(2); const shots = path.resolve(outDir), ud = path.join(shots, 'profile'), demo = path.join(shots, 'photos');
fs.mkdirSync(shots, { recursive: true }); fs.cpSync(demo0, demo, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: ud, CSP_DEFAULT_UI: 'pro' } });
  const w = await app.firstWindow(); await w.setViewportSize({ width: 1600, height: 1000 }); const errs = []; w.on('pageerror', e => errs.push(e.message));
  for (let i = 0; i < 40 && !(await w.evaluate(() => !!window.__cull)); i++) await w.waitForTimeout(500);
  await w.keyboard.press('Escape');
  await w.evaluate(d => window.__cull.createProject([d], 'Select test'), demo);
  for (let t = 0; t < 240; t++) { await w.waitForTimeout(500); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(600);
  const view = () => w.evaluate(() => window.__cull.S.view.map(it => ({ id: it.id, stars: it.stars || 0, flag: it.flag || 0, label: it.label || null })));
  const sel = () => w.evaluate(() => [...window.__cull.S.sel]);
  const card = i => w.locator(`#cells [data-i="${i}"]`);
  const v0 = await view();
  ok(`album has photos (${v0.length})`, v0.length >= 6);
  // a 5-star photo, then tick it and three more
  await card(0).locator('[data-star="5"]').click(); await w.waitForTimeout(200);
  ok('one photo given 5 stars from its card', (await view())[0].stars === 5);
  for (const i of [0, 1, 2, 3]) { await card(i).hover(); await card(i).locator('[data-selc]').click(); await w.waitForTimeout(150); }
  ok('check marks select 4 photos', (await sel()).length === 4);
  ok('the selection bar shows "4 selected"', await w.locator('#selbar').isVisible() && /4 selected/.test(await w.locator('#selbar').textContent()));
  await w.locator('.rtabs button[data-rt="photo"]').click(); await w.waitForTimeout(200);
  ok('the right panel says 4 photos selected', /4 photos selected/.test(await w.locator('#rPhoto').textContent()));
  await w.locator('#selbar [data-bs="5"]').click(); await w.waitForTimeout(300);
  let v = await view();
  ok('the 5 star in the bar gives all 4 five stars (the one that had 5 keeps them)', v.slice(0, 4).every(x => x.stars === 5) && v.slice(4).every(x => x.stars === 0));
  await w.locator('#selbar [data-bs="5"]').click(); await w.waitForTimeout(300);
  ok('pressing 5 again when all have 5 clears them', (await view()).slice(0, 4).every(x => x.stars === 0));
  await card(1).locator('[data-star="3"]').click(); await w.waitForTimeout(300);
  v = await view();
  ok('a star on one selected card changes all 4', v.slice(0, 4).every(x => x.stars === 3));
  ok('the selection is kept after starring', (await sel()).length === 4);
  await w.waitForTimeout(3500); await w.screenshot({ path: shots + '/multiselect.png' });
  await w.locator('#rPhoto [data-f="1"]').click(); await w.waitForTimeout(300);
  ok('Pick all in the right panel picks all 4', (await view()).slice(0, 4).every(x => x.flag === 1));
  await w.locator('#rPhoto [data-l="green"]').click(); await w.waitForTimeout(300);
  ok('a label in the right panel goes on all 4', (await view()).slice(0, 4).every(x => x.label === 'green'));
  await w.keyboard.press('4'); await w.waitForTimeout(300);
  ok('the 4 key stars all selected photos', (await view()).slice(0, 4).every(x => x.stars === 4));
  await w.keyboard.press('Escape'); await w.waitForTimeout(300);
  ok('Esc clears the selection and hides the bar', (await sel()).length === 0 && await w.locator('#selbar').isHidden());
  // select all
  await w.locator('#gridwrap').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await w.keyboard.press('ControlOrMeta+a'); await w.waitForTimeout(300);
  ok('Ctrl/⌘+A selects every photo shown', (await sel()).length === v0.length);
  await w.locator('#selbar [data-bs="2"]').click(); await w.waitForTimeout(300);
  ok('then one star press rates them all', (await view()).every(x => x.stars === 2));
  await w.keyboard.press('ControlOrMeta+z'); await w.waitForTimeout(300);
  v = await view();
  ok('Undo puts every rating back in one step', v.slice(0, 4).every(x => x.stars === 4) && v.slice(4).every(x => x.stars === 0));
  await w.locator('#sbNone').click(); await w.waitForTimeout(200);
  ok('Done clears the selection', (await sel()).length === 0);
  // the Select all button in the toolbar (includes photos inside closed stacks), then Unselect all
  const total = await w.evaluate(() => window.__cull.S.items.filter(it => !it.missing).length);
  ok('a Select all button is in the toolbar', await w.locator('#selAllBtn').isVisible() && /Select all/.test(await w.locator('#selAllBtn').textContent()));
  await w.locator('#selAllBtn').click(); await w.waitForTimeout(300);
  ok('it selects every photo, also those inside stacks (' + (await w.locator('#selbar b').textContent()) + ')', new RegExp('^' + total + ' selected').test(await w.locator('#selbar b').textContent()));
  ok('the button now says Unselect all', /Unselect all/.test(await w.locator('#selAllBtn').textContent()));
  await w.locator('#selbar [data-bs="5"]').click(); await w.waitForTimeout(300);
  ok('one press of 5 stars gives every photo 5 stars', await w.evaluate(() => window.__cull.S.items.filter(it => !it.missing).every(it => it.stars === 5)));
  await w.locator('#selAllBtn').click(); await w.waitForTimeout(300);
  ok('Unselect all goes back to one photo', (await sel()).length === 0 && /Select all/.test(await w.locator('#selAllBtn').textContent()) && await w.locator('#selbar').isHidden());
  await card(1).locator('[data-star="5"]').click(); await w.waitForTimeout(300);
  ok('then clicking a 5-star photo\'s 5th star clears just that one', (await view())[1].stars === 0 && (await view())[0].stars === 5);
  await w.screenshot({ path: shots + '/selectall.png' });
  // shift-click a range, plain click goes back to one
  await card(0).locator('.nm').click(); await card(4).locator('.nm').click({ modifiers: ['Shift'] }); await w.waitForTimeout(200);
  ok('Shift-click selects a range (5)', (await sel()).length === 5);
  await card(2).locator('.nm').click(); await w.waitForTimeout(200);
  ok('a plain click selects just one again', (await sel()).length === 0 && await w.locator('#selbar').isHidden());
  // Ctrl+A in a text box selects the text, not the photos
  const search = w.locator('#search');
  if (await search.count() && await search.isVisible()) { await search.click(); await search.fill('img'); await w.keyboard.press('ControlOrMeta+a'); await w.waitForTimeout(200); ok('Ctrl/⌘+A in the search box does not select photos', (await sel()).length === 0); await search.fill(''); await w.keyboard.press('Escape'); }
  ok('no page errors ' + JSON.stringify(errs), !errs.length);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
