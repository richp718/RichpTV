// "Feedback" in the title bar: testers write what happened, and it goes to the developer by email.
// Nothing is sent by the app itself: it opens the tester's own email (mail app or Gmail in the browser),
// or copies the text so it can be pasted anywhere. Includes version and computer details, never file paths.
import { S, esc, modal, toast } from './state.js';

export const FEEDBACK_TO = 'taplightstudios@gmail.com';

async function details() {
  const i = await window.api.sysInfo().catch(() => ({}));
  const mode = { simple: 'Simple', pro: 'Pro', video: 'Video' }[S.settings.uiMode] || S.settings.uiMode;
  const os = { win32: 'Windows', darwin: 'Mac' }[String(i.platform || '').split(' ')[0]] || i.platform;
  return [
    `App version: ${i.version || '?'}`,
    `Computer: ${os} (${i.platform || '?'}, ${i.arch || '?'}), ${i.cpuModel || '?'} x${i.cpus || '?'}, ${i.memGB || '?'} GB memory`,
    `Mode: ${mode}`,
    S.items && S.items.length ? `Open album: ${S.items.length} photos` : ''
  ].filter(Boolean).join('\n');
}

export function openFeedback() {
  modal(`<h3>Send feedback</h3>
    <p class="note">Tell us what worked, what didn't, and what you'd change. It goes to <b>${esc(FEEDBACK_TO)}</b> from your own email.</p>
    <div class="fbk">
      <label>What kind?<select id="fbKind"><option>Something went wrong</option><option>Wrong pick (kept or rejected the wrong photo / clip)</option><option>Idea or request</option><option>General feedback</option></select></label>
      <label>What happened, or what would you like?<textarea id="fbText" rows="6" placeholder="e.g. In Video Mode it marked my steady drone clip as shaky."></textarea></label>
      <label class="chk"><input type="checkbox" id="fbInfo" checked> Include app version and computer details (no photos, names or file paths)</label>
      <pre id="fbDet" class="fbdet"></pre>
    </div>
    <div class="acts"><button class="btn" data-a="copy">Copy text</button><button class="btn" data-a="gmail">Open in Gmail</button><button class="btn gold" data-a="mail">Open in email app</button></div>`, async (b, close) => {
    const det = await details(); b.querySelector('#fbDet').textContent = det;
    const ta = b.querySelector('#fbText'); ta.focus();
    b.querySelector('#fbInfo').onchange = e => { b.querySelector('#fbDet').hidden = !e.target.checked; };
    const build = () => {
      const kind = b.querySelector('#fbKind').value, text = ta.value.trim();
      if (!text) { toast('Write a few words first'); ta.focus(); return null; }
      const body = text + (b.querySelector('#fbInfo').checked ? '\n\n---\n' + det : '');
      return { subject: `Cull Studio Pro feedback: ${kind}`, body };
    };
    b.querySelector('[data-a=mail]').onclick = async () => { const m = build(); if (!m) return; await window.api.feedback.mail(FEEDBACK_TO, m.subject, m.body); toast('Your email app should open with the message. If nothing opened, use Copy text or Open in Gmail.', 8000); };
    b.querySelector('[data-a=gmail]').onclick = async () => { const m = build(); if (!m) return; await window.api.feedback.gmail(FEEDBACK_TO, m.subject, m.body); toast('Gmail opened in your browser: press Send there.', 6000); close(); };
    b.querySelector('[data-a=copy]').onclick = async () => { const m = build(); if (!m) return; await window.api.feedback.copy(`To: ${FEEDBACK_TO}\nSubject: ${m.subject}\n\n${m.body}`); toast(`Copied. Paste it into an email to ${FEEDBACK_TO}.`, 7000); };
  });
}
