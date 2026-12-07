// Video tests: clip grouping and proxies, measurements on generated clips, decisions, timecode,
// stills and export. Needs ffmpeg/ffprobe (bundled dir in CSP_FFMPEG_DIR, or on PATH).
// Run: node test/video-tests.js
'use strict';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const video = require('../src/main/video');

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('  ok  ', name); } catch (e) { fail++; console.log('  FAIL', name, '\n       ', e.stack || e.message); } }

(async () => {
  const ve = await import('../src/renderer/js/vengine.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cullv-'));
  const ff = video.findBins().ffmpeg;
  const av = await video.available();
  console.log('ffmpeg:', av.ok ? (av.bundled ? 'bundled' : 'on PATH') : av.error);
  if (!av.ok) process.exit(1);

  // ---------- generated clips (native encoders only, so the LGPL build can make them) ----------
  const src = path.join(tmp, 'src'); fs.mkdirSync(src);
  const base = path.join(tmp, 'base.png');
  execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=1,noise=alls=25:allf=u', '-frames:v', '1', base]);
  const N = 'noise=alls=6:allf=t', SHAKE = "'320+14*sin(2*PI*5*t)+9*sin(2*PI*3.3*t+1)':'180+10*sin(2*PI*4.1*t)+7*sin(2*PI*6.7*t+2)'";
  const mk = (name, secs, vf, codec = ['-c:v', 'mpeg4', '-q:v', '3']) => {
    const out = path.join(src, name);
    execFileSync(ff, ['-v', 'error', '-y', '-loop', '1', '-i', base, '-t', String(secs), '-vf', vf, ...codec, '-pix_fmt', codec.includes('prores_ks') ? 'yuv422p10le' : 'yuv420p', '-r', '25', out]);
    return out;
  };
  const clipsMade = {
    steady: mk('steady.mp4', 6, `crop=1280:720:320:180,${N}`),
    pan: mk('pan.mp4', 6, `crop=1280:720:'40+100*t':180,${N}`),
    shaky: mk('shaky.mp4', 6, `crop=1280:720:${SHAKE},${N}`),
    blurry: mk('blurry.mp4', 6, `crop=1280:720:320:180,gblur=sigma=5,${N}`),
    dark: mk('dark.mp4', 6, `crop=1280:720:320:180,eq=brightness=-0.42,${N}`),
    short: mk('short.mp4', 1, `crop=1280:720:320:180,${N}`),
    mixed: mk('mixed.mp4', 10, `crop=1280:720:'if(lt(t,4),320+14*sin(2*PI*5*t)+9*sin(2*PI*3.3*t+1),320)':'if(lt(t,4),180+10*sin(2*PI*4.1*t),180)',${N}`),
    prores: mk('prores.mov', 4, `crop=1280:720:320:180,${N}`, ['-c:v', 'prores_ks', '-profile:v', '0'])
  };
  // A RED clip in two segments with a proxy in a Proxy folder, a BRAW without proxy, a BRAW with one.
  const card = path.join(src, 'A001.RDM', 'A001_C014_0612XY.RDC'); fs.mkdirSync(card, { recursive: true });
  fs.writeFileSync(path.join(card, 'A001_C014_0612XY_001.R3D'), 'r3d part 1');
  fs.writeFileSync(path.join(card, 'A001_C014_0612XY_002.R3D'), 'r3d part 2');
  fs.writeFileSync(path.join(card, 'A001_C014_0612XY.RMD'), 'red metadata');
  fs.mkdirSync(path.join(src, 'Proxy'));
  fs.copyFileSync(clipsMade.steady, path.join(src, 'Proxy', 'A001_C014_0612XY_P.mov'));
  fs.writeFileSync(path.join(src, 'B001_C003.braw'), 'braw');
  fs.writeFileSync(path.join(src, 'B001_C004.braw'), 'braw');
  fs.writeFileSync(path.join(src, 'B001_C004.sidecar'), 'sidecar');
  fs.copyFileSync(clipsMade.shaky, path.join(src, 'Proxy', 'B001_C004.mp4'));

  let clips;
  console.log('Finding clips');
  await t('R3D segments are one clip; proxies are matched and not listed twice', async () => {
    clips = await video.scan([src]);
    const red = clips.find(c => c.ext === 'r3d'), b3 = clips.find(c => c.name === 'B001_C003'), b4 = clips.find(c => c.name === 'B001_C004');
    assert(red && red.files.length === 2 && /_001\.R3D$/.test(red.path), 'two segments');
    assert(red.proxy && /A001_C014_0612XY_P\.mov$/.test(red.proxy), 'RED proxy');
    assert(b3 && b3.raw && b3.proxy === null, 'BRAW without proxy');
    assert(b4 && /B001_C004\.mp4$/.test(b4.proxy), 'BRAW proxy');
    assert(!clips.some(c => /Proxy/.test(c.path)), 'proxies are not clips');
    assert.strictEqual(clips.length, 8 + 3);
  });
  await t('sidecars go with their clip on export (.RMD, .sidecar)', async () => {
    const red = clips.find(c => c.ext === 'r3d'), b4 = clips.find(c => c.name === 'B001_C004');
    const rf = await video.clipFiles(red), bf = await video.clipFiles(b4);
    assert(rf.some(f => /\.RMD$/.test(f)) && rf.filter(f => /\.R3D$/.test(f)).length === 2);
    assert(bf.some(f => /\.sidecar$/.test(f)));
  });

  console.log('Measuring');
  const res = {};
  const cache = path.join(tmp, 'cache');
  for (const [k, f] of Object.entries(clipsMade)) {
    const c = clips.find(x => x.path === f);
    res[k] = { ...c, ...(await video.analyse(c, cache)) };
  }
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  await t('metadata: length, size, codec', () => {
    assert(Math.abs(res.steady.meta.dur - 6) < 0.1 && res.steady.meta.w === 1280 && res.steady.meta.h === 720);
    assert.strictEqual(res.prores.meta.codec, 'prores');
  });
  await t('shake: shaky clip ≫ steady clip; a smooth pan is not shake', () => {
    assert(avg(res.shaky.a.j) > 0.8, 'shaky ' + avg(res.shaky.a.j));
    assert(avg(res.steady.a.j) < 0.05, 'steady ' + avg(res.steady.a.j));
    assert(avg(res.pan.a.j) < 0.2, 'pan ' + avg(res.pan.a.j));
  });
  await t('shake is found in the right seconds (first 4 s of the mixed clip)', () => {
    const j = res.mixed.a.j;
    assert(j.slice(0, 4).every(v => v > 0.6) && j.slice(5).every(v => v < 0.1), j.join(' '));
  });
  await t('blur and darkness are measured', () => {
    assert(avg(res.blurry.a.sh) < avg(res.steady.a.sh) * 0.2);
    assert(avg(res.dark.a.m) < 40 && avg(res.steady.a.m) > 100);
  });
  await t('frames for the face check are saved every 2 s (cache only)', () => {
    const fr = fs.readdirSync(path.join(cache, 'vf')).filter(f => f.startsWith(res.mixed.id + '-'));
    assert.strictEqual(fr.length, res.mixed.a.frames); assert(fr.length >= 5);
  });
  await t('RAW clip without a proxy is not analysed (needs the RED / Blackmagic SDK)', async () => {
    const b3 = clips.find(c => c.name === 'B001_C003');
    await assert.rejects(video.analyse(b3, cache), e => e.code === 'NO_PROXY');
  });
  await t('RAW clip with a proxy is analysed from the proxy', async () => {
    const red = clips.find(c => c.ext === 'r3d');
    const r = await video.analyse(red, cache);
    assert.strictEqual(r.a.src, 'proxy'); assert(avg(r.a.j) < 0.05);
  });

  console.log('Decisions');
  const all = Object.values(res);
  const ref = ve.sharpRef(all);
  const J = k => ve.judge(res[k], ref, { pref: 'balanced' });
  await t('steady, sharp clip is Selected; reasons say why', () => {
    const r = J('steady');
    assert.strictEqual(r.decision, 'keep');
    assert(r.reasons.some(x => /Steady all the way/.test(x.t)) && r.reasons.some(x => /In focus through the best moment/.test(x.t)), JSON.stringify(r.reasons));
  });
  await t('pan is Selected (moving the camera on purpose is fine)', () => assert.strictEqual(J('pan').decision, 'keep'));
  await t('shaky clip is Not selected: "Shaky for most of the clip"', () => {
    const r = J('shaky'); assert.strictEqual(r.decision, 'reject'); assert(r.issues.shaky);
    assert(r.reasons.some(x => x.t === 'Shaky for most of the clip'));
  });
  await t('blurry and dark clips are Not selected', () => {
    const b = J('blurry'), d = J('dark');
    assert.strictEqual(b.decision, 'reject'); assert(b.issues.blur);
    assert.strictEqual(d.decision, 'reject'); assert(d.issues.dark);
  });
  await t('very short clip is Not selected', () => { const r = J('short'); assert.strictEqual(r.decision, 'reject'); assert(r.issues.short && /Very short/.test(r.reasons[0].t)); });
  await t('mixed clip: Selected, best moment is in the steady part, "Shaky at the start"', () => {
    const r = J('mixed');
    assert.strictEqual(r.decision, 'keep');
    assert(r.best.in >= 4, 'best moment ' + JSON.stringify(r.best));
    assert(r.reasons.some(x => x.t === 'Shaky at the start'), JSON.stringify(r.reasons));
  });
  await t('Fewer / More changes what is kept', () => {
    const c = { a: { sh: [ref, ref, ref, 1, 1, 1, 1], j: [0, 0, 0, 0, 0, 0, 0], m: [120, 120, 120, 120, 120, 120, 120] }, meta: { dur: 7 } };
    assert.strictEqual(ve.judge(c, ref, { pref: 'generous' }).decision, 'keep');
    assert.strictEqual(ve.judge(c, ref, { pref: 'strict' }).decision, 'reject');
  });
  await t('shake sensitivity: higher flags shake sooner', () => {
    const c = { a: { sh: Array(6).fill(ref), j: Array(6).fill(0.4), m: Array(6).fill(120) }, meta: { dur: 6 } };
    assert.notStrictEqual(ve.judge(c, ref, { sens: { shake: 100 } }).decision, 'keep');
    assert.strictEqual(ve.judge(c, ref, { sens: { shake: 0 } }).decision, 'keep');
  });
  await t('closed eyes are listed with their time and make that second only "okay"', () => {
    const c = { a: { sh: Array(8).fill(ref), j: Array(8).fill(0), m: Array(8).fill(120) }, meta: { dur: 8 }, eyes: [{ t: 2, faces: [{ bl: 0.9, br: 0.9 }] }, { t: 4, faces: [{ bl: 0.05, br: 0.1 }] }] };
    const r = ve.judge(c, ref, {});
    assert.strictEqual(r.q[2], 1); assert.strictEqual(r.q[4], 2);
    assert(r.reasons.some(x => x.t === 'Closed eyes at 0:02'));
  });
  await t('timecode: from the camera start timecode, and drop-frame', () => {
    assert.strictEqual(ve.timecode(72.333, 25, '01:00:00:00'), '01:01:12:08');
    assert.strictEqual(ve.timecode(0, 23.976, null), '00:00:00:00');
    assert.strictEqual(ve.timecode(61, 29.97, '00:00:00;00'), '00:01:01;00'); assert.strictEqual(ve.timecode(60, 29.97, '00:00:00;00'), '00:00:59;28');
  });

  console.log('Stills and export');
  await t('a still is saved at full size; nothing is written next to the clip', async () => {
    const before = fs.readdirSync(src).sort().join();
    const out = await video.still(res.steady, 2.5, path.join(tmp, 'out', 'still.jpg'));
    const head = fs.readFileSync(out).subarray(0, 2);
    assert(head[0] === 0xff && head[1] === 0xd8);
    assert.strictEqual(fs.readdirSync(src).sort().join(), before);
  });
  await t('export copies clips (RAW segments + sidecars), stills and a CSV; originals unchanged', async () => {
    const red = clips.find(c => c.ext === 'r3d');
    const sum = f => fs.readFileSync(f).toString('base64').length + ':' + fs.statSync(f).mtimeMs;
    const before = [res.mixed.path, ...red.files].map(sum);
    const dest = path.join(tmp, 'export');
    const r = await video.exportClips([
      { clip: res.mixed, decision: 'Selected', best: { in: 5, out: 8 }, stills: [6], reasons: ['Shaky at the start'], dur: 10, tcIn: '00:00:05:00', tcOut: '00:00:08:00' },
      { clip: red, decision: 'Selected', best: { in: 0, out: 3 }, stills: [1] }
    ], { dest, stills: true, proxies: true });
    assert(!r.errors.length, r.errors.join('; '));
    assert(fs.existsSync(path.join(dest, 'mixed.mp4')) && fs.existsSync(path.join(dest, 'A001_C014_0612XY_002.R3D')) && fs.existsSync(path.join(dest, 'A001_C014_0612XY.RMD')));
    assert(fs.existsSync(path.join(dest, 'Proxies', 'A001_C014_0612XY_P.mov')));
    assert.strictEqual(fs.readdirSync(path.join(dest, 'Stills')).length, 2);
    const csv = fs.readFileSync(r.csv, 'utf8');
    assert(/mixed,mixed\.mp4,Selected,5\.00,8\.00,00:00:05:00,00:00:08:00/.test(csv), csv);
    assert.deepStrictEqual([res.mixed.path, ...red.files].map(sum), before);
    const again = await video.exportClips([{ clip: res.mixed, decision: 'Selected' }], { dest });
    assert(fs.existsSync(path.join(dest, 'mixed (2).mp4')) && again.copied === 1, 'never overwrites');
  });
  await t('preview for clips the player cannot play (WebM)', async () => {
    const out = await video.preview(res.prores, cache, () => {}, 4);
    assert(fs.statSync(out).size > 1000 && /\.webm$/.test(out));
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
