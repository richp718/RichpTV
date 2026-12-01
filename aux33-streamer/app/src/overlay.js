// On-screen graphics burned into the broadcast by the server: the featured comment card.
// (Works on every platform and needs nothing on the YoloBox. Needs Backup slate ON, because that is
// when the server re-encodes the picture.)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';

const run = promisify(execFile);

function wrap(text, maxChars, maxLines) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' ');
  const lines = []; let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) lines[maxLines - 1] = lines[maxLines - 1].replace(/.{0,1}$/, '…');
  return lines;
}

const even = (n) => Math.round(n / 2) * 2;

// Draws a comment card as a see-through picture band, ready to blend onto video frames of size W x H.
// The font has no emoji: leave them out rather than showing empty boxes.
const clean = (t) => String(t || '').replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D\u20E3]/gu, '').replace(/\s+/g, ' ').trim();

export async function commentCard(msg, W, H) {
  const author = clean(msg.author) || 'Viewer';
  const text = clean(msg.text) || '…';
  const { platform } = msg;
  const vertical = H > W;
  const unit = vertical ? W / 720 : H / 1080;
  const fsName = Math.round(30 * unit); const fsText = Math.round(42 * unit);
  const cardX = even(vertical ? W * 0.05 : W * 0.04);
  const cardW = even(vertical ? W * 0.9 : W * 0.56);
  const pad = Math.round(36 * unit);
  const maxChars = Math.floor((cardW - pad * 2 - 14 * unit) / (fsText * 0.58));
  const lines = wrap(text, maxChars, 3);
  const cardH = even(pad + fsName + 14 * unit + lines.length * (fsText + 12 * unit) + pad - 12 * unit);
  const bandH = even(cardH + 8);
  const bandY = even(vertical ? H * 0.58 : H - cardH - H * 0.08);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aux33-ov-'));
  const label = platform === 'youtube' ? 'YouTube' : platform === 'facebook' ? 'Facebook' : '';
  fs.writeFileSync(path.join(tmp, 'a.txt'), `${author}${label ? '  ·  ' + label : ''}`.slice(0, 60));
  fs.writeFileSync(path.join(tmp, 't.txt'), lines.join('\n'));
  const font = config.fontFile;
  const bar = Math.max(6, Math.round(10 * unit));
  const filter = [
    `[0:v]drawbox=x=${cardX}:y=0:w=${bar}:h=${cardH}:color=0xE0B84A:t=fill,`
    + `drawtext=fontfile=${font}:textfile=${path.join(tmp, 'a.txt')}:expansion=none:fontcolor=0xE0B84A:fontsize=${fsName}:x=${cardX + bar + pad}:y=${pad},`
    + `drawtext=fontfile=${font}:textfile=${path.join(tmp, 't.txt')}:expansion=none:fontcolor=white:fontsize=${fsText}:line_spacing=${Math.round(12 * unit)}:x=${cardX + bar + pad}:y=${Math.round(pad + fsName + 14 * unit)},format=rgb24[c]`,
    `[1:v]drawbox=x=${cardX}:y=0:w=${cardW}:h=${cardH}:color=0xE6E6E6:t=fill,format=gray[m]`,
    '[c][m]alphamerge,format=yuva420p',
  ].join(';');
  try {
    const { stdout } = await run(config.ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x0E1117:s=${W}x${bandH}`, '-f', 'lavfi', '-i', `color=c=black:s=${W}x${bandH}`,
      '-filter_complex', filter, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
    return prepare(stdout, W, bandH, bandY);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// Pre-compute where the band is visible so blending each frame is quick.
function prepare(buf, W, bh, y0) {
  const ySize = W * bh; const cSize = (W / 2) * (bh / 2);
  const Y = buf.subarray(0, ySize); const U = buf.subarray(ySize, ySize + cSize);
  const V = buf.subarray(ySize + cSize, ySize + 2 * cSize); const A = buf.subarray(ySize + 2 * cSize, ySize * 2 + 2 * cSize);
  const runs = (rows, width, alphaAt) => {
    const out = [];
    for (let r = 0; r < rows; r++) {
      const row = []; let start = -1;
      for (let x = 0; x <= width; x++) {
        const on = x < width && alphaAt(r, x) > 0;
        if (on && start < 0) start = x;
        if (!on && start >= 0) { row.push(start, x); start = -1; }
      }
      out.push(row);
    }
    return out;
  };
  return {
    W, bh, y0, Y, U, V, A,
    yRuns: runs(bh, W, (r, x) => A[r * W + x]),
    cRuns: runs(bh / 2, W / 2, (r, x) => A[2 * r * W + 2 * x]),
  };
}

// Blend the band onto a raw yuv420p frame (returns a new buffer; the original is left untouched).
export function blend(frame, ov, H) {
  const out = Buffer.from(frame);
  const { W, y0, Y, U, V, A, yRuns, cRuns } = ov;
  for (let r = 0; r < yRuns.length; r++) {
    const row = yRuns[r]; const fy = (y0 + r) * W; const oy = r * W;
    for (let i = 0; i < row.length; i += 2) {
      for (let x = row[i]; x < row[i + 1]; x++) {
        const a = A[oy + x];
        out[fy + x] = (frame[fy + x] * (255 - a) + Y[oy + x] * a) / 255;
      }
    }
  }
  const cw = W / 2; const uBase = W * H; const vBase = uBase + cw * (H / 2);
  for (let r = 0; r < cRuns.length; r++) {
    const row = cRuns[r]; const fc = (y0 / 2 + r) * cw; const oc = r * cw;
    for (let i = 0; i < row.length; i += 2) {
      for (let x = row[i]; x < row[i + 1]; x++) {
        const a = A[2 * r * W + 2 * x];
        out[uBase + fc + x] = (frame[uBase + fc + x] * (255 - a) + U[oc + x] * a) / 255;
        out[vBase + fc + x] = (frame[vBase + fc + x] * (255 - a) + V[oc + x] * a) / 255;
      }
    }
  }
  return out;
}
