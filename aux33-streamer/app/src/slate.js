// Makes the "We'll be right back" picture and turns it into a raw frame for the Switcher.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config, paths } from './config.js';

const run = promisify(execFile);

export const slateFile = (kind) => path.join(paths.slateDir, `slate-${kind}.png`); // kind: main | vertical
const customFile = () => path.join(paths.slateDir, 'custom-upload');

function esc(t) { return t.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\u2019"); }

async function drawDefault(kind) {
  const [w, h] = kind === 'vertical' ? [1080, 1920] : [1920, 1080];
  const big = kind === 'vertical' ? 92 : 110;
  const font = config.fontFile;
  const vf = [
    `drawtext=fontfile=${font}:text='${esc("We'll be right back")}':fontcolor=white:fontsize=${big}:x=(w-tw)/2:y=(h-th)/2-${big / 2}`,
    `drawtext=fontfile=${font}:text='${esc('Stay tuned — the stream will continue shortly')}':fontcolor=0xB8C0CC:fontsize=${Math.round(big * 0.38)}:x=(w-tw)/2:y=(h/2)+${big * 0.6}`,
    `drawbox=x=(iw-${w * 0.18})/2:y=ih/2+${big * 1.5}:w=${w * 0.18}:h=6:color=0xE0B84A:t=fill`,
    `drawtext=fontfile=${font}:text='${esc('RichpProductions')}':fontcolor=0x8A93A3:fontsize=${Math.round(big * 0.3)}:x=(w-tw)/2:y=h-${big * 1.4}`,
  ].join(',');
  await run(config.ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x0E1117:s=${w}x${h}`, '-vf', vf, '-frames:v', '1', slateFile(kind)]);
}

// Fit an uploaded picture onto a black background of the right shape.
async function fitCustom(kind) {
  const [w, h] = kind === 'vertical' ? [1080, 1920] : [1920, 1080];
  await run(config.ffmpeg, ['-y', '-loglevel', 'error', '-i', customFile(),
    '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`,
    '-frames:v', '1', slateFile(kind)]);
}

export async function ensureSlates() {
  fs.mkdirSync(paths.slateDir, { recursive: true });
  for (const kind of ['main', 'vertical']) {
    if (!fs.existsSync(slateFile(kind))) await drawDefault(kind);
  }
}

export async function setCustomSlate(buffer) {
  fs.mkdirSync(paths.slateDir, { recursive: true });
  fs.writeFileSync(customFile(), buffer);
  await fitCustom('main');
  await fitCustom('vertical');
}

export async function resetSlate() {
  try { fs.unlinkSync(customFile()); } catch { /* none */ }
  await drawDefault('main');
  await drawDefault('vertical');
}

// Raw yuv420p bytes of the slate at exactly w x h.
export async function rawSlate(kind, w, h) {
  const { stdout } = await run(config.ffmpeg, ['-loglevel', 'error', '-i', slateFile(kind),
    '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
    '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}
