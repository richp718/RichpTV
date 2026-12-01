// Reads live numbers (is the YoloBox connected? how fast?) from the media server.
import { config } from './config.js';

async function api(p) {
  const r = await fetch(config.mediamtxApi + p, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(`media server ${r.status}`);
  return r.json();
}

const AUDIO = /audio|opus|aac|mpeg-1\/2|mpeg-4 audio|ac-3|g711|lpcm/i;
const last = new Map(); // name -> { bytes, at, kbps }

export async function pathInfo(name) {
  try {
    const j = await api('/v3/paths/get/' + encodeURIComponent(name));
    const tracks = j.tracks || [];
    const now = Date.now();
    const prev = last.get(name);
    let kbps = prev?.kbps || 0;
    if (prev && now - prev.at >= 1000) {
      kbps = Math.max(0, Math.round(((j.bytesReceived - prev.bytes) * 8) / (now - prev.at)));
      last.set(name, { bytes: j.bytesReceived, at: now, kbps });
    } else if (!prev) {
      last.set(name, { bytes: j.bytesReceived, at: now, kbps: 0 });
    }
    return {
      ready: !!j.ready,
      readySince: j.readyTime || null,
      hasAudio: tracks.some((t) => AUDIO.test(t)),
      tracks,
      sourceType: j.source?.type || null,   // srtConn | rtmpConn ...
      sourceId: j.source?.id || null,
      kbps: j.ready ? kbps : 0,
    };
  } catch {
    last.delete(name);
    return { ready: false, hasAudio: false, tracks: [], kbps: 0 };
  }
}

// Extra numbers for SRT (packet loss, round trip time) - the best hint of hotspot trouble.
export async function srtStats(id) {
  try {
    const j = await api('/v3/srtconns/get/' + id);
    return {
      rttMs: Math.round(j.msRTT || 0),
      lost: j.packetsReceivedLoss || 0,
      dropped: j.packetsReceivedDrop || 0,
      retransmitted: j.packetsReceivedRetrans || 0,
      linkMbps: j.mbpsLinkCapacity ? Math.round(j.mbpsLinkCapacity) : null,
    };
  } catch { return null; }
}
