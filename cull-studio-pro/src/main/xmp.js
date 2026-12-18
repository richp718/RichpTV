'use strict';
// Lightroom Classic / Bridge compatible XMP: sidecars next to RAW files, and the XMP packet inside
// JPEG copies (Lightroom reads a JPEG's own XMP and ignores .xmp files next to it).
// xmp:Rating and xmp:Label, and when a style is applied, Lightroom develop settings (crs:*).
// An existing packet is merged, never replaced: keywords and other tools' data survive. Develop
// settings someone made in Lightroom are kept unless replacing them was asked for.
const fs = require('fs');
const path = require('path');

const LABELS = { red: 'Red', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple' };
const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const NS_CRS = 'http://ns.adobe.com/camera-raw-settings/1.0/', NS_CSP = 'https://cullstudiopro.app/ns/1.0/';
function fresh(rating, label, dev) {
  const attrs = [`xmlns:xmp="http://ns.adobe.com/xap/1.0/"`];
  if (rating != null) attrs.push(`xmp:Rating="${rating}"`);
  if (label) attrs.push(`xmp:Label="${escAttr(label)}"`);
  const x = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Cull Studio Pro">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    ${attrs.join('\n    ')}/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
  return dev ? setDevelop(x, dev) : x;
}

// Develop settings made in Lightroom (not by a style from this app).
const hasOwnEdits = xml => /crs:HasSettings\s*(=\s*"True"|>\s*True\s*<)/.test(xml) && !/csp:Style\b/.test(xml);
// Replace every crs:* setting with dev = {crs:{key:value}, el:{key: '<crs:key>…</crs:key>'}, name}.
function setDevelop(xml, dev) {
  let x = xml;
  // crs elements (and everything inside them), then crs attributes, then our own marker
  x = x.replace(/[ \t]*<crs:([\w.-]+)\b[^>]*?(?:\/>|>[\s\S]*?<\/crs:\1>)[ \t]*\r?\n?/g, '');
  x = x.replace(/\s+crs:[\w.-]+\s*=\s*"[^"]*"/g, '').replace(/\s+csp:Style\s*=\s*"[^"]*"/g, '');
  const m = x.match(/<rdf:Description\b[^>]*?(\/?)>/);
  if (!m) throw new Error('Unrecognised XMP: no rdf:Description');
  const selfClose = m[1] === '/';
  let open = m[0].slice(0, m[0].length - (selfClose ? 2 : 1));
  if (!/xmlns:crs=/.test(x)) open += `\n    xmlns:crs="${NS_CRS}"`;
  if (!/xmlns:csp=/.test(x)) open += `\n    xmlns:csp="${NS_CSP}"`;
  open += `\n    csp:Style="${escAttr(dev.name || 'Style')}"`;
  for (const [k, v] of Object.entries(dev.crs || {})) open += `\n    crs:${k}="${escAttr(v)}"`;
  const els = Object.values(dev.el || {}).map(e => '   ' + e + '\n').join('');
  if (selfClose) return x.replace(m[0], `${open}>\n${els}  </rdf:Description>`);
  x = x.replace(m[0], open + '>');
  if (!els) return x;
  const at = x.indexOf('</rdf:Description>', x.indexOf(open));
  return x.slice(0, at) + els + '  ' + x.slice(at);
}

// Set (or remove when value is null) one xmp: property, as attribute or element.
function setProp(xml, name, value) {
  const attrRe = new RegExp(`(\\s)xmp:${name}="[^"]*"`);
  const elRe = new RegExp(`<xmp:${name}>[^<]*</xmp:${name}>\\s*`);
  if (attrRe.test(xml)) return value == null ? xml.replace(attrRe, '') : xml.replace(attrRe, `$1xmp:${name}="${escAttr(value)}"`);
  if (elRe.test(xml)) return value == null ? xml.replace(elRe, '') : xml.replace(elRe, `<xmp:${name}>${escAttr(value)}</xmp:${name}>\n   `);
  if (value == null) return xml;
  // Insert as an attribute on the first rdf:Description, declaring the namespace if needed.
  const m = xml.match(/<rdf:Description\b[^>]*?(\/?>)/);
  if (!m) throw new Error('Unrecognised XMP: no rdf:Description');
  let tag = m[0];
  const close = m[1];
  let body = tag.slice(0, tag.length - close.length);
  if (!/xmlns:xmp=/.test(xml)) body += `\n    xmlns:xmp="http://ns.adobe.com/xap/1.0/"`;
  body += `\n    xmp:${name}="${escAttr(value)}"`;
  return xml.replace(tag, body + close);
}

function merge(existing, rating, label, dev) {
  let x = existing;
  x = setProp(x, 'Rating', rating);
  x = setProp(x, 'Label', label);
  if (dev) x = setDevelop(x, dev);
  return x;
}

// Decide what to write for one photo. map: {pickLabel, rejectMode:'label'|'rating'|'none', rejectLabel}
function valuesFor(item, map) {
  let rating = item.stars > 0 ? item.stars : null;
  let label = item.label ? LABELS[item.label] : null;
  if (item.flag === 1 && !label && map.pickLabel) label = LABELS[map.pickLabel];
  if (item.flag === -1) {
    if (map.rejectMode === 'rating') rating = -1;
    else if (map.rejectMode === 'label' && !label && map.rejectLabel) label = LABELS[map.rejectLabel];
  }
  return item.dev ? { rating, label, dev: item.dev } : { rating, label };
}

function sidecarPath(file) { return file.replace(/\.[^.\\/]+$/, '') + '.xmp'; }

// Write one sidecar. backupDir receives a copy of any sidecar before it is changed.
// opts.replaceEdits: replace develop settings someone made in Lightroom (kept by default).
async function writeSidecar(file, values, backupDir, opts = {}) {
  const sc = sidecarPath(file);
  let xml = null;
  try { xml = await fs.promises.readFile(sc, 'utf8'); } catch (e) { xml = null; }
  let out, keptEdits = false, dev = values.dev;
  if (xml && dev && hasOwnEdits(xml) && !opts.replaceEdits) { dev = null; keptEdits = true; }
  if (xml) {
    out = merge(xml, values.rating, values.label, dev);
    if (out === xml) return { path: sc, changed: false, keptEdits };
    if (backupDir) {
      await fs.promises.mkdir(backupDir, { recursive: true });
      await fs.promises.writeFile(path.join(backupDir, Date.now() + '_' + path.basename(sc)), xml);
    }
  } else {
    if (values.rating == null && !values.label && !dev) return { path: sc, changed: false };
    out = fresh(values.rating, values.label, dev);
  }
  const tmp = sc + '.cullstudio-tmp';
  await fs.promises.writeFile(tmp, out, 'utf8');
  await fs.promises.rename(tmp, sc);
  return { path: sc, changed: true, merged: !!xml, keptEdits, styled: !!dev };
}

// ---------- XMP inside a JPEG (only ever used on copies this app made) ----------
const XMP_ID = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');
// Segments before the image data: [{marker, start, end}] (end exclusive, includes the 4 marker/length bytes).
function jpegSegments(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('Not a JPEG file');
  const segs = []; let p = 2;
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff) throw new Error('Damaged JPEG file');
    const marker = buf[p + 1];
    if (marker === 0xff) { p++; continue; }
    if (marker === 0xda || marker === 0xd9) break; // image data starts
    const len = buf.readUInt16BE(p + 2);
    segs.push({ marker, start: p, end: p + 2 + len });
    p += 2 + len;
  }
  return segs;
}
function readJpegXmp(buf) {
  for (const s of jpegSegments(buf)) if (s.marker === 0xe1 && buf.slice(s.start + 4, s.start + 4 + XMP_ID.length).equals(XMP_ID)) return { seg: s, xml: buf.slice(s.start + 4 + XMP_ID.length, s.end).toString('utf8') };
  return null;
}
function xmpSegment(xml) {
  const body = Buffer.from(xml, 'utf8'), len = 2 + XMP_ID.length + body.length;
  if (len > 0xffff) throw new Error('Settings too large to store inside the JPEG');
  const head = Buffer.from([0xff, 0xe1, len >> 8, len & 0xff]);
  return Buffer.concat([head, XMP_ID, body]);
}
// Put rating, label and develop settings into a JPEG copy's own XMP packet.
async function writeJpegXmp(file, values, opts = {}) {
  const buf = await fs.promises.readFile(file);
  const cur = readJpegXmp(buf);
  let dev = values.dev, keptEdits = false;
  if (cur && dev && hasOwnEdits(cur.xml) && !opts.replaceEdits) { dev = null; keptEdits = true; }
  if (!cur && values.rating == null && !values.label && !dev) return { path: file, changed: false };
  const xml = cur ? merge(cur.xml, values.rating, values.label, dev) : fresh(values.rating, values.label, dev);
  if (cur && xml === cur.xml) return { path: file, changed: false, keptEdits };
  const seg = xmpSegment(xml);
  let out;
  if (cur) out = Buffer.concat([buf.slice(0, cur.seg.start), seg, buf.slice(cur.seg.end)]);
  else { // after the JFIF/EXIF headers, before everything else
    const segs = jpegSegments(buf); let at = 2;
    for (const s of segs) { if (s.marker === 0xe0 || s.marker === 0xe1) at = s.end; else break; }
    out = Buffer.concat([buf.slice(0, at), seg, buf.slice(at)]);
  }
  const tmp = file + '.cullstudio-tmp';
  await fs.promises.writeFile(tmp, out);
  await fs.promises.rename(tmp, file);
  return { path: file, changed: true, keptEdits, styled: !!dev };
}
const isJpeg = f => /\.jpe?g$/i.test(f);

module.exports = { fresh, merge, setProp, setDevelop, hasOwnEdits, valuesFor, sidecarPath, writeSidecar, writeJpegXmp, readJpegXmp, jpegSegments, isJpeg, LABELS };
