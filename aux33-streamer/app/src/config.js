// Settings that come from the server's .env file (set once at install time).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const env = process.env;
const dataDir = env.DATA_DIR || '/data';

// Secrets not given in the settings are made up on first start and remembered in /data/secrets.json
// (so the Synology version only needs a password).
function secret(name, make) {
  if (env[name]) return env[name];
  const file = path.join(dataDir, 'secrets.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first start */ }
  if (!saved[name]) {
    saved[name] = make();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
  }
  return saved[name];
}
const randomText = (n) => crypto.randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n);

export const config = {
  port: Number(env.PORT || 8080),
  dataDir,
  recordingsDir: env.RECORDINGS_DIR || '/recordings',
  adminPassword: env.ADMIN_PASSWORD || '',
  ingestKey: secret('INGEST_KEY', () => randomText(16)),
  internalSecret: secret('INTERNAL_SECRET', () => randomText(40)),
  // Leave PUBLIC_HOST / PUBLIC_IP empty on a home NAS: the address you open the page with is used.
  publicHost: env.PUBLIC_HOST || '',
  publicIp: env.PUBLIC_IP || env.PUBLIC_HOST || '',
  encoderPreset: env.ENCODER_PRESET || 'veryfast',
  aiUrl: env.AI_URL || '',               // the built-in AI helper (speech to text), e.g. http://ai:8765
  hwEncoder: env.HW_ENCODER || 'auto', // auto = use the video chip if the container can see it, off = never
  defaultQuality: env.DEFAULT_QUALITY || '1080p30',
  mediamtxHost: env.MEDIAMTX_HOST || 'mediamtx',
  mediamtxApi: env.MEDIAMTX_API || 'http://mediamtx:9997',
  ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
  fontFile: env.FONT_FILE || '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  nasUser: env.NAS_USER || 'nas',
  nasPassword: env.NAS_PASSWORD || '',
};

export const paths = {
  settings: path.join(config.dataDir, 'settings.json'),
  slateDir: path.join(config.dataDir, 'slate'),
  events: path.join(config.dataDir, 'events.json'),
  finishedDir: path.join(config.recordingsDir, 'finished'),
  clipsDir: path.join(config.recordingsDir, 'clips'),
  uploadsDir: path.join(config.recordingsDir, 'videos'),
};

// Names of the streams inside the media server.
export const streams = {
  live: () => `live/${config.ingestKey}`,
  vertical: () => `vertical/${config.ingestKey}`,
  program: 'program',
  programVertical: 'program-vertical',
};

// Internal URLs the app uses to read/write the media server (never exposed).
export function rtspUrl(name) {
  return `rtsp://app:${config.internalSecret}@${config.mediamtxHost}:8554/${name}`;
}
export function rtmpPublishUrl(name) {
  return `rtmp://${config.mediamtxHost}:1935/${name}?user=app&pass=${config.internalSecret}`;
}
