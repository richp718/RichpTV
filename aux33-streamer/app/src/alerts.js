// Phone alerts. Free option: the ntfy app (iPhone/Android). Optional: Pushover.
import * as store from './store.js';
import { log, warn, stamp } from './log.js';

const recent = new Map(); // key -> time last sent (stops repeat spam)
export const history = [];  // last alerts, shown on the control page

export async function send(title, message, { key = title, cooldownMs = 60_000, priority = 'high', tags = '' } = {}) {
  const now = Date.now();
  if (recent.has(key) && now - recent.get(key) < cooldownMs) return;
  recent.set(key, now);
  history.unshift({ at: now, title, message });
  history.splice(30);
  log(`ALERT ${title}: ${message}`);
  const a = store.get().alerts;
  const jobs = [];
  if (a.ntfyTopic) {
    jobs.push(fetch(`${(a.ntfyServer || 'https://ntfy.sh').replace(/\/+$/, '')}/${encodeURIComponent(a.ntfyTopic)}`, {
      method: 'POST',
      body: `${message}\n${stamp()}`,
      headers: { Title: `AUX33: ${title}`, Priority: priority, Tags: tags },
      signal: AbortSignal.timeout(8000),
    }));
  }
  if (a.pushoverUser && a.pushoverToken) {
    jobs.push(fetch('https://api.pushover.net/1/messages.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: a.pushoverToken, user: a.pushoverUser, title: `AUX33: ${title}`, message, priority: priority === 'urgent' ? 1 : 0 }),
      signal: AbortSignal.timeout(8000),
    }));
  }
  const results = await Promise.allSettled(jobs);
  for (const r of results) {
    if (r.status === 'rejected') warn('alert could not be sent:', r.reason?.message);
    else if (!r.value.ok) warn('alert service answered', r.value.status);
  }
  return results;
}
