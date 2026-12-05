'use strict';
// Lightroom Classic / Bridge compatible XMP sidecars.
// Only xmp:Rating and xmp:Label are written. An existing sidecar is merged, never
// replaced, so develop settings (crs:*), keywords and other tools' data survive.
const fs = require('fs');
const path = require('path');

const LABELS = { red: 'Red', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple' };
const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function fresh(rating, label) {
  const attrs = [`xmlns:xmp="http://ns.adobe.com/xap/1.0/"`];
  if (rating != null) attrs.push(`xmp:Rating="${rating}"`);
  if (label) attrs.push(`xmp:Label="${escAttr(label)}"`);
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Cull Studio Pro">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    ${attrs.join('\n    ')}/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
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

function merge(existing, rating, label) {
  let x = existing;
  x = setProp(x, 'Rating', rating);
  x = setProp(x, 'Label', label);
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
  return { rating, label };
}

function sidecarPath(file) { return file.replace(/\.[^.\\/]+$/, '') + '.xmp'; }

// Write one sidecar. backupDir receives a copy of any sidecar before it is changed.
async function writeSidecar(file, values, backupDir) {
  const sc = sidecarPath(file);
  let xml = null;
  try { xml = await fs.promises.readFile(sc, 'utf8'); } catch (e) { xml = null; }
  let out;
  if (xml) {
    out = merge(xml, values.rating, values.label);
    if (out === xml) return { path: sc, changed: false };
    if (backupDir) {
      await fs.promises.mkdir(backupDir, { recursive: true });
      await fs.promises.writeFile(path.join(backupDir, Date.now() + '_' + path.basename(sc)), xml);
    }
  } else {
    if (values.rating == null && !values.label) return { path: sc, changed: false };
    out = fresh(values.rating, values.label);
  }
  const tmp = sc + '.cullstudio-tmp';
  await fs.promises.writeFile(tmp, out, 'utf8');
  await fs.promises.rename(tmp, sc);
  return { path: sc, changed: true, merged: !!xml };
}

module.exports = { fresh, merge, setProp, valuesFor, sidecarPath, writeSidecar, LABELS };
