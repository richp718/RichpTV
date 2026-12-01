// Settings that come from the server's .env file (set once at install time).
import path from 'node:path';
import crypto from 'node:crypto';

const env = process.env;

export const config = {
  port: Number(env.PORT || 8080),
  dataDir: env.DATA_DIR || '/data',
  recordingsDir: env.RECORDINGS_DIR || '/recordings',
  adminPassword: env.ADMIN_PASSWORD || '',
  ingestKey: env.INGEST_KEY || '',
  internalSecret: env.INTERNAL_SECRET || crypto.randomBytes(16).toString('hex'),
  publicHost: env.PUBLIC_HOST || 'localhost',
  publicIp: env.PUBLIC_IP || env.PUBLIC_HOST || 'localhost',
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
