// Saves the user's settings (destinations, alerts, quality...) to /data/settings.json.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { config, paths } from './config.js';

const defaults = () => ({
  destinations: [],
  quality: config.defaultQuality, // 1080p30 | 1080p60 | 720p30 | 720p60
  backupSlate: true,             // false = pure pass-through, no slate
  slateAfterSeconds: 2,          // how long to freeze the last frame before showing the slate
  verticalSource: 'crop',        // crop = cut 9:16 from the main feed, separate = YoloBox sends its own vertical feed
  alerts: {
    ntfyTopic: 'aux33-' + crypto.randomBytes(5).toString('hex'),
    ntfyServer: 'https://ntfy.sh',
    pushoverUser: '',
    pushoverToken: '',
    lowBitrateKbps: 1500,
    onInputDrop: true,
    onLowBitrate: true,
    onDestinationFail: true,
  },
  ai: {
    useBuiltIn: true,            // the helper running on the NAS / server
    pcUrl: '',                   // the helper on the Windows PC, e.g. 192.168.1.20
    pcToken: '',
    captionClips: true,          // add captions to "Clip that" clips
    autoHighlights: true,        // find the best moments after each event
    shortsCount: 5,
    shortLength: 45,             // seconds
    useLogo: false,
  },
  marks: [],
  graphics: {
    logoOn: false, logoCorner: 'top-right', logoSize: 12, logoOpacity: 85,
    lowerSeconds: 10,              // how long a lower third stays up (0 = until hidden)
    saved: [],                     // recent lower thirds for one-tap reuse
  },
  presetId: null,                // preset applied for the current / next event
  featureSeconds: 20,            // how long a featured comment stays on screen (0 = until hidden)                     // times you tapped "Clip that" during the current event
  presets: [],                   // saved setups per client
  schedule: [],                  // streams that start by themselves
  publicAddress: '',             // e.g. richp.synology.me — used in the YoloBox addresses
  source: 'venue',               // venue = YoloBox feed, video = play an uploaded video as live
  videoFile: '',
  endWhenVideoEnds: true,
  scheduleId: null,
  live: false,
  eventName: '',
  liveSince: null,
  lastEventEnd: null,
});

let state = null;

export function load() {
  if (state) return state;
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(paths.settings, 'utf8')); } catch { /* first run */ }
  const d = defaults();
  state = { ...d, ...saved, alerts: { ...d.alerts, ...(saved.alerts || {}) }, ai: { ...d.ai, ...(saved.ai || {}) }, graphics: { ...d.graphics, ...(saved.graphics || {}) } };
  save();
  return state;
}

export function save() {
  fs.mkdirSync(paths.settings.replace(/\/[^/]+$/, ''), { recursive: true });
  const tmp = paths.settings + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, paths.settings);
}

export function get() { return load(); }

export function update(fn) {
  load();
  fn(state);
  save();
  return state;
}

export const QUALITY = {
  '1080p30': { w: 1920, h: 1080, fps: 30, kbps: 6000 },
  '1080p60': { w: 1920, h: 1080, fps: 60, kbps: 8000 },
  '720p30': { w: 1280, h: 720, fps: 30, kbps: 4000 },
  '720p60': { w: 1280, h: 720, fps: 60, kbps: 5500 },
};
