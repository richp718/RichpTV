// Analysis worker: one photo at a time, off the UI thread.
// Classic image measurements (focus, exposure, hashes, motion blur) are plain image
// processing. Faces, eyes, blinks and smiles come from Google's MediaPipe Face Landmarker
// model; visual similarity from a MobileNet-V3 image embedder. Both run locally.
import { FilesetResolver, FaceLandmarker, ImageEmbedder } from '/vendor/mediapipe/vision_bundle.mjs';
import ModuleFactory from '/vendor/mediapipe/wasm/vision_wasm_module_internal.js';

let cfg = null, landmarker = null, embedder = null, backend = 'none', glRenderer = '', mlError = null;
const EYE_A = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_B = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];
const ANALYSIS_EDGE = 1600, THUMB_EDGE = 1024; // 1024 px keeps grid photos sharp on high-DPI screens

function glInfo() {
  try {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  } catch (e) { return null; }
}

async function init(c) {
  cfg = c;
  glRenderer = glInfo() || '';
  const software = /swiftshader|llvmpipe|software/i.test(glRenderer);
  if (!cfg.ml) { backend = 'off'; return; }
  try {
    const files = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm', true);
    const useGpu = cfg.gpu && glRenderer && !software;
    const mk = async delegate => {
      self.ModuleFactory = ModuleFactory;
      return FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/models/face_landmarker.task', delegate },
        ...(delegate === 'GPU' ? { canvas: new OffscreenCanvas(1, 1) } : {}),
        runningMode: 'IMAGE', numFaces: 20, outputFaceBlendshapes: true,
        minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5
      });
    };
    landmarker = await mk(useGpu ? 'GPU' : 'CPU');
    backend = useGpu ? 'GPU' : 'CPU';
    self.ModuleFactory = ModuleFactory;
    embedder = await ImageEmbedder.createFromOptions(files, { baseOptions: { modelAssetPath: '/models/mobilenet_v3_small.tflite', delegate: 'CPU' }, l2Normalize: true, quantize: false });
  } catch (e) { mlError = String(e && e.message || e); backend = 'failed'; }
}

let utifReady = null;
async function loadUtif() {
  if (!utifReady) utifReady = (async () => {
    const pako = await import('/vendor/pako/dist/pako.esm.mjs');
    self.pako = pako.default || pako;
    const code = await (await fetch('/vendor/utif/UTIF.js')).text();
    (0, eval)(code);
  })();
  return utifReady;
}
async function decodeTiff(buf) {
  await loadUtif();
  const ifds = self.UTIF.decode(buf);
  const page = ifds.reduce((a, b) => ((b.width || 0) * (b.height || 0) > (a.width || 0) * (a.height || 0) ? b : a), ifds[0]);
  self.UTIF.decodeImage(buf, page, ifds);
  const rgba = self.UTIF.toRGBA8(page);
  return createImageBitmap(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, page.width * page.height * 4), page.width, page.height));
}

function grayOf(data, n) {
  const g = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  return g;
}
function blur3(g, w, h) { // separable [1 2 1]/4 to keep sensor noise from reading as detail
  const t = new Float32Array(g.length), o = new Float32Array(g.length);
  for (let y = 0; y < h; y++) { const r = y * w; t[r] = g[r]; t[r + w - 1] = g[r + w - 1]; for (let x = 1; x < w - 1; x++) t[r + x] = (g[r + x - 1] + 2 * g[r + x] + g[r + x + 1]) / 4; }
  for (let x = 0; x < w; x++) { o[x] = t[x]; o[(h - 1) * w + x] = t[(h - 1) * w + x]; }
  for (let y = 1; y < h - 1; y++) for (let x = 0; x < w; x++) { const i = y * w + x; o[i] = (t[i - w] + 2 * t[i] + t[i + w]) / 4; }
  return o;
}
function lapVar(g, w, x0, y0, x1, y1) {
  let s = 0, s2 = 0, c = 0;
  for (let y = Math.max(1, y0); y < y1 - 1; y++) for (let x = Math.max(1, x0); x < x1 - 1; x++) {
    const i = y * w + x, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    s += l; s2 += l * l; c++;
  }
  return c ? Math.sqrt(Math.max(0, s2 / c - (s / c) ** 2)) : 0;
}
async function cropSharpness(bitmap, box, outW) { // box in pixels of bitmap; resampled to a fixed width
  const sx = Math.max(0, Math.floor(box[0])), sy = Math.max(0, Math.floor(box[1]));
  const sw = Math.min(bitmap.width - sx, Math.ceil(box[2] - box[0])), sh = Math.min(bitmap.height - sy, Math.ceil(box[3] - box[1]));
  if (sw < 4 || sh < 4) return { sharp: 0, lum: 0 };
  const oh = Math.max(4, Math.round(outW * sh / sw));
  const c = new OffscreenCanvas(outW, oh), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, oh);
  const d = x.getImageData(0, 0, outW, oh).data;
  const g = blur3(grayOf(d, outW * oh), outW, oh);
  let lum = 0, lum2 = 0; for (let i = 0; i < g.length; i++) { lum += g[i]; lum2 += g[i] * g[i]; }
  lum /= g.length;
  const std = Math.sqrt(Math.max(0, lum2 / g.length - lum * lum));
  // Contrast-normalised so a dark or flat-lit face is not mistaken for a soft one
  return { sharp: lapVar(g, outW, 0, 0, outW, oh) * 40 / (std + 12), lum };
}

function iou(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i || 1);
}
const bsc = (bs, name) => { const c = bs && bs.categories.find(k => k.categoryName === name); return c ? c.score : 0; };
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

function facesFrom(res, ox, oy, sx, sy) { // map tile-normalised landmarks to whole-image normalised
  const out = [];
  res.faceLandmarks.forEach((lm, k) => {
    const P = lm.map(p => ({ x: ox + p.x * sx, y: oy + p.y * sy }));
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    for (const p of P) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const eb = idx => { let a = 1, b = 1, c = 0, d = 0; for (const i of idx) { a = Math.min(a, P[i].x); b = Math.min(b, P[i].y); c = Math.max(c, P[i].x); d = Math.max(d, P[i].y); } return [a, b, c, d]; };
    const bs = res.faceBlendshapes && res.faceBlendshapes[k];
    out.push({
      b: [x0, y0, x1, y1].map(v => Math.min(1, Math.max(0, v))),
      e: [eb(EYE_A), eb(EYE_B)],
      bl: bsc(bs, 'eyeBlinkLeft'), br: bsc(bs, 'eyeBlinkRight'),
      sm: (bsc(bs, 'mouthSmileLeft') + bsc(bs, 'mouthSmileRight')) / 2,
      ear: [dist(P[159], P[145]) / (dist(P[33], P[133]) || 1), dist(P[386], P[374]) / (dist(P[362], P[263]) || 1)]
    });
  });
  return out;
}

async function detectFaces(canvas, aw, ah) {
  const whole = await createImageBitmap(canvas);
  let faces = facesFrom(landmarker.detect(whole), 0, 0, 1, 1);
  whole.close();
  const biggest = faces.reduce((m, f) => Math.max(m, (f.b[2] - f.b[0]) * (f.b[3] - f.b[1])), 0);
  // Group photos: faces under ~5% of the frame width are often missed by the
  // short-range detector, so look again in four overlapping quarter tiles.
  if (cfg.smallFaces && biggest < 0.02) {
    const T = 0.6;
    for (const [ox, oy] of [[0, 0], [1 - T, 0], [0, 1 - T], [1 - T, 1 - T]]) {
      const tile = await createImageBitmap(canvas, Math.round(ox * aw), Math.round(oy * ah), Math.round(T * aw), Math.round(T * ah));
      const more = facesFrom(landmarker.detect(tile), ox, oy, T, T);
      tile.close();
      for (const f of more) if (!faces.some(g => iou(g.b, f.b) > 0.3)) faces.push(f);
    }
  }
  faces = faces.filter(f => (f.b[2] - f.b[0]) * aw >= 18);
  // Second look: the detector sometimes "finds" a face on round, shiny things (balloons, lamps).
  // A real face is found again in the same place when the area around it is cropped and enlarged,
  // and again when that crop is mirrored; those false detections are not. Tested: real faces
  // overlap 0.66-0.97, shiny balloons 0.
  const kept = [];
  let dropped = 0;
  for (const f of faces) {
    const [a, b] = await recheck(canvas, f.b, aw, ah);
    if (Math.min(a, b) >= 0.4) kept.push(f); else dropped++;
  }
  detectFaces.dropped = dropped;
  return kept;
}
const boxOf = P => { let a = 1, b = 1, c = 0, d = 0; for (const p of P) { a = Math.min(a, p.x); b = Math.min(b, p.y); c = Math.max(c, p.x); d = Math.max(d, p.y); } return [a, b, c, d]; };
async function recheck(canvas, box, W, H) {
  const fw = (box[2] - box[0]) * W, fh = (box[3] - box[1]) * H, s = Math.max(fw, fh) * 2.2;
  const sx = (box[0] + box[2]) / 2 * W - s / 2, sy = (box[1] + box[3]) / 2 * H - s / 2, N = 256;
  const out = [];
  for (const flip of [false, true]) {
    const c = new OffscreenCanvas(N, N), x = c.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, N, N);
    if (flip) { x.translate(N, 0); x.scale(-1, 1); }
    x.drawImage(canvas, sx, sy, s, s, 0, 0, N, N);
    let best = 0;
    for (const lm of landmarker.detect(c).faceLandmarks) {
      let b = boxOf(lm); if (flip) b = [1 - b[2], b[1], 1 - b[0], b[3]];
      best = Math.max(best, iou([(sx + b[0] * s) / W, (sy + b[1] * s) / H, (sx + b[2] * s) / W, (sy + b[3] * s) / H], box));
    }
    out.push(best);
  }
  return out;
}

function toB64(int8) { let s = ''; const u = new Uint8Array(int8.buffer); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); }

async function analyse(job) {
  const t0 = performance.now();
  const enc = encodeURIComponent(job.path);
  const meta = await (await fetch(`csp://img/meta?p=${enc}`)).json();
  const r = await fetch(`csp://img/preview?p=${enc}&o=${meta.orientation || 1}`);
  if (!r.ok) throw new Error(await r.text());
  const src = r.headers.get('x-source') || 'image';
  const isTiff = /\.tiff?$/i.test(job.path);
  const buf = await r.arrayBuffer();
  let bitmap = isTiff ? await decodeTiff(buf) : await createImageBitmap(new Blob([buf]));
  const W = bitmap.width, H = bitmap.height;
  const t1 = performance.now();

  const k = Math.min(1, ANALYSIS_EDGE / Math.max(W, H));
  const aw = Math.round(W * k), ah = Math.round(H * k);
  const cv = new OffscreenCanvas(aw, ah), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(bitmap, 0, 0, aw, ah);
  const px = cx.getImageData(0, 0, aw, ah).data;
  const n = aw * ah;
  const gray = grayOf(px, n);

  // Exposure
  const hist = new Uint32Array(256);
  let clipHi = 0, clipLo = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const v = gray[i] | 0; hist[v]++;
    if (Math.max(px[j], px[j + 1], px[j + 2]) >= 253) clipHi++;
    if (v <= 3) clipLo++;
  }
  const pct = q => { let c = 0; const t = q * n; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= t) return v; } return 255; };
  let mean = 0; for (let v = 0; v < 256; v++) mean += v * hist[v]; mean /= n;
  let hi = 0, lo = 0; for (let v = 0; v < 256; v++) { if (v > 180) hi += hist[v]; if (v < 30) lo += hist[v]; }

  // Focus map: Laplacian spread per tile on a lightly smoothed image
  const g = blur3(gray, aw, ah);
  const cols = 12, rows = Math.max(4, Math.round(cols * ah / aw));
  const tiles = [];
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) {
    tiles.push(lapVar(g, aw, Math.floor(tx * aw / cols), Math.floor(ty * ah / rows), Math.floor((tx + 1) * aw / cols), Math.floor((ty + 1) * ah / rows)));
  }
  const sorted = [...tiles].sort((a, b) => b - a);
  const top = sorted.slice(0, Math.max(2, Math.round(tiles.length * 0.08)));
  const sharp = top.reduce((a, b) => a + b, 0) / top.length;
  // Subject position estimate when there are no faces: centroid of the sharpest tiles
  let scx = 0, scy = 0, sw = 0;
  const cut = sorted[top.length - 1];
  tiles.forEach((v, i) => { if (v >= cut) { scx += ((i % cols) + 0.5) / cols * v; scy += (Math.floor(i / cols) + 0.5) / rows * v; sw += v; } });

  // Motion blur hint: gradient coherence (structure tensor) in the sharpest tiles
  let jxx = 0, jyy = 0, jxy = 0;
  tiles.forEach((v, i) => {
    if (v < cut) return;
    const tx = i % cols, ty = Math.floor(i / cols);
    const x0 = Math.max(1, Math.floor(tx * aw / cols)), x1 = Math.min(aw - 1, Math.floor((tx + 1) * aw / cols));
    const y0 = Math.max(1, Math.floor(ty * ah / rows)), y1 = Math.min(ah - 1, Math.floor((ty + 1) * ah / rows));
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
      const q = y * aw + x, gx = g[q + 1] - g[q - 1], gy = g[q + aw] - g[q - aw];
      jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
    }
  });
  const coh = (jxx + jyy) ? Math.sqrt((jxx - jyy) ** 2 + 4 * jxy * jxy) / (jxx + jyy) : 0;

  // Difference hash (64 bits)
  const hc = new OffscreenCanvas(9, 8), hx = hc.getContext('2d', { willReadFrequently: true });
  hx.drawImage(cv, 0, 0, 9, 8);
  const hd = hx.getImageData(0, 0, 9, 8).data;
  let hash = '';
  for (let y = 0; y < 8; y++) { let nib = 0; for (let x = 0; x < 8; x++) { const a = (y * 9 + x) * 4, b = a + 4; nib = (nib << 1) | (hd[a] + hd[a + 1] + hd[a + 2] > hd[b] + hd[b + 1] + hd[b + 2] ? 1 : 0); } hash += nib.toString(16).padStart(2, '0'); }

  // Thumbnail into the cache
  const tk = Math.min(1, THUMB_EDGE / Math.max(aw, ah));
  const tc = new OffscreenCanvas(Math.round(aw * tk), Math.round(ah * tk));
  const tcx = tc.getContext('2d'); tcx.imageSmoothingQuality = 'high'; tcx.drawImage(cv, 0, 0, tc.width, tc.height);
  await fetch(`csp://cache/${job.projectId}/thumb/${job.id}.jpg`, { method: 'PUT', body: await tc.convertToBlob({ type: 'image/jpeg', quality: 0.86 }) });
  if (isTiff) { // TIFFs cannot be shown by an <img>; keep a large JPEG for the viewer
    const mk = Math.min(1, 3000 / Math.max(W, H)), mc = new OffscreenCanvas(Math.round(W * mk), Math.round(H * mk));
    const mx = mc.getContext('2d'); mx.imageSmoothingQuality = 'high'; mx.drawImage(bitmap, 0, 0, mc.width, mc.height);
    await fetch(`csp://cache/${job.projectId}/mid/${job.id}.jpg`, { method: 'PUT', body: await mc.convertToBlob({ type: 'image/jpeg', quality: 0.9 }) });
  }
  const t2 = performance.now();

  // Faces and eyes (ML), measured again on full-resolution crops
  let faces = null, emb = null;
  if (landmarker && cfg.faces) {
    faces = await detectFaces(cv, aw, ah);
    for (const f of faces) {
      const fb = [f.b[0] * W, f.b[1] * H, f.b[2] * W, f.b[3] * H];
      const fr = await cropSharpness(bitmap, fb, 192);
      f.fs = +fr.sharp.toFixed(2); f.lum = Math.round(fr.lum);
      const e0 = f.e[0], e1 = f.e[1];
      const ex0 = Math.min(e0[0], e1[0]), ex1 = Math.max(e0[2], e1[2]), ey0 = Math.min(e0[1], e1[1]), ey1 = Math.max(e0[3], e1[3]);
      const padX = (ex1 - ex0) * 0.12, padY = (ey1 - ey0) * 0.6 + (ex1 - ex0) * 0.05;
      const er = await cropSharpness(bitmap, [(ex0 - padX) * W, (ey0 - padY) * H, (ex1 + padX) * W, (ey1 + padY) * H], 160);
      f.es = +er.sharp.toFixed(2);
      f.b = f.b.map(v => +v.toFixed(4)); f.e = f.e.map(b => b.map(v => +v.toFixed(4)));
      f.bl = +f.bl.toFixed(3); f.br = +f.br.toFixed(3); f.sm = +f.sm.toFixed(3); f.ear = f.ear.map(v => +v.toFixed(3));
    }
  }
  if (embedder) {
    const eb = await createImageBitmap(cv);
    const er = embedder.embed(eb);
    eb.close();
    const fe = er.embeddings[0].floatEmbedding;
    const q = new Int8Array(fe.length);
    for (let i = 0; i < fe.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(fe[i] * 127 * 4)));
    emb = toB64(q);
  }
  bitmap.close();

  // Composition (basic heuristic): main subject near a third or the centre, faces not cut by the frame
  let subj = sw ? [scx / sw, scy / sw] : [0.5, 0.5], cut0 = false;
  if (faces && faces.length) {
    const main = faces.reduce((a, b) => ((b.b[2] - b.b[0]) * (b.b[3] - b.b[1]) > (a.b[2] - a.b[0]) * (a.b[3] - a.b[1]) ? b : a));
    subj = [(main.b[0] + main.b[2]) / 2, (main.b[1] + main.b[3]) / 2];
    cut0 = faces.some(f => (f.b[0] < 0.005 || f.b[2] > 0.995 || f.b[1] < 0.005 || f.b[3] > 0.995) && (f.b[2] - f.b[0]) > 0.04);
  }
  const pts = [[1 / 3, 1 / 3], [2 / 3, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 2 / 3], [0.5, 0.5], [0.5, 1 / 3], [0.5, 0.45]];
  const dmin = Math.min(...pts.map(p => Math.hypot(p[0] - subj[0], p[1] - subj[1])));
  const comp = Math.max(0, 1 - dmin / 0.35) * (cut0 ? 0.6 : 1);

  const tmax = sorted[0] || 1;
  return {
    a: {
      v: 3, te: THUMB_EDGE, src, w: W, h: H, sharp: +sharp.toFixed(2), coh: +coh.toFixed(3),
      tiles: { c: cols, r: rows, v: tiles.map(v => Math.round(v / tmax * 255)) },
      clipHi: +(clipHi / n).toFixed(4), clipLo: +(clipLo / n).toFixed(4), mean: Math.round(mean),
      p05: pct(0.05), p50: pct(0.5), p95: pct(0.95), hi: +(hi / n).toFixed(3), lo: +(lo / n).toFixed(3),
      hash, faces, fdrop: detectFaces.dropped || 0, comp: +comp.toFixed(3), subj: subj.map(v => +v.toFixed(3)), ml: backend,
      ms: { decode: Math.round(t1 - t0), measure: Math.round(t2 - t1), ml: Math.round(performance.now() - t2) }
    },
    meta, emb
  };
}

self.onmessage = async e => {
  const m = e.data;
  if (m.type === 'init') {
    await init(m.cfg);
    self.postMessage({ type: 'ready', backend, glRenderer, mlError });
  } else if (m.type === 'faces') { // Video Mode: faces and eyes on one frame grabbed from a clip
    try {
      if (!landmarker) throw new Error('face model not available');
      const bmp = await createImageBitmap(await (await fetch(m.url)).blob());
      const cv = new OffscreenCanvas(bmp.width, bmp.height); cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
      const faces = await detectFaces(cv, cv.width, cv.height);
      self.postMessage({ type: 'faces', id: m.id, faces: faces.map(f => ({ b: f.b.map(v => +v.toFixed(3)), bl: +f.bl.toFixed(3), br: +f.br.toFixed(3), ear: f.ear && f.ear.map(v => +v.toFixed(3)) })) });
    } catch (err) { self.postMessage({ type: 'faces', id: m.id, faces: null, error: String(err && err.message || err) }); }
  } else if (m.type === 'job') {
    try { self.postMessage({ type: 'result', id: m.job.id, ...(await analyse(m.job)) }); }
    catch (err) { self.postMessage({ type: 'error', id: m.job.id, error: String(err && err.message || err) }); }
  }
};
