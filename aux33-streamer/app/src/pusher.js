// Sends one stream to one platform (Facebook, YouTube, custom RTMP) without re-encoding.
// If the platform connection breaks, it reconnects by itself.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { log, warn } from './log.js';

export function targetUrl(dest) {
  const base = (dest.url || '').trim();
  const key = (dest.key || '').trim();
  if (!key) return base;
  return base.replace(/\/+$/, '') + '/' + key;
}

export class Pusher extends EventEmitter {
  constructor(dest, inputUrl) {
    super();
    this.dest = dest;
    this.inputUrl = inputUrl;
    this.running = false;
    this.state = 'idle';     // idle | connecting | live | retrying
    this.kbps = 0;
    this.upSince = null;
    this.downSince = null;
    this.lastError = '';
    this.failures = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.downSince = Date.now();
    this.spawn();
  }

  stop() {
    this.running = false;
    clearTimeout(this.retryTimer);
    if (this.proc) { this.proc.kill('SIGTERM'); const p = this.proc; setTimeout(() => p.kill('SIGKILL'), 2000); }
    this.proc = null;
    this.state = 'idle';
    this.upSince = null;
    this.downSince = null;
    this.kbps = 0;
  }

  spawn() {
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1',
      '-rtsp_transport', 'tcp', '-timeout', '5000000',
      '-i', this.inputUrl,
      '-map', '0', '-c', 'copy',
      '-rw_timeout', '15000000',
      '-f', 'flv', targetUrl(this.dest),
    ];
    this.state = this.failures ? 'retrying' : 'connecting';
    const p = spawn(config.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = p;
    let lastBytes = 0;
    let lastAt = Date.now();
    let buf = '';
    p.stdout.on('data', (d) => {
      if (!this.running || this.proc !== p) return;
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const [k, v] = line.split('=');
        if (k === 'total_size') {
          const bytes = Number(v) || 0;
          const now = Date.now();
          if (now - lastAt >= 1000) {
            this.kbps = Math.round(((bytes - lastBytes) * 8) / (now - lastAt));
            lastBytes = bytes; lastAt = now;
          }
          if (bytes > 0 && this.state !== 'live') {
            this.state = 'live';
            this.upSince = Date.now();
            const wasDownFor = this.downSince ? Date.now() - this.downSince : 0;
            this.downSince = null;
            this.lastError = '';
            log(`[${this.dest.name}] sending to platform`);
            this.emit('up', wasDownFor);
          }
        }
      }
    });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    p.on('exit', (code) => {
      if (this.proc !== p) return;
      this.proc = null;
      this.kbps = 0;
      if (!this.running) return;
      const msg = friendlyError(err) || `stopped (code ${code})`;
      this.lastError = msg;
      if (this.state === 'live') { this.downSince = Date.now(); this.emit('down', msg); }
      // only forget earlier failures if it stayed connected for a while
      if (this.upSince && Date.now() - this.upSince > 30000) this.failures = 0;
      this.upSince = null;
      this.failures++;
      this.state = 'retrying';
      const wait = Math.min(15000, 1000 * 2 ** Math.min(this.failures - 1, 4));
      warn(`[${this.dest.name}] ${msg} — trying again in ${Math.round(wait / 1000)}s`);
      this.retryTimer = setTimeout(() => this.running && this.spawn(), wait);
    });
  }

  status() {
    return {
      state: this.state,
      kbps: this.kbps,
      upSince: this.upSince,
      downSince: this.downSince,
      lastError: this.lastError,
    };
  }
}

function friendlyError(text) {
  const t = text.toLowerCase();
  if (!t.trim()) return '';
  if (t.includes('404') && t.includes('rtsp')) return 'waiting for the program feed';
  if (t.includes('error opening output') || t.includes('input/output error')) return 'platform refused the stream (check the stream key, and that the live event is set up on the platform)';
  if (t.includes('connection refused')) return 'platform refused the connection (check the server URL)';
  if (t.includes('broken pipe') || t.includes('end of file') || t.includes('connection reset')) return 'platform closed the connection (check the stream key, or the event may have ended)';
  if (t.includes('timed out') || t.includes('timeout')) return 'platform did not answer (network problem)';
  if (t.includes('failed to resolve') || t.includes('name or service')) return 'server address not found (check the server URL)';
  if (t.includes('tls') || t.includes('ssl') || t.includes('handshake')) return 'secure connection failed (check rtmps:// address)';
  return text.trim().split('\n').pop().slice(0, 200);
}
