// Stored logins for YouTube and Facebook (kept in /data/connections.json, readable only by the app).
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const file = path.join(config.dataDir, 'connections.json');
let data = null;

export function get() {
  if (!data) {
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = {}; }
    data.youtube ??= {};
    data.facebook ??= {};
  }
  return data;
}

export function save() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

export function update(fn) { get(); fn(data); save(); return data; }
