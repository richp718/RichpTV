// Styles: built-in and Lightroom-loaded styles, before/after, apply, export (sidecar for RAW, XMP inside
// JPEG copies), finished JPEGs, and originals untouched.
// node test/e2e-styles.js <photo folder> <out dir>
const { _electron: electron } = require('playwright'); const path = require('path'), fs = require('fs'), crypto = require('crypto');
const [demo0, outDir] = process.argv.slice(2); const shots = path.resolve(outDir), ud = path.join(shots, 'profile'), demo = path.join(shots, 'photos'), copies = path.join(shots, 'copies'), jpegs = path.join(shots, 'edited');
fs.mkdirSync(shots, { recursive: true }); fs.cpSync(demo0, demo, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const hashAll = () => Object.fromEntries(walk(demo).filter(f => !/\.xmp$/i.test(f)).map(f => [f, crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex')]));
// A Lightroom Classic sidecar like one saved with Ctrl+S after editing a photo
const LR = path.join(shots, 'My Wedding Look.xmp');
fs.writeFileSync(LR, `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   xmp:Rating="4" crs:Version="16.0" crs:ProcessVersion="15.4" crs:WhiteBalance="Custom" crs:Temperature="5400" crs:Tint="+10"
   crs:Exposure2012="+0.70" crs:Contrast2012="-12" crs:Highlights2012="-58" crs:Shadows2012="+41" crs:Whites2012="+14" crs:Blacks2012="-9"
   crs:Vibrance="+8" crs:Saturation="-4" crs:SaturationAdjustmentGreen="-35" crs:ColorGradeHighlightHue="48" crs:ColorGradeHighlightSat="10"
   crs:HasCrop="True" crs:CropTop="0.02" crs:HasSettings="True">
   <crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 14</rdf:li><rdf:li>60, 58</rdf:li><rdf:li>190, 196</rdf:li><rdf:li>255, 250</rdf:li></rdf:Seq></crs:ToneCurvePV2012>
   <crs:MaskGroupBasedCorrections><rdf:Seq><rdf:li><rdf:Description crs:What="Correction" crs:LocalExposure2012="+0.5"/></rdf:li></rdf:Seq></crs:MaskGroupBasedCorrections>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>`);
(async () => {
  const before = hashAll();
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: ud, CSP_DEFAULT_UI: 'pro' } });
  const w = await app.firstWindow(); await w.setViewportSize({ width: 1600, height: 1000 }); const errs = []; w.on('pageerror', e => errs.push(e.message));
  for (let i = 0; i < 40 && !(await w.evaluate(() => !!window.__cull)); i++) await w.waitForTimeout(500);
  await w.keyboard.press('Escape');
  await w.evaluate(d => window.__cull.createProject([d], 'Styles test'), demo);
  for (let t = 0; t < 240; t++) { await w.waitForTimeout(500); if (await w.evaluate(() => { const S = window.__cull.S; return !S.run.active && S.items.length && S.items.every(x => x.a || x.err); })) break; }
  await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(500);
  await app.evaluate(({ dialog }, o) => {
    dialog.showOpenDialog = async (a, b) => { const opts = b || a || {}; return { canceled: false, filePaths: [/xmp/i.test(JSON.stringify(opts.filters || '')) ? o.lr : o.dir] }; };
  }, { lr: LR, dir: copies });

  await w.locator('#styleOpen').click(); await w.waitForTimeout(800);
  ok('Styles window opens from the right panel', await w.locator('.stw').isVisible());
  ok('6 built-in styles', await w.locator('.stitem[data-sid^="b-"]').count() === 6);
  for (let i = 0; i < 40 && !(await w.locator('#stWait').isHidden()); i++) await w.waitForTimeout(250);
  const diff = async () => w.evaluate(() => { const B = document.querySelector('#stB'), A = document.querySelector('#stA'); if (B.width < 50) return -1; const b = B.getContext('2d').getImageData(0, 0, B.width, B.height).data, a = A.getContext('2d').getImageData(0, 0, A.width, A.height).data; let d = 0; for (let i = 0; i < b.length; i += 16) d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]); return d / (b.length / 16) / 2; });
  const d1 = await diff();
  ok(`before/after shows a photo with the style (mean change ${d1.toFixed(1)})`, d1 > 1);
  await w.locator('.stitem[data-sid="b-bw"]').click(); await w.waitForTimeout(600);
  const gray = await w.evaluate(() => { const A = document.querySelector('#stA'), a = A.getContext('2d').getImageData(0, 0, A.width, A.height).data; let m = 0; for (let i = 0; i < a.length; i += 40) m = Math.max(m, Math.abs(a[i] - a[i + 1]), Math.abs(a[i + 1] - a[i + 2])); return m; });
  ok(`Black & White preview is grey (max channel gap ${gray})`, gray <= 3);
  await w.screenshot({ path: shots + '/styles-window.png' });
  // load a Lightroom style
  await w.locator('#stLoad').click(); await w.waitForTimeout(800);
  const st = await w.evaluate(() => (window.__cull.S.settings.styles || []).map(s => ({ name: s.name, crs: s.crs, el: Object.keys(s.el), notes: s.notes })));
  ok('style loaded from a Lightroom .xmp: ' + (st[0] && st[0].name), st.length === 1 && st[0].name === 'My Wedding Look' && st[0].crs.Highlights2012 === '-58');
  ok('the crop, masks and rating are not part of the style', st[0] && !st[0].crs.CropTop && !st[0].crs.HasCrop && !st[0].el.includes('MaskGroupBasedCorrections') && !st[0].crs.Rating);
  ok('it is selected and listed under Your styles', await w.locator('.stitem.on[data-sid^="u-"]').count() === 1);
  ok('the window explains what is not copied', /Not copied/.test(await w.locator('#stLim').textContent()));
  ok('white balance option shown for a style with its own white balance', await w.locator('#stWbL').isVisible());
  await w.screenshot({ path: shots + '/styles-lightroom.png' });
  // apply
  const n = await w.evaluate(() => window.__cull.S.items.filter(it => it.flag === 1 || it.rec === 'keep').length);
  await w.locator('#stApply').click(); await w.waitForTimeout(800);
  const applied = await w.evaluate(() => window.__cull.S.items.filter(it => it.style).map(it => ({ id: it.style.id, ev: it.style.ev, auto: it.style.auto, raw: /\.nef$/i.test(it.files[0].path) })));
  ok(`style applied to the selected photos (${applied.length})`, applied.length > 0 && applied.every(a => a.id.startsWith('u-') && a.auto));
  ok('brightness is set per photo (several different values)', new Set(applied.map(a => a.ev)).size >= 2);
  ok('cards show a Style tag', await w.locator('#cells .t-style').count() > 0);
  // save edited JPEGs (folder dialog returns `jpegs`)
  await app.evaluate(({ dialog }, o) => { dialog.showOpenDialog = async opts => ({ canceled: false, filePaths: [o] }); }, jpegs);
  await w.locator('#stJpeg').click();
  for (let i = 0; i < 240 && !(await w.locator('#stShow').count()); i++) await w.waitForTimeout(500);
  const outs = fs.existsSync(jpegs) ? fs.readdirSync(jpegs).filter(f => /\.jpg$/i.test(f)) : [];
  ok(`edited JPEGs saved (${outs.length} of ${applied.length}): ${await w.locator('#stOut').textContent()}`.slice(0, 220), outs.length === applied.length);
  const one = outs.map(f => fs.readFileSync(path.join(jpegs, f))).find(b => b.includes(Buffer.from('Exif\0\0')));
  const srcExif = walk(demo).some(f => /\.jpe?g$/i.test(f) && fs.readFileSync(f).includes(Buffer.from('Exif\0\0')));
  ok('camera details (EXIF) kept in edited JPEGs made from JPEGs', !srcExif || !!one);
  await w.locator('#stClose').click();
  // export copies with the style
  await app.evaluate(({ dialog }, o) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [o] }); }, copies);
  await w.evaluate(() => window.__cull.S.items.forEach(() => {}));
  await w.locator('#expOpen').click(); await w.waitForTimeout(500);
  ok('Export window says the photos have a style', /have a style/.test(await w.locator('#eStyle').textContent()));
  await w.locator('#eCopy').click();
  for (let i = 0; i < 60 && !/copied/.test(await w.locator('#eOut').textContent()); i++) await w.waitForTimeout(300);
  const X = require('../src/main/xmp.js');
  const cf = walk(copies);
  const jc = cf.filter(f => /\.jpe?g$/i.test(f)).map(f => X.readJpegXmp(fs.readFileSync(f))).filter(Boolean);
  ok(`JPEG copies carry the style inside (${jc.filter(x => /crs:Highlights2012="-58"/.test(x.xml)).length} of ${jc.length})`, jc.length > 0 && jc.some(x => /crs:Highlights2012="-58"/.test(x.xml) && /csp:Style="My Wedding Look"/.test(x.xml)));
  const rawSide = cf.filter(f => /\.xmp$/i.test(f)).map(f => fs.readFileSync(f, 'utf8')).filter(t => /crs:Highlights2012="-58"/.test(t));
  const hasRaw = applied.some(a => a.raw);
  ok(`RAW copies get a sidecar with the style (${rawSide.length})`, !hasRaw || rawSide.length > 0);
  const evs = new Set(jc.concat(rawSide.map(t => ({ xml: t }))).map(x => (x.xml.match(/crs:Exposure2012="([^"]*)"/) || [])[1]));
  ok(`per-photo brightness replaced the style's exposure (${[...evs].join(' ')})`, evs.size >= 2 && !evs.has(undefined));
  ok('white balance left as the camera had it', jc.every(x => !/crs:Temperature=/.test(x.xml)));
  ok('originals untouched', JSON.stringify(hashAll()) === JSON.stringify(before) && !walk(demo).some(f => /\.xmp$/i.test(f)));
  // sliders and presets of your own
  await w.keyboard.press('Escape'); await w.waitForTimeout(300);
  await w.locator('#styleOpen').click(); await w.waitForTimeout(800);
  for (let i = 0; i < 40 && !(await w.locator('#stWait').isHidden()); i++) await w.waitForTimeout(250);
  ok('Adjust sliders shown (15)', await w.locator('#stSl .sl').count() === 15);
  ok('sliders start at the chosen style\'s values (Highlights -58)', await w.locator('.sl[data-k="Highlights2012"] input').inputValue() === '-58');
  const slide = (k, v) => w.evaluate(([k, v]) => { const i = document.querySelector(`.sl[data-k="${k}"] input`); i.value = v; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); }, [k, v]);
  const pic = () => w.evaluate(() => { const A = document.querySelector('#stA'); const a = A.getContext('2d').getImageData(0, 0, A.width, A.height).data; let s = 0; for (let i = 0; i < a.length; i += 64) s += a[i] + a[i + 1] + a[i + 2]; return s; });
  const p0 = await pic();
  await slide('Contrast2012', 40); await slide('ev', 0.5); await slide('IncrementalTemperature', 20); await slide('GrainAmount', 15); await w.waitForTimeout(500);
  ok('moving sliders changes the after picture', (await pic()) !== p0);
  ok('the moved value is shown', (await w.locator('.sl[data-k="Contrast2012"] output').textContent()) === '+40');
  await w.locator('.stitem[data-sid="b-film"]').click(); await w.waitForTimeout(300);
  ok('picking another style first warns that the changes are not saved', await w.locator('.stitem.on[data-sid^="u-"]').count() === 1);
  await w.locator('#stPName').fill('Test Preset');
  await w.locator('#stSaveNew').click(); await w.waitForTimeout(600);
  const ps = await w.evaluate(() => (window.__cull.S.settings.styles || []).find(s => s.name === 'Test Preset'));
  ok('saved as a preset of your own', !!ps && ps.crs.Contrast2012 === '+40' && ps.crs.Highlights2012 === '-58' && ps.evAdj === 0.5 && ps.crs.IncrementalTemperature === '+20' && ps.adjWb && ps.crs.GrainAmount === '15' && ps.crs.GrainSize === '25');
  ok('the preset is listed and chosen', await w.locator('.stitem.on b').textContent() === 'Test Preset');
  await slide('Shadows2012', 10); await w.waitForTimeout(200);
  ok('Update button shown for a changed preset of yours', await w.locator('#stUpd').isVisible());
  await w.locator('#stUpd').click(); await w.waitForTimeout(600);
  const ps2 = await w.evaluate(() => (window.__cull.S.settings.styles || []).filter(s => s.name === 'Test Preset'));
  ok('Update changes the preset in place', ps2.length === 1 && ps2[0].crs.Shadows2012 === '+10' && ps2[0].id === ps.id);
  // the preset's settings as written for a JPEG and a RAW photo
  const dv = await w.evaluate(async id => { const D = await import('./js/develop.mjs'); const st = window.__cull.S.settings.styles.find(s => s.id === id); return { jpg: D.settingsFor(st, { ev: D.totalEv(st, 0.3), raw: false }).crs, raw: D.settingsFor(st, { ev: D.totalEv(st, 0.3), raw: true }).crs }; }, ps.id);
  ok(`exposure = photo brightness + the preset's change (${dv.jpg.Exposure2012})`, dv.jpg.Exposure2012 === '+0.80');
  ok('warmth goes to JPEG photos, not RAW (Lightroom keeps RAW white balance as shot)', dv.jpg.IncrementalTemperature === '+20' && !dv.raw.IncrementalTemperature && !dv.jpg.Temperature);
  await w.screenshot({ path: shots + '/styles-sliders.png' });
  await w.locator('#stClose').click();
  // survives a restart
  await w.evaluate(() => window.__cull.save(true));
  await app.close();
  const app2 = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_USER_DATA: ud, CSP_DEFAULT_UI: 'pro' } });
  const w2 = await app2.firstWindow(); for (let i = 0; i < 40 && !(await w2.evaluate(() => !!(window.__cull && window.__cull.S.project))); i++) await w2.waitForTimeout(500);
  await w2.waitForTimeout(1000);
  ok('styles are kept after a restart', await w2.evaluate(() => window.__cull.S.items.filter(it => it.style).length) === applied.length && await w2.evaluate(() => (window.__cull.S.settings.styles || []).length) === 2);
  ok('no page errors ' + JSON.stringify(errs), !errs.length);
  await app2.close();
})().catch(e => { console.error(e); process.exit(1); });
