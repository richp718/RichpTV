// The engine: starts/stops everything when you press Go Live / End, watches health,
// and sends phone alerts.
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { config, paths, streams, rtspUrl, rtmpPublishUrl } from './config.js';
import * as store from './store.js';
import { QUALITY } from './store.js';
import path from 'node:path';
import { Switcher, encoderType } from './switcher.js';
import { Pusher } from './pusher.js';
import { pathInfo, srtStats } from './mediamtx.js';
import { rawSlate } from './slate.js';
import * as alerts from './alerts.js';
import * as rec from './recordings.js';
import * as ai from './ai.js';
import * as highlights from './highlights.js';
import * as chat from './chat.js';
import { commentCard, lowerThird, logoBug, startingSoonFrame, countdownBand } from './overlay.js';
import { slateFile } from './slate.js';
import { log } from './log.js';

const VERTICAL = { w: 720, h: 1280, kbps: 3500 };

let mainSwitcher = null;
let vertSwitcher = null;
const pushers = new Map(); // destination id -> Pusher
let forceSlate = false;

const health = {
  input: { ready: false, kbps: 0, since: null, protocol: null, srt: null, tracks: [] },
  vertical: { ready: false, kbps: 0 },
  disk: null,
};
const watch = { inputDownSince: null, inputAlerted: false, lowSince: null, slowSince: null };

function fitFilter(w, h) {
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
}
// Cut the middle 9:16 out of a 16:9 picture (used when the YoloBox only sends one feed).
const cropFilter = (w, h) => `crop='min(iw,trunc(ih*9/32)*2)':ih,scale=${w}:${h},setsar=1`;

const usesVideo = () => store.get().source === 'video';
const videoPath = () => path.join(paths.uploadsDir, path.basename(store.get().videoFile || ''));

// Where a switcher gets its picture: the venue feed from the media server, or an uploaded video
// played once at normal speed ("pre-recorded as live").
async function inputSpec(name) {
  if (usesVideo()) {
    const file = videoPath();
    const info = await rec.videoInfo(file);
    let started = false;
    return {
      url: file,
      inputArgs: ['-re'],
      probe: async () => { if (started) return { ready: false }; started = true; return { ready: true, hasAudio: info.hasAudio }; },
    };
  }
  return { url: rtspUrl(name), probe: () => pathInfo(name) };
}

const needsVertical = () => store.get().destinations.some((d) => d.enabled && d.feed === 'vertical');

// Which stream each destination reads from.
function feedFor(dest) {
  const s = store.get();
  if (dest.feed === 'vertical') return streams.programVertical;
  return s.backupSlate || usesVideo() ? streams.program : streams.live();
}

async function startMain() {
  const s = store.get();
  if ((!s.backupSlate && !usesVideo()) || mainSwitcher) return;
  const q = QUALITY[s.quality] || QUALITY['1080p30'];
  const input = await inputSpec(streams.live());
  mainSwitcher = new Switcher({
    name: 'main',
    inputUrl: input.url,
    inputArgs: input.inputArgs,
    probeInput: input.probe,
    videoFilter: fitFilter(q.w, q.h),
    w: q.w, h: q.h, fps: q.fps, kbps: q.kbps,
    outputUrl: rtmpPublishUrl(streams.program),
    slateFrame: await rawSlate('main', q.w, q.h),
    slateAfterMs: (s.slateAfterSeconds || 2) * 1000,
  });
  mainSwitcher.forceSlate = forceSlate;
  applyLayers();
  mainSwitcher.on('hwfail', () => alerts.send('Hardware encoder not working', 'Switched to software encoding. If the picture stutters, choose 720p in Settings.', { key: 'hwfail', cooldownMs: 3600_000 }));
  mainSwitcher.on('finished', () => {
    if (!usesVideo()) return;
    log('video finished playing');
    if (store.get().endWhenVideoEnds) setTimeout(() => end().catch(() => {}), 4000); // a few seconds of slate, then stop
  });
  mainSwitcher.start();
}

async function startVertical() {
  if (vertSwitcher) return;
  const s = store.get();
  const q = QUALITY[s.quality] || QUALITY['1080p30'];
  const separate = s.verticalSource === 'separate' && !usesVideo();
  const input = await inputSpec(separate ? streams.vertical() : streams.live());
  vertSwitcher = new Switcher({
    name: 'vertical',
    inputUrl: input.url,
    inputArgs: input.inputArgs,
    probeInput: input.probe,
    videoFilter: separate ? fitFilter(VERTICAL.w, VERTICAL.h) : cropFilter(VERTICAL.w, VERTICAL.h),
    w: VERTICAL.w, h: VERTICAL.h, fps: q.fps, kbps: VERTICAL.kbps,
    outputUrl: rtmpPublishUrl(streams.programVertical),
    slateFrame: await rawSlate('vertical', VERTICAL.w, VERTICAL.h),
    slateAfterMs: (s.slateAfterSeconds || 2) * 1000,
  });
  vertSwitcher.forceSlate = forceSlate;
  applyLayers();
  vertSwitcher.start();
}

function stopVertical() { if (vertSwitcher) { vertSwitcher.stop(); vertSwitcher = null; } }

function startPusher(dest) {
  if (pushers.has(dest.id)) return;
  const p = new Pusher(dest, rtspUrl(feedFor(dest)));
  p.alerted = false;
  pushers.set(dest.id, p);
  p.start();
}

function stopPusher(id) {
  const p = pushers.get(id);
  if (p) { p.stop(); pushers.delete(id); }
}

async function syncOutputs() {
  const s = store.get();
  if (!s.live) return;
  await startMain();
  if (needsVertical()) await startVertical(); else stopVertical();
  for (const d of s.destinations) {
    if (d.enabled && (d.url || d.key)) startPusher(d); else stopPusher(d.id);
  }
  for (const id of [...pushers.keys()]) {
    if (!s.destinations.some((d) => d.id === id)) stopPusher(id);
  }
}

// ---------- actions from the control page ----------
export async function goLive(eventName, opts = {}) {
  const s = store.get();
  if (s.live) return;
  if (!s.destinations.some((d) => d.enabled)) throw new Error('Turn on at least one destination first.');
  const source = opts.source === 'video' ? 'video' : 'venue';
  if (source === 'video') {
    if (!opts.videoFile || !rec.resolve('videos', path.basename(opts.videoFile))) throw new Error('Pick a video to play (upload one on the Plan tab).');
  }
  store.update((st) => {
    st.live = true; st.liveSince = Date.now(); st.eventName = (eventName || '').trim();
    st.source = source;
    st.videoFile = source === 'video' ? path.basename(opts.videoFile) : '';
    st.endWhenVideoEnds = opts.endWhenVideoEnds !== false;
    st.scheduleId = opts.scheduleId || null;
    st.marks = [];
  });
  log(`GO LIVE: ${eventName || '(no name)'}${source === 'video' ? ' (playing ' + opts.videoFile + ')' : ''}`);
  const preset = store.get().presets.find((p) => p.id === store.get().presetId);
  chat.start({ title: preset?.title, description: preset?.description });
  await syncOutputs();
}

export async function end() {
  const s = store.get();
  if (!s.live) return;
  for (const id of [...pushers.keys()]) stopPusher(id);
  hideFeatured();
  hideLower();
  stopCountdown(true);
  const stats = chat.viewerStats();
  chat.stop();
  if (mainSwitcher) { mainSwitcher.stop(); mainSwitcher = null; }
  stopVertical();
  const from = Math.max(s.lastEventEnd || 0, s.liveSince - 12 * 3600_000);
  const to = Date.now();
  const event = { id: crypto.randomUUID(), name: s.eventName || 'Event', start: s.liveSince, end: to, stats };
  if (s.scheduleId) markSchedule(s.scheduleId, 'done');
  store.update((st) => { st.live = false; st.lastEventEnd = to; st.liveSince = null; st.scheduleId = null; st.presetId = null; });
  watch.inputAlerted = false; watch.inputDownSince = null;
  log(`END: ${event.name}`);
  saveEvent(event);
  // join the recording in the background (can take a minute for long events)
  if (s.source === 'video') return; // nothing new was recorded: the video already exists
  const marks = [...(s.marks || [])];
  rec.joinEvent({ name: event.name, from, to }).then((files) => {
    event.files = files.map((f) => f.file);
    saveEvent(event);
    const main = files.find((f) => f.kind === 'live');
    if (main && store.get().ai.autoHighlights) {
      // your "Clip that" taps, as seconds into the finished recording
      const rel = marks.map((m) => (m - main.start) / 1000).filter((x) => x >= 0);
      highlights.run(path.join(paths.finishedDir, main.file), { marks: rel });
    }
  });
}

export function setForceSlate(on) {
  forceSlate = !!on;
  if (mainSwitcher) mainSwitcher.forceSlate = forceSlate;
  if (vertSwitcher) vertSwitcher.forceSlate = forceSlate;
}

export async function destinationsChanged() {
  // restart pushers whose settings changed
  for (const d of store.get().destinations) {
    const p = pushers.get(d.id);
    if (p && (p.dest.url !== d.url || p.dest.key !== d.key || p.dest.feed !== d.feed)) stopPusher(d.id);
  }
  await syncOutputs();
}

export async function slateChanged() {
  const s = store.get();
  const q = QUALITY[s.quality] || QUALITY['1080p30'];
  if (mainSwitcher) mainSwitcher.setSlate(await rawSlate('main', q.w, q.h));
  if (vertSwitcher) vertSwitcher.setSlate(await rawSlate('vertical', VERTICAL.w, VERTICAL.h));
}

// ---------- presets (saved setups per client) ----------
export function applyPreset(id) {
  const p = store.get().presets.find((x) => x.id === id);
  if (!p) throw new Error('Preset not found.');
  store.update((st) => {
    for (const d of st.destinations) d.enabled = p.destinationIds.includes(d.id);
    st.presetId = id;
  });
  return p;
}

// ---------- featured comment on screen ----------
const featured = { main: null, vertical: null, msg: null, timer: null };
export async function feature(msg) {
  const s = store.get();
  const q = QUALITY[s.quality] || QUALITY['1080p30'];
  const main = await commentCard(msg, q.w, q.h);
  const vertical = await commentCard(msg, VERTICAL.w, VERTICAL.h);
  hideLower(true);
  featured.main = main; featured.vertical = vertical;
  featured.msg = { id: msg.id, author: msg.author, platform: msg.platform, text: msg.text, at: Date.now() };
  applyLayers();
  clearTimeout(featured.timer);
  if (s.featureSeconds > 0) featured.timer = setTimeout(hideFeatured, s.featureSeconds * 1000);
  return featured.msg;
}
export function hideFeatured(quiet) {
  clearTimeout(featured.timer);
  featured.main = featured.vertical = featured.msg = null;
  if (!quiet) applyLayers();
}

// ---------- graphics layers: logo bug, lower third / comment, countdown ----------
const gfx = { logo: { main: null, vertical: null }, lower: { main: null, vertical: null, info: null, timer: null }, cd: null };
export const logoBugFile = () => path.join(paths.slateDir, 'logo-bug.png');

function applyLayers() {
  // during the countdown the logo is already in the middle of the screen, so no corner logo
  const pick = (k) => [gfx.cd ? null : gfx.logo[k], gfx.lower[k] || featured[k], gfx.cd?.band?.[k]].filter(Boolean);
  if (mainSwitcher) mainSwitcher.overlays = pick('main');
  if (vertSwitcher) vertSwitcher.overlays = pick('vertical');
}

// (Re)draw the logo bug from the saved settings. Called on start, and when settings change.
export async function refreshLogoBug() {
  const s = store.get(); const g = s.graphics;
  const q = QUALITY[s.quality] || QUALITY['1080p30'];
  if (g.logoOn && fs.existsSync(logoBugFile())) {
    const o = { corner: g.logoCorner, sizePct: g.logoSize, opacity: g.logoOpacity };
    gfx.logo.main = await logoBug(logoBugFile(), q.w, q.h, o);
    gfx.logo.vertical = await logoBug(logoBugFile(), VERTICAL.w, VERTICAL.h, o);
  } else { gfx.logo.main = gfx.logo.vertical = null; }
  applyLayers();
}

export async function showLower({ name, title }) {
  const s = store.get();
  const q = QUALITY[s.quality] || QUALITY['1080p30'];
  const main = await lowerThird({ name, title }, q.w, q.h);
  const vertical = await lowerThird({ name, title }, VERTICAL.w, VERTICAL.h);
  hideFeatured(true);
  clearTimeout(gfx.lower.timer);
  gfx.lower = { main, vertical, info: { name, title, at: Date.now() }, timer: null };
  if (s.graphics.lowerSeconds > 0) gfx.lower.timer = setTimeout(() => hideLower(), s.graphics.lowerSeconds * 1000);
  applyLayers();
  // remember it for one-tap reuse
  store.update((st) => {
    st.graphics.saved = [{ name, title }, ...st.graphics.saved.filter((x) => x.name !== name || x.title !== title)].slice(0, 12);
  });
  return gfx.lower.info;
}
export function hideLower(quiet) {
  clearTimeout(gfx.lower.timer);
  gfx.lower = { main: null, vertical: null, info: null, timer: null };
  if (!quiet) applyLayers();
}

// "Starting soon" countdown: shows instead of the venue feed, then cuts to the venue feed at zero.
export async function startCountdown({ minutes, title, autoSwitch = true }) {
  if (!mainSwitcher) throw new Error('Go Live first (with Backup slate on), then start the countdown.');
  stopCountdown(true);
  const s = store.get();
  const q = QUALITY[s.quality] || QUALITY['1080p30'];
  const endsAt = Date.now() + Math.max(0.25, Math.min(120, Number(minutes) || 5)) * 60_000;
  const startsAt = 'Starts at ' + new Date(endsAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  const logo = fs.existsSync(logoBugFile()) ? logoBugFile() : null;
  const cd = { endsAt, title: title || s.eventName || 'Live event', autoSwitch, timer: null, band: null, last: '' };
  cd.frames = {
    main: await startingSoonFrame({ title: cd.title, startsAt }, q.w, q.h, logo),
    vertical: await startingSoonFrame({ title: cd.title, startsAt }, VERTICAL.w, VERTICAL.h, logo),
  };
  gfx.cd = cd;
  mainSwitcher.setSlate(cd.frames.main);
  if (vertSwitcher) vertSwitcher.setSlate(cd.frames.vertical);
  setForceSlate(true);
  const tick = async () => {
    if (gfx.cd !== cd) return;
    const left = Math.max(0, Math.ceil((cd.endsAt - Date.now()) / 1000));
    const text = left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Starting now';
    if (text !== cd.last) {
      cd.last = text;
      try {
        const band = { main: await countdownBand(text, q.w, q.h), vertical: await countdownBand(text, VERTICAL.w, VERTICAL.h) };
        if (gfx.cd === cd) { cd.band = band; applyLayers(); }
      } catch (e) { log('countdown draw failed:', e.message); }
    }
    if (left <= 0 && cd.autoSwitch) { setTimeout(() => { if (gfx.cd === cd) stopCountdown(); }, 2000); return; }
    cd.timer = setTimeout(tick, 1000 - (Date.now() % 1000) + 20);
  };
  await tick();
  log(`countdown started: ${cd.title}, ${Math.round((endsAt - Date.now()) / 1000)}s`);
  return countdownInfo();
}
export function stopCountdown(quiet) {
  const cd = gfx.cd;
  if (!cd) return;
  clearTimeout(cd.timer);
  gfx.cd = null;
  if (quiet) return;
  setForceSlate(false);
  slateChanged().catch(() => {});
  applyLayers();
  log('countdown finished — showing the venue feed');
}
export const countdownInfo = () => (gfx.cd ? { endsAt: gfx.cd.endsAt, title: gfx.cd.title, autoSwitch: gfx.cd.autoSwitch } : null);
export const graphicsState = () => ({ lower: gfx.lower.info, countdown: countdownInfo(), logoOn: !!gfx.logo.main })
export const featuredMessage = () => featured.msg;
export const programActive = () => !!mainSwitcher;

// ---------- "Clip that" ----------
export function clipThat(seconds) {
  const s = store.get();
  if (s.source === 'video' && s.live) throw new Error('Clips come from the venue recording. While a video is playing, cut clips from the video file instead.');
  if (s.live) store.update((st) => { st.marks = [...(st.marks || []), Date.now()]; });
  return rec.makeClip({
    seconds: Math.min(300, Math.max(10, Number(seconds) || 60)),
    name: s.eventName,
    onDone: (wide, tall) => {
      if (!store.get().ai.captionClips) return;
      const out = tall.replace(/ vertical\.mp4$/, ' vertical captions.mp4');
      const label = path.basename(out);
      rec.setJob(label, 'working');
      ai.captionClip(wide, out)
        .then((ok) => rec.setJob(label, ok ? 'done' : 'done: no speech'))
        .catch((e) => { rec.setJob(label, 'failed: ' + e.message); log('captions failed:', e.message); });
    },
  });
}

// ---------- schedule ----------
async function runSchedule() {
  const s = store.get();
  const now = Date.now();
  for (const item of s.schedule) {
    if (item.status === 'waiting' && item.at <= now) {
      if (now - item.at > 10 * 60_000) { markSchedule(item.id, 'missed', 'The server was off at the start time.'); continue; }
      if (s.live) { markSchedule(item.id, 'skipped', 'Already live at the start time.'); continue; }
      try {
        if (item.presetId) applyPreset(item.presetId);
        await goLive(item.eventName, { source: item.source, videoFile: item.videoFile, endWhenVideoEnds: !item.endAt, scheduleId: item.id });
        markSchedule(item.id, 'started');
        alerts.send('Scheduled stream started', `"${item.eventName || 'Stream'}" is now live${item.source === 'video' ? ' (playing ' + item.videoFile + ')' : ''}.`, { key: 'sched-' + item.id, cooldownMs: 0, priority: 'default', tags: 'calendar' });
      } catch (e) {
        markSchedule(item.id, 'failed', e.message);
        alerts.send('Scheduled stream could not start', `"${item.eventName || 'Stream'}": ${e.message}`, { key: 'schedfail-' + item.id, cooldownMs: 0 });
      }
    }
    if (item.status === 'started' && item.endAt && item.endAt <= now && s.live && s.scheduleId === item.id) {
      markSchedule(item.id, 'done');
      await end();
    }
  }
}
function markSchedule(id, status, note = '') {
  store.update((st) => { const it = st.schedule.find((x) => x.id === id); if (it) { it.status = status; it.note = note; } });
  log(`schedule ${id}: ${status} ${note}`);
}

function saveEvent(event) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(paths.events, 'utf8')); } catch { /* none */ }
  const i = list.findIndex((e) => e.id === event.id);
  if (i >= 0) list[i] = event; else list.unshift(event);
  fs.writeFileSync(paths.events, JSON.stringify(list.slice(0, 200), null, 2));
}

export function events() {
  try { return JSON.parse(fs.readFileSync(paths.events, 'utf8')); } catch { return []; }
}

// ---------- health watch + alerts (every 2 seconds) ----------
const fmtDur = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};
const nameOf = (d) => d.name || d.platform || 'Destination';

async function monitor() {
  const s = store.get();
  const a = s.alerts;
  const info = await pathInfo(streams.live());
  const wasReady = health.input.ready;
  health.input = {
    ready: info.ready,
    kbps: info.kbps,
    since: info.ready ? (wasReady ? health.input.since : Date.now()) : null,
    protocol: info.sourceType ? (info.sourceType.startsWith('srt') ? 'SRT' : info.sourceType.startsWith('rtmp') ? 'RTMP' : info.sourceType) : null,
    tracks: info.tracks,
    srt: info.ready && info.sourceType?.startsWith('srt') ? await srtStats(info.sourceId) : null,
  };
  if (s.verticalSource === 'separate') {
    const v = await pathInfo(streams.vertical());
    health.vertical = { ready: v.ready, kbps: v.kbps };
  }

  if (s.live) {
    // venue feed dropped / came back
    if (usesVideo()) { /* playing a video: the venue feed does not matter */ } else if (!info.ready) {
      watch.inputDownSince ??= Date.now();
      if (a.onInputDrop && !watch.inputAlerted && wasEverUpSinceLive() && Date.now() - watch.inputDownSince > 5000) {
        watch.inputAlerted = true;
        alerts.send('Venue feed dropped', s.backupSlate
          ? 'The YoloBox stopped sending. Viewers see the "We\'ll be right back" slate. It switches back by itself when the feed returns.'
          : 'The YoloBox stopped sending. Backup slate is OFF, so platforms may end the broadcast.', { key: 'input-drop', cooldownMs: 0, priority: 'urgent', tags: 'warning' });
      }
    } else {
      if (watch.inputAlerted) {
        alerts.send('Venue feed is back', `Back on air after ${fmtDur(Date.now() - watch.inputDownSince)}.`, { key: 'input-back', cooldownMs: 0, priority: 'default', tags: 'white_check_mark' });
      }
      watch.inputAlerted = false;
      watch.inputDownSince = null;
      watch.everUp = true;
    }
    // weak upload from the venue
    if (info.ready && info.kbps > 0 && info.kbps < a.lowBitrateKbps && Date.now() - health.input.since > 10000) {
      watch.lowSince ??= Date.now();
      if (a.onLowBitrate && Date.now() - watch.lowSince > 15000) {
        alerts.send('Low bitrate', `The venue upload is only ${(info.kbps / 1000).toFixed(1)} Mbps (alert level ${(a.lowBitrateKbps / 1000).toFixed(1)} Mbps). Consider lowering the YoloBox bitrate.`, { key: 'low-bitrate', cooldownMs: 5 * 60_000, tags: 'chart_with_downwards_trend' });
      }
    } else watch.lowSince = null;
    // destinations
    for (const d of s.destinations) {
      const p = pushers.get(d.id);
      if (!p) continue;
      const st = p.status();
      if (st.state !== 'live' && st.downSince && Date.now() - st.downSince > 20000 && !p.alerted) {
        p.alerted = true;
        if (a.onDestinationFail) alerts.send(`${nameOf(d)} is not receiving`, st.lastError || 'Could not connect.', { key: 'dest-' + d.id, cooldownMs: 0, tags: 'x' });
      }
      if (st.state === 'live' && p.alerted && st.upSince && Date.now() - st.upSince > 5000) {
        p.alerted = false;
        if (a.onDestinationFail) alerts.send(`${nameOf(d)} is back`, 'Sending again.', { key: 'dest-back-' + d.id, cooldownMs: 0, priority: 'default', tags: 'white_check_mark' });
      }
    }
    // server too slow
    const slow = mainSwitcher?.status().encoderSlow || vertSwitcher?.status().encoderSlow;
    if (slow) {
      watch.slowSince ??= Date.now();
      if (Date.now() - watch.slowSince > 10000) {
        alerts.send('Server is overloaded', 'The server cannot keep up. Pick 720p in Settings for the next event, or move to a bigger server.', { key: 'slow', cooldownMs: 10 * 60_000 });
      }
    } else watch.slowSince = null;
  } else {
    watch.everUp = false;
  }

  if (!monitor.n || monitor.n % 30 === 0) {
    health.disk = await rec.diskFree();
    health.recording = info.ready;
    if (health.disk && health.disk.freeGB < 5) {
      alerts.send('Server disk almost full', `Only ${health.disk.freeGB} GB left. Delete old recordings on the control page.`, { key: 'disk', cooldownMs: 3600_000 });
    }
  }
  monitor.n = (monitor.n || 0) + 1;
  // server processor load (all cores together)
  const t = os.cpus().reduce((a, c) => { const tot = Object.values(c.times).reduce((x, y) => x + y, 0); a.total += tot; a.idle += c.times.idle; return a; }, { total: 0, idle: 0 });
  if (cpuPrev) health.cpu = Math.round(100 * (1 - (t.idle - cpuPrev.idle) / Math.max(1, t.total - cpuPrev.total)));
  cpuPrev = t;
}
let cpuPrev = null;
function wasEverUpSinceLive() { return !!watch.everUp; }

export function startMonitor() {
  refreshLogoBug().catch((e) => log('logo bug:', e.message));
  const loop = async () => {
    try { await monitor(); } catch (e) { log('monitor error', e.message); }
    try { await runSchedule(); } catch (e) { log('schedule error', e.message); }
    setTimeout(loop, 2000);
  };
  loop();
}

// If the server restarted in the middle of an event, carry on streaming.
export async function resume() {
  if (store.get().live) {
    log('server restarted during an event — resuming outputs');
    await syncOutputs();
    const preset = store.get().presets.find((p) => p.id === store.get().presetId);
    chat.start({ title: preset?.title, description: preset?.description });
  }
}

export function status() {
  const s = store.get();
  return {
    live: s.live,
    liveSince: s.liveSince,
    eventName: s.eventName,
    backupSlate: s.backupSlate,
    source: s.source,
    videoFile: s.videoFile,
    encoder: mainSwitcher?.status().encoder || encoderType(),
    nextScheduled: s.schedule.filter((x) => x.status === 'waiting').sort((a, b) => a.at - b.at)[0] || null,
    forceSlate,
    chat: chat.state(),
    featured: featured.msg,
    graphics: graphicsState(),
    input: health.input,
    vertical: s.verticalSource === 'separate' ? health.vertical : null,
    program: mainSwitcher ? mainSwitcher.status() : null,
    programVertical: vertSwitcher ? vertSwitcher.status() : null,
    destinations: s.destinations.map((d) => ({
      id: d.id,
      ...(pushers.get(d.id)?.status() || { state: s.live && d.enabled ? 'starting' : 'idle' }),
    })),
    disk: health.disk,
    cpu: health.cpu ?? null,
    quality: s.quality,
    alerts: alerts.history.slice(0, 10),
    joining: rec.jobStatus(),
    now: Date.now(),
  };
}
