// Starts AUX33. If the Update button has downloaded newer code into /data/app-code, that is used;
// otherwise the code built into the image. If the newer code fails to load, it falls back.
import fs from 'node:fs';
import path from 'node:path';

const updated = path.join(process.env.DATA_DIR || '/data', 'app-code');
const entry = path.join(updated, 'src', 'server.js');

if (fs.existsSync(entry) && process.env.AUX33_NO_UPDATES !== '1') {
  try {
    await import(entry);
  } catch (e) {
    console.error('The updated code could not start, going back to the built-in version:', e);
    try { fs.renameSync(updated, `${updated}.failed-${Date.now()}`); } catch { /* ignore */ }
    await import('./server.js');
  }
} else {
  await import('./server.js');
}
