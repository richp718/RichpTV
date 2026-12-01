// Facebook Pages: connect with your own (free) Meta developer app, live comments, replies as the Page,
// viewers, titles, and Reels upload. Your app can stay in "Development" mode: it works for Pages
// you manage without Meta's app review (see CONNECT.md).
import fs from 'node:fs';
import * as conns from './connections.js';
import { log } from './log.js';

const GRAPH = process.env.FB_GRAPH_BASE || 'https://graph.facebook.com/v21.0';
const fb = () => conns.get().facebook;

export function publicState() {
  const c = fb();
  return {
    hasApp: !!(c.appId && c.appSecret),
    connected: !!c.pages?.length,
    pages: (c.pages || []).map((p) => ({ id: p.id, name: p.name, watch: (c.watch || []).includes(p.id) })),
    error: c.lastError || '',
  };
}
export const connected = () => !!fb().pages?.length;

async function graph(method, path, params = {}, token) {
  const u = new URL(GRAPH + path);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, access_token: token })) {
    if (v === undefined) continue;
    if (method === 'GET') u.searchParams.set(k, v); else body.set(k, v);
  }
  const r = await fetch(u, { method, body: method === 'GET' ? undefined : body, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('Facebook: ' + (j.error?.message || r.status));
  return j;
}

// The token from Graph API Explorer only lasts an hour: swap it for long-lasting Page tokens.
export async function connect(appId, appSecret, shortToken) {
  const id = String(appId || '').trim();
  const secret = appSecret && !String(appSecret).startsWith('••••') ? String(appSecret).trim() : fb().appSecret;
  if (!id || !secret || !shortToken) throw new Error('Fill in the App ID, App secret and the access token.');
  const long = await graph('GET', '/oauth/access_token', { grant_type: 'fb_exchange_token', client_id: id, client_secret: secret, fb_exchange_token: String(shortToken).trim() });
  const acc = await graph('GET', '/me/accounts', { fields: 'id,name,access_token', limit: '100' }, long.access_token);
  const pages = (acc.data || []).map((p) => ({ id: p.id, name: p.name, token: p.access_token }));
  if (!pages.length) throw new Error('No Facebook Pages found. Make sure you ticked the Pages when you made the token.');
  conns.update((d) => {
    d.facebook = { appId: id, appSecret: secret, userToken: long.access_token, pages, watch: pages.map((p) => p.id), lastError: '' };
  });
  log(`Facebook connected: ${pages.map((p) => p.name).join(', ')}`);
  return publicState();
}

export function setWatch(ids) { conns.update((d) => { d.facebook.watch = (d.facebook.pages || []).map((p) => p.id).filter((x) => ids.includes(x)); }); }
export function disconnect() { conns.update((d) => { d.facebook = { appId: d.facebook.appId, appSecret: d.facebook.appSecret }; }); }

const watched = () => (fb().pages || []).filter((p) => (fb().watch || []).includes(p.id));

// Live videos happening right now on the watched Pages.
export async function liveVideos() {
  const out = [];
  for (const p of watched()) {
    try {
      const j = await graph('GET', `/${p.id}/live_videos`, { broadcast_status: '["LIVE"]', fields: 'id,title,video{id}' }, p.token);
      for (const v of j.data || []) out.push({ id: v.id, videoId: v.video?.id, page: p });
    } catch (e) { conns.update((d) => { d.facebook.lastError = e.message; }); }
  }
  return out;
}

export async function comments(live) {
  const j = await graph('GET', `/${live.id}/comments`, { order: 'reverse_chronological', filter: 'stream', live_filter: 'no_filter', fields: 'id,from{id,name},message,created_time', limit: '50' }, live.page.token);
  return (j.data || []).reverse().map((c) => ({
    id: 'fb-' + c.id, platform: 'facebook', author: c.from?.name || 'Facebook viewer', avatar: '',
    text: c.message || '', at: Date.parse(c.created_time) || Date.now(), own: c.from?.id === live.page.id,
  }));
}

export async function reply(live, text) { await graph('POST', `/${live.id}/comments`, { message: text.slice(0, 8000) }, live.page.token); }

export async function viewers(live) {
  const j = await graph('GET', `/${live.id}`, { fields: 'live_views' }, live.page.token);
  return j.live_views ?? null;
}

export async function setDetails(live, title, description) {
  await graph('POST', `/${live.id}`, { title: title || undefined, description: description || undefined }, live.page.token);
}

// Post a vertical video as a Reel on a Page.
export async function uploadReel(pageId, file, description) {
  const page = (fb().pages || []).find((p) => p.id === pageId) || watched()[0];
  if (!page) throw new Error('Facebook is not connected.');
  const start = await graph('POST', `/${page.id}/video_reels`, { upload_phase: 'start' }, page.token);
  const size = fs.statSync(file).size;
  const up = await fetch(start.upload_url, {
    method: 'POST', headers: { Authorization: `OAuth ${page.token}`, offset: '0', file_size: String(size) },
    body: fs.createReadStream(file), duplex: 'half',
  });
  const uj = await up.json().catch(() => ({}));
  if (!up.ok || uj.success === false) throw new Error('Facebook upload failed: ' + (uj.debug_info?.message || uj.error?.message || up.status));
  await graph('POST', `/${page.id}/video_reels`, { upload_phase: 'finish', video_id: start.video_id, video_state: 'PUBLISHED', description }, page.token);
  return { id: start.video_id, url: `https://www.facebook.com/reel/${start.video_id}`, page: page.name };
}
