'use strict';
// Editions. Right now the published app is a TESTER build that works through TESTER_LAST_DAY
// (local time) and then stops starting new culls; albums already made still open and export.
// Running from source (development, automated tests) has no end date unless CSP_EDITION=tester.
// Nothing here takes payment or verifies keys: the paid version (trial + licence keys through a
// vendor such as Lemon Squeezy / Paddle / Keygen) replaces this before selling.
const fs = require('fs'), path = require('path');
const TESTER_LAST_DAY = '2027-01-02';
const EDITIONS = {
  development: { name: 'Development build', features: ['all'] },
  tester: { name: 'Tester version', features: ['all'] }
};
let edition = 'development', file = null;

let NOW = null; // fixed date, for automated tests of the source only (ignored in the published app)
function init(app) {
  edition = (!app.isPackaged && process.env.CSP_EDITION) || (app.isPackaged ? 'tester' : 'development');
  NOW = !app.isPackaged && process.env.CSP_NOW ? new Date(process.env.CSP_NOW).getTime() : null;
  if (!EDITIONS[edition]) edition = 'development';
  file = path.join(app.getPath('userData'), 'tester.json');
}
// End of the last day in the computer's own time zone.
function endTime() { const [y, m, d] = TESTER_LAST_DAY.split('-').map(Number); return new Date(y, m - 1, d + 1).getTime(); }
// Today, not earlier than the latest date this computer has shown before (setting the clock back does not help).
function now() {
  if (NOW) return NOW;
  const t = Date.now();
  if (!file) return t;
  let seen = 0; try { seen = JSON.parse(fs.readFileSync(file, 'utf8')).seen || 0; } catch { seen = 0; }
  if (t > seen) { try { fs.writeFileSync(file, JSON.stringify({ seen: t })); } catch { /* read-only */ } }
  return Math.max(t, seen);
}
function status() {
  const e = EDITIONS[edition];
  const out = { edition, name: e.name, tester: edition === 'tester', activated: false };
  if (out.tester) {
    const left = endTime() - now();
    Object.assign(out, { lastDay: TESTER_LAST_DAY, expired: left <= 0, daysLeft: Math.max(0, Math.ceil(left / 86400000)) });
  }
  return out;
}
function allows(feature) { const s = status(); if (s.expired) return false; const f = EDITIONS[edition].features; return f.includes('all') || f.includes(feature); }
module.exports = { init, status, allows, EDITIONS, TESTER_LAST_DAY };
