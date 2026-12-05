'use strict';
// Preview extraction and metadata. Originals are only ever opened read-only.
const fs = require('fs');
const path = require('path');
const exifr = require('exifr');

const RAW_EXT = new Set(['.nef', '.nrw', '.cr2', '.cr3', '.arw', '.srf', '.sr2', '.raf', '.dng', '.rw2', '.orf', '.pef', '.srw', '.3fr', '.iiq', '.erf']);
const IMG_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff']);
const isRaw = p => RAW_EXT.has(path.extname(p).toLowerCase());
const isImage = p => IMG_EXT.has(path.extname(p).toLowerCase());
const isTiff = p => /\.tiff?$/i.test(p);

// Walk one JPEG stream starting at SOI. Returns {end,w,h} for baseline/progressive
// JPEGs only (lossless JPEG inside CR2/DNG raw data is skipped: browsers cannot decode it).
function jpegInfo(b, s) {
  let p = s + 2, sof = 0, w = 0, h = 0;
  const n = b.length;
  while (p < n - 4) {
    if (b[p] !== 0xFF) return null;
    const m = b[p + 1];
    if (m === 0xFF) { p++; continue; }
    if (m === 0xD9) return (sof >= 0xC0 && sof <= 0xC2) ? { end: p + 2, w, h } : null;
    if ((m >= 0xD0 && m <= 0xD7) || m === 0x01) { p += 2; continue; }
    const len = (b[p + 2] << 8) | b[p + 3];
    if (len < 2) return null;
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      sof = m; h = (b[p + 5] << 8) | b[p + 6]; w = (b[p + 7] << 8) | b[p + 8];
    }
    if (m === 0xDA) {
      if (!(sof >= 0xC0 && sof <= 0xC2)) return null;
      p += 2 + len;
      while (p < n - 1) {
        if (b[p] === 0xFF) {
          const x = b[p + 1];
          if (x === 0 || (x >= 0xD0 && x <= 0xD7)) { p += 2; continue; }
          if (x === 0xFF) { p++; continue; }
          break;
        }
        p++;
      }
      continue;
    }
    p += 2 + len;
  }
  return null; // truncated
}

function largestJpeg(b) {
  let best = null;
  for (let i = 0; i < b.length - 3; i++) {
    if (b[i] === 0xFF && b[i + 1] === 0xD8 && b[i + 2] === 0xFF) {
      const r = jpegInfo(b, i);
      if (r && r.w > 0) {
        if (!best || r.w * r.h > best.w * best.h) best = { start: i, ...r };
        i = r.end - 1;
      }
    }
  }
  return best;
}

async function readChunk(file, bytes) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const st = await fh.stat();
    const len = Math.min(bytes, st.size);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, 0);
    return { buf, size: st.size };
  } finally { await fh.close(); }
}

// Embedded previews usually carry no orientation; copy it from the RAW so every
// viewer (img tags, createImageBitmap) shows the photo the right way up.
function withOrientation(jpeg, o) {
  if (!o || o === 1) return jpeg;
  const tiff = Buffer.alloc(26);
  tiff.write('II', 0); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);                    // one IFD entry
  tiff.writeUInt16LE(0x0112, 10); tiff.writeUInt16LE(3, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(o, 18);
  tiff.writeUInt32LE(0, 22);                   // no next IFD
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const seg = Buffer.alloc(4); seg[0] = 0xFF; seg[1] = 0xE1; seg.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), seg, body, jpeg.subarray(2)]);
}

const previewCache = new Map(); // path|mtime -> {start,end,w,h}
async function rawPreview(file, orientation) {
  const st = await fs.promises.stat(file);
  const key = file + '|' + st.mtimeMs;
  let loc = previewCache.get(key);
  let data;
  if (loc) {
    const fh = await fs.promises.open(file, 'r');
    try { data = Buffer.alloc(loc.end - loc.start); await fh.read(data, 0, data.length, loc.start); } finally { await fh.close(); }
  } else {
    // Most bodies keep the full-size preview near the start; read 24 MB first, the rest only if needed.
    let { buf, size } = await readChunk(file, 24 * 1024 * 1024);
    let best = largestJpeg(buf);
    if ((!best || best.w < 1200) && size > buf.length) { buf = await fs.promises.readFile(file); best = largestJpeg(buf); }
    if (!best) throw new Error('No decodable embedded preview in ' + path.basename(file));
    loc = { start: best.start, end: best.end, w: best.w, h: best.h };
    if (previewCache.size > 20000) previewCache.clear();
    previewCache.set(key, loc);
    data = Buffer.from(buf.subarray(best.start, best.end));
  }
  return { data: withOrientation(data, orientation), w: loc.w, h: loc.h };
}

const EXIF_PICK = ['Make', 'Model', 'LensModel', 'LensMake', 'Lens', 'ISO', 'FNumber', 'ExposureTime', 'FocalLength', 'DateTimeOriginal', 'SubSecTimeOriginal', 'CreateDate', 'Orientation', 'ExifImageWidth', 'ExifImageHeight', 'ImageWidth', 'ImageHeight'];
async function readMeta(file, fallbackJpeg) {
  let m = null;
  try { m = await exifr.parse(file, { pick: EXIF_PICK, translateValues: false, reviveValues: true, mergeOutput: true }); } catch (e) { m = null; }
  if ((!m || !m.DateTimeOriginal) && fallbackJpeg) {
    try { const m2 = await exifr.parse(fallbackJpeg, { pick: EXIF_PICK, translateValues: false, reviveValues: true }); m = { ...(m2 || {}), ...(m || {}) }; } catch (e) { /* none */ }
  }
  const st = await fs.promises.stat(file);
  const out = { orientation: 1, timeSource: 'file' };
  if (m) {
    const make = (m.Make || '').trim(), model = (m.Model || '').trim();
    out.camera = (model && make && model.toLowerCase().startsWith(make.split(/\s+/)[0].toLowerCase()) ? model : [make.replace(/\s+(CORPORATION|CORP\.?|Co\.?,? ?Ltd\.?|IMAGING|INC\.?)$/i, ''), model].filter(Boolean).join(' ')).replace(/_2\b/, ' II').replace(/_3\b/, ' III').replace(/_/g, ' ') || null;
    out.lens = m.LensModel || m.Lens || null;
    out.iso = m.ISO || null;
    out.f = m.FNumber || null;
    out.shutter = m.ExposureTime || null;
    out.focal = m.FocalLength || null;
    out.orientation = m.Orientation || 1;
    const d = m.DateTimeOriginal || m.CreateDate;
    if (d instanceof Date && !isNaN(d)) {
      // EXIF times have no zone; keep them as wall-clock milliseconds plus sub-seconds.
      out.capture = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) + (m.SubSecTimeOriginal ? Math.round(parseFloat('0.' + String(m.SubSecTimeOriginal).replace(/\D/g, '')) * 1000) : 0);
      out.timeSource = 'exif';
    }
  }
  if (!out.capture) { const t = new Date(st.mtimeMs); out.capture = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds(), t.getMilliseconds()); }
  return out;
}

module.exports = { RAW_EXT, IMG_EXT, isRaw, isImage, isTiff, largestJpeg, jpegInfo, rawPreview, readMeta, withOrientation };
