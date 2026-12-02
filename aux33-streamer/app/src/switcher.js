// The Switcher keeps an output stream running no matter what the venue feed does.
//
// How it works:
//   decoder ffmpeg  (reads the venue feed, turns it into raw pictures + raw sound)
//        |
//   this file       (30 or 60 times a second, picks either the next venue picture
//        |           or the "We'll be right back" slate, and hands it on)
//   encoder ffmpeg  (compresses once and sends to the media server as "program")
//
// Because the encoder is fed at a steady clock rate, its output never stops or
// jumps, so Facebook/YouTube see one unbroken broadcast even while the hotspot drops.

import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { log, warn } from './log.js';
import { blend } from './overlay.js';

const AUDIO_RATE = 48000;
const AUDIO_BYTES_PER_SAMPLE = 4; // 16-bit stereo
const VAAPI_DEVICE = '/dev/dri/renderD128';

// Hardware encoding (Intel Quick Sync on the Synology, via VAAPI) is used automatically when the
// video chip is shared with the container. If it fails it falls back to software by itself.
let hardwareBroken = false;
export function encoderType() {
  if (config.hwEncoder === 'off' || hardwareBroken) return 'software';
  return fs.existsSync(VAAPI_DEVICE) ? 'hardware' : 'software';
}

export class Switcher extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.name           label for logs
   * @param {string} o.inputUrl       where to read the venue feed
   * @param {() => Promise<{ready:boolean, hasAudio:boolean}>} o.probeInput
   * @param {string} o.videoFilter    ffmpeg filter to fit the picture into w x h
   * @param {number} o.w
   * @param {number} o.h
   * @param {number} o.fps
   * @param {number} o.kbps
   * @param {string} o.outputUrl
   * @param {Buffer} o.slateFrame     one raw yuv420p picture, w x h
   * @param {number} o.slateAfterMs   freeze the last picture this long before showing the slate
   */
  constructor(o) {
    super();
    this.o = o;
    this.frameSize = (o.w * o.h * 3) / 2;
    this.samplesPerTick = AUDIO_RATE / o.fps;
    this.audioBytesPerTick = this.samplesPerTick * AUDIO_BYTES_PER_SAMPLE;
    this.silence = Buffer.alloc(this.audioBytesPerTick);
    this.vq = [];
    this.aq = [];
    this.aqBytes = 0;
    this.mode = 'slate';
    this.forceSlate = false;
    this.running = false;
    this.lastFrame = o.slateFrame;
    this.misses = 0;
    this.stats = {
      framesOut: 0, framesFrozen: 0, slateSince: Date.now(), liveSince: null,
      drops: 0, encoderSlow: false, decoderUp: false, encoderRestarts: 0,
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.startEncoder();
    this.decoderLoop();
    this.t0 = performance.now();
    this.n = 0;
    this.tick();
    log(`[${this.o.name}] switcher started (${this.o.w}x${this.o.h} ${this.o.fps}fps ${this.o.kbps}k)`);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.killDecoder();
    if (this.encoder) {
      try { this.encoder.stdin.end(); this.encoder.stdio[3].end(); } catch { /* ignore */ }
      const enc = this.encoder;
      setTimeout(() => enc.kill('SIGKILL'), 3000);
      this.encoder = null;
    }
    log(`[${this.o.name}] switcher stopped`);
  }

  setSlate(slateFrame) { this.o.slateFrame = slateFrame; if (this.mode === 'slate') this.lastFrame = slateFrame; }

  status() {
    return {
      mode: this.mode,
      forceSlate: this.forceSlate,
      inputUp: this.stats.decoderUp,
      liveSince: this.stats.liveSince,
      slateSince: this.mode === 'slate' ? this.stats.slateSince : null,
      framesFrozen: this.stats.framesFrozen,
      drops: this.stats.drops,
      encoderSlow: this.stats.encoderSlow,
      encoder: this.encoderKind || encoderType(),
      framesOut: this.stats.framesOut,
      audio: this.levels || { l: -90, r: -90 },
    };
  }

  // ---------- encoder ----------
  startEncoder() {
    const o = this.o;
    const hw = encoderType() === 'hardware';
    this.encoderKind = hw ? 'hardware' : 'software';
    const video = hw
      ? ['-vf', 'format=nv12,hwupload', '-c:v', 'h264_vaapi', '-rc_mode', 'CBR', '-bf', '0']
      : ['-c:v', 'libx264', '-preset', config.encoderPreset, '-profile:v', 'high', '-pix_fmt', 'yuv420p',
        // constant bitrate, so platforms see a steady stream even while the (static) slate is showing
        '-x264-params', 'nal-hrd=cbr:force-cfr=1'];
    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostats',
      ...(hw ? ['-vaapi_device', VAAPI_DEVICE] : []),
      '-thread_queue_size', '256',
      '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${o.w}x${o.h}`, '-framerate', String(o.fps), '-i', 'pipe:0',
      '-thread_queue_size', '256',
      '-f', 's16le', '-ar', String(AUDIO_RATE), '-ac', '2', '-i', 'pipe:3',
      '-map', '0:v', '-map', '1:a',
      ...video,
      '-b:v', `${o.kbps}k`, '-maxrate', `${o.kbps}k`, '-bufsize', `${o.kbps * 2}k`,
      '-g', String(o.fps * 2), '-keyint_min', String(o.fps * 2),
      ...(hw ? [] : ['-sc_threshold', '0']),
      '-c:a', 'aac', '-b:a', '160k', '-ar', String(AUDIO_RATE),
      '-f', 'flv', o.outputUrl,
    ];
    const enc = spawn(config.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe', 'pipe'] });
    this.encoder = enc;
    const startedAt = Date.now();
    let errText = '';
    enc.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
    enc.stdin.on('error', () => {});
    enc.stdio[3].on('error', () => {});
    enc.on('exit', (code) => {
      if (this.encoder !== enc) return;
      this.encoder = null;
      if (!this.running) return;
      this.stats.encoderRestarts++;
      if (hw && Date.now() - startedAt < 10000) {
        hardwareBroken = true;
        warn(`[${this.o.name}] hardware encoder failed (${errText.trim().split('\n').pop() || code}) — switching to software encoding`);
        this.emit('hwfail');
      }
      warn(`[${this.o.name}] encoder stopped (code ${code}): ${errText.trim().split('\n').pop() || ''} — restarting`);
      setTimeout(() => { if (this.running && !this.encoder) this.startEncoder(); }, 1000);
    });
  }

  // ---------- decoder ----------
  async decoderLoop() {
    while (this.running) {
      let info = { ready: false };
      try { info = await this.o.probeInput(); } catch { /* media server busy */ }
      if (!this.running) return;
      if (info.ready) {
        const code = await this.runDecoder(info.hasAudio);
        if (code === 0) this.emit('finished'); // a video file played to the end
      }
      await sleep(1000);
    }
  }

  runDecoder(hasAudio) {
    return new Promise((resolve) => {
      const o = this.o;
      const args = [
        '-hide_banner', '-loglevel', 'error', '-nostats',
        ...(o.inputArgs || ['-rtsp_transport', 'tcp', '-timeout', '5000000']),
        '-fflags', '+genpts+discardcorrupt', '-analyzeduration', '2000000', '-probesize', '2000000',
        '-i', o.inputUrl,
        '-map', '0:v:0', '-vf', `${o.videoFilter},fps=${o.fps},format=yuv420p`,
        '-f', 'rawvideo', 'pipe:1',
      ];
      if (hasAudio) {
        args.push('-map', '0:a:0', '-af', 'aresample=48000:async=1:first_pts=0',
          '-ac', '2', '-ar', String(AUDIO_RATE), '-f', 's16le', 'pipe:3');
      }
      const dec = spawn(config.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
      this.decoder = dec;
      this.vq = []; this.aq = []; this.aqBytes = 0;
      this.stats.decoderUp = true;
      this.emit('input', true);
      log(`[${o.name}] venue feed connected${hasAudio ? '' : ' (no audio track)'}`);

      let cur = Buffer.allocUnsafe(this.frameSize);
      let off = 0;
      dec.stdout.on('data', (chunk) => {
        let p = 0;
        while (p < chunk.length) {
          const n = Math.min(this.frameSize - off, chunk.length - p);
          chunk.copy(cur, off, p, p + n);
          off += n; p += n;
          if (off === this.frameSize) {
            this.vq.push(cur);
            cur = Buffer.allocUnsafe(this.frameSize);
            off = 0;
          }
        }
      });
      dec.stdio[3].on('data', (chunk) => { this.aq.push(chunk); this.aqBytes += chunk.length; });
      let errText = '';
      dec.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
      dec.on('exit', (code) => {
        if (this.decoder === dec) this.decoder = null;
        this.stats.decoderUp = false;
        this.emit('input', false);
        const last = errText.trim().split('\n').pop();
        log(`[${o.name}] venue feed disconnected${last ? ': ' + last : ''}`);
        resolve(code);
      });
    });
  }

  killDecoder() {
    if (this.decoder) { this.decoder.kill('SIGKILL'); this.decoder = null; }
  }

  // ---------- audio queue helpers ----------
  takeAudio(bytes) {
    if (this.aqBytes < bytes) return null;
    const out = Buffer.allocUnsafe(bytes);
    let off = 0;
    while (off < bytes) {
      const head = this.aq[0];
      const n = Math.min(head.length, bytes - off);
      head.copy(out, off, 0, n);
      off += n;
      if (n === head.length) this.aq.shift(); else this.aq[0] = head.subarray(n);
    }
    this.aqBytes -= bytes;
    return out;
  }

  dropAudio(bytes) {
    bytes = Math.min(bytes, this.aqBytes);
    bytes -= bytes % 4;
    while (bytes > 0) {
      const head = this.aq[0];
      if (head.length <= bytes) { this.aq.shift(); this.aqBytes -= head.length; bytes -= head.length; }
      else { this.aq[0] = head.subarray(bytes); this.aqBytes -= bytes; bytes = 0; }
    }
  }

  // Keep sound lined up with the picture: both queues should hold the same amount of time.
  alignAudio() {
    if (!this.decoder) return;
    const vSec = this.vq.length / this.o.fps;
    const aSec = this.aqBytes / (AUDIO_RATE * AUDIO_BYTES_PER_SAMPLE);
    const diff = aSec - vSec;
    if (Math.abs(diff) < 0.06) return;
    const bytes = Math.round(Math.abs(diff) * AUDIO_RATE) * AUDIO_BYTES_PER_SAMPLE;
    if (diff > 0) this.dropAudio(bytes);
    else if (this.aqBytes > 0 || this.aq.length === 0) { this.aq.unshift(Buffer.alloc(bytes)); this.aqBytes += bytes; }
  }

  // ---------- the clock ----------
  tick() {
    if (!this.running) return;
    const frameMs = 1000 / this.o.fps;
    const now = performance.now();
    let due = Math.floor((now - this.t0) / frameMs) - this.n;
    if (due > this.o.fps) { // the server stalled for over a second: skip ahead instead of bursting
      this.t0 += (due - 1) * frameMs;
      due = 1;
    }
    for (let i = 0; i < due; i++) this.emitFrame();
    const next = this.t0 + (this.n + 1) * frameMs;
    this.timer = setTimeout(() => this.tick(), Math.max(0, next - performance.now()));
  }

  emitFrame() {
    this.n++;
    const o = this.o;
    const fps = o.fps;
    const startFrames = Math.ceil(fps * 0.5);  // wait for half a second of picture before cutting back to live
    const maxFrames = fps * 2;                 // never hold more than 2 seconds (keeps delay low)

    if (this.vq.length > maxFrames) {
      const drop = this.vq.length - startFrames;
      this.vq.splice(0, drop);
      this.dropAudio(Math.round((drop / fps) * AUDIO_RATE) * AUDIO_BYTES_PER_SAMPLE);
      this.stats.drops += drop;
    }

    let video;
    let audio = null;
    if (this.mode === 'slate') {
      if (!this.forceSlate && this.decoder && this.vq.length >= startFrames) {
        this.alignAudio();
        this.mode = 'live';
        this.misses = 0;
        this.stats.liveSince = Date.now();
        this.emit('mode', 'live');
        log(`[${o.name}] showing venue feed`);
      } else {
        // keep only a little picture waiting so the cut back to live is quick
        if (this.vq.length > startFrames) {
          const drop = this.vq.length - startFrames;
          this.vq.splice(0, drop);
          this.dropAudio(Math.round((drop / fps) * AUDIO_RATE) * AUDIO_BYTES_PER_SAMPLE);
        }
        video = o.slateFrame;
      }
    }
    if (this.mode === 'live') {
      if (this.forceSlate) {
        this.goSlate('slate turned on by hand');
        video = o.slateFrame;
      } else if (this.vq.length > 0) {
        video = this.vq.shift();
        this.lastFrame = video;
        this.misses = 0;
        audio = this.takeAudio(this.audioBytesPerTick);
        if (this.n % (fps * 5) === 0) this.alignAudio();
      } else {
        this.misses++;
        this.stats.framesFrozen++;
        video = this.lastFrame; // hold the last picture for a moment (most blips are short)
        if (this.misses * (1000 / fps) >= o.slateAfterMs) {
          this.goSlate('venue feed stalled');
          video = o.slateFrame;
        }
      }
    }

    const enc = this.encoder;
    if (!enc) return;
    const backlog = enc.stdin.writableLength;
    this.stats.encoderSlow = backlog > this.frameSize * fps; // more than 1 second behind
    if (backlog > this.frameSize * fps * 3) { this.stats.drops++; return; } // badly behind: skip this tick
    if (this.overlays?.length) {
      for (const ov of this.overlays) {
        try { video = blend(video, ov, o.h); } catch { /* skip a broken layer */ }
      }
    }
    enc.stdin.write(video);
    enc.stdio[3].write(audio || this.silence);
    this.measureAudio(audio);
    this.stats.framesOut++;
  }

  // Loudest sample in each channel, reported a few times a second (for the audio meter).
  measureAudio(buf) {
    let l = this.peakL || 0; let r = this.peakR || 0;
    if (buf) {
      for (let i = 0; i + 3 < buf.length; i += 8) { // every 2nd stereo sample is plenty
        const a = Math.abs(buf.readInt16LE(i)); const b = Math.abs(buf.readInt16LE(i + 2));
        if (a > l) l = a; if (b > r) r = b;
      }
    }
    this.peakL = l; this.peakR = r;
    this.levelTicks = (this.levelTicks || 0) + 1;
    if (this.levelTicks >= this.o.fps / 4) {
      const db = (x) => (x > 0 ? Math.max(-90, Math.round(20 * Math.log10(x / 32768))) : -90);
      this.levels = { l: db(l), r: db(r) };
      this.peakL = this.peakR = 0; this.levelTicks = 0;
    }
  }

  goSlate(reason) {
    this.mode = 'slate';
    this.stats.slateSince = Date.now();
    this.stats.liveSince = null;
    this.lastFrame = this.o.slateFrame;
    this.emit('mode', 'slate');
    log(`[${this.o.name}] showing slate (${reason})`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
