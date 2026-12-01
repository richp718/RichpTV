// Live preview in the control page: what viewers see (program), or the venue feed before going live.
// The browser plays it as HLS through the app (so the login protects it).
//   Full = the real program stream (no extra work for the server, but uses ~6 Mbps of the viewer's data)
//   Low  = a small 360p copy (~0.7 Mbps, good on a phone over LTE), made only while someone watches
import http from 'node:http';
import { spawn } from 'node:child_process';
import { config, streams, rtspUrl, rtmpPublishUrl } from './config.js';
import { log } from './log.js';

const HLS_PORT = 8888;
let low = null;          // { proc, source }
let lastSeen = 0;

const api = (method, p, body) => fetch(config.mediamtxApi + p, {
  method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000),
});

// Turn on the media server's HLS output and the "preview" stream (works on a running server, no restart).
export async function ensureHls() {
  try {
    const r = await api('PATCH', '/v3/config/global/patch', { hls: true, hlsAddress: `:${HLS_PORT}`, hlsVariant: 'lowLatency', hlsSegmentDuration: '1s', hlsPartDuration: '200ms' });
    if (!r.ok) return false;
    const a = await api('POST', '/v3/config/paths/add/preview', {});
    if (!a.ok && a.status !== 400) return false; // 400 = already there
    return true;
  } catch { return false; }
}

function startLow(source) {
  if (low && low.source === source) return;
  stopLow();
  const args = ['-hide_banner', '-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', rtspUrl(source),
    '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:360', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
    '-b:v', '600k', '-maxrate', '700k', '-bufsize', '1200k', '-g', '30', '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
    '-f', 'flv', rtmpPublishUrl('preview')];
  const proc = spawn(config.ffmpeg, args, { stdio: ['ignore', 'ignore', 'ignore'] });
  low = { proc, source };
  proc.on('exit', () => {
    if (low?.proc !== proc) return;
    low = null;
    if (Date.now() - lastSeen < 20000) setTimeout(() => { if (!low && Date.now() - lastSeen < 20000) startLow(source); }, 2000);
  });
  log(`preview (low data) started from ${source === 'program' ? 'program' : 'venue feed'}`);
}

function stopLow() {
  if (!low) return;
  const p = low.proc; low = null;
  p.kill('SIGKILL');
}

// Nobody watching for a while? stop making the small copy.
setInterval(() => { if (low && Date.now() - lastSeen > 45000) { stopLow(); log('preview stopped (nobody watching)'); } }, 15000).unref();

// Which stream to show: the program while live (backup slate on), otherwise the venue feed itself.
export async function start(quality, programActive) {
  if (!(await ensureHls())) throw new Error('The media server is not ready yet. Try again in a moment.');
  lastSeen = Date.now();
  const source = programActive ? streams.program : streams.live();
  if (quality === 'full') { stopLow(); return { url: `/api/preview/hls/${source}/index.m3u8`, source: programActive ? 'program' : 'venue' }; }
  startLow(source);
  return { url: '/api/preview/hls/preview/index.m3u8', source: programActive ? 'program' : 'venue' };
}

const allowed = () => [streams.program, streams.live(), 'preview'];

// Pass the browser's HLS requests to the media server (with the app's own login).
export function proxy(req, res, sub, query) {
  if (!allowed().some((a) => sub === a || sub.startsWith(a + '/')) || sub.includes('..')) { res.writeHead(404); return res.end(); }
  lastSeen = Date.now();
  const up = http.request({
    host: config.mediamtxHost, port: HLS_PORT, path: '/' + sub + (query ? '?' + query : ''), method: 'GET',
    headers: { Authorization: 'Basic ' + Buffer.from(`app:${config.internalSecret}`).toString('base64') },
  }, (r) => {
    res.writeHead(r.statusCode, { 'Content-Type': r.headers['content-type'] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.on('close', () => up.destroy());
  up.end();
}
