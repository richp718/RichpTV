// Combined YouTube + Facebook chat while live, replies, viewer counts, and preset titles.
import * as youtube from './youtube.js';
import * as facebook from './facebook.js';
import { log, warn } from './log.js';

const messages = [];          // newest last, max 500
const seen = new Set();
let running = false;
let yt = { broadcast: null, next: null, timer: null };
let fbLive = [];              // live videos on watched Pages
const viewerNow = { youtube: null, facebook: null };
const viewerLog = [];         // { at, youtube, facebook } for after-event stats
let pendingDetails = null;    // { title, description } to push once the platforms have the live video
const status = { youtube: 'off', facebook: 'off' };

function add(list) {
  for (const m of list) {
    if (seen.has(m.id) || !m.text) continue;
    seen.add(m.id);
    messages.push(m);
  }
  messages.sort((a, b) => a.at - b.at);
  if (messages.length > 500) messages.splice(0, messages.length - 500);
}

export function start({ title, description } = {}) {
  if (running) return;
  running = true;
  messages.length = 0; seen.clear(); viewerLog.length = 0;
  yt = { broadcast: null, next: null, timer: null }; fbLive = [];
  pendingDetails = title || description ? { title, description, yt: false, fb: false } : null;
  status.youtube = youtube.connected() ? 'looking for the live video…' : 'not connected';
  status.facebook = facebook.connected() ? 'looking for the live video…' : 'not connected';
  if (youtube.connected()) ytLoop();
  if (facebook.connected()) fbLoop();
  viewersLoop();
}

export function stop() {
  running = false;
  clearTimeout(yt.timer);
  status.youtube = status.facebook = 'off';
  viewerNow.youtube = viewerNow.facebook = null;
}

async function ytLoop() {
  if (!running) return;
  let wait = 15000;
  try {
    if (!yt.broadcast?.chatId) {
      yt.broadcast = await youtube.activeBroadcast();
      status.youtube = yt.broadcast ? 'connected' : 'waiting for YouTube to show the stream as live…';
    }
    if (yt.broadcast?.chatId) {
      if (pendingDetails && !pendingDetails.yt) {
        pendingDetails.yt = true;
        youtube.setDetails(yt.broadcast.id, pendingDetails.title, pendingDetails.description)
          .then(() => log('YouTube title/description set')).catch((e) => warn('YouTube title:', e.message));
      }
      const r = await youtube.chatMessages(yt.broadcast.chatId, yt.next);
      yt.next = r.next;
      add(r.messages);
      wait = r.waitMs;
      status.youtube = 'connected';
    }
  } catch (e) {
    status.youtube = 'problem: ' + e.message;
    if (/chat.*(ended|disabled|not found)/i.test(e.message)) yt.broadcast = null;
    wait = 20000;
  }
  if (running) yt.timer = setTimeout(ytLoop, wait);
}

async function fbLoop() {
  while (running) {
    try {
      if (!fbLive.length) {
        fbLive = await facebook.liveVideos();
        status.facebook = fbLive.length ? `connected (${fbLive.map((l) => l.page.name).join(', ')})` : 'waiting for Facebook to show the stream as live…';
      }
      for (const live of fbLive) {
        if (pendingDetails && !pendingDetails.fb) {
          facebook.setDetails(live, pendingDetails.title, pendingDetails.description).catch((e) => warn('Facebook title:', e.message));
        }
        add(await facebook.comments(live));
      }
      if (pendingDetails && fbLive.length) pendingDetails.fb = true;
    } catch (e) {
      status.facebook = 'problem: ' + e.message;
      fbLive = [];
    }
    await new Promise((r) => setTimeout(r, fbLive.length ? 4000 : 15000));
  }
}

async function viewersLoop() {
  while (running) {
    await new Promise((r) => setTimeout(r, 30000));
    if (!running) return;
    try { if (yt.broadcast) viewerNow.youtube = await youtube.viewers(yt.broadcast.id); } catch { /* keep last */ }
    try {
      if (fbLive.length) {
        let total = 0;
        for (const l of fbLive) total += (await facebook.viewers(l)) || 0;
        viewerNow.facebook = total;
      }
    } catch { /* keep last */ }
    viewerLog.push({ at: Date.now(), youtube: viewerNow.youtube, facebook: viewerNow.facebook });
  }
}

// Reply on one or both platforms.
export async function send(text, target = 'all') {
  const t = String(text || '').trim();
  if (!t) throw new Error('Type a message first.');
  const done = [];
  const errors = [];
  if ((target === 'all' || target === 'youtube') && yt.broadcast?.chatId) {
    try { await youtube.sendChat(yt.broadcast.chatId, t); done.push('YouTube'); } catch (e) { errors.push('YouTube: ' + e.message); }
  }
  if (target === 'all' || target === 'facebook') {
    for (const l of fbLive) {
      try { await facebook.reply(l, t); done.push('Facebook'); } catch (e) { errors.push('Facebook: ' + e.message); }
    }
  }
  if (!done.length) throw new Error(errors[0] || 'No live chat to send to yet. Chat connects about a minute after you go live.');
  add([{ id: 'me-' + Date.now(), platform: target === 'facebook' ? 'facebook' : target === 'youtube' ? 'youtube' : 'all', author: 'You', text: t, at: Date.now(), own: true, sentTo: done }]);
  return { sentTo: done, errors };
}

export function list(since = 0) { return messages.filter((m) => m.at > since || since === 0).slice(-200); }
export function find(id) { return messages.find((m) => m.id === id); }
export function state() { return { running, status: { ...status }, viewers: { ...viewerNow } }; }

// Peak / average viewers for the event summary.
export function viewerStats() {
  const out = {};
  for (const p of ['youtube', 'facebook']) {
    const v = viewerLog.map((x) => x[p]).filter((x) => typeof x === 'number');
    if (v.length) out[p] = { peak: Math.max(...v), average: Math.round(v.reduce((a, b) => a + b, 0) / v.length) };
  }
  out.chatMessages = messages.filter((m) => m.author !== 'You').length;
  return out;
}
