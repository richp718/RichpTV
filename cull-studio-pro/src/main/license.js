'use strict';
// Licensing seam for a future commercial release. Nothing here takes payment or
// verifies keys: a real activation service (signed licence files checked with a
// public key, or a vendor such as Keygen / Paddle / Lemon Squeezy) plugs in here.
// Planned editions (proposed, not final): Trial (100 photos), Standard, Professional.
const EDITIONS = {
  development: { name: 'Development build', photoLimit: Infinity, features: ['all'] },
  trial: { name: 'Free trial', photoLimit: 100, features: ['cull', 'xmp'] },
  standard: { name: 'Standard', photoLimit: Infinity, features: ['cull', 'xmp', 'copy', 'csv'] },
  professional: { name: 'Professional', photoLimit: Infinity, features: ['all'] }
};
let current = 'development';
function status() { const e = EDITIONS[current]; return { edition: current, name: e.name, photoLimit: e.photoLimit === Infinity ? null : e.photoLimit, activated: false }; }
function allows(feature) { const f = EDITIONS[current].features; return f.includes('all') || f.includes(feature); }
module.exports = { status, allows, EDITIONS };
