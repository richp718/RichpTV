'use strict';
// Copy and report exports. Originals are read, never moved, changed or deleted.
const fs = require('fs');
const path = require('path');
const xmp = require('./xmp');

async function uniqueTarget(p) {
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(p), stem = p.slice(0, -ext.length);
  for (let i = 1; ; i++) { const c = `${stem}_${i}${ext}`; if (!fs.existsSync(c)) return c; }
}

// items: [{files:[{path, root}], flag, stars, label, ...}]
// opts: {dest, keepStructure, writeXmp, xmpMap, includeSidecars}
async function copyItems(items, opts, progress) {
  const done = [], errors = [];
  let n = 0;
  const total = items.reduce((a, i) => a + i.files.length, 0);
  for (const it of items) {
    // RAW + JPEG pairs share a renamed stem when a clash forces a suffix.
    let suffix = null;
    for (const f of it.files) {
      try {
        const rel = opts.keepStructure && f.root ? path.relative(f.root, path.dirname(f.path)) : '';
        const dir = path.join(opts.dest, rel);
        await fs.promises.mkdir(dir, { recursive: true });
        let target = path.join(dir, path.basename(f.path));
        if (suffix != null) target = target.replace(/(\.[^.]+)$/, `_${suffix}$1`);
        if (fs.existsSync(target)) {
          const u = await uniqueTarget(target);
          suffix = u.match(/_(\d+)\.[^.]+$/)[1];
          target = u;
        }
        await fs.promises.copyFile(f.path, target, fs.constants.COPYFILE_EXCL);
        done.push(target);
        const side = xmp.sidecarPath(f.path);
        if (opts.includeSidecars && fs.existsSync(side) && side !== f.path) {
          const st = xmp.sidecarPath(target);
          if (!fs.existsSync(st)) await fs.promises.copyFile(side, st);
        }
        if (opts.writeXmp && (f === it.files[0])) await xmp.writeSidecar(target, xmp.valuesFor(it, opts.xmpMap), null);
      } catch (e) { errors.push({ file: f.path, error: e.message }); }
      progress && progress(++n, total);
    }
  }
  return { copied: done.length, errors };
}

async function writeSidecars(items, xmpMap, backupDir, progress) {
  let written = 0, merged = 0, skipped = 0, n = 0;
  const errors = [];
  for (const it of items) {
    try {
      const r = await xmp.writeSidecar(it.files[0].path, xmp.valuesFor(it, xmpMap), backupDir);
      if (r.changed) { written++; if (r.merged) merged++; } else skipped++;
    } catch (e) { errors.push({ file: it.files[0].path, error: e.message }); }
    progress && progress(++n, items.length);
  }
  return { written, merged, skipped, errors };
}

function csvCell(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
async function writeCsv(file, header, rows) {
  const text = [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
  await fs.promises.writeFile(file, '﻿' + text, 'utf8');
  return { rows: rows.length, file };
}

module.exports = { copyItems, writeSidecars, writeCsv };
