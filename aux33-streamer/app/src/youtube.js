// YouTube: connect (device code, no web address needed), live chat, viewers, titles, Shorts upload.
// Uses the official YouTube Data API with your own free Google Cloud project (see CONNECT.md).
import fs from 'node:fs';
import * as conns from './connections.js';
import { log, warn } from './log.js';

const OAUTH = process.env.GOOGLE_OAUTH_BASE || 'https://oauth2.googleapis.com';
const API = process.env.YOUTUBE_API_BASE || 'https://www.googleapis.com/youtube/v3';
const UPLOAD = process.env.YOUTUBE_UPLOAD_BASE || 'https://www.googleapis.com/upload/youtube/v3';
const SCOPE = 'https://www.googleapis.com/auth/youtube';

const yt = () => conns.get().youtube;
let pending = null; // device-code sign-in in progress

export function publicState() {
  const c = yt();
  return {
    hasClient: !!(c.clientId && c.clientSecret),
    connected: !!c.refreshToken,
    channel: c.channelTitle || '',
    signIn: pending ? { code: pending.user_code, url: pending.verification_url, expires: pending.expiresAt } : null,
    error: c.lastError || '',
  };
}

export function setClient(clientId, clientSecret) {
  conns.update((d) => {
    d.youtube.clientId = String(clientId || '').trim();
    if (clientSecret && !String(clientSecret).startsWith('••••')) d.youtube.clientSecret = String(clientSecret).trim();
  });
}

export function disconnect() {
  pending = null;
  conns.update((d) => { d.youtube = { clientId: d.youtube.clientId, clientSecret: d.youtube.clientSecret }; });
}

const form = (o) => new URLSearchParams(o).toString();

// Step 1: get a short code for the person to type at google.com/device
export async function startSignIn() {
  const c = yt();
  if (!c.clientId || !c.clientSecret) throw new Error('Paste the YouTube Client ID and Client secret first.');
  const r = await fetch(`${OAUTH}/device/code`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: c.clientId, scope: SCOPE }) });
  const j = await r.json();
  if (!r.ok) throw new Error('Google said: ' + (j.error_description || j.error || r.status));
  pending = { ...j, expiresAt: Date.now() + j.expires_in * 1000 };
  pollSignIn(pending);
  return publicState();
}

// Step 2: wait (in the background) until they have approved it
async function pollSignIn(p) {
  const c = yt();
  let wait = (p.interval || 5) * 1000;
  while (pending === p && Date.now() < p.expiresAt) {
    await new Promise((res) => setTimeout(res, wait));
    if (pending !== p) return;
    try {
      const r = await fetch(`${OAUTH}/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ client_id: c.clientId, client_secret: c.clientSecret, device_code: p.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
      });
      const j = await r.json();
      if (j.error === 'authorization_pending') continue;
      if (j.error === 'slow_down') { wait += 5000; continue; }
      if (!r.ok) { conns.update((d) => { d.youtube.lastError = j.error_description || j.error; }); pending = null; return; }
      conns.update((d) => {
        d.youtube.refreshToken = j.refresh_token;
        d.youtube.accessToken = j.access_token;
        d.youtube.expiresAt = Date.now() + (j.expires_in - 60) * 1000;
        d.youtube.lastError = '';
      });
      pending = null;
      try {
        const ch = await api('GET', '/channels', { part: 'snippet', mine: 'true' });
        conns.update((d) => { d.youtube.channelTitle = ch.items?.[0]?.snippet?.title || 'YouTube channel'; });
      } catch { /* not important */ }
      log(`YouTube connected: ${yt().channelTitle}`);
      return;
    } catch (e) { warn('YouTube sign-in check failed:', e.message); }
  }
  if (pending === p) pending = null;
}

async function token() {
  const c = yt();
  if (!c.refreshToken) throw new Error('YouTube is not connected.');
  if (c.accessToken && Date.now() < c.expiresAt) return c.accessToken;
  const r = await fetch(`${OAUTH}/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: 'refresh_token' }),
  });
  const j = await r.json();
  if (!r.ok) {
    if (j.error === 'invalid_grant') conns.update((d) => { d.youtube.refreshToken = ''; d.youtube.lastError = 'YouTube sign-in expired — connect again.'; });
    throw new Error('YouTube sign-in: ' + (j.error_description || j.error));
  }
  conns.update((d) => { d.youtube.accessToken = j.access_token; d.youtube.expiresAt = Date.now() + (j.expires_in - 60) * 1000; });
  return j.access_token;
}

export async function api(method, path, query = {}, body) {
  const qs = new URLSearchParams(query).toString();
  const r = await fetch(`${API}${path}${qs ? '?' + qs : ''}`, {
    method, headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000),
  });
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `YouTube error ${r.status}`);
  return j;
}

export const connected = () => !!yt().refreshToken;

// The broadcast that is live right now on the connected channel.
export async function activeBroadcast() {
  const j = await api('GET', '/liveBroadcasts', { part: 'snippet,status', broadcastStatus: 'active', broadcastType: 'all', maxResults: '5' });
  const b = j.items?.[0];
  return b ? { id: b.id, chatId: b.snippet?.liveChatId, title: b.snippet?.title } : null;
}

export async function chatMessages(chatId, pageToken) {
  const j = await api('GET', '/liveChat/messages', { liveChatId: chatId, part: 'snippet,authorDetails', maxResults: '200', ...(pageToken ? { pageToken } : {}) });
  return {
    next: j.nextPageToken,
    waitMs: Math.max(6000, j.pollingIntervalMillis || 6000), // never faster than every 6 s (saves daily quota)
    messages: (j.items || []).filter((m) => m.snippet?.type === 'textMessageEvent' || m.snippet?.type === 'superChatEvent').map((m) => ({
      id: 'yt-' + m.id, platform: 'youtube', author: m.authorDetails?.displayName || 'Viewer',
      avatar: m.authorDetails?.profileImageUrl || '', text: m.snippet?.displayMessage || '',
      at: Date.parse(m.snippet?.publishedAt) || Date.now(), own: !!m.authorDetails?.isChatOwner,
    })),
  };
}

export async function sendChat(chatId, text) {
  await api('POST', '/liveChat/messages', { part: 'snippet' }, { snippet: { liveChatId: chatId, type: 'textMessageEvent', textMessageDetails: { messageText: text.slice(0, 200) } } });
}

export async function viewers(videoId) {
  const j = await api('GET', '/videos', { part: 'liveStreamingDetails', id: videoId });
  const n = j.items?.[0]?.liveStreamingDetails?.concurrentViewers;
  return n === undefined ? null : Number(n);
}

// Put a preset's title/description on the live video.
export async function setDetails(videoId, title, description) {
  const j = await api('GET', '/videos', { part: 'snippet', id: videoId });
  const sn = j.items?.[0]?.snippet;
  if (!sn) throw new Error('video not found');
  await api('PUT', '/videos', { part: 'snippet' }, { id: videoId, snippet: { title: (title || sn.title).slice(0, 100), description: description ?? sn.description, categoryId: sn.categoryId } });
}

// Upload a vertical short (YouTube files vertical videos under 3 minutes as Shorts).
export async function uploadShort(file, title, description, privacy = 'public') {
  const size = fs.statSync(file).size;
  const meta = { snippet: { title: title.slice(0, 95) + (/#shorts/i.test(title) ? '' : ' #Shorts'), description, categoryId: '22' }, status: { privacyStatus: privacy, selfDeclaredMadeForKids: false } };
  const start = await fetch(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': 'video/mp4' },
    body: JSON.stringify(meta),
  });
  if (!start.ok) throw new Error('YouTube upload refused: ' + ((await start.json().catch(() => ({}))).error?.message || start.status));
  const where = start.headers.get('location');
  const put = await fetch(where, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) }, body: fs.createReadStream(file), duplex: 'half' });
  const j = await put.json().catch(() => ({}));
  if (!put.ok) throw new Error('YouTube upload failed: ' + (j.error?.message || put.status));
  return { id: j.id, url: `https://youtube.com/shorts/${j.id}` };
}
