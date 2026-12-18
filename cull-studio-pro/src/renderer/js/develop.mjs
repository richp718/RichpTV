// Styles: Lightroom Classic develop settings (crs:*) read from a Lightroom .xmp (a photo's sidecar or an
// exported preset), the built-in styles, the per-photo brightness, and an approximate preview renderer.
// Shared by the window (preview), the edit worker (finished JPEGs) and the main process (writing XMP).
//
// What goes to Lightroom is Lightroom's own settings, so Lightroom shows the style exactly. The preview
// and the JPEGs this app saves are an approximation: Adobe's processing and camera profiles are not public.

// ---------- minimal XML (XMP is small, well-formed XML) ----------
const TOKEN = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function parseXml(text) {
  const root = { name: '#root', attrs: {}, kids: [], text: '' }, stack = [root];
  let m; TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] != null) { top.text += m[1]; continue; }
    if (m[3]) {
      if (m[2]) { // closing tag
        if (stack.length > 1 && top.name === m[3]) stack.pop();
        continue;
      }
      const attrs = {}; let a; ATTR.lastIndex = 0;
      while ((a = ATTR.exec(m[4] || ''))) attrs[a[1]] = unesc(a[2] != null ? a[2] : a[3]);
      const el = { name: m[3], attrs, kids: [], text: '' };
      top.kids.push(el);
      if (!m[5]) stack.push(el);
      continue;
    }
    if (m[6] != null && m[6].trim()) top.text += unesc(m[6]);
  }
  return root;
}
const find = (n, name, out = []) => { for (const k of n.kids) { if (k.name === name) out.push(k); find(k, name, out); } return out; };
export function serialize(n) {
  const at = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  if (!n.kids.length && !n.text) return `<${n.name}${at}/>`;
  return `<${n.name}${at}>${n.text ? esc(n.text) : ''}${n.kids.map(serialize).join('')}</${n.name}>`;
}

// ---------- which settings belong to a style ----------
// Preset bookkeeping, never a setting.
const PRESET_META = new Set(['PresetType', 'Cluster', 'UUID', 'SupportsAmount', 'SupportsAmount2', 'SupportsColor', 'SupportsMonochrome', 'SupportsHighDynamicRange', 'SupportsNormalDynamicRange', 'SupportsSceneReferred', 'SupportsOutputReferred', 'RequiresRGBTables', 'CameraModelRestriction', 'Copyright', 'ContactInfo', 'Name', 'ShortName', 'SortName', 'Group', 'Description', 'HasSettings', 'AlreadyApplied', 'RawFileName']);
// Belong to one photo, not to a look: crop, straightening, masks, spot removal, red eye, lens-specific data.
const PER_PHOTO = /^(HasCrop|Crop.*|Upright.*|Perspective.*|GradientBasedCorrections|CircularGradientBasedCorrections|PaintBasedCorrections|MaskGroupBasedCorrections|RetouchInfo|RetouchAreas|RedEyeInfo|LensProfileName|LensProfileFilename|LensProfileDigest|LensProfileIsEmbedded|LensProfileDistortionScale|LensProfileChromaticAberrationScale|LensProfileVignettingScale|LensManualDistortionAmount|AutoTone|AutoExposure|AutoContrast|AutoBrightness|AutoShadows)$/;
export const WB_KEYS = ['WhiteBalance', 'Temperature', 'Tint', 'IncrementalTemperature', 'IncrementalTint'];
export const LOCAL_KEYS = ['GradientBasedCorrections', 'CircularGradientBasedCorrections', 'PaintBasedCorrections', 'MaskGroupBasedCorrections', 'RetouchInfo', 'RetouchAreas', 'RedEyeInfo'];

// Read a Lightroom .xmp (sidecar, preset or embedded packet). Returns null when it holds no develop settings.
export function parseStyleXmp(text, fileName) {
  const doc = parseXml(text);
  const rdf = find(doc, 'rdf:RDF')[0];
  if (!rdf) return null;
  const crs = {}, el = {}, dropped = new Set();
  let name = '';
  for (const d of rdf.kids.filter(k => k.name === 'rdf:Description')) {
    for (const [k, v] of Object.entries(d.attrs)) if (k.startsWith('crs:')) crs[k.slice(4)] = v;
    for (const k of d.kids) {
      if (!k.name.startsWith('crs:')) continue;
      const key = k.name.slice(4);
      if (key === 'Name') { const li = find(k, 'rdf:li')[0]; name = (li ? li.text : k.text).trim(); continue; }
      if (!k.kids.length) crs[key] = k.text.trim();
      else el[key] = serialize(k);
    }
  }
  if (crs.Name) { name = name || crs.Name; }
  const hadLocal = LOCAL_KEYS.filter(k => el[k] || crs[k]);
  for (const k of Object.keys(crs)) if (PRESET_META.has(k) || PER_PHOTO.test(k)) { if (PER_PHOTO.test(k)) dropped.add(k); delete crs[k]; }
  for (const k of Object.keys(el)) if (PRESET_META.has(k) || PER_PHOTO.test(k)) { dropped.add(k); delete el[k]; }
  if (!Object.keys(crs).length && !Object.keys(el).length) return null;
  const base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.xmp$/i, '');
  return {
    name: name || base || 'My style', crs, el,
    notes: {
      local: hadLocal.length > 0, crop: [...dropped].some(k => /^Crop|^HasCrop/.test(k)),
      wb: WB_KEYS.some(k => crs[k] != null && !/^As Shot$/i.test(crs[k])), exposure: crs.Exposure2012 != null,
      profile: crs.CameraProfile || null, look: el.Look ? ((el.Look.match(/crs:Name="([^"]+)"/) || [])[1] || 'a creative profile') : null
    }
  };
}

// ---------- built-in styles (original to Cull Studio Pro) ----------
const curve = (name, pts) => `<crs:${name}><rdf:Seq>${pts.map(p => `<rdf:li>${p[0]}, ${p[1]}</rdf:li>`).join('')}</rdf:Seq></crs:${name}>`;
// Lightroom writes bipolar sliders with a sign (+10, -5) and one-sided ones without (hue, amount, size).
const UNSIGNED = /Hue$|Sat$|Midpoint$|Feather$|Roundness$|Style$|^Grain|Blending$|^Sharp|NoiseReduction|Smoothing$/;
const S = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v !== 'number' ? v : UNSIGNED.test(k) ? String(v) : sign(v)]));
const fade = (lift, top = 255) => curve('ToneCurvePV2012', [[0, lift], [64, 64 + Math.round(lift / 4)], [128, 128], [192, 192 - Math.round((255 - top) / 3)], [255, top]]);
export const BUILTIN = [
  { id: 'b-clean', name: 'Clean & Natural', desc: 'True colours, opened shadows, kept highlights.', evBias: 0,
    crs: S({ Contrast2012: 10, Highlights2012: -30, Shadows2012: 25, Whites2012: 10, Blacks2012: -8, Clarity2012: 5, Vibrance: 12 }), el: {} },
  { id: 'b-warm', name: 'Warm Wedding', desc: 'Soft, warm and glowing skin; calmer greens.', evBias: 0.1,
    crs: S({ Contrast2012: 5, Highlights2012: -35, Shadows2012: 20, Whites2012: 8, Blacks2012: -5, Clarity2012: -5, Vibrance: 10, Saturation: -3,
      HueAdjustmentGreen: 15, SaturationAdjustmentGreen: -20, SaturationAdjustmentOrange: -5, LuminanceAdjustmentOrange: 5, SaturationAdjustmentRed: -5,
      ColorGradeHighlightHue: 45, ColorGradeHighlightSat: 12, ColorGradeShadowHue: 30, ColorGradeShadowSat: 6, ColorGradeBlending: 50 }), el: {} },
  { id: 'b-airy', name: 'Bright & Airy', desc: 'Light and clean, low contrast, soft pastels.', evBias: 0.35,
    crs: S({ Contrast2012: -15, Highlights2012: -45, Shadows2012: 40, Whites2012: 20, Blacks2012: 15, Vibrance: 5, Saturation: -8, ParametricLights: 10,
      SaturationAdjustmentOrange: -8, LuminanceAdjustmentOrange: 8, SaturationAdjustmentGreen: -25, LuminanceAdjustmentGreen: 10, SaturationAdjustmentBlue: -10,
      ColorGradeHighlightHue: 50, ColorGradeHighlightSat: 6 }), el: { ToneCurvePV2012: fade(12) } },
  { id: 'b-moody', name: 'Moody', desc: 'Deep, muted and dramatic, with a soft matte black.', evBias: -0.25,
    crs: S({ Contrast2012: 20, Highlights2012: -50, Shadows2012: 10, Whites2012: -10, Blacks2012: -15, Clarity2012: 10, Dehaze: 5, Vibrance: -5, Saturation: -15,
      SaturationAdjustmentGreen: -40, LuminanceAdjustmentGreen: -20, SaturationAdjustmentBlue: -25, SaturationAdjustmentOrange: -5,
      ColorGradeShadowHue: 210, ColorGradeShadowSat: 12, ColorGradeHighlightHue: 40, ColorGradeHighlightSat: 8, ColorGradeBlending: 60 }), el: { ToneCurvePV2012: fade(20) } },
  { id: 'b-film', name: 'Film', desc: 'Faded blacks, gentle colour, fine grain.', evBias: 0,
    crs: S({ Contrast2012: -5, Highlights2012: -25, Shadows2012: 15, Saturation: -10, Vibrance: 5,
      ColorGradeShadowHue: 190, ColorGradeShadowSat: 10, ColorGradeHighlightHue: 45, ColorGradeHighlightSat: 10,
      GrainAmount: 25, GrainSize: 25, GrainFrequency: 50, PostCropVignetteAmount: -10, PostCropVignetteMidpoint: 50, PostCropVignetteFeather: 50, PostCropVignetteStyle: 1 }), el: { ToneCurvePV2012: fade(25, 240) } },
  { id: 'b-bw', name: 'Black & White', desc: 'Rich contrast, bright skin, darker skies.', evBias: 0,
    crs: S({ ConvertToGrayscale: 'True', Contrast2012: 20, Highlights2012: -20, Shadows2012: 15, Whites2012: 10, Blacks2012: -10, Clarity2012: 10,
      GrayMixerOrange: 10, GrayMixerRed: 5, GrayMixerBlue: -20, GrayMixerAqua: -10,
      PostCropVignetteAmount: -12, PostCropVignetteMidpoint: 50, PostCropVignetteFeather: 50, PostCropVignetteStyle: 1 }), el: {} }
];
export const builtinById = id => BUILTIN.find(s => s.id === id) || null;

// ---------- per-photo brightness ----------
const lin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
// From the photo's measured brightness: bring the middle tones to a normal level, without pushing
// bright areas into white. Returns an exposure change in stops (Lightroom's Exposure slider).
export function autoEv(a, bias = 0) {
  if (!a || a.p50 == null) return 0;
  const p50 = Math.max(2, a.p50) / 255, p95 = Math.max(2, a.p95 || a.p50) / 255;
  const target = Math.min(0.62, 0.46 + bias * 0.08);
  let ev = Math.log2(lin(target) / lin(p50)) * 0.85; // a little short of the full correction, like a careful editor
  if (ev > 0) {
    ev = Math.min(ev, Math.max(0, Math.log2(lin(0.97) / lin(p95)) + 0.15)); // keep highlights
    if ((a.p95 || 0) > 200 || (a.clipHi || 0) > 0.01) ev *= 0.6; // bright lights in a dark scene: a night or low-key shot, meant to be dark
    ev = Math.min(ev, 1.25);
  }
  ev += bias;
  ev = Math.max(-0.75, Math.min(1.5, ev)); // bright, light-toned shots are often meant to be bright
  ev = Math.round(ev * 20) / 20;
  return Math.abs(ev) < 0.3 ? 0 : ev; // already about right: leave it alone
}

// ---------- the settings written for one photo ----------
const RAW = /\.(nef|nrw|cr2|cr3|arw|srf|sr2|raf|dng|rw2|orf|pef|srw|3fr|iiq|erf)$/i;
export const isRawPath = p => RAW.test(p || '');
export function sign(v) { const r = Math.round(v * 100) / 100; return (r > 0 ? '+' : '') + (Number.isInteger(r) ? String(r) : r.toFixed(2)); }
// style: {crs, el, name, evBias}; opts: {ev (stops, or null to keep the style's), wb (keep the style's white balance), raw}
export function settingsFor(style, opts = {}) {
  const crs = { ...style.crs }, el = { ...style.el };
  // Warmth and Tint set with the sliders are Lightroom's relative white balance, which it uses for JPEG
  // and TIFF photos only: a RAW photo keeps the camera's white balance.
  const own = k => style.adjWb && /^Incremental/.test(k) && !opts.raw;
  if (!opts.wb) for (const k of WB_KEYS) if (!own(k)) delete crs[k];
  if (opts.wb && style.adjWb && opts.raw) { delete crs.IncrementalTemperature; delete crs.IncrementalTint; }
  if (opts.ev != null) { crs.Exposure2012 = sign(opts.ev); delete crs.Exposure; }
  if (!opts.raw) { delete crs.CameraProfile; delete crs.CameraProfileDigest; for (const k of ['WhiteBalance', 'Temperature', 'Tint']) delete crs[k]; }
  if (!crs.ProcessVersion) crs.ProcessVersion = '11.0';
  // Missing values fall back to Lightroom's defaults for that kind of file; set the usual ones explicitly.
  const dflt = opts.raw ? { Sharpness: '40', SharpenRadius: '+1.0', SharpenDetail: '25', SharpenEdgeMasking: '0', ColorNoiseReduction: '25', LuminanceSmoothing: '0' }
    : { Sharpness: '0', ColorNoiseReduction: '0', LuminanceSmoothing: '0' };
  for (const [k, v] of Object.entries(dflt)) if (crs[k] == null) crs[k] = v;
  if (el.ToneCurvePV2012 && !crs.ToneCurveName2012) crs.ToneCurveName2012 = 'Custom';
  crs.HasSettings = 'True';
  return { crs, el, name: style.name };
}

// The exposure written for a photo: the per-photo brightness (or the style's own exposure when that is
// off) plus the Exposure slider of a preset made in the app. null keeps the style's exposure as it is.
export function totalEv(style, autoPart) {
  const adj = (style && style.evAdj) || 0, r = v => Math.round(Math.max(-5, Math.min(5, v)) * 100) / 100;
  if (autoPart != null) return r(autoPart + adj);
  if (adj) return r(num(style.crs, 'Exposure2012', num(style.crs, 'Exposure', 0)) + adj);
  return null;
}

// ---------- sliders (Lightroom's Basic, Presence and Effects controls) ----------
// k: the Lightroom setting ('ev' is the app's exposure change, added to each photo's brightness)
export const SLIDERS = [
  ['Light', [['ev', 'Exposure', -3, 3, 0.05], ['Contrast2012', 'Contrast'], ['Highlights2012', 'Highlights'], ['Shadows2012', 'Shadows'], ['Whites2012', 'Whites'], ['Blacks2012', 'Blacks']]],
  ['Colour', [['IncrementalTemperature', 'Warmth'], ['IncrementalTint', 'Tint'], ['Vibrance', 'Vibrance'], ['Saturation', 'Saturation']]],
  ['Presence', [['Texture', 'Texture'], ['Clarity2012', 'Clarity'], ['Dehaze', 'Dehaze']]],
  ['Effects', [['PostCropVignetteAmount', 'Vignette'], ['GrainAmount', 'Grain', 0, 100]]]
].map(([g, l]) => [g, l.map(([k, label, min = -100, max = 100, step = 1]) => ({ k, label, min, max, step }))]);
export function sliderValue(style, k) {
  if (!style) return 0;
  if (k === 'ev') return style.evAdj || 0;
  return num(style.crs, k, k === 'Clarity2012' ? num(style.crs, 'Clarity', 0) : 0);
}
// Change one slider on a working copy {crs, el, evAdj, adjWb} (changed in place).
export function setSlider(work, k, v) {
  v = Number(v) || 0;
  if (k === 'ev') { work.evAdj = Math.round(v * 100) / 100; return work; }
  const c = work.crs;
  if (v === 0) delete c[k]; else c[k] = UNSIGNED.test(k) ? String(Math.round(v)) : sign(Math.round(v));
  if (k === 'Clarity2012') delete c.Clarity;
  if (k === 'PostCropVignetteAmount' && v) { c.PostCropVignetteMidpoint ??= '50'; c.PostCropVignetteFeather ??= '50'; c.PostCropVignetteRoundness ??= '0'; c.PostCropVignetteStyle ??= '1'; }
  if (k === 'GrainAmount' && v) { c.GrainSize ??= '25'; c.GrainFrequency ??= '50'; }
  if (/^Incremental/.test(k)) work.adjWb = !!(num(c, 'IncrementalTemperature') || num(c, 'IncrementalTint'));
  return work;
}

// ---------- approximate preview renderer ----------
const num = (c, k, d = 0) => { const v = c && c[k]; if (v == null) return d; const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export function curvePoints(xml) {
  if (!xml) return null;
  const pts = [...String(xml).matchAll(/<rdf:li>\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*<\/rdf:li>/g)].map(m => [+m[1] / 255, +m[2] / 255]).sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) return null;
  if (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1) return null; // linear
  return pts;
}
// Monotone cubic (Fritsch-Carlson) through the curve's points.
function curveFn(pts) {
  const n = pts.length, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return x => {
    if (x <= xs[0]) return ys[0]; if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
const DEC = new Float32Array(256); for (let i = 0; i < 256; i++) DEC[i] = lin(i / 255);
const encF = y => (y <= 0.0031308 ? 12.92 * y : 1.055 * Math.pow(y, 1 / 2.4) - 0.055);
const ENC_N = 4096, ENC = new Float32Array(ENC_N + 1); for (let i = 0; i <= ENC_N; i++) ENC[i] = encF(i / ENC_N);
const LIN_N = 4096, LINT = new Float32Array(LIN_N + 1); for (let i = 0; i <= LIN_N; i++) LINT[i] = lin(i / LIN_N);
const linF = v => LINT[(v * LIN_N + 0.5) | 0];
const enc = y => (y <= 0 ? 0 : y >= 1 ? (y > 1 ? encF(y) : 1) : ENC[(y * ENC_N + 0.5) | 0]);
const HUES = [0, 30, 60, 120, 180, 240, 270, 300], BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
function bandWeights(h, out) { // linear falloff between neighbouring band centres
  out.fill(0);
  for (let i = 0; i < 8; i++) {
    const a = HUES[i], b = i === 7 ? 360 : HUES[i + 1];
    if (h >= a && h < b) { const t = (h - a) / (b - a); out[i] = 1 - t; out[(i + 1) % 8] = t; return out; }
  }
  out[0] = 1; return out;
}
const hueVec = (deg, out) => { // chroma direction of a hue, around the grey axis, unit length
  const r = deg * Math.PI / 180; out[0] = Math.cos(r) * 0.8165; out[1] = Math.cos(r - 2.0944) * 0.8165; out[2] = Math.cos(r + 2.0944) * 0.8165; return out;
};
// Separable box blur of a small grid, used for clarity, texture and dehaze.
function blurGrid(src, gw, gh, rad, passes = 2) {
  let a = src, b = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < gh; y++) { let s = 0, c = 0; const o = y * gw;
      for (let x = -rad; x < gw + rad; x++) {
        if (x + rad < gw) { s += a[o + Math.min(gw - 1, Math.max(0, x + rad))]; c++; }
        if (x - rad - 1 >= 0) { s -= a[o + x - rad - 1]; c--; }
        if (x >= 0) b[o + x] = s / Math.max(1, c);
      } }
    for (let x = 0; x < gw; x++) { let s = 0, c = 0;
      for (let y = -rad; y < gh + rad; y++) {
        if (y + rad < gh) { s += b[Math.min(gh - 1, y + rad) * gw + x]; c++; }
        if (y - rad - 1 >= 0) { s -= b[(y - rad - 1) * gw + x]; c--; }
        if (y >= 0) a[y * gw + x] = s / Math.max(1, c);
      } }
  }
  return a;
}
function localLayer(px, w, h, across, rad) {
  const step = Math.max(1, Math.round(Math.min(w, h) / across)), gw = Math.ceil(w / step), gh = Math.ceil(h / step);
  const g = new Float32Array(gw * gh), n = new Float32Array(gw * gh);
  for (let y = 0; y < h; y += 1) { const gy = (y / step) | 0; for (let x = 0; x < w; x += 2) { const i = (y * w + x) * 4, gi = gy * gw + ((x / step) | 0); g[gi] += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; n[gi]++; } }
  for (let i = 0; i < g.length; i++) g[i] = n[i] ? g[i] / n[i] / 255 : 0;
  blurGrid(g, gw, gh, rad);
  return (x, y) => { // bilinear
    const fx = Math.min(gw - 1.001, Math.max(0, x / step - 0.5)), fy = Math.min(gh - 1.001, Math.max(0, y / step - 0.5));
    const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, i = y0 * gw + x0;
    return (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - ty) + (g[i + gw] * (1 - tx) + g[i + gw + 1] * tx) * ty;
  };
}

// Render in place. px: RGBA bytes (sRGB). crs/el: settings from settingsFor or a style.
export function render(px, w, h, crs, el = {}, opts = {}) {
  const ev = num(crs, 'Exposure2012', num(crs, 'Exposure', 0)), gain = Math.pow(2, ev);
  const it = num(crs, 'IncrementalTemperature'), itn = num(crs, 'IncrementalTint');
  const wbR = 1 + it * 0.0035, wbB = 1 - it * 0.0035, wbG = 1 - itn * 0.0025;
  const contrast = num(crs, 'Contrast2012', num(crs, 'Contrast', 0)) / 100 * 0.55;
  const hiA = num(crs, 'Highlights2012') / 100 * 0.22, shA = num(crs, 'Shadows2012') / 100 * 0.22;
  const whA = num(crs, 'Whites2012') / 100 * 0.15, blA = num(crs, 'Blacks2012') / 100 * 0.15;
  const pS = num(crs, 'ParametricShadowSplit', 25) / 100, pM = num(crs, 'ParametricMidtoneSplit', 50) / 100, pH = num(crs, 'ParametricHighlightSplit', 75) / 100;
  const par = [[num(crs, 'ParametricShadows'), pS / 2, pS / 2 + 0.02], [num(crs, 'ParametricDarks'), (pS + pM) / 2, (pM - pS) / 2 + 0.04], [num(crs, 'ParametricLights'), (pM + pH) / 2, (pH - pM) / 2 + 0.04], [num(crs, 'ParametricHighlights'), (pH + 1) / 2, (1 - pH) / 2 + 0.02]].filter(p => p[0]);
  const master = curvePoints(el.ToneCurvePV2012), mf = master && curveFn(master);
  const dehaze = num(crs, 'Dehaze') / 100;
  // Tone curve over the encoded value, extended above 1 so brighter exposure rolls off instead of clipping.
  const vmax = ev > 0 ? encF(gain) : 1, TN = 2048, TONE = new Float32Array(TN + 1);
  let k = 10; if (vmax > 1) for (let i = 0; i < 30; i++) { const d = 1 - Math.exp(-k * (vmax - 0.9)); k = Math.max(0.5, d / 0.1); }
  for (let i = 0; i <= TN; i++) {
    let v = i / TN * vmax;
    if (vmax > 1 && v > 0.9) v = 0.9 + 0.1 * (1 - Math.exp(-k * (v - 0.9))) / (1 - Math.exp(-k * (vmax - 0.9)));
    v += whA * smooth(0.6, 1, v) + blA * (1 - smooth(0, 0.35, v));
    v += hiA * Math.exp(-(((v - 0.78) / 0.17) ** 2)) + shA * Math.exp(-(((v - 0.22) / 0.17) ** 2));
    v = clamp01(v);
    if (dehaze > 0) v = clamp01((v - 0.06 * dehaze) / (1 - 0.06 * dehaze)); else if (dehaze < 0) v = v * (1 + 0.15 * dehaze) - 0.15 * dehaze * 0.7;
    v += contrast * v * (1 - v) * (2 * v - 1) * 2;
    for (const [a, c, wd] of par) v += a / 100 * 0.12 * Math.exp(-(((v - c) / wd) ** 2));
    v = clamp01(v);
    if (mf) v = clamp01(mf(v));
    TONE[i] = v;
  }
  const chan = ['Red', 'Green', 'Blue'].map(c => { const p = curvePoints(el['ToneCurvePV2012' + c]); if (!p) return null; const f = curveFn(p), L = new Float32Array(1025); for (let i = 0; i <= 1024; i++) L[i] = clamp01(f(i / 1024)); return L; });
  const hsl = BANDS.map(b => [num(crs, 'HueAdjustment' + b), num(crs, 'SaturationAdjustment' + b), num(crs, 'LuminanceAdjustment' + b)]);
  const anyHsl = hsl.some(x => x[0] || x[1] || x[2]);
  const gray = String(crs.ConvertToGrayscale).toLowerCase() === 'true', gmix = BANDS.map(b => num(crs, 'GrayMixer' + b));
  const sat = num(crs, 'Saturation') / 100, vib = num(crs, 'Vibrance') / 100;
  // Colour grading (Lightroom 10+) and the older split toning.
  const cg = n => [num(crs, `ColorGrade${n}Hue`), num(crs, `ColorGrade${n}Sat`) / 100, num(crs, `ColorGrade${n}Lum`) / 100];
  const gS = cg('Shadow'), gM = cg('Midtone'), gH = cg('Highlight'), gG = cg('Global');
  if (!gS[1] && num(crs, 'SplitToningShadowSaturation')) { gS[0] = num(crs, 'SplitToningShadowHue'); gS[1] = num(crs, 'SplitToningShadowSaturation') / 100; }
  if (!gH[1] && num(crs, 'SplitToningHighlightSaturation')) { gH[0] = num(crs, 'SplitToningHighlightHue'); gH[1] = num(crs, 'SplitToningHighlightSaturation') / 100; }
  const blend = num(crs, 'ColorGradeBlending', 50) / 100, bal = num(crs, 'SplitToningBalance') / 100;
  const pivot = 0.5 - bal * 0.25, width = 0.25 + 0.5 * blend;
  const tS = hueVec(gS[0], [0, 0, 0]), tM = hueVec(gM[0], [0, 0, 0]), tH = hueVec(gH[0], [0, 0, 0]), tG = hueVec(gG[0], [0, 0, 0]);
  const anyGrade = gS[1] || gM[1] || gH[1] || gG[1] || gS[2] || gM[2] || gH[2] || gG[2];
  const GW = new Float32Array(1025 * 3);
  if (anyGrade) for (let i = 0; i <= 1024; i++) { const lw = i / 1024, a = 1 - smooth(pivot - width / 2, pivot + width / 2 - 0.1, lw), c = smooth(pivot - width / 2 + 0.1, pivot + width / 2, lw); GW[i * 3] = a; GW[i * 3 + 1] = Math.max(0, 1 - a - c); GW[i * 3 + 2] = c; }
  const vigA = num(crs, 'PostCropVignetteAmount') / 100, vigM = num(crs, 'PostCropVignetteMidpoint', 50) / 100, vigF = num(crs, 'PostCropVignetteFeather', 50) / 100;
  const grain = num(crs, 'GrainAmount') / 100, gsz = Math.max(1, Math.round((1 + num(crs, 'GrainSize', 25) / 50) * Math.max(w, h) / 2400));
  const clarity = num(crs, 'Clarity2012', num(crs, 'Clarity', 0)) / 100, texture = num(crs, 'Texture') / 100;
  const big = clarity || dehaze ? localLayer(px, w, h, 90, 3) : null, small = texture ? localLayer(px, w, h, 500, 2) : null;
  const wv = new Float32Array(8), cv = [0, 0, 0], seed = opts.seed || 1;
  const cx = w / 2, cy = h / 2;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      let r = DEC[px[i]] * wbR * gain, g = DEC[px[i + 1]] * wbG * gain, b = DEC[px[i + 2]] * wbB * gain;
      const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const vin = Math.min(vmax, enc(Y)); let v2 = TONE[Math.min(TN, (vin / vmax * TN + 0.5) | 0)];
      if (big || small) {
        const base = enc(Y / gain);
        const mid = 1 - Math.abs(2 * v2 - 1) * 0.6;
        if (big) v2 += (clarity * 0.7 + Math.max(0, dehaze) * 0.35) * (base - big(x, y)) * mid;
        if (small) v2 += texture * 0.6 * (base - small(x, y)) * mid;
        v2 = clamp01(v2);
      }
      const Y2 = linF(v2);
      if (Y > 1e-6) { const s = Y2 / Y; r *= s; g *= s; b *= s; } else { r = g = b = Y2; }
      const mx = Math.max(r, g, b); if (mx > 1) { const t = (mx - 1) / Math.max(1e-6, mx - Y2); r += (Y2 - r) * t; g += (Y2 - g) * t; b += (Y2 - b) * t; }
      let R = enc(r), G = enc(g), B = enc(b);
      // colour, around the grey axis in encoded space
      let L = 0.299 * R + 0.587 * G + 0.114 * B, cr = R - L, cgc = G - L, cb = B - L;
      const ch = Math.max(cr, cgc, cb) - Math.min(cr, cgc, cb);
      if (anyHsl || sat || vib || dehaze || gray) {
        let hue = 0;
        if (ch > 1e-4) { const mxc = Math.max(R, G, B), mnc = Math.min(R, G, B), d = mxc - mnc;
          hue = mxc === R ? ((G - B) / d) % 6 : mxc === G ? (B - R) / d + 2 : (R - G) / d + 4; hue *= 60; if (hue < 0) hue += 360; }
        bandWeights(hue, wv);
        if (gray) {
          let add = 0; for (let j = 0; j < 8; j++) add += wv[j] * gmix[j]; L += add / 100 * 0.3 * Math.min(1, ch * 2);
          cr = cgc = cb = 0;
        } else {
          let hs = 0, sm = 1, la = 0;
          if (anyHsl) { for (let j = 0; j < 8; j++) if (wv[j]) { hs += wv[j] * hsl[j][0] * 0.3; sm += wv[j] * hsl[j][1] / 100; la += wv[j] * hsl[j][2] / 100 * 0.25 * Math.min(1, ch * 2.5); } }
          if (vib) { const skin = hue > 10 && hue < 50 ? 0.5 : 1; sm *= 1 + vib * (1 - Math.min(1, ch * 1.6)) * skin; }
          if (sat) sm *= 1 + sat;
          if (dehaze) sm *= 1 + 0.25 * dehaze;
          if (hs) { // rotate the chroma about the grey axis
            const a = hs * Math.PI / 180, c = Math.cos(a), s = Math.sin(a) / Math.sqrt(3);
            const nr = cr * c + (cb - cgc) * s, ng = cgc * c + (cr - cb) * s, nb = cb * c + (cgc - cr) * s; cr = nr; cgc = ng; cb = nb;
          }
          sm = Math.max(0, sm); cr *= sm; cgc *= sm; cb *= sm; L += la;
        }
      }
      if (anyGrade) {
        const gi = (clamp01(L) * 1024 + 0.5) | 0, wS = GW[gi * 3], wM = GW[gi * 3 + 1], wH = GW[gi * 3 + 2];
        const amt = 0.16;
        const add = (t, gg, wgt) => { if (!wgt) return; cr += t[0] * gg[1] * amt * wgt; cgc += t[1] * gg[1] * amt * wgt; cb += t[2] * gg[1] * amt * wgt; L += gg[2] * 0.12 * wgt; };
        add(tS, gS, wS); add(tM, gM, wM); add(tH, gH, wH); add(tG, gG, 1);
      }
      R = L + cr; G = L + cgc; B = L + cb;
      if (chan[0]) R = chan[0][(clamp01(R) * 1024 + 0.5) | 0];
      if (chan[1]) G = chan[1][(clamp01(G) * 1024 + 0.5) | 0];
      if (chan[2]) B = chan[2][(clamp01(B) * 1024 + 0.5) | 0];
      if (vigA) {
        const dx = (x - cx) / cx, dy = (y - cy) / cy, d = Math.sqrt(dx * dx + dy * dy) / 1.4142;
        const f = smooth(vigM * 0.9, vigM * 0.9 + 0.25 + vigF * 0.6, d) * Math.abs(vigA) * 0.9;
        if (vigA < 0) { R *= 1 - f; G *= 1 - f; B *= 1 - f; } else { R += (1 - R) * f; G += (1 - G) * f; B += (1 - B) * f; }
      }
      if (grain) {
        let hsh = (((x / gsz) | 0) * 374761393 + ((y / gsz) | 0) * 668265263 + seed * 2147483647) | 0; hsh = (hsh ^ (hsh >>> 13)) * 1274126177; hsh ^= hsh >>> 16;
        const n = ((hsh & 0xffff) / 65535 - 0.5) * grain * 0.14 * (1 - Math.abs(2 * L - 1) * 0.5);
        R += n; G += n; B += n;
      }
      px[i] = clamp01(R) * 255 + 0.5; px[i + 1] = clamp01(G) * 255 + 0.5; px[i + 2] = clamp01(B) * 255 + 0.5;
    }
  }
  return px;
}

// What the preview cannot show, so the window can say so plainly.
export function previewLimits(style) {
  const out = [];
  if (style.el && style.el.Look) out.push('the creative profile');
  if (style.crs && style.crs.CameraProfile && !/^Adobe Standard$/i.test(style.crs.CameraProfile)) out.push(`the "${style.crs.CameraProfile}" camera profile`);
  if (style.crs && (num(style.crs, 'Sharpness') > 60 || num(style.crs, 'LuminanceSmoothing') > 0)) out.push('sharpening and noise reduction');
  return out;
}
