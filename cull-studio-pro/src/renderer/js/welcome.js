// First-launch chooser: Simple, Pro or Video.
// Shown once on a new install; the choice is saved and can be changed with the switch in the title bar.
import { S } from './state.js';
import { applyUiMode } from './simple.js';

const tick = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>';
const list = a => `<ul>${a.map(t => `<li>${tick}${t}</li>`).join('')}</ul>`;

export function needsWelcome() { return S.settings.welcomed === false; }

export function showWelcome() {
  return new Promise(resolve => {
    const el = document.createElement('div');
    el.id = 'welcome';
    el.innerHTML = `<div class="wbox">
      <svg class="wlogo" viewBox="0 0 64 64" aria-hidden="true"><use href="#i-aperture"/></svg>
      <h1>Welcome to Cull Studio <span>Pro</span></h1>
      <div class="wsub">What are you culling today?</div>
      <div class="wcards">
        <div class="wcard hl" data-pick="simple">
          <div class="wic"><svg viewBox="0 0 24 24"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg></div>
          <h2>Simple Mode <span class="wrec">Recommended</span></h2>
          <p>Photos, culled for you. Quick results.</p>
          <div class="wsteps">
            <div class="wst"><i>1</i>Choose your photos</div><div class="warr">↓</div>
            <div class="wst"><i>2</i>Culled fast, automatically</div><div class="warr">↓</div>
            <div class="wst"><i>3</i>Review &amp; export to Lightroom</div>
          </div>
          <button class="wbtn b1" id="wSimple">Start in Simple Mode</button>
        </div>
        <div class="wcard" data-pick="pro">
          <div class="wic"><svg viewBox="0 0 24 24"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg></div>
          <h2>Pro Mode</h2>
          <p>Photos, with complete control.</p>
          ${list(['Custom culling profiles', 'Duplicate, focus &amp; eye sensitivity', 'Target photo count', 'Stacks, compare &amp; face close-ups', 'Sort, filter &amp; search', 'Ratings, labels &amp; advanced export'])}
          <button class="wbtn b2" id="wPro">Start in Pro Mode</button>
        </div>
        <div class="wcard" data-pick="video">
          <div class="wic"><svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/></svg></div>
          <h2>Video Mode</h2>
          <p>Video clips, culled for you.</p>
          ${list(['Best moments found fast', 'Shaky &amp; blurry parts skipped', 'Closed eyes &amp; missed focus flagged', 'Grab sharp stills from any clip', 'Export the keepers to a folder'])}
          <button class="wbtn b2" id="wVideo">Start in Video Mode</button>
        </div>
      </div>
      <div class="wfoot">Switch any time with <span class="wpill"><span class="on">Simple</span><span>Pro</span><span>Video</span></span> at the top of the app.</div>
    </div>`;
    const tb = document.querySelector('.titlebar');
    if (tb) el.style.setProperty('--tbh', tb.offsetHeight + 'px'); // keep minimise / close usable
    document.body.appendChild(el);
    const pick = async mode => {
      S.settings = await window.api.settings.set({ uiMode: mode, welcomed: true, ...(mode === 'video' ? { photoMode: 'simple' } : {}) });
      el.remove(); applyUiMode(); resolve(mode);
    };
    el.querySelector('#wSimple').onclick = () => pick('simple');
    el.querySelector('#wPro').onclick = () => pick('pro');
    el.querySelector('#wVideo').onclick = () => pick('video');
    el.querySelectorAll('.wcard[data-pick]').forEach(c => c.onclick = e => { if (!e.target.closest('button')) pick(c.dataset.pick); });
    el.querySelector('#wSimple').focus();
  });
}
