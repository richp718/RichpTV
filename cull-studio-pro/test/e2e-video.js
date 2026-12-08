// Video Mode in the real app: make an album from a folder of clips, wait for culling, check the
// decisions, the player (direct and preview copy), timeline, best moment, stills, flags and export.
// Usage: node test/e2e-video.js <clipsFolder> <outDir>   (clip folder made by this script if empty)
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
const video = require('../src/main/video');
const [clipsDir, outDir] = [process.argv[2], process.argv[3]];
fs.mkdirSync(outDir, { recursive: true });
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };

function makeClips(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const ff = video.findBins().ffmpeg, base = path.join(outDir, 'base.png');
  execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=1,noise=alls=25:allf=u', '-frames:v', '1', base]);
  const N = 'noise=alls=6:allf=t', SH = "'320+14*sin(2*PI*5*t)+9*sin(2*PI*3.3*t+1)':'180+10*sin(2*PI*4.1*t)+7*sin(2*PI*6.7*t+2)'";
  // H.264 plays in the built-in player when the encoder is there; otherwise MPEG-4, which needs a preview copy (also tested)
  let h264 = !process.env.CSP_TEST_MPEG4; if (h264) try { execFileSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:d=0.1', '-c:v', 'libx264', '-f', 'null', '-']); } catch (e) { h264 = false; }
  const enc = h264 ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'] : ['-c:v', 'mpeg4', '-q:v', '3'];
  const mk = (name, secs, vf, codec = enc) => execFileSync(ff, ['-v', 'error', '-y', '-loop', '1', '-i', base, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${secs}`, '-t', String(secs), '-vf', vf, ...codec, '-pix_fmt', codec.includes('prores_ks') ? 'yuv422p10le' : 'yuv420p', '-r', '25', '-shortest', ...(codec.includes('prores_ks') ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac']), path.join(dir, name)]);
  mk('C001_steady.mp4', 8, `crop=1280:720:320:180,${N}`);
  mk('C002_shaky.mp4', 6, `crop=1280:720:${SH},${N}`);
  mk('C003_mixed.mp4', 12, `crop=1280:720:'if(lt(t,5),320+14*sin(2*PI*5*t)+9*sin(2*PI*3.3*t+1),320)':'if(lt(t,5),180+10*sin(2*PI*4.1*t),180)',${N}`);
  mk('C004_blurry.mp4', 6, `crop=1280:720:320:180,gblur=sigma=5,${N}`);
  mk('C005_short.mp4', 1, `crop=1280:720:320:180,${N}`);
  mk('C006_prores.mov', 5, `crop=1280:720:'40+80*t':180,${N}`, ['-c:v', 'prores_ks', '-profile:v', '0']);
  const rdc = path.join(dir, 'A001.RDM', 'A001_C007_0612XY.RDC'); fs.mkdirSync(rdc, { recursive: true });
  fs.writeFileSync(path.join(rdc, 'A001_C007_0612XY_001.R3D'), 'not a real r3d');
  fs.mkdirSync(path.join(dir, 'Proxy'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'C001_steady.mp4'), path.join(dir, 'Proxy', 'A001_C007_0612XY_P.mp4'));
  fs.writeFileSync(path.join(dir, 'B001_C008.braw'), 'not a real braw');
  return h264;
}

(async () => {
  if (!fs.existsSync(clipsDir) || !fs.readdirSync(clipsDir).length) makeClips(clipsDir);
  const snap = d => { const o = {}; const walk = p => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, e.name); if (e.isDirectory()) walk(q); else { const st = fs.statSync(q); o[q] = st.size + ':' + st.mtimeMs; } } }; walk(d); return JSON.stringify(o); };
  const before = snap(clipsDir);
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'video', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w = await app.firstWindow(); const errs = []; w.on('pageerror', e => errs.push(e.message));
  await w.setViewportSize({ width: 1672, height: 941 }); await w.waitForTimeout(1500);
  ok('Video switch is on', await w.locator('#uiMode [data-mode=video].on').count() === 1);
  await w.locator('#tabs [data-page=cull]').click(); await w.waitForTimeout(500);
  ok('empty Video Mode asks to choose clips', await w.locator('#vNew3').isVisible());
  await w.screenshot({ path: path.join(outDir, 'v0-empty.png') });
  await w.evaluate(d => window.__cull.createVideoAlbum([d], 'Johnson Wedding – Video'), clipsDir);
  await w.waitForTimeout(1500);
  await w.screenshot({ path: path.join(outDir, 'v1-running.png') });
  for (let t = 0; t < 400; t++) { await w.waitForTimeout(700); if (await w.evaluate(() => { const V = window.__cull.VS; return V.album && !V.run.active && V.clips.length && V.clips.every(c => c.a || c.err); })) break; }
  const st = await w.evaluate(() => { const V = window.__cull.VS; return V.clips.map(c => ({ n: c.name, d: (V.J.get(c.id) || {}).decision || null, err: c.code || c.err || null, proxy: !!c.proxy, eyes: !!c.eyesDone, r: (V.J.get(c.id) || { reasons: [] }).reasons.map(x => x.t) })); });
  console.log(st.map(x => `   ${x.n}: ${x.d || x.err}  ${x.r.join(' | ')}`).join('\n'));
  const D = n => (st.find(x => x.n.includes(n)) || {}).d;
  ok('8 clips found (RED segments + proxy = 1 clip, proxy not listed)', st.length === 8);
  ok('steady clip Selected', D('steady') === 'keep');
  ok('shaky clip Not selected', D('shaky') === 'reject');
  ok('mixed clip Selected (steady part)', D('mixed') === 'keep');
  ok('blurry clip Not selected', D('blurry') === 'reject');
  ok('1 s clip Not selected', D('short') === 'reject');
  ok('ProRes pan Selected', D('prores') === 'keep');
  ok('RED clip checked from its proxy', D('A001_C007') === 'keep' && st.find(x => x.n.includes('A001_C007')).proxy);
  ok('BRAW without proxy is listed, not checked', (st.find(x => x.n === 'B001_C008') || {}).err === 'NO_PROXY');
  ok('faces / eyes pass ran on every checked clip', st.filter(x => x.d).every(x => x.eyes));
  const side = await w.locator('#vside').textContent();
  ok('left side counts: ' + side.replace(/\s+/g, ' ').slice(0, 120), /Selected\s*4/.test(side) && /Shaky\s*2/.test(side));
  // player: H.264 plays directly
  await w.evaluate(() => { const V = window.__cull.VS; V.cur = V.clips.find(c => c.name.includes('mixed')).id; }); await w.evaluate(() => window.__cull.showPage('cull')); await w.waitForTimeout(1500);
  // H.264 plays at once; MPEG-4 (an LGPL ffmpeg cannot make H.264 test clips) gets a preview copy first
  let p1 = null;
  for (let i = 0; i < 60; i++) { p1 = await w.evaluate(() => { const v = document.querySelector('#vplayer'); return v && { rs: v.readyState, w: v.videoWidth, t: v.currentTime, src: v.src }; }); if (p1 && p1.w > 0) break; await w.waitForTimeout(500); }
  ok('mixed clip loads in the player and opens on its best moment: ' + JSON.stringify(p1), p1 && p1.w > 0 && p1.t >= 4);
  ok('timeline shows good / bad stretches and the best moment', await w.locator('#vtrack .seg.q0').count() >= 1 && await w.locator('#vtrack .seg.q2').count() >= 1 && await w.locator('#vio').isVisible());
  await w.screenshot({ path: path.join(outDir, 'v2-review.png') });
  // play a moment
  await w.keyboard.press('Space'); await w.waitForTimeout(1200); await w.keyboard.press('Space');
  const played = await w.evaluate(() => document.querySelector('#vplayer').currentTime);
  ok('Space plays and pauses (' + played.toFixed(2) + ' s)', played > p1.t + 0.3);
  // drag the best moment box right
  const tb = await w.locator('#vtrack').boundingBox(), io = await w.locator('#vio').boundingBox();
  await w.mouse.move(io.x + io.width / 2, io.y + 10); await w.mouse.down(); await w.mouse.move(io.x + io.width / 2 + tb.width * 0.1, io.y + 10, { steps: 5 }); await w.mouse.up(); await w.waitForTimeout(300);
  const best = await w.evaluate(() => { const V = window.__cull.VS; const c = V.byId.get(V.cur); return c.best; });
  ok('dragging the best moment moves it (set by you): ' + JSON.stringify(best), best && best.user && best.in > 5);
  // grab a still, flag
  await w.locator('#vStill').click(); await w.waitForTimeout(300);
  ok('Grab still marks the frame', await w.evaluate(() => { const V = window.__cull.VS; return (V.byId.get(V.cur).stills || []).length === 1; }) && await w.locator('#vtrack .stl').count() === 1);
  await w.keyboard.press('x'); await w.waitForTimeout(300);
  ok('X marks it Not selected (you decided)', await w.evaluate(() => { const V = window.__cull.VS; return V.byId.get(V.cur).flag === -1; }) && /you decided/.test(await w.locator('#vright').textContent()));
  await w.keyboard.press('p'); await w.waitForTimeout(300);
  ok('P selects it again', await w.evaluate(() => { const V = window.__cull.VS; return V.byId.get(V.cur).flag === 1; }));
  // ProRes needs a preview copy
  await w.evaluate(() => { const V = window.__cull.VS; V.cur = V.clips.find(c => c.name.includes('prores')).id; window.__cull.showPage('cull'); });
  for (let t = 0; t < 60; t++) { await w.waitForTimeout(500); if (await w.evaluate(() => { const v = document.querySelector('#vplayer'); return v && v.src.includes('/prev/') && v.videoWidth > 0; })) break; }
  ok('ProRes clip plays from a preview copy', await w.evaluate(() => { const v = document.querySelector('#vplayer'); return v && v.src.includes('/prev/') && v.videoWidth > 0; }));
  // filters
  await w.locator('[data-vprob=shaky]').click(); await w.waitForTimeout(300);
  ok('Problems → Shaky shows the 2 clips with shake (shaky + mixed)', await w.locator('.vclip').count() === 2);
  await w.locator('[data-vprob=shaky]').click(); await w.locator('[data-vcat=keep]').click(); await w.waitForTimeout(300);
  ok('Selected shows the 4 kept clips', await w.locator('.vclip').count() === 4);
  // Keep: Fewer / More
  await w.locator('[data-vkeep=strict]').click(); await w.waitForTimeout(300);
  const fewer = await w.locator('.vclip').count();
  await w.locator('[data-vkeep=balanced]').click(); await w.waitForTimeout(300);
  ok('Keep: Fewer keeps fewer (' + fewer + ' ≤ 4)', fewer <= 4);
  // export with stills and proxies
  const dest = path.join(outDir, 'export'); fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest);
  await w.evaluate(async d => { window.__cull.S.settings = await window.api.settings.set({ videoExportDir: d }); }, dest);
  await w.evaluate(() => { window.__cull.VS.cur = window.__cull.VS.view[0].id; });
  await w.locator('#vExp').click(); await w.waitForTimeout(400);
  ok('export window', await w.locator('#veGo').isVisible());
  await w.screenshot({ path: path.join(outDir, 'v3-export.png') });
  const pr = await w.locator('#veProxy').count(); if (pr) await w.locator('#veProxy').check();
  await w.locator('#veGo').click();
  for (let t = 0; t < 60; t++) { await w.waitForTimeout(500); if (fs.existsSync(dest) && fs.readdirSync(dest).some(f => f.endsWith('.csv'))) break; }
  await w.waitForTimeout(800);
  const files = fs.readdirSync(dest);
  ok('export: ' + files.join(', '), files.includes('C001_steady.mp4') && files.includes('A001_C007_0612XY_001.R3D') && files.some(f => f.endsWith('.csv')) && !files.includes('C002_shaky.mp4'));
  ok('the marked still was saved as a JPEG', fs.existsSync(path.join(dest, 'Stills')) && fs.readdirSync(path.join(dest, 'Stills')).length === 1);
  ok('proxy copied into Proxies', fs.existsSync(path.join(dest, 'Proxies', 'A001_C007_0612XY_P.mp4')));
  const csv = fs.readFileSync(path.join(dest, files.find(f => f.endsWith('.csv'))), 'utf8');
  ok('CSV has best-moment times and timecode', /C003_mixed,C003_mixed\.mp4,Selected,\d+\.\d\d,\d+\.\d\d,\d\d:\d\d:\d\d:\d\d/.test(csv));
  // restart: album, flags, stills and best moment survive
  await w.evaluate(() => window.__cull.showPage('home')); await w.waitForTimeout(800);
  ok('Home lists the video album with a Video tag', /Video/.test(await w.locator('.acard[data-open]').first().textContent()) && /8 clips/.test(await w.locator('.acard[data-open]').first().textContent()));
  await w.screenshot({ path: path.join(outDir, 'v4-home.png') });
  await w.locator('#wClose').click().catch(() => {});
  await app.close().catch(() => {});
  const app2 = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, CSP_DEFAULT_UI: 'video', CSP_USER_DATA: path.join(outDir, 'userdata') } });
  const w2 = await app2.firstWindow(); await w2.waitForTimeout(2500);
  await w2.locator('#tabs [data-page=cull]').click(); await w2.waitForTimeout(1200);
  const kept = await w2.evaluate(() => { const V = window.__cull.VS; const c = V.clips.find(x => x.name.includes('mixed')); return V.album && c && { flag: c.flag, stills: (c.stills || []).length, best: c.best && c.best.user, a: !!c.a }; });
  ok('after restart: album, your flag, still and best moment are kept ' + JSON.stringify(kept), kept && kept.flag === 1 && kept.stills === 1 && kept.best && kept.a);
  await app2.close();
  ok('original clips unchanged, nothing written next to them', snap(clipsDir) === before);
  ok('no page errors', errs.length === 0); if (errs.length) console.log(errs);
})().catch(e => { console.error(e); process.exit(1); });
