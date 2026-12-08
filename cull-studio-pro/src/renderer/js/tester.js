// Tester version: "TESTER" in the title bar, a countdown in the last week, and after the last day a
// clear message. Albums already made still open and export; new albums and new culling are stopped.
import { S, $, esc, modal } from './state.js';
import { openFeedback } from './feedback.js';

const fmtDay = d => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
let lic = null;
export async function refreshLicense() { lic = await window.api.license().catch(() => lic); return lic; }
export const isTester = () => !!(lic && lic.tester);
export const isEnded = () => !!(lic && lic.tester && lic.expired);

export async function initTester() {
  await refreshLicense();
  const b = $('#testerBadge'); if (!b) return;
  if (!isTester()) { b.hidden = true; return; }
  b.hidden = false;
  b.classList.toggle('ended', !!lic.expired);
  b.classList.toggle('soon', !lic.expired && lic.daysLeft <= 7);
  b.textContent = lic.expired ? 'TESTER · ENDED' : lic.daysLeft === 1 ? 'TESTER · last day' : lic.daysLeft <= 7 ? `TESTER · ${lic.daysLeft} days left` : 'TESTER'; // days counted including today
  b.title = lic.expired ? 'The tester period has ended' : `Tester version: works until ${fmtDay(lic.lastDay)}`;
  b.onclick = () => testerInfo();
  if (lic.expired) testerInfo();
}

export function testerInfo() {
  const ended = lic.expired;
  modal(`<h3>${ended ? 'The tester period has ended' : 'Tester version'}</h3>
    <p>${ended ? `Thank you for testing! This tester version stopped working after <b>${esc(fmtDay(lic.lastDay))}</b>.`
      : `Thank you for testing! This version works until <b>${esc(fmtDay(lic.lastDay))}</b>${lic.daysLeft <= 30 ? ` (${lic.daysLeft === 1 ? 'today is the last day' : lic.daysLeft + ' days left, including today'})` : ''}.`}</p>
    <p>${ended ? 'Your albums still open, and you can still export what you already culled (Lightroom, copies, CSV). New albums and new culling need the full version, coming soon under a new name.'
      : 'After that, your albums still open and export, but new culling needs the full version, coming soon under a new name.'}</p>
    <p class="note">Your photos and clips are never changed by this, before or after.</p>
    <div class="acts"><button class="btn" data-a="fb">Send feedback</button><button class="btn gold" data-a="ok">OK</button></div>`, (b, close) => {
    b.querySelector('[data-a=ok]').onclick = close;
    b.querySelector('[data-a=fb]').onclick = () => { close(); openFeedback(); };
  });
}

// Call before starting anything new. Returns true (and explains) when the tester period is over.
export async function testerEnded() {
  if (!isTester()) return false;
  await refreshLicense();
  if (!lic.expired) return false;
  initTester(); return true;
}
