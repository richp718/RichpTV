// Unit tests: XMP merge, RAW preview extraction, scoring and grouping rules, styles (develop settings).
// Run: npm test   (needs the fixtures for the RAW tests: npm run fixtures)
'use strict';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const xmp = require('../src/main/xmp');
const raw = require('../src/main/raw');
const exifr = require('exifr');

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('  ok  ', name); } catch (e) { fail++; console.log('  FAIL', name, '\n       ', e.message); } }

(async () => {
  const eng = await import('../src/renderer/js/engine.mjs');
  const { BUILTIN_PROFILES } = await import('../src/renderer/js/profiles.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cull-'));
  console.log('XMP');
  await t('new sidecar holds rating and label', async () => {
    const f = path.join(tmp, 'A.NEF'); fs.writeFileSync(f, 'raw');
    await xmp.writeSidecar(f, { rating: 4, label: 'Green' });
    const x = fs.readFileSync(path.join(tmp, 'A.xmp'), 'utf8');
    assert(/xmp:Rating="4"/.test(x) && /xmp:Label="Green"/.test(x));
    assert.strictEqual(fs.readFileSync(f, 'utf8'), 'raw', 'original untouched');
  });
  await t('merge keeps Lightroom develop settings and keywords', async () => {
    const lr = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmp:Rating="1" crs:Exposure2012="+0.35" crs:WhiteBalance="Custom"><dc:subject><rdf:Bag><rdf:li>bride</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>`;
    const out = xmp.merge(lr, 5, 'Red');
    assert(/xmp:Rating="5"/.test(out) && !/xmp:Rating="1"/.test(out));
    assert(/xmp:Label="Red"/.test(out));
    assert(/crs:Exposure2012="\+0.35"/.test(out) && /crs:WhiteBalance="Custom"/.test(out) && /<rdf:li>bride<\/rdf:li>/.test(out));
  });
  await t('element-form rating is replaced, label removed when cleared', () => {
    const x = `<rdf:RDF xmlns:rdf="r"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Label="Blue"><xmp:Rating>2</xmp:Rating></rdf:Description></rdf:RDF>`;
    const out = xmp.merge(x, 3, null);
    assert(/<xmp:Rating>3<\/xmp:Rating>/.test(out) && !/Label/.test(out));
  });
  await t('namespace added when the sidecar has none', () => {
    const x = `<rdf:RDF xmlns:rdf="r"><rdf:Description rdf:about="" xmlns:crs="c" crs:Tint="+3"/></rdf:RDF>`;
    const out = xmp.merge(x, 2, null);
    assert(/xmlns:xmp="http:\/\/ns.adobe.com\/xap\/1.0\/"/.test(out) && /xmp:Rating="2"/.test(out) && /crs:Tint="\+3"/.test(out));
  });
  await t('pick / reject mapping; user label wins', () => {
    const map = { pickLabel: 'green', rejectMode: 'label', rejectLabel: 'red' };
    assert.deepStrictEqual(xmp.valuesFor({ flag: 1, stars: 3 }, map), { rating: 3, label: 'Green' });
    assert.deepStrictEqual(xmp.valuesFor({ flag: 1, stars: 0, label: 'blue' }, map), { rating: null, label: 'Blue' });
    assert.deepStrictEqual(xmp.valuesFor({ flag: -1, stars: 0 }, map), { rating: null, label: 'Red' });
    assert.deepStrictEqual(xmp.valuesFor({ flag: -1, stars: 2 }, { ...map, rejectMode: 'rating' }), { rating: -1, label: null });
  });

  console.log('RAW');
  const fx = process.env.FIXTURES;
  const nef = fx && path.join(fx, 'reception', 'DSC_4827.NEF');
  await t('embedded preview found in a Nikon-style RAW, stray SOI bytes ignored', async () => {
    if (!nef || !fs.existsSync(nef)) throw new Error('set FIXTURES=<fixtures dir> (npm run fixtures)');
    const r = await raw.rawPreview(nef, 8);
    assert(r.w >= 1600 && r.h > 0, 'size ' + r.w + 'x' + r.h);
    const o = await exifr.parse(r.data, { pick: ['Orientation'], translateValues: false });
    assert.strictEqual(o && o.Orientation, 8, 'orientation copied from RAW into preview');
  });
  await t('RAW metadata: camera, lens, ISO, aperture, shutter, capture time', async () => {
    const m = await raw.readMeta(nef);
    assert.strictEqual(m.camera, 'NIKON Z6 III');
    assert(/24-70/.test(m.lens) && m.iso === 1600 && Math.abs(m.f - 2.8) < 0.01 && Math.abs(m.shutter - 1 / 250) < 1e-6 && m.timeSource === 'exif');
  });
  await t('lossless JPEG (raw sensor data in CR2/DNG) is skipped', () => {
    const seg = (m, body) => Buffer.concat([Buffer.from([0xFF, m, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
    const sof3 = seg(0xC3, Buffer.from([8, 0, 16, 0, 16, 1, 1, 0x11, 0]));
    const sos = seg(0xDA, Buffer.from([1, 1, 0, 1, 0, 0]));
    const b = Buffer.concat([Buffer.from([0xFF, 0xD8]), sof3, sos, Buffer.alloc(64, 7), Buffer.from([0xFF, 0xD9])]);
    assert.strictEqual(raw.largestJpeg(b), null);
  });
  await t('truncated JPEG is not reported as a preview', () => {
    const seg = (m, body) => Buffer.concat([Buffer.from([0xFF, m, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
    const b = Buffer.concat([Buffer.from([0xFF, 0xD8]), seg(0xC0, Buffer.from([8, 0, 16, 0, 16, 1, 1, 0x11, 0])), seg(0xDA, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.alloc(64, 7)]);
    assert.strictEqual(raw.largestJpeg(b), null);
  });

  console.log('Engine');
  const emb = (seed, noise = 0) => { // unit vector, quantised like the worker does
    const v = new Float32Array(1024); let r = seed * 9301 + 49297;
    for (let i = 0; i < 1024; i++) { r = (r * 9301 + 49297) % 233280; v[i] = r / 233280 - 0.5; }
    if (noise) { let q = seed * 7 + 3; for (let i = 0; i < 1024; i++) { q = (q * 9301 + 49297) % 233280; v[i] += (q / 233280 - 0.5) * noise; } }
    const n = Math.hypot(...v); const qv = new Int8Array(1024);
    for (let i = 0; i < 1024; i++) qv[i] = Math.max(-127, Math.min(127, Math.round(v[i] / n * 508)));
    return Buffer.from(qv.buffer).toString('base64');
  };
  const face = (fs, es, bl = 0.1, br = 0.1, sm = 0.5) => ({ b: [0.4, 0.2, 0.6, 0.5], e: [[0.42, 0.3, 0.48, 0.33], [0.52, 0.3, 0.58, 0.33]], bl, br, sm, fs, es, lum: 120, ear: [0.3, 0.3] });
  const A = (o = {}) => ({ v: 2, src: 'image', w: 6000, h: 4000, sharp: 10, coh: 0.2, clipHi: 0.002, clipLo: 0.002, mean: 110, p05: 20, p50: 110, p95: 220, hi: 0.1, lo: 0.05, hash: 'aaaaaaaaaaaaaaaa', faces: [], comp: 0.8, subj: [0.5, 0.5], ...o });
  let n = 0;
  const item = (cap, a, e) => ({ id: 'i' + (++n), name: 'DSC_' + n, files: [{ path: '/x/DSC_' + n + '.NEF' }], capture: cap, a, flag: 0, stars: 0, _emb: e });
  const run = (items, prof = 'wedding', opts = {}) => { const embs = {}; items.forEach(i => { if (i._emb) embs[i.id] = i._emb; }); const p = BUILTIN_PROFILES.find(x => x.id === prof); return eng.scoreProject(items, embs, p, { preference: 'balanced', sensitivity: 50, names: i => i.name, ...opts }); };

  await t('burst of similar frames groups; best kept, weaker rejected', () => {
    const it = [0, 1, 2, 3].map(k => item(1000 + k * 200, A({ hash: '0f0f0f0f0f0f0f0' + k, faces: [face(10 + k * 2, 8 + k)] }), emb(1, 0.1 + k * 0.01)));
    run(it);
    assert(it.every(i => i.g && i.g === it[0].g), 'one group');
    assert.strictEqual(it[0].gKind, 'burst');
    const best = it.reduce((a, b) => (b.score > a.score ? b : a));
    assert.strictEqual(best, it[3]); assert.strictEqual(best.rec, 'keep');
    assert(it.filter(i => i.rec === 'keep').length <= 2, 'balanced keeps at most 2');
  });
  await t('unrelated photos one second apart are not grouped', () => {
    const it = [item(5000, A({ hash: '1111111111111111' }), emb(11)), item(6000, A({ hash: 'eeeeeeeeeeeeeeee' }), emb(12))];
    run(it);
    assert(!it[0].g && !it[1].g);
  });
  await t('identical photos group even hours apart; only one kept', () => {
    const it = [item(0, A({ hash: '1234123412341234', faces: [face(12, 10)] }), emb(21)), item(3600e3 * 3, A({ hash: '1234123412341234', faces: [face(12, 10)] }), emb(21)), item(9e6, A({ hash: '9999999999999999', faces: [face(12, 10)] }), emb(77))];
    run(it, 'wedding', { preference: 'generous' });
    assert(it[0].g && it[0].g === it[1].g, 'grouped');
    assert.strictEqual(it.slice(0, 2).filter(i => i.rec === 'keep').length, 1, 'one of the twins kept');
    assert(it.slice(0, 2).some(i => (i.reasons || []).some(r => /Duplicate of/.test(r.t))));
  });
  await t('closed eyes on the main face are rejected with a reason', () => {
    const it = [item(0, A({ faces: [face(12, 10, 0.85, 0.9)] }), emb(31)), item(1e7, A({ faces: [face(12, 10)] }), emb(32)), item(2e7, A({ faces: [face(12, 10)] }), emb(33))];
    run(it);
    assert.strictEqual(it[0].rec, 'reject'); assert(/Eyes closed/.test(it[0].reasons[0].t));
    assert.strictEqual(it[1].rec, 'keep');
  });
  await t('soft focus is rejected; shallow depth of field is not', () => {
    const sharpFaces = [1, 2, 3, 4].map(k => item(k * 1e7, A({ sharp: 3, faces: [face(12, 10)] }), emb(40 + k))); // low global sharpness = blurred background
    const soft = item(9e7, A({ sharp: 3, faces: [face(3, 2.5)] }), emb(49));
    run([...sharpFaces, soft]);
    assert(sharpFaces.every(i => i.rec === 'keep'), 'sharp faces with blurred backgrounds kept');
    assert.strictEqual(soft.rec, 'reject'); assert(/focus/i.test(soft.reasons[0].t));
  });
  await t('silhouette and high-key frames are not called exposure problems', () => {
    const sil = item(0, A({ lo: 0.45, hi: 0.2, p50: 25, p95: 250, p05: 2, clipLo: 0.3 }), emb(51));
    const hk = item(1e7, A({ p50: 200, p05: 120, p95: 250, clipHi: 0.05 }), emb(52));
    const dark = item(2e7, A({ p50: 20, p95: 45, p05: 2, lo: 0.9, hi: 0 }), emb(53));
    run([sil, hk, dark, item(3e7, A(), emb(54))], 'general');
    assert(!sil.issues.under && !hk.issues.over, 'intentional looks not flagged');
    assert(dark.issues.under && dark.rec === 'reject');
  });
  await t('target count trims only below the protect line', () => {
    const it = Array.from({ length: 10 }, (_, k) => item(k * 1e7, A({ faces: [face(5 + k * 1.5, 4 + k)] }), emb(60 + k)));
    run(it, 'wedding', { target: 3 });
    const keeps = it.filter(i => i.rec === 'keep');
    assert(keeps.length >= 3);
    assert(it.filter(i => (i.reasons || []).some(r => /target/.test(r.t))).every(i => i.score < 75));
  });
  await t('duplicate sensitivity: higher groups less-similar frames, lower only near-identical ones', () => {
    const pair = nz => [item(0, A({ hash: '0123456789abcdef' }), emb(41)), item(30e3, A({ hash: 'fedcba9876543210' }), emb(41, nz))];
    let it = pair(0.65); run(it); assert(!it[0].g, 'cosine 0.83 is not grouped at 50');
    it = pair(0.65); run(it, 'wedding', { dupSens: 100 }); assert(it[0].g && it[0].g === it[1].g, 'grouped at 100');
    it = pair(0.5); run(it); assert(it[0].g && it[0].g === it[1].g, 'cosine 0.89 grouped at 50');
    it = pair(0.5); run(it, 'wedding', { dupSens: 0 }); assert(!it[0].g, 'not grouped at 0');
  });
  await t('focus sensitivity: higher calls a slightly soft photo blurry, lower lets it pass', () => {
    const set = () => [10, 10, 10, 10, 5.5].map((fs, k) => item(k * 1e7, A({ hash: k + 'a1b2c3d4e5f6a7b', faces: [face(fs, fs)] }), emb(50 + k)));
    let it = set(); run(it, 'wedding', { focusSens: 100 }); assert(it[4].issues.blurry, 'blurry at 100');
    it = set(); run(it, 'wedding', { focusSens: 0 }); assert(!it[4].issues.blurry, 'fine at 0');
  });
  await t('closed-eye sensitivity: half-closed eyes count as closed only when set high', () => {
    const set = () => [item(0, A({ faces: [face(12, 10, 0.45, 0.45)] }), emb(61)), item(1e7, A({ faces: [face(12, 10)] }), emb(62))];
    let it = set(); run(it); assert(!it[0].issues.closed, 'open at 50');
    it = set(); run(it, 'wedding', { eyeSens: 100 }); assert(it[0].issues.closed, 'closed at 100');
  });
  await t('real-estate brackets are kept whole', () => {
    const it = [0, 1, 2].map(k => item(1000 + k * 1500, A({ hash: 'abcabcabcabcab0' + k, p50: [40, 110, 200][k], p95: [120, 220, 255][k], clipHi: [0, 0.01, 0.2][k] }), emb(70, 0.3)));
    run(it, 'realestate');
    assert(it.every(i => i.g === it[0].g && i.gKind === 'bracket'));
    assert(it.every(i => i.rec === 'keep'));
  });
  await t('automatic decisions never override a photographer flag (projectStats counts)', () => {
    const it = [item(0, A(), emb(80)), item(1e7, A({ sharp: 0.5 }), emb(81))];
    it[1].flag = 1; it[1].flagSource = 'user';
    run(it, 'general');
    const s = eng.projectStats(it);
    assert.strictEqual(s.picks, 1); assert.strictEqual(it[1].flag, 1);
  });

  console.log('Styles');
  const D = await import('../src/renderer/js/develop.mjs');
  const LRX = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmp:Rating="4" crs:ProcessVersion="15.4" crs:WhiteBalance="Custom" crs:Temperature="5400" crs:Exposure2012="+0.65" crs:Highlights2012="-58" crs:Shadows2012="+41" crs:HasCrop="True" crs:CropTop="0.02" crs:LensProfileName="Adobe (Nikon)" crs:CameraProfile="Adobe Portrait" crs:HasSettings="True"><crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 14</rdf:li><rdf:li>255, 250</rdf:li></rdf:Seq></crs:ToneCurvePV2012><crs:MaskGroupBasedCorrections><rdf:Seq><rdf:li><rdf:Description crs:LocalExposure2012="+0.5"/></rdf:li></rdf:Seq></crs:MaskGroupBasedCorrections></rdf:Description></rdf:RDF></x:xmpmeta>`;
  await t('a Lightroom sidecar becomes a style without crop, masks, lens or rating', () => {
    const st = D.parseStyleXmp(LRX, 'Wedding.xmp');
    assert.strictEqual(st.name, 'Wedding'); assert.strictEqual(st.crs.Highlights2012, '-58'); assert(st.el.ToneCurvePV2012);
    assert(!st.crs.CropTop && !st.crs.HasCrop && !st.crs.LensProfileName && !st.crs.Rating && !st.el.MaskGroupBasedCorrections);
    assert(st.notes.local && st.notes.crop && st.notes.wb);
  });
  await t('a Lightroom preset .xmp is read with its name', () => {
    const pr = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:PresetType="Normal" crs:UUID="AB" crs:SupportsAmount="True" crs:Contrast2012="+20" crs:HasSettings="True"><crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Golden Hour</rdf:li></rdf:Alt></crs:Name></rdf:Description></rdf:RDF></x:xmpmeta>`;
    const st = D.parseStyleXmp(pr, 'x.xmp');
    assert.strictEqual(st.name, 'Golden Hour'); assert.strictEqual(st.crs.Contrast2012, '+20'); assert(!st.crs.PresetType && !st.crs.UUID && !st.crs.SupportsAmount);
  });
  await t('settings per photo: own brightness, camera white balance, JPEG without camera profile', () => {
    const st = D.parseStyleXmp(LRX, 'W.xmp');
    const r = D.settingsFor(st, { ev: 0.3, raw: true }), j = D.settingsFor(st, { ev: -0.2, raw: false, wb: true });
    assert.strictEqual(r.crs.Exposure2012, '+0.30'); assert(!r.crs.Temperature && !r.crs.WhiteBalance); assert.strictEqual(r.crs.CameraProfile, 'Adobe Portrait');
    assert.strictEqual(j.crs.Exposure2012, '-0.20'); assert(!j.crs.Temperature && !j.crs.CameraProfile); assert.strictEqual(r.crs.HasSettings, 'True');
  });
  await t('auto brightness leaves good and night photos alone, fixes dark ones', () => {
    assert.strictEqual(D.autoEv({ p50: 120, p95: 220 }), 0);
    assert.strictEqual(D.autoEv({ p50: 40, p95: 230, clipHi: 0.03 }), 0);
    assert(D.autoEv({ p50: 40, p95: 90 }) >= 1); assert(D.autoEv({ p50: 220, p95: 252 }) >= -0.75);
  });
  await t('a neutral style leaves the picture unchanged; built-in styles change it', () => {
    const w = 40, h = 30, px = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < px.length; i++) px[i] = (i * 37 + 11) % 256;
    const a = px.slice(); D.render(a, w, h, {}, {}); let mx = 0; for (let i = 0; i < a.length; i++) if (i % 4 !== 3) mx = Math.max(mx, Math.abs(a[i] - px[i]));
    assert(mx <= 1, 'max diff ' + mx);
    for (const b of D.BUILTIN) { const c = px.slice(); D.render(c, w, h, b.crs, b.el); let d = 0; for (let i = 0; i < c.length; i++) d += Math.abs(c[i] - px[i]); assert(d / c.length > 1, b.name); }
  });
  await t('style into a new sidecar; your Lightroom edits kept unless replacing is asked for', async () => {
    const f = path.join(tmp, 'S1.NEF'), g = path.join(tmp, 'S2.NEF'); fs.writeFileSync(f, 'raw'); fs.writeFileSync(g, 'raw');
    const dev = D.settingsFor(D.BUILTIN[1], { ev: 0.4, raw: true });
    let r = await xmp.writeSidecar(f, { rating: 3, label: null, dev });
    let x = fs.readFileSync(path.join(tmp, 'S1.xmp'), 'utf8');
    assert(r.styled && /csp:Style="Warm Wedding"/.test(x) && /crs:Exposure2012="\+0.40"/.test(x) && /xmp:Rating="3"/.test(x));
    fs.writeFileSync(path.join(tmp, 'S2.xmp'), LRX);
    r = await xmp.writeSidecar(g, { rating: 5, label: null, dev }, path.join(tmp, 'bk'));
    x = fs.readFileSync(path.join(tmp, 'S2.xmp'), 'utf8');
    assert(r.keptEdits && /crs:Highlights2012="-58"/.test(x) && /xmp:Rating="5"/.test(x));
    r = await xmp.writeSidecar(g, { rating: 5, label: null, dev }, path.join(tmp, 'bk'), { replaceEdits: true });
    x = fs.readFileSync(path.join(tmp, 'S2.xmp'), 'utf8');
    assert(r.styled && !/-58/.test(x) && !/MaskGroup/.test(x) && /xmlns:tiff=/.test(x) && (x.match(/xmlns:crs=/g) || []).length === 1);
    assert.strictEqual(fs.readFileSync(g, 'utf8'), 'raw');
  });
  await t('JPEG copy: style inside the file, image data untouched, one XMP block', async () => {
    const src = process.env.FIXTURES && fs.existsSync(process.env.FIXTURES) ? require('child_process').execSync(`find "${process.env.FIXTURES}" -iname "*.jpg" | head -1`).toString().trim() : '';
    if (!src) throw new Error('set FIXTURES=<fixtures dir> (npm run fixtures)');
    const c = path.join(tmp, 'copy.jpg'); fs.copyFileSync(src, c); const before = fs.readFileSync(c);
    const dev = D.settingsFor(D.BUILTIN[2], { ev: 0.2, raw: false });
    await xmp.writeJpegXmp(c, { rating: 4, label: 'Green', dev });
    await xmp.writeJpegXmp(c, { rating: 2, label: null, dev });
    const b = fs.readFileSync(c), p = xmp.readJpegXmp(b);
    assert(p && /csp:Style="Bright &amp; Airy"/.test(p.xml) && /xmp:Rating="2"/.test(p.xml));
    assert.strictEqual(D.parseStyleXmp(p.xml).crs.Highlights2012, '-45');
    assert(b.slice(b.length - 4000).equals(before.slice(before.length - 4000)));
    assert.strictEqual(b.toString('latin1').split('http://ns.adobe.com/xap/1.0/\0').length, 2);
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
