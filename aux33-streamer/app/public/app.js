// AUX33 Streamer control page
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PLATFORMS = {
  youtube: { name: 'YouTube', url: 'rtmp://a.rtmp.youtube.com/live2', feed: 'main',
    help: 'YouTube Studio → Create → Go live → Stream. Copy the "Stream key". The server URL is already filled in.' },
  facebook: { name: 'Facebook', url: 'rtmps://live-api-s.facebook.com:443/rtmp', feed: 'main',
    help: 'Facebook → Live video → Streaming software. Copy the "Stream key". Tip: turn on "Use a persistent stream key" so you can reuse it for every event.' },
  instagram: { name: 'Instagram', url: '', feed: 'vertical',
    help: 'Instagram gives a NEW server URL and key every time: on instagram.com → Create → Live video, copy both here before each event. Instagram chat cannot be shown in AUX33 (Instagram does not allow it).' },
  custom: { name: 'Custom', url: '', feed: 'main', help: 'Paste the RTMP or RTMPS server URL and stream key from the platform.' },
};

let settings = null;
let status = null;
let setup = null;
let editingId = null;
let editingPreset = null;
let videos = [];

// ---------- time (always 12-hour) ----------
const time12 = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
const dateTime12 = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const dur = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const shortDur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
const mbps = (kbps) => `${(kbps / 1000).toFixed(1)} Mbps`;
const size = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);

// ---------- API ----------
async function call(method, url, body, raw) {
  const opts = { method, headers: {} };
  if (raw) { opts.body = raw; opts.headers['Content-Type'] = 'application/octet-stream'; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(url, opts);
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('Please log in.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}

function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}
const tryDo = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 4000); } };

// ---------- login ----------
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); clearInterval(window.poll); }
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try { await call('POST', '/api/login', { password: $('#loginPw').value }); $('#loginPw').value = ''; start(); }
  catch (err) { $('#loginErr').textContent = err.message; }
});
$('#logout').addEventListener('click', tryDo(async () => { await call('POST', '/api/logout'); showLogin(); }));

// ---------- tabs ----------
$$('nav button').forEach((b) => b.addEventListener('click', () => {
  $$('nav button').forEach((x) => x.classList.toggle('on', x === b));
  $$('main section').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + b.dataset.tab));
  try { localStorage.setItem('aux33tab', b.dataset.tab); } catch { /* private mode */ }
  if (b.dataset.tab === 'rec' || b.dataset.tab === 'ai') loadRecordings();
  placeDock();
  if (b.dataset.tab === 'plan') loadVideos().catch(() => {});
  if (b.dataset.tab === 'set') { checkUpdate(); checkAi(); loadConnections(); }
  if (b.dataset.tab === 'chat') loadChat();
}));

document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (g) $(`nav button[data-tab="${g.dataset.goto}"]`)?.click();
});
const recVisible = () => !$('#tab-rec').classList.contains('hidden') || !$('#tab-ai').classList.contains('hidden');

// small platform logos
function platIcon(p) {
  const box = (bg, inner) => `<span class="plat" style="background:${bg}">${inner}</span>`;
  if (p === 'youtube') return box('#e11d48', '<svg viewBox="0 0 24 24"><path d="M9 7l8 5-8 5z" fill="#fff"/></svg>');
  if (p === 'facebook') return box('#2563eb', '<svg viewBox="0 0 24 24"><path d="M13.5 21v-7h2.4l.4-2.8h-2.8V9.4c0-.8.2-1.4 1.4-1.4h1.5V5.5c-.3 0-1.1-.1-2.2-.1-2.2 0-3.6 1.3-3.6 3.7v2.1H8.2V14h2.4v7z" fill="#fff"/></svg>');
  if (p === 'instagram') return box('linear-gradient(45deg,#f59e0b,#e11d48,#9333ea)', '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><rect x="5" y="5" width="14" height="14" rx="4"/><circle cx="12" cy="12" r="3.2"/></svg>');
  return box('#374151', '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4"/></svg>');
}

// ---------- live tab ----------
const frameHist = [];
function renderStatus() {
  if (!status || !settings) return;
  const s = status;
  // on-air pill
  $('#onAir').textContent = s.live ? 'LIVE' : 'OFF AIR';
  $('#onAir').classList.toggle('on', s.live);

  // venue feed
  const inp = s.input;
  const lowAt = settings.alerts.lowBitrateKbps;
  if (inp.ready) {
    $('#feedDot').className = 'dot ' + (inp.kbps && inp.kbps < lowAt ? 'amber' : 'green');
    $('#feedMain').textContent = `Connected · ${mbps(inp.kbps)}`;
    const bits = [`via ${inp.protocol || '?'}`, `since ${time12(inp.since)}`];
    if (inp.srt) bits.push(`ping ${inp.srt.rttMs} ms`, `lost packets ${inp.srt.lost}`, `dropped ${inp.srt.dropped}`);
    $('#feedSub').textContent = bits.join(' · ');
    $('#feedBar').style.width = Math.min(100, (inp.kbps / 8000) * 100) + '%';
    $('#feedBar').style.background = inp.kbps < lowAt ? 'var(--amber)' : 'var(--green)';
  } else {
    $('#feedDot').className = 'dot red';
    $('#feedMain').textContent = 'Not connected';
    $('#feedSub').textContent = 'Start streaming on the YoloBox (Settings tab has the addresses).';
    $('#feedBar').style.width = '0';
  }

  // program
  let tagCls = 'tag'; let tagTxt = 'OFF'; let progTxt = 'Nothing is being sent to the platforms. Press Go Live to start.';
  if (!s.live) { /* defaults */ } else if (s.source === 'video' && s.program) {
    const playing = s.program.mode === 'live';
    tagCls = 'tag ' + (playing ? 'live' : 'slate'); tagTxt = playing ? 'VIDEO' : 'SLATE';
    progTxt = playing ? `Playing "${s.videoFile}" as live.` : `Slate showing ("${s.videoFile}" ${s.program.inputUp ? 'is starting' : 'has finished'}).`;
  } else if (!s.backupSlate) {
    tagCls = 'tag ' + (inp.ready ? 'live' : 'slate'); tagTxt = inp.ready ? 'VENUE FEED' : 'NO FEED';
    progTxt = 'Backup slate is off: the venue feed goes straight to the platforms.';
  } else if (s.program) {
    const live = s.program.mode === 'live';
    tagCls = 'tag ' + (live ? 'live' : 'slate'); tagTxt = live ? 'VENUE FEED' : 'SLATE';
    progTxt = live
      ? `On air: the venue feed${s.program.liveSince ? ', since ' + time12(s.program.liveSince) : ''}.`
      : s.forceSlate ? 'On air: "We\'ll be right back" (you turned it on).'
        : `On air: "We'll be right back" — the venue feed is down${s.program.slateSince ? ' (' + shortDur(s.now - s.program.slateSince) + ')' : ''}. It switches back by itself.`;
    if (s.program.encoderSlow) progTxt += ' ⚠ Server is struggling to keep up.';
  }
  $$('[data-progtag]').forEach((t) => { t.className = tagCls + ' prog-tag'; t.textContent = tagTxt; });
  $$('[data-progtext]').forEach((t) => { t.textContent = progTxt; });
  const q = { '1080p30': '1080p · 30 FPS', '1080p60': '1080p · 60 FPS', '720p30': '720p · 30 FPS', '720p60': '720p · 60 FPS' }[s.quality] || '';
  $$('[data-qtag]').forEach((t) => { t.textContent = q; });

  renderGfxLive(s);

  // stat tiles
  const prog = s.program;
  const frames = prog?.framesOut || 0;
  const lost = (prog?.framesFrozen || 0) + (prog?.drops || 0);
  const pct = frames ? (lost / frames) * 100 : 0;
  // health looks at the last 20 seconds only, so an old hiccup doesn't keep it red
  if (!prog || frames < (frameHist.at(-1)?.out || 0)) frameHist.length = 0;
  if (prog) { frameHist.push({ t: Date.now(), out: frames, lost }); while (frameHist.length > 1 && Date.now() - frameHist[0].t > 20000) frameHist.shift(); }
  const f0 = frameHist[0];
  const recentPct = f0 && frames > f0.out ? ((lost - f0.lost) / (frames - f0.out)) * 100 : 0;
  let health = '—'; let hcls = ''; let hsub = s.live ? '' : 'Off air';
  if (s.live) {
    if (!inp.ready && s.source !== 'video') { health = 'No feed'; hcls = 'bad'; hsub = s.backupSlate ? 'Slate is on air' : 'Platforms may end the stream'; }
    else if ((inp.kbps && inp.kbps < lowAt) || recentPct > 5) { health = 'Poor'; hcls = 'bad'; hsub = 'Weak venue upload'; }
    else if (recentPct > 1 || prog?.encoderSlow) { health = 'Fair'; hcls = 'warn'; hsub = prog?.encoderSlow ? 'Server busy' : 'Some hiccups'; }
    else { health = 'Excellent'; hcls = 'good'; hsub = 'All good'; }
  } else if (inp.ready) { health = 'Ready'; hcls = 'good'; hsub = 'Venue feed connected'; }
  $('#stHealth').textContent = health; $('#stHealth').className = 'v ' + hcls; $('#stHealthSub').textContent = hsub;
  $('#stBitrate').innerHTML = inp.ready ? `${(inp.kbps / 1000).toFixed(1)}<small> Mbps</small>` : '—';
  $('#stBitrateSub').textContent = inp.ready ? `In from the venue · ${inp.protocol || ''}` : 'No venue feed';
  $('#stDropped').textContent = prog ? `${pct.toFixed(1)}%` : '—';
  $('#stDropped').className = 'v ' + (prog ? (recentPct > 5 ? 'bad' : recentPct > 1 ? 'warn' : '') : '');
  $('#stDroppedSub').textContent = prog ? `${lost} of ${frames} frames filled in` : 'While live';
  $('#liveClock').textContent = s.live ? dur(s.now - s.liveSince) : '00:00:00';
  $('#stDurSub').textContent = s.live ? 'Started ' + time12(s.liveSince) : (s.nextScheduled ? 'Next: ' + dateTime12(s.nextScheduled.at) : 'Not live');

  // audio meter (the real broadcast sound)
  const au = prog?.audio;
  for (const ch of ['l', 'r']) {
    const db = au ? au[ch] : null;
    const pctv = db === null || db <= -60 ? 0 : Math.min(100, ((db + 60) / 60) * 100);
    $$(`[data-vu="${ch}"]`).forEach((b) => { b.style.width = pctv + '%'; b.className = db > -6 ? 'hot' : db > -18 ? 'warm' : ''; });
    $$(`[data-vudb="${ch}"]`).forEach((t) => { t.textContent = db === null ? '—' : db <= -60 ? 'silent' : `${db} dB`; });
  }

  // recording card
  $('#recDot').className = 'dot ' + (inp.ready ? 'red rec-blink' : 'grey');
  $('#recState').textContent = inp.ready ? 'Recording' : 'Waiting for the venue feed';
  $('#recSub').textContent = (s.disk ? `${s.disk.freeGB >= 1000 ? (s.disk.freeGB / 1000).toFixed(2) + ' TB' : s.disk.freeGB + ' GB'} free · ` : '') + 'Every stream is recorded in original quality';

  // header buttons + sidebar footer
  $('#headGo').classList.toggle('hidden', s.live);
  $('#headEnd').classList.toggle('hidden', !s.live);
  $('#sideState').textContent = 'Server online';
  $('#sideCpu').textContent = (s.cpu !== null && s.cpu !== undefined ? `Processor ${s.cpu}%` : '') + (s.encoder ? ` · ${s.encoder === 'hardware' ? 'video chip' : 'software'} encoding` : '');

  // go live / end controls
  $('#goCard').classList.toggle('hidden', s.live);
  $$('.clip-card').forEach((c) => c.classList.toggle('hidden', !(s.source !== 'video' || !s.live) || !(s.input.ready || s.live)));
  $('#nextSched').textContent = s.nextScheduled ? `Next scheduled: "${s.nextScheduled.eventName || 'Stream'}" at ${dateTime12(s.nextScheduled.at)}` : '';
  $('#liveCtl').classList.toggle('hidden', !s.live);
  if (s.live) {
    $('#liveName').textContent = s.eventName || 'Live event';
    $('#liveSince').textContent = 'Started ' + time12(s.liveSince);
  }
  const sb = $('#slateBtn');
  sb.closest('.mon-ctl').classList.toggle('hidden', !s.live || !s.backupSlate);
  sb.classList.toggle('active', !!s.forceSlate);
  sb.textContent = s.forceSlate ? 'Slate ON — tap to return' : 'Backup slate';

  // destinations on the live tab
  const byId = Object.fromEntries(s.destinations.map((d) => [d.id, d]));
  $('#noDests').classList.toggle('hidden', settings.destinations.length > 0);
  const on = settings.destinations.filter((d) => d.enabled).length;
  $('#destCount').textContent = settings.destinations.length ? `${on} of ${settings.destinations.length} on` : '';
  $('#liveDests').innerHTML = settings.destinations.map((d) => {
    const st = byId[d.id] || { state: 'idle' };
    let dot = 'grey'; let line = d.enabled ? 'Ready' : 'Off';
    if (s.live && d.enabled) {
      if (st.state === 'live') { dot = 'green'; line = `Sending · ${mbps(st.kbps || 0)}`; }
      else if (st.state === 'retrying') { dot = 'red'; line = (st.lastError || 'Reconnecting') + ' — retrying'; }
      else { dot = 'amber'; line = 'Connecting…'; }
    }
    return `<div class="dest">${platIcon(d.platform)}
      <div class="info"><b>${esc(d.name)}</b><div class="muted"><span class="dot ${dot} sm"></span> ${esc(line)}${d.feed === 'vertical' ? ' · vertical' : ''}</div></div>
      <label class="switch"><input type="checkbox" data-toggle="${d.id}" ${d.enabled ? 'checked' : ''}><span></span></label></div>`;
  }).join('');

  // viewers
  const v = s.chat?.viewers || {};
  const parts = [];
  if (typeof v.youtube === 'number') parts.push(`YouTube ${v.youtube}`);
  if (typeof v.facebook === 'number') parts.push(`Facebook ${v.facebook}`);
  $('#viewersCard').classList.toggle('hidden', !s.live || !parts.length);
  $('#viewersLine').textContent = parts.join(' · ');

  // alerts
  $('#alertList').innerHTML = s.alerts.length
    ? s.alerts.map((a) => `<div class="alert-item"><b>${esc(a.title)}</b> <span class="muted">${time12(a.at)}</span><div>${esc(a.message)}</div></div>`).join('')
    : 'No alerts.';
}

$('#liveDests').addEventListener('change', tryDo(async (e) => {
  const id = e.target.dataset.toggle;
  if (!id) return;
  settings = await call('PUT', '/api/destinations/' + id, { enabled: e.target.checked });
  renderAll();
}));

$('#goLive').addEventListener('click', tryDo(async () => {
  $('#goLive').disabled = true;
  try {
    status = await call('POST', '/api/live', {
      eventName: $('#eventName').value,
      source: $('#sourcePick').value,
      videoFile: $('#videoPick').value,
      endWhenVideoEnds: $('#endWhenDone').checked,
      countdownMinutes: $('#goCountdown').checked ? Number($('#goCdMin').value) : 0,
    });
    toast('You are live!');
    renderStatus();
  } finally { $('#goLive').disabled = false; }
}));

$('#headGo').addEventListener('click', () => {
  if (!$('#eventName').value && !confirm('Go live without an event name? (It names the recording.)')) { $('#eventName').focus(); return; }
  $('#goLive').click();
});
$('#headEnd').addEventListener('click', () => $('#endBtn').click());
$('#endBtn').addEventListener('click', tryDo(async () => {
  if (!confirm('End the event? This stops the broadcast on every platform.')) return;
  status = await call('POST', '/api/end');
  $('#eventName').value = '';
  toast('Event ended. The recording is being saved.');
  renderStatus();
}));

$('#slateBtn').addEventListener('click', tryDo(async () => {
  status = await call('POST', '/api/slate', { on: !status.forceSlate });
  renderStatus();
}));

// ---------- destinations tab ----------
function renderDestinations() {
  $('#destList').innerHTML = settings.destinations.map((d) => `
    <div class="card dest-card">
      <div class="info"><b>${esc(d.name)}</b>
        <div class="muted">${esc(PLATFORMS[d.platform]?.name || d.platform)} · ${d.feed === 'vertical' ? 'Vertical 9:16' : 'Main 16:9'} · key ${d.hasKey ? esc(d.key) : 'missing'}</div></div>
      <button class="btn" data-edit="${d.id}">Edit</button>
    </div>`).join('') || '<p class="muted">No destinations yet.</p>';
}

function openDestForm(d) {
  editingId = d?.id || null;
  $('#destFormTitle').textContent = d ? 'Edit destination' : 'Add destination';
  $('#dPlatform').value = d?.platform || 'youtube';
  $('#dName').value = d?.name || '';
  $('#dUrl').value = d?.url ?? PLATFORMS[$('#dPlatform').value].url;
  $('#dKey').value = d?.key || '';
  $('#dFeed').value = d?.feed || PLATFORMS[$('#dPlatform').value].feed;
  $('#dHelp').textContent = PLATFORMS[$('#dPlatform').value].help;
  $('#destDelete').classList.toggle('hidden', !d);
  $('#destForm').classList.remove('hidden');
  $('#addDest').classList.add('hidden');
  $('#destForm').scrollIntoView({ behavior: 'smooth' });
}
function closeDestForm() { $('#destForm').classList.add('hidden'); $('#addDest').classList.remove('hidden'); editingId = null; }

$('#addDest').addEventListener('click', () => openDestForm(null));
$('#destCancel').addEventListener('click', closeDestForm);
$('#destList').addEventListener('click', (e) => {
  const id = e.target.dataset.edit;
  if (id) openDestForm(settings.destinations.find((d) => d.id === id));
});
$('#dPlatform').addEventListener('change', () => {
  const p = PLATFORMS[$('#dPlatform').value];
  if (!editingId || !$('#dUrl').value) $('#dUrl').value = p.url;
  $('#dFeed').value = p.feed;
  $('#dHelp').textContent = p.help;
  if (!$('#dName').value) $('#dName').placeholder = p.name;
});
$('#destForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  const body = {
    platform: $('#dPlatform').value,
    name: $('#dName').value.trim() || PLATFORMS[$('#dPlatform').value].name,
    url: $('#dUrl').value.trim(),
    key: $('#dKey').value.trim(),
    feed: $('#dFeed').value,
  };
  if (!body.url) throw new Error('Please enter the server URL.');
  settings = editingId ? await call('PUT', '/api/destinations/' + editingId, body) : await call('POST', '/api/destinations', body);
  closeDestForm();
  renderAll();
  toast('Saved');
}));
$('#destDelete').addEventListener('click', tryDo(async () => {
  if (!confirm('Delete this destination?')) return;
  settings = await call('DELETE', '/api/destinations/' + editingId);
  closeDestForm();
  renderAll();
}));

// ---------- recordings tab ----------
async function loadRecordings() {
  const r = await call('GET', '/api/recordings');
  if (r.disk) $('#diskFree').textContent = `${r.disk.freeGB} GB free`;
  const joining = Object.entries(r.joining).filter(([, v]) => v === 'working').map(([k]) => k);
  $('#finishedList').innerHTML = joining.map((f) => `<div class="file-row"><div class="info">${esc(f)}<div class="muted">Saving… (long events take a few minutes)</div></div></div>`).join('')
    + (r.finished.map((f) => fileRow('finished', f.file, `${size(f.size)} · saved ${dateTime12(f.modified)}`)).join('')
    || (joining.length ? '' : '<p class="muted small">None yet.</p>'));
  renderShorts(r);
  renderEvents(r);
  const clipJobs = Object.entries(r.joining).filter(([k, v]) => v === 'working' && !r.finished.some((f) => f.file === k) && !joining.includes(k)).map(([k]) => k);
  $('#clipList').innerHTML = clipJobs.map((f) => `<div class="file-row"><div class="info">${esc(f)}<div class="muted">Making the clip…</div></div></div>`).join('')
    + (r.clips.map((f) => fileRow('clips', f.file, `${size(f.size)} · ${dateTime12(f.modified)}`)).join('') || (clipJobs.length ? '' : '<p class="muted small">Tap "Clip that" on the Live tab while streaming.</p>'));
  if (clipJobs.length) setTimeout(() => recVisible() && loadRecordings().catch(() => {}), 4000);
  $('#pieceList').innerHTML = r.pieces.map((p) => fileRow(p.kind, p.file, `${p.kind === 'vertical' ? 'Vertical · ' : ''}started ${dateTime12(p.start)} · ${size(p.size)}`, dateTime12(p.start))).join('')
    || '<p class="muted small">None yet.</p>';
  if (joining.length) setTimeout(() => recVisible() && loadRecordings().catch(() => {}), 5000);
}
function fileRow(kind, file, sub, title) {
  const href = `/api/recordings/${kind}/${encodeURIComponent(file)}`;
  return `<div class="file-row"><div class="info">${esc(title || file)}<div class="muted">${esc(sub)}</div></div>
    ${kind === 'finished' ? `<button class="btn" data-hl="${esc(file)}">Best moments</button>` : ''}
    ${kind === 'clips' && / vertical/.test(file) ? `<button class="btn" data-post='${esc(JSON.stringify({ kind: 'clips', file, title: '' }))}'>Post</button>` : ''}
    <a class="btn" href="${href}?download=1">Download</a>
    <button class="btn danger" data-del="${esc(href)}">Delete</button></div>`;
}
$('main').addEventListener('click', tryDo(async (e) => {
  const href = e.target.dataset.del;
  if (!href) return;
  if (!confirm('Delete this recording from the server? This cannot be undone.')) return;
  await call('DELETE', href);
  await loadRecordings();
}));

// ---------- settings tab ----------
function renderSettings() {
  const s = settings;
  $('#sQuality').value = s.quality;
  $('#sSlate').checked = s.backupSlate;
  $('#sSlateAfter').value = s.slateAfterSeconds;
  $('#sVert').value = s.verticalSource;
  if (document.activeElement !== $('#sAddr')) $('#sAddr').value = s.publicAddress || '';
  $('#slateNote').textContent = s.backupSlate
    ? 'On: the server re-encodes the picture once so it can switch to the slate smoothly. Recordings are always kept in the original YoloBox quality.'
    : 'Off: pure pass-through, no re-encoding. If the venue feed drops, Facebook/YouTube may end the broadcast.';
  $('#encNote').textContent = status?.encoder === 'hardware'
    ? 'Encoding with the video chip (hardware) — 1080p should be easy for this machine.'
    : 'Encoding with the processor (software). On a Synology NAS, 720p is safest.';
  const live = status?.live;
  for (const id of ['#sQuality', '#sSlate', '#sVert']) $(id).disabled = !!live;
  const a = s.alerts;
  $('#aTopic').value = a.ntfyTopic;
  $('#aLow').value = a.lowBitrateKbps;
  $('#aDrop').checked = a.onInputDrop;
  $('#aLowOn').checked = a.onLowBitrate;
  $('#aDest').checked = a.onDestinationFail;
  $('#aPoUser').value = a.pushoverUser;
  $('#aPoToken').value = a.pushoverToken;
}

function renderSetup() {
  if (!setup) return;
  $('#sSrt').textContent = setup.srtUrl;
  $('#sRtmp').textContent = setup.rtmpServer;
  $('#sKey').textContent = setup.streamKey;
  $('#sSrtV').textContent = setup.srtVerticalUrl;
  $('#sRtmpV').textContent = setup.rtmpVerticalServer;
  $('#nasCard').classList.toggle('hidden', !setup.nasUrl); // running on the NAS itself: nothing to copy
  $('#nUrl').textContent = setup.nasUrl || '';
  $('#nUser').textContent = setup.nasUser;
  $('#nPw').textContent = setup.nasPassword;
}

$('#qualForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  settings = await call('PUT', '/api/settings', {
    quality: $('#sQuality').value, backupSlate: $('#sSlate').checked,
    slateAfterSeconds: Number($('#sSlateAfter').value), verticalSource: $('#sVert').value,
  });
  renderAll(); toast('Saved');
}));
$('#alertForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  settings = await call('PUT', '/api/settings', { alerts: {
    ntfyTopic: $('#aTopic').value, lowBitrateKbps: Number($('#aLow').value),
    onInputDrop: $('#aDrop').checked, onLowBitrate: $('#aLowOn').checked, onDestinationFail: $('#aDest').checked,
    pushoverUser: $('#aPoUser').value, pushoverToken: $('#aPoToken').value,
  } });
  renderAll(); toast('Saved');
}));
$('#testAlert').addEventListener('click', tryDo(async () => { await call('POST', '/api/alerts/test'); toast('Test alert sent — check your phone'); }));

function refreshSlatePreview() { $('#slatePreview').src = '/api/slate-image/main.png?' + Date.now(); }
$('#slateFile').addEventListener('change', tryDo(async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  toast('Uploading…');
  await call('POST', '/api/slate-image', undefined, f);
  refreshSlatePreview(); toast('Slate updated');
  e.target.value = '';
}));
$('#slateReset').addEventListener('click', tryDo(async () => { await call('POST', '/api/slate-image/reset'); refreshSlatePreview(); toast('Default slate restored'); }));

document.addEventListener('click', (e) => {
  const id = e.target.dataset?.copy;
  if (!id) return;
  const text = $('#' + id).textContent;
  (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast('Copied'), () => {
    const r = document.createRange(); r.selectNodeContents($('#' + id));
    getSelection().removeAllRanges(); getSelection().addRange(r); toast('Selected — tap Copy');
  });
});

// ---------- start ----------
function renderAll() { renderStatus(); renderDestinations(); renderSettings(); renderPlan(); renderAi(); renderGfxSettings(); }

async function refresh() {
  try { status = await call('GET', '/api/status'); renderStatus(); }
  catch (e) { if (e.message !== 'Please log in.') $('#onAir').textContent = 'NO CONNECTION'; }
}

async function start() {
  [settings, status, setup] = await Promise.all([call('GET', '/api/settings'), call('GET', '/api/status'), call('GET', '/api/setup')]);
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  renderAll(); renderSetup(); refreshSlatePreview();
  $$('.mon-slate').forEach((i) => { i.style.visibility = ''; i.src = i.dataset.src + '?' + Date.now(); });
  loadVideos().catch(() => {});
  loadRecentClips().catch(() => {});
  let tab = 'live';
  try { tab = localStorage.getItem('aux33tab') || 'live'; } catch { /* private mode */ }
  $(`nav button[data-tab="${tab}"]`)?.click();
  clearInterval(window.poll);
  window.poll = setInterval(refresh, 2000);
}

start().catch(() => showLogin());

// ---------- source + preset pickers on the Live tab ----------
$('#sourcePick').addEventListener('change', () => $('#videoPickWrap').classList.toggle('hidden', $('#sourcePick').value !== 'video'));
$('#presetPick').addEventListener('change', tryDo(async () => {
  const id = $('#presetPick').value;
  if (!id) return;
  settings = await call('POST', `/api/presets/${id}/apply`);
  const p = settings.presets.find((x) => x.id === id);
  if (p?.eventName) $('#eventName').value = p.eventName;
  renderAll();
  $('#presetPick').value = id;
  toast(`Preset "${p.name}" applied`);
}));

function fillSelect(sel, items, keep) {
  const old = sel.value;
  sel.innerHTML = (keep || '') + items.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
  if ([...sel.options].some((o) => o.value === old)) sel.value = old;
}

// ---------- Plan tab ----------
function renderPlan() {
  const s = settings;
  const presetOpts = s.presets.map((p) => [p.id, p.name]);
  fillSelect($('#presetPick'), presetOpts, '<option value="">— none —</option>');
  $('#presetPickWrap').classList.toggle('hidden', !s.presets.length);
  fillSelect($('#scPreset'), presetOpts, '<option value="">— use the destinations that are on —</option>');
  const vidOpts = videos.map((v) => [v.file, v.file]);
  fillSelect($('#videoPick'), vidOpts);
  fillSelect($('#scVideo'), vidOpts);
  const destName = (id) => s.destinations.find((d) => d.id === id)?.name;

  $('#presetList').innerHTML = s.presets.map((p) => `<div class="item"><div class="info"><b>${esc(p.name)}</b>
    <div class="muted small">${esc(p.destinationIds.map(destName).filter(Boolean).join(', ') || 'no destinations')}</div></div>
    <button class="btn" data-pedit="${p.id}">Edit</button></div>`).join('') || '<p class="muted small">No presets yet.</p>';

  $('#schedList').innerHTML = s.schedule.filter((x) => x.status === 'waiting' || Date.now() - x.at < 3 * 86400_000).map((x) => {
    const what = x.source === 'video' ? `video "${x.videoFile}"` : 'venue feed';
    const preset = s.presets.find((p) => p.id === x.presetId)?.name;
    return `<div class="item"><div class="info"><b>${esc(x.eventName || 'Stream')}</b>
      <div class="muted small">${dateTime12(x.at)}${x.endAt ? ' – ' + time12(x.endAt) : ''} · ${esc(what)}${preset ? ' · ' + esc(preset) : ''}</div>
      <div class="small status-${x.status}">${esc({ waiting: 'Waiting', started: 'Started', done: 'Done', failed: 'Failed', missed: 'Missed', skipped: 'Skipped' }[x.status] || x.status)}${x.note ? ' — ' + esc(x.note) : ''}</div></div>
      <button class="btn danger" data-sdel="${x.id}">${x.status === 'waiting' ? 'Cancel' : 'Remove'}</button></div>`;
  }).join('') || '<p class="muted small">Nothing scheduled.</p>';

  $('#videoList').innerHTML = videos.map((v) => `<div class="item"><div class="info">${esc(v.file)}<div class="muted small">${size(v.size)}</div></div>
    <button class="btn danger" data-vdel="${esc(v.file)}">Delete</button></div>`).join('') || '<p class="muted small">No videos yet.</p>';
}

function openPresetForm(p) {
  editingPreset = p?.id || null;
  $('#pName').value = p?.name || '';
  $('#pEvent').value = p?.eventName || '';
  $('#pTitle').value = p?.title || '';
  $('#pDesc').value = p?.description || '';
  $('#pDests').innerHTML = settings.destinations.map((d) => `<label class="check"><input type="checkbox" value="${d.id}" ${p ? (p.destinationIds.includes(d.id) ? 'checked' : '') : (d.enabled ? 'checked' : '')}> ${esc(d.name)}</label>`).join('')
    || '<p class="muted small">Add destinations first.</p>';
  $('#presetDelete').classList.toggle('hidden', !p);
  $('#presetForm').classList.remove('hidden');
  $('#addPreset').classList.add('hidden');
}
function closePresetForm() { $('#presetForm').classList.add('hidden'); $('#addPreset').classList.remove('hidden'); editingPreset = null; }
$('#addPreset').addEventListener('click', () => openPresetForm(null));
$('#presetCancel').addEventListener('click', closePresetForm);
$('#presetList').addEventListener('click', (e) => { const id = e.target.dataset.pedit; if (id) openPresetForm(settings.presets.find((p) => p.id === id)); });
$('#presetForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  const body = { name: $('#pName').value.trim(), eventName: $('#pEvent').value.trim(), title: $('#pTitle').value, description: $('#pDesc').value,
    destinationIds: $$('#pDests input:checked').map((i) => i.value) };
  if (!body.name) throw new Error('Give the preset a name.');
  settings = editingPreset ? await call('PUT', '/api/presets/' + editingPreset, body) : await call('POST', '/api/presets', body);
  closePresetForm(); renderAll(); toast('Preset saved');
}));
$('#presetDelete').addEventListener('click', tryDo(async () => {
  if (!confirm('Delete this preset?')) return;
  settings = await call('DELETE', '/api/presets/' + editingPreset);
  closePresetForm(); renderAll();
}));

$('#scSource').addEventListener('change', () => $('#scVideoWrap').classList.toggle('hidden', $('#scSource').value !== 'video'));
$('#scPreset').addEventListener('change', () => {
  const p = settings.presets.find((x) => x.id === $('#scPreset').value);
  if (p?.eventName && !$('#scName').value) $('#scName').value = p.eventName;
});
$('#schedForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  const at = new Date($('#scAt').value).getTime();
  const endAt = $('#scEnd').value ? new Date($('#scEnd').value).getTime() : null;
  settings = await call('POST', '/api/schedule', { at, endAt, eventName: $('#scName').value.trim(), presetId: $('#scPreset').value || null,
    source: $('#scSource').value, videoFile: $('#scVideo').value });
  $('#schedForm').reset(); $('#scVideoWrap').classList.add('hidden');
  renderAll(); toast(`Scheduled for ${dateTime12(at)}`);
}));
$('#schedList').addEventListener('click', tryDo(async (e) => {
  const id = e.target.dataset.sdel;
  if (!id) return;
  settings = await call('DELETE', '/api/schedule/' + id);
  renderAll();
}));

async function loadVideos() { videos = (await call('GET', '/api/recordings')).videos; renderPlan(); }
$('#videoList').addEventListener('click', tryDo(async (e) => {
  const f = e.target.dataset.vdel;
  if (!f || !confirm(`Delete "${f}" from the server?`)) return;
  await call('DELETE', '/api/recordings/videos/' + encodeURIComponent(f));
  await loadVideos();
}));
$('#videoFile').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/videos?name=' + encodeURIComponent(f.name));
  $('#upMeter').classList.remove('hidden');
  xhr.upload.onprogress = (ev) => {
    if (!ev.lengthComputable) return;
    $('#upBar').style.width = (ev.loaded / ev.total) * 100 + '%';
    $('#upText').textContent = `Uploading ${size(ev.loaded)} of ${size(ev.total)}… keep this page open.`;
  };
  xhr.onload = () => {
    $('#upMeter').classList.add('hidden');
    let r = {}; try { r = JSON.parse(xhr.responseText); } catch { /* not json */ }
    $('#upText').textContent = xhr.status === 200 ? `Uploaded "${r.file}".` : (r.error || 'Upload failed.');
    e.target.value = '';
    loadVideos().catch(() => {});
  };
  xhr.onerror = () => { $('#upMeter').classList.add('hidden'); $('#upText').textContent = 'Upload failed — check the connection and try again.'; };
  xhr.send(f);
});

// ---------- public address ----------
$('#addrForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  settings = await call('PUT', '/api/settings', { publicAddress: $('#sAddr').value });
  setup = await call('GET', '/api/setup');
  renderSetup(); renderAll(); toast('Saved — update the address on the YoloBox too');
}));

// ---------- software update ----------
async function checkUpdate() {
  try {
    const u = await call('GET', '/api/update');
    if (!u.latest) { $('#updText').textContent = 'Could not check for updates (no internet?).'; return; }
    const when = dateTime12(new Date(u.latest.date).getTime());
    let t = u.available ? `Update available: "${u.latest.message}" (${when}).` : `You're up to date (${when}).`;
    if (u.available && u.full) t += u.canFull ? ' This is a bigger update: about 5–15 minutes.' : ' This one needs the "AUX33 update" task in Synology Task Scheduler (see the guide).';
    $('#updText').textContent = t;
    $('#updBtn').classList.toggle('hidden', !u.available || (u.full && !u.canFull));
  } catch { $('#updText').textContent = 'Could not check for updates.'; }
}
function waitForRestart(minMs) {
  const t0 = Date.now(); let wentDown = false;
  const tick = async () => {
    try {
      const x = await fetch('/api/status', { cache: 'no-store' });
      if ((x.status === 200 || x.status === 401) && (wentDown || Date.now() - t0 > minMs)) return location.reload();
    } catch { wentDown = true; }
    setTimeout(tick, 3000);
  };
  setTimeout(tick, 3000);
}
$('#updBtn').addEventListener('click', tryDo(async () => {
  if (!confirm('Update AUX33 now? It restarts when it is done.')) return;
  $('#updBtn').disabled = true;
  $('#updText').textContent = 'Starting the update…';
  try {
    const r = await call('POST', '/api/update');
    if (r.mode === 'full') {
      $('#updText').textContent = 'Bigger update running — about 5–15 minutes. You can close this page; it reloads by itself if left open.';
      waitForRestart(20 * 60_000);
    } else if (r.mode === 'quick') {
      $('#updText').textContent = 'Restarting… this page reloads by itself.';
      waitForRestart(4000);
    } else { $('#updText').textContent = "You're up to date."; }
  } finally { $('#updBtn').disabled = false; }
}));

// ---------- AI shorts ----------
function renderShorts(r) {
  const jobs = Object.entries(r.shortsJobs || {}).filter(([k]) => !k.includes('#'));
  const working = jobs.filter(([, j]) => j.state === 'working');
  const failed = jobs.filter(([, j]) => j.state === 'failed');
  // keep any open player / expanded list while refreshing
  const open = $('#shortsList .moment .mplayer:not(.hidden)')?.closest('.moment')?.dataset.key;
  const expanded = new Set($$('#shortsList .short-group.expanded').map((g) => g.dataset.folder));
  let html = working.map(([name, j]) => `<div class="item"><div class="info"><b>${esc(name)}</b>
    <div class="muted small">${esc(j.note)}</div><div class="meter"><div style="width:${j.progress}%"></div></div></div></div>`).join('');
  html += failed.map(([name, j]) => `<div class="item"><div class="info"><b>${esc(name)}</b><div class="small status-failed">${esc(j.note)}</div>
    <div class="muted small">Tap "Best moments" on the recording below to try again.</div></div></div>`).join('');
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  html += (r.shorts || []).map((g) => {
    const rec = `/api/recordings/finished/${encodeURIComponent(g.recording)}`;
    const rows = g.shorts.map((x, i) => {
      const key = `${g.folder}#${x.rank}`;
      const made = !!x.file;
      return `<div class="moment${i >= 5 ? ' extra' : ''}" data-key="${esc(key)}" data-folder="${esc(g.folder)}" data-rank="${x.rank}"
          data-start="${x.start}" data-end="${x.end}" data-rec="${esc(rec)}" data-file="${made ? esc(`/api/shorts/${encodeURIComponent(g.folder)}/${encodeURIComponent(x.file)}`) : ''}">
        <div class="info"><b>#${x.rank}</b> ${made ? '<span class="tag live">Short made</span>' : ''}${x.working ? '<span class="tag slate">Making…</span>' : ''}
          <span class="muted small">${mmss(x.start)}–${mmss(x.end)} (${Math.round(x.end - x.start)}s) · score ${x.score}${x.reasons.length ? ' · ' + esc(x.reasons.join(', ')) : ''}</span>
          <div class="small">“${esc(x.text.length > 200 ? x.text.slice(0, 197) + '…' : x.text)}”</div></div>
        <div class="row gap mbtns">
          <button class="btn" data-mwatch>Watch</button>
          ${made ? `<a class="btn" href="/api/shorts/${encodeURIComponent(g.folder)}/${encodeURIComponent(x.file)}?download=1">Download</a>
            <button class="btn" data-post='${esc(JSON.stringify({ kind: 'shorts', folder: g.folder, file: x.file, title: x.text.split(/[.?!]/)[0].slice(0, 80) }))}'>Post</button>
            <button class="btn danger" data-mdel>Delete</button>`
            : `<button class="btn primary" data-mmake ${x.working ? 'disabled' : ''}>Make short</button>`}
        </div>
        <div class="mplayer hidden"></div>
      </div>`;
    }).join('');
    const more = g.shorts.length > 5 ? `<button class="btn wide more-btn" data-more>${expanded.has(g.folder) ? 'Show fewer' : `Show ${g.shorts.length - 5} more moments`}</button>` : '';
    return `<div class="short-group${expanded.has(g.folder) ? ' expanded' : ''}" data-folder="${esc(g.folder)}"><div class="muted small"><b>${esc(g.recording.replace(/\.mp4$/, ''))}</b> · ${dateTime12(g.made)}
      · <a href="/api/shorts/${encodeURIComponent(g.folder)}/transcript.txt?download=1">transcript</a>
      · <a href="/api/shorts/${encodeURIComponent(g.folder)}/transcript.srt?download=1">subtitles (.srt)</a></div>
      ${rows || '<p class="muted small">No good moments with speech were found.</p>'}${more}</div>`;
  }).join('');
  $('#shortsList').innerHTML = html || '<p class="muted small">None yet. They appear here after an event ends.</p>';
  if (open) { const m = $$('#shortsList .moment').find((x) => x.dataset.key === open); if (m) openMoment(m); }
  const busy = working.length || (r.shorts || []).some((g) => g.shorts.some((x) => x.working));
  if (busy) setTimeout(() => recVisible() && loadRecordings().catch(() => {}), 5000);
}

// Watch a moment: the finished short if it exists, otherwise that part of the recording, with trim buttons.
function openMoment(m) {
  $$('#shortsList .mplayer').forEach((p) => { if (p.closest('.moment') !== m) { p.innerHTML = ''; p.classList.add('hidden'); } });
  const p = m.querySelector('.mplayer');
  p.classList.remove('hidden');
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const draw = (showRecording) => {
    const s = Number(m.dataset.start); const e = Number(m.dataset.end);
    const file = m.dataset.file && !showRecording;
    p.innerHTML = `<video controls playsinline class="${file ? 'tall' : ''}" src="${file ? m.dataset.file : `${m.dataset.rec}#t=${s.toFixed(1)},${e.toFixed(1)}`}"></video>
      <div class="small muted">${file ? 'The finished short.' : `This part of the recording: ${mmss(s)} – ${mmss(e)} (${Math.round(e - s)}s).`}</div>
      <div class="trim">
        <span>Start</span><button class="btn" data-trim="start:-5">−5s</button><button class="btn" data-trim="start:5">+5s</button>
        <span>End</span><button class="btn" data-trim="end:-5">−5s</button><button class="btn" data-trim="end:5">+5s</button>
      </div>
      <div class="row gap">
        ${file ? '<button class="btn" data-showrec>Adjust the times</button>' : `<button class="btn primary" data-mmake>${m.dataset.file ? 'Re-make with these times' : 'Make short with these times'}</button>`}
        <button class="btn" data-mclose>Close</button>
      </div>`;
    p.querySelector('.trim').classList.toggle('hidden', !!file);
    const v = p.querySelector('video');
    v.play().catch(() => {});
  };
  draw(false);
  p.onclick = (ev) => {
    const t = ev.target.dataset;
    if (t.trim !== undefined) {
      const [which, d] = t.trim.split(':');
      let s = Number(m.dataset.start); let e = Number(m.dataset.end);
      if (which === 'start') s = Math.max(0, Math.min(e - 5, s + Number(d))); else e = Math.max(s + 5, e + Number(d));
      m.dataset.start = s; m.dataset.end = e; m.dataset.edited = '1';
      draw(true);
    }
    if (t.showrec !== undefined) draw(true);
    if (t.mclose !== undefined) { p.innerHTML = ''; p.classList.add('hidden'); }
  };
}

$('#shortsList').addEventListener('click', tryDo(async (e) => {
  const m = e.target.closest('.moment');
  if (e.target.dataset.more !== undefined) { e.target.closest('.short-group').classList.toggle('expanded'); loadRecordings(); return; }
  if (!m) return;
  if (e.target.dataset.mwatch !== undefined) openMoment(m);
  if (e.target.dataset.mmake !== undefined) {
    e.target.disabled = true; e.target.textContent = 'Making…';
    await call('POST', '/api/shorts/make', { folder: m.dataset.folder, rank: Number(m.dataset.rank),
      ...(m.dataset.edited ? { start: Number(m.dataset.start), end: Number(m.dataset.end) } : {}) });
    toast('Making the short — it appears here in a minute or two');
    setTimeout(() => loadRecordings().catch(() => {}), 1500);
  }
  if (e.target.dataset.mdel !== undefined) {
    if (!confirm('Delete this short? (You can make it again later.)')) return;
    await call('DELETE', m.dataset.file);
    loadRecordings();
  }
}));

$('main').addEventListener('click', tryDo(async (e) => {
  const f = e.target.dataset.hl;
  if (!f) return;
  await call('POST', '/api/ai/highlights', { file: f });
  toast('Listening to the recording — this can take a while');
  await loadRecordings();
}));

// ---------- AI settings ----------
function renderAi() {
  const a = settings.ai;
  if (!a) return;
  $('#aiCaptions').checked = a.captionClips;
  $('#aiAuto').checked = a.autoHighlights;
  $('#aiCount').value = a.shortsCount;
  $('#aiLen').value = a.shortLength;
  $('#aiBuiltIn').checked = a.useBuiltIn;
  $('#aiBuiltInWrap').classList.toggle('hidden', !a.builtInAvailable);
  if (document.activeElement !== $('#aiPc')) $('#aiPc').value = a.pcUrl || '';
  $('#aiUseLogo').checked = a.useLogo;
  $('#aiLogoPrev').classList.toggle('hidden', !a.hasLogo);
  if (a.hasLogo) $('#aiLogoPrev').src = '/api/ai/logo.png?' + Date.now();
}
async function checkAi() {
  try {
    const { helpers } = await call('GET', '/api/ai/status');
    $('#aiStatus').innerHTML = helpers.length
      ? helpers.map((h) => `<div><span class="dot ${h.ok ? 'green' : 'red'}" style="width:10px;height:10px"></span> ${esc(h.name === 'PC' ? 'PC helper' : 'Built-in helper')}: ${h.ok ? `ready (${esc(h.model)} on ${h.device === 'cuda' ? 'graphics card' : 'processor'}${h.busy ? ', working' : ''})` : esc(h.error || 'not available')}</div>`).join('')
      : 'No AI helper is turned on.';
  } catch { $('#aiStatus').textContent = 'Could not check the AI helpers.'; }
}
$('#aiForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  settings = await call('PUT', '/api/settings', { ai: {
    captionClips: $('#aiCaptions').checked, autoHighlights: $('#aiAuto').checked,
    shortsCount: Number($('#aiCount').value), shortLength: Number($('#aiLen').value),
    useBuiltIn: $('#aiBuiltIn').checked, pcUrl: $('#aiPc').value, useLogo: $('#aiUseLogo').checked,
  } });
  renderAll(); toast('Saved'); checkAi();
}));
$('#aiLogo').addEventListener('change', tryDo(async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  settings = await call('POST', '/api/ai/logo', undefined, f);
  renderAll(); toast('Logo saved'); e.target.value = '';
}));

// ---------- chat ----------
let chatSince = 0; let chatTimer = null; const chatSeen = new Set();
async function loadChat() {
  clearTimeout(chatTimer);
  try {
    const r = await call('GET', '/api/chat?since=' + chatSince);
    const st = r.state.status;
    $('#chatState').textContent = r.state.running ? `YouTube: ${st.youtube} · Facebook: ${st.facebook}` : 'Not live';
    $('#ovUrl').textContent = location.origin + r.overlayUrl;
    if (document.activeElement !== $('#featSecs')) $('#featSecs').value = settings.featureSeconds ?? 20;
    const feed = $('#chatFeed');
    const fresh = r.messages.filter((m) => !chatSeen.has(m.id));
    if (fresh.length) {
      if (!chatSeen.size) feed.innerHTML = '';
      const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
      for (const m of fresh) {
        chatSeen.add(m.id);
        chatSince = Math.max(chatSince, m.at - 1);
        const d = document.createElement('div');
        d.className = 'msg' + (m.own ? ' own' : '');
        d.dataset.id = m.id;
        d.innerHTML = `<div class="who"><span class="p ${esc(m.platform)}">${m.platform === 'youtube' ? 'YT' : m.platform === 'facebook' ? 'FB' : 'You'}</span>${esc(m.author)}<span class="when">${time12(m.at)}</span></div><div>${esc(m.text)}</div>`;
        feed.appendChild(d);
      }
      if (atBottom) feed.scrollTop = feed.scrollHeight;
    }
    $('#featBar').classList.toggle('hidden', !r.featured);
    if (r.featured) $('#featText').textContent = `${r.featured.author}: ${r.featured.text}`;
  } catch { /* try again */ }
  if (!$('#tab-chat').classList.contains('hidden')) chatTimer = setTimeout(loadChat, 3000);
}
$('#chatFeed').addEventListener('click', tryDo(async (e) => {
  const el = e.target.closest('.msg');
  if (!el || el.dataset.id.startsWith('me-')) return;
  if (!confirm('Show this comment on screen?')) return;
  await call('POST', '/api/chat/feature', { id: el.dataset.id });
  toast('On screen'); loadChat();
}));
$('#featHide').addEventListener('click', tryDo(async () => { await call('POST', '/api/chat/hide'); loadChat(); }));
$('#chatForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  const r = await call('POST', '/api/chat/send', { text: $('#chatText').value, target: $('#chatTarget').value });
  $('#chatText').value = '';
  toast('Sent to ' + r.sentTo.join(' and ')); loadChat();
}));
$('#customForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  await call('POST', '/api/chat/feature', { author: $('#cuAuthor').value, text: $('#cuText').value });
  toast('On screen'); loadChat();
}));
$('#featSecs').addEventListener('change', tryDo(async () => {
  settings = await call('PUT', '/api/settings', { featureSeconds: Number($('#featSecs').value) });
  toast('Saved');
}));

// ---------- platform connections ----------
let connTimer = null;
async function loadConnections() {
  clearTimeout(connTimer);
  const c = await call('GET', '/api/connections');
  const y = c.youtube; const f = c.facebook;
  if (document.activeElement !== $('#ytId')) $('#ytId').value = c.youtubeClientId;
  $('#ytSecret').placeholder = y.hasClient ? 'saved' : '';
  $('#ytState').innerHTML = y.connected ? `<span class="dot green" style="width:10px;height:10px"></span> Connected: <b>${esc(y.channel)}</b>` : (y.error ? `<span class="status-failed">${esc(y.error)}</span>` : 'Not connected');
  $('#ytOff').classList.toggle('hidden', !y.connected);
  $('#ytCode').classList.toggle('hidden', !y.signIn);
  if (y.signIn) $('#ytCode').innerHTML = `On any device go to <b>${esc(y.signIn.url)}</b> and enter the code <b style="font-size:20px;letter-spacing:2px">${esc(y.signIn.code)}</b>. Pick your YouTube channel's account and allow access. This page updates by itself.`;
  if (document.activeElement !== $('#fbId')) $('#fbId').value = c.facebookAppId;
  $('#fbSecret').placeholder = f.hasApp ? 'saved' : '';
  $('#fbState').innerHTML = f.connected ? `<span class="dot green" style="width:10px;height:10px"></span> Connected` : (f.error ? `<span class="status-failed">${esc(f.error)}</span>` : 'Not connected');
  $('#fbOff').classList.toggle('hidden', !f.connected);
  $('#fbPages').innerHTML = f.pages.length ? '<div class="muted small">Pages to watch for live chat:</div>' + f.pages.map((p) => `<label class="check"><input type="checkbox" data-page="${esc(p.id)}" ${p.watch ? 'checked' : ''}> ${esc(p.name)}</label>`).join('') : '';
  if (y.signIn && !$('#tab-set').classList.contains('hidden')) connTimer = setTimeout(() => loadConnections().catch(() => {}), 4000);
}
$('#ytForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  await call('POST', '/api/connections/youtube', { clientId: $('#ytId').value, clientSecret: $('#ytSecret').value });
  $('#ytSecret').value = ''; await loadConnections();
}));
$('#ytOff').addEventListener('click', tryDo(async () => { if (confirm('Disconnect YouTube?')) { await call('POST', '/api/connections/youtube/disconnect'); loadConnections(); } }));
$('#fbForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  await call('POST', '/api/connections/facebook', { appId: $('#fbId').value, appSecret: $('#fbSecret').value, token: $('#fbToken').value });
  $('#fbSecret').value = ''; $('#fbToken').value = ''; toast('Facebook connected'); loadConnections();
}));
$('#fbOff').addEventListener('click', tryDo(async () => { if (confirm('Disconnect Facebook?')) { await call('POST', '/api/connections/facebook/disconnect'); loadConnections(); } }));
$('#fbPages').addEventListener('change', tryDo(async () => {
  await call('POST', '/api/connections/facebook/watch', { ids: $$('#fbPages input:checked').map((i) => i.dataset.page) });
  toast('Saved');
}));

// ---------- posting shorts ----------
$('main').addEventListener('click', tryDo(async (e) => {
  const raw = e.target.dataset.post;
  if (!raw) return;
  const item = JSON.parse(raw);
  const where = prompt('Post to where? Type  youtube  or  facebook', 'youtube');
  if (!where) return;
  const platform = where.trim().toLowerCase().startsWith('f') ? 'facebook' : 'youtube';
  const title = prompt('Title / caption for the post:', item.title || '');
  if (title === null) return;
  e.target.disabled = true; e.target.textContent = 'Posting…';
  try {
    const r = await call('POST', '/api/post', { ...item, platform, title });
    toast('Posted!'); e.target.textContent = 'Posted';
    if (r.url && confirm('Posted. Open it now?')) window.open(r.url, '_blank');
  } catch (err) { e.target.disabled = false; e.target.textContent = 'Post'; throw err; }
}));

// ---------- live preview: one player pinned under the tabs (stays while you switch tabs) ----------
const dock = { hls: null, retry: null, on: false };
const dockEl = () => $('#dock');
function dockMsg(t) { $('#dock .pv-msg').textContent = t; }
async function startPreview() {
  stopPreview(true);
  dock.on = true;
  const video = $('#dock video');
  const quality = $('#dock .pv-q').value;
  dockEl().classList.remove('hidden');
  placeDock();
  document.body.classList.add('watching');
  $$('[data-watch]').forEach((b) => { b.textContent = 'Watching'; });
  dockMsg('Connecting…');
  const retry = (why) => {
    if (!dock.on) return;
    dockMsg(why || 'Waiting for video… (is the venue feed connected?)');
    clearTimeout(dock.retry);
    dock.retry = setTimeout(() => { if (dock.on) startPreview(); }, 4000);
  };
  let r;
  try { r = await call('POST', '/api/preview/start', { quality }); } catch (e) { retry(e.message); return; }
  if (!dock.on) return;
  $('#dock .pv-src').textContent = r.source === 'program' ? 'What viewers see' : 'Venue feed (not live yet)';
  video.onplaying = () => dockMsg('');
  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({ lowLatencyMode: true, liveSyncDurationCount: 2, manifestLoadingMaxRetry: 6 });
    dock.hls = hls;
    hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { hls.destroy(); dock.hls = null; retry(); } });
    hls.loadSource(r.url);
    hls.attachMedia(video);
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = r.url;
    video.onerror = () => retry();
  } else { dockMsg('This browser cannot play the preview.'); return; }
  video.play().catch(() => {});
}
function placeDock() {
  const d = dockEl();
  const sec = $$('main section').find((x) => !x.classList.contains('hidden'));
  const slot = sec?.querySelector('.monitor-slot');
  const target = slot || $('#pin');
  if (d.parentElement !== target) {
    const playing = dock.on;
    target.appendChild(d);
    if (playing) $('#dock video').play().catch(() => {});
  }
  $$('.monitor-slot').forEach((x) => x.classList.toggle('has-dock', dock.on && x.contains(d)));
  d.classList.toggle('in-slot', !!slot);
}
function stopPreview(restarting) {
  dock.on = false; clearTimeout(dock.retry);
  if (dock.hls) { dock.hls.destroy(); dock.hls = null; }
  const v = $('#dock video');
  v.pause(); v.src = ''; v.load();
  if (restarting) return;
  dockEl().classList.add('hidden');
  $$('.monitor-slot').forEach((x) => x.classList.remove('has-dock'));
  document.body.classList.remove('watching');
  $$('[data-watch]').forEach((b) => { b.textContent = 'Watch'; });
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-watch]')) { if (dock.on) stopPreview(); else startPreview(); }
});
$('#dock .pv-close').addEventListener('click', () => stopPreview());
$('#dock .pv-q').addEventListener('change', () => { if (dock.on) startPreview(); });
$('#dock .pv-mute').addEventListener('click', (e) => {
  const v = $('#dock video'); v.muted = !v.muted;
  e.target.textContent = v.muted ? 'Sound on' : 'Sound off';
});
$('#dock .pv-min').addEventListener('click', (e) => {
  const small = dockEl().classList.toggle('mini');
  e.target.textContent = small ? 'Bigger' : 'Smaller';
});
// when going live / ending, the picture source changes: reconnect
let lastProgram = null;
setInterval(() => {
  const now = !!(status && status.program);
  if (lastProgram !== null && now !== lastProgram && dock.on) startPreview();
  lastProgram = now;
}, 2000);

// ---------- Clip that + recent clips (Live and Chat tabs) ----------
document.addEventListener('click', tryDo(async (e) => {
  const b = e.target.closest('[data-clip]');
  if (!b) return;
  $$('[data-clip]').forEach((x) => { x.disabled = true; });
  try {
    await call('POST', '/api/clip', { seconds: Number(b.dataset.clip) });
    toast('Clip saving — it appears under Recent clips in a moment');
    setTimeout(() => loadRecentClips().catch(() => {}), 1500);
  } finally { setTimeout(() => $$('[data-clip]').forEach((x) => { x.disabled = false; }), 3000); }
}));

let recentTimer = null;
async function loadRecentClips() {
  clearTimeout(recentTimer);
  const r = await call('GET', '/api/recordings');
  const since = Date.now() - 6 * 3600_000;
  const groups = new Map();
  for (const c of r.clips) {
    if (c.modified < since) continue;
    const base = c.file.replace(/ vertical( captions)?\.mp4$/, '.mp4');
    const g = groups.get(base) || { base, at: c.modified };
    if (/ vertical captions\.mp4$/.test(c.file)) g.caps = c.file;
    else if (/ vertical\.mp4$/.test(c.file)) g.tall = c.file;
    else g.wide = c.file;
    g.at = Math.max(g.at, c.modified);
    groups.set(base, g);
  }
  // clips still being made
  for (const [label, state] of Object.entries(r.joining)) {
    if (state !== 'working' || !/ \d+s( vertical captions)?\.mp4$/.test(label)) continue;
    const base = label.replace(/ vertical captions\.mp4$/, '.mp4');
    const g = groups.get(base) || { base, at: Date.now() };
    g.working = /captions/.test(label) ? 'Adding captions…' : 'Making the clip (a minute or two)…';
    groups.set(base, g);
  }
  const list = [...groups.values()].sort((a, b) => b.at - a.at).slice(0, 4);
  const url = (f) => `/api/recordings/clips/${encodeURIComponent(f)}`;
  const html = list.map((g) => {
    const best = g.caps || g.tall || g.wide;
    const len = (/ (\d+)s\.mp4$/.exec(g.base) || [])[1];
    return `<div class="rc" data-base="${esc(g.base)}">
      <div class="row between"><div class="small"><b>${time12(g.at)}</b> · ${len ? len + 's' : ''} ${g.working ? `<span class="tag slate">${esc(g.working)}</span>` : (g.caps ? '<span class="tag live">with captions</span>' : '')}</div></div>
      <div class="row gap rc-btns">
        ${best ? `<button class="btn" data-rcwatch="${esc(url(best))}">Watch</button><a class="btn" href="${url(best)}?download=1">Download</a>` : ''}
        ${g.wide ? `<button class="btn danger" data-rcdel='${esc(JSON.stringify([g.wide, g.tall, g.caps].filter(Boolean)))}'>Delete</button>` : ''}
      </div><div class="rc-player hidden"></div></div>`;
  }).join('');
  $$('.recent-clips').forEach((el) => {
    const open = el.querySelector('.rc-player:not(.hidden)')?.closest('.rc')?.dataset.base;
    el.innerHTML = html ? `<div class="muted small" style="margin-top:10px">Recent clips</div>${html}` : '';
    if (open) { const rc = [...el.querySelectorAll('.rc')].find((x) => x.dataset.base === open); rc?.querySelector('[data-rcwatch]')?.click(); }
  });
  const busy = list.some((g) => g.working);
  const visible = !$('#tab-live').classList.contains('hidden') || !$('#tab-chat').classList.contains('hidden');
  if (visible && (busy || status?.live)) recentTimer = setTimeout(() => loadRecentClips().catch(() => {}), busy ? 4000 : 15000);
}
document.addEventListener('click', tryDo(async (e) => {
  const w = e.target.dataset?.rcwatch;
  if (w) {
    const p = e.target.closest('.rc').querySelector('.rc-player');
    const opening = p.classList.contains('hidden');
    $$('.rc-player').forEach((x) => { x.innerHTML = ''; x.classList.add('hidden'); });
    if (opening) {
      p.classList.remove('hidden');
      p.innerHTML = `<video controls playsinline autoplay src="${esc(w)}" class="${/vertical/.test(w) ? 'tall' : ''}"></video>`;
    }
  }
  const d = e.target.dataset?.rcdel;
  if (d) {
    if (!confirm('Delete this clip?')) return;
    for (const f of JSON.parse(d)) await call('DELETE', `/api/recordings/clips/${encodeURIComponent(f)}`).catch(() => {});
    loadRecentClips();
  }
}));
$$('nav button').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.tab === 'live' || b.dataset.tab === 'chat') loadRecentClips().catch(() => {});
}));

// ---------- graphics: lower thirds, countdown, logo bug ----------
function renderGfxLive(s) {
  const g = s.graphics || {};
  const lines = [];
  if (g.countdown) {
    const left = Math.max(0, Math.ceil((g.countdown.endsAt - s.now) / 1000));
    lines.push(`<div class="row between"><span>⏱ <b>Starting soon</b> — ${left ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left` : 'starting now'}${g.countdown.autoSwitch ? ', then the venue feed' : ''}</span><button class="btn" type="button" data-gfx="cdstop">Go to venue feed now</button></div>`);
  }
  if (g.lower) lines.push(`<div class="row between"><span>▭ <b>${esc(g.lower.name)}</b>${g.lower.title ? ' · ' + esc(g.lower.title) : ''}</span><button class="btn" type="button" data-gfx="lthide">Hide</button></div>`);
  if (s.featured) lines.push(`<div class="row between"><span>💬 <b>${esc(s.featured.author)}</b>: ${esc(s.featured.text.slice(0, 80))}</span><button class="btn" type="button" data-gfx="cmhide">Hide</button></div>`);
  $('#gfxNow').innerHTML = lines.length ? '<div class="small muted">On screen now</div>' + lines.join('') : '';
  $('#gfxNow').classList.toggle('hidden', !lines.length);
  const canDraw = s.live && (s.backupSlate || s.source === 'video');
  $('#cdStartRow').classList.toggle('hidden', !canDraw || !!g.countdown);
  $('#gfxCard').classList.toggle('dim', !canDraw);
  const hasLogo = settings?.graphics?.hasLogo;
  $('#logoQuick').classList.toggle('hidden', !hasLogo);
  if (hasLogo && document.activeElement !== $('#logoOnQuick')) $('#logoOnQuick').checked = !!settings.graphics.logoOn;
}

function renderGfxSettings() {
  const g = settings?.graphics;
  if (!g) return;
  $('#ltSaved').innerHTML = g.saved.map((x, i) => `<span class="chip"><button type="button" data-lt="${i}">${esc(x.name)}${x.title ? ' · ' + esc(x.title) : ''}</button><button type="button" class="x" data-ltdel="${i}" aria-label="Remove">✕</button></span>`).join('');
  $('#bugOn').checked = g.logoOn;
  $('#bugCorner').value = g.logoCorner;
  $('#bugSize').value = g.logoSize;
  $('#bugOpacity').value = g.logoOpacity;
  $('#ltSecs').value = g.lowerSeconds;
  $('#bugPrev').classList.toggle('hidden', !g.hasLogo);
  if (g.hasLogo && !$('#bugPrev').src) $('#bugPrev').src = '/api/graphics/logo.png?' + Date.now();
}

$('#ltForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  if (!status?.live) throw new Error('Lower thirds show on the broadcast — go live first.');
  await call('POST', '/api/graphics/lower', { name: $('#ltName').value, title: $('#ltTitle').value });
  settings = await call('GET', '/api/settings'); renderGfxSettings();
  toast('Lower third on screen');
}));
$('#ltSaved').addEventListener('click', tryDo(async (e) => {
  const g = settings.graphics;
  if (e.target.dataset.ltdel !== undefined) {
    const x = g.saved[Number(e.target.dataset.ltdel)];
    settings = await call('DELETE', '/api/graphics/saved', x); renderGfxSettings(); return;
  }
  if (e.target.dataset.lt !== undefined) {
    if (!status?.live) throw new Error('Lower thirds show on the broadcast — go live first.');
    const x = g.saved[Number(e.target.dataset.lt)];
    $('#ltName').value = x.name; $('#ltTitle').value = x.title;
    await call('POST', '/api/graphics/lower', x);
    toast('Lower third on screen');
  }
}));
$('#gfxNow').addEventListener('click', tryDo(async (e) => {
  const a = e.target.dataset.gfx;
  if (a === 'lthide') await call('POST', '/api/graphics/lower/hide');
  if (a === 'cmhide') await call('POST', '/api/chat/hide');
  if (a === 'cdstop') await call('POST', '/api/graphics/countdown/stop');
  refresh();
}));
$('#cdStart').addEventListener('click', tryDo(async () => {
  await call('POST', '/api/graphics/countdown', { minutes: Number($('#cdMin').value), title: status?.eventName });
  toast('Countdown on screen'); refresh();
}));
$('#logoOnQuick').addEventListener('change', tryDo(async (e) => {
  settings = await call('PUT', '/api/settings', { graphics: { logoOn: e.target.checked } });
  renderGfxSettings(); toast(e.target.checked ? 'Logo on' : 'Logo off');
}));
$('#bugForm').addEventListener('submit', tryDo(async (e) => {
  e.preventDefault();
  settings = await call('PUT', '/api/settings', { graphics: {
    logoOn: $('#bugOn').checked, logoCorner: $('#bugCorner').value, logoSize: Number($('#bugSize').value),
    logoOpacity: Number($('#bugOpacity').value), lowerSeconds: Number($('#ltSecs').value),
  } });
  renderGfxSettings(); toast('Saved');
}));
$('#bugFile').addEventListener('change', tryDo(async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  settings = await call('POST', '/api/graphics/logo', undefined, f);
  $('#bugPrev').src = '/api/graphics/logo.png?' + Date.now();
  renderGfxSettings(); toast('Logo saved and turned on'); e.target.value = '';
}));

// ---------- past events: stats + client delivery link ----------
function renderEvents(r) {
  const fmtLen = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  $('#eventList').innerHTML = (r.events || []).map((e) => {
    const st = e.stats || {};
    const v = (p, n) => (st[p] ? `<span>${n}: peak <b>${st[p].peak}</b>, avg <b>${st[p].average}</b></span>` : '');
    const link = location.origin + e.deliverUrl;
    return `<div class="ev"><div><b>${esc(e.name)}</b> <span class="muted small">${dateTime12(e.start)}</span></div>
      <div class="nums"><span>Length <b>${e.end ? fmtLen(e.end - e.start) : '—'}</b></span>${v('youtube', 'YouTube viewers')}${v('facebook', 'Facebook viewers')}
        ${st.chatMessages !== undefined ? `<span>Chat messages <b>${st.chatMessages}</b></span>` : ''}
        <span>Shorts <b>${e.counts?.shorts ?? 0}</b></span><span>Clips <b>${e.counts?.clips ?? 0}</b></span></div>
      <div class="row gap"><button class="btn" type="button" data-copylink="${esc(link)}">Copy client link</button><a class="btn" href="${esc(e.deliverUrl)}" target="_blank" rel="noopener">Open client page</a></div></div>`;
  }).join('') || '<p class="muted small">No events yet.</p>';
}
document.addEventListener('click', (e) => {
  const link = e.target.dataset?.copylink;
  if (!link) return;
  (navigator.clipboard?.writeText(link) || Promise.reject()).then(() => toast('Client link copied — paste it into a text or email'), () => prompt('Copy this link:', link));
});
