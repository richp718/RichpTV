// Portable self-update download over a bad connection: drops mid-file, a stall, a server that ignores
// Range once, a leftover .part from an older version, and resume after the app was closed. Any OS.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const { download } = require('../src/main/portable-update');
const ok = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) process.exitCode = 1; };
(async () => {
  const data = crypto.randomBytes(3 * 1024 * 1024 + 123);
  const feed = { version: '9.9.9', file: 'CullStudioPro-Portable.exe', size: data.length, sha512: crypto.createHash('sha512').update(data).digest('base64') };
  let plan = [], reqs = [];
  const srv = http.createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range || ''); const what = plan.shift() || 'ok';
    reqs.push((m ? 'range ' + m[1] : 'full') + ' ' + what);
    let start = m && what !== 'norange' ? +m[1] : 0;
    res.writeHead(start ? 206 : 200, { 'content-length': data.length - start, ...(start ? { 'content-range': `bytes ${start}-${data.length - 1}/${data.length}` } : {}) });
    if (what === 'drop') { res.write(data.subarray(start, start + 200000)); setTimeout(() => res.destroy(), 50); return; }
    if (what === 'stall') { res.write(data.subarray(start, start + 300000)); return; } // never finishes
    res.end(data.subarray(start));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cull dl (test) ')), exe = path.join(dir, 'Cull Studio Pro.exe');
  fs.writeFileSync(exe, 'old');
  const out = path.join(dir, 'CullStudioPro-Portable.update.exe'), part = out + '.part';
  const opts = { base, retryWait: 10, stallMs: 400 };
  const same = f => fs.existsSync(f) && Buffer.compare(fs.readFileSync(f), data) === 0;

  // 1. drops twice and stalls once, then finishes by resuming
  plan = ['drop', 'drop', 'stall']; reqs = [];
  let pcs = [];
  let r = await download(feed, exe, p => pcs.push(p), opts);
  ok('finishes after 2 drops and a stall: ' + reqs.join(', '), r === out && same(out));
  ok('resumed with Range instead of starting over', reqs.filter(x => x.startsWith('range')).length >= 3);
  ok('progress reached 100%', pcs[pcs.length - 1] === 100 && !fs.existsSync(part) && !fs.existsSync(part + '.json'));

  // 2. server ignores Range once: starts over cleanly, still correct
  fs.rmSync(out); plan = ['drop', 'norange']; reqs = [];
  r = await download(feed, exe, () => {}, opts);
  ok('server ignoring Range: correct file anyway (' + reqs.join(', ') + ')', same(out));

  // 3. app closed mid-download: next run continues from the .part
  fs.rmSync(out); plan = Array(8).fill('drop'); reqs = [];
  let err = null; try { await download(feed, exe, () => {}, opts); } catch (e) { err = e; }
  ok('after 8 failed tries it stops with a clear message: ' + (err && err.message), err && /did not finish/.test(err.message) && fs.existsSync(part));
  const had = fs.statSync(part).size; plan = []; reqs = [];
  r = await download(feed, exe, () => {}, opts);
  ok(`next try continues from ${had} bytes (${reqs[0]})`, same(out) && reqs[0] === 'range ' + had + ' ok');

  // 4. a .part left by an older version is thrown away, not mixed in
  fs.rmSync(out); fs.writeFileSync(part, data.subarray(0, 1000)); fs.writeFileSync(part + '.json', JSON.stringify({ version: '1.0.0', sha512: 'old', size: 5 }));
  plan = []; reqs = [];
  r = await download(feed, exe, () => {}, opts);
  ok('old .part discarded (' + reqs[0] + ')', same(out) && reqs[0] === 'full ok');

  // 5. damaged data is never accepted
  fs.rmSync(out); const bad = { ...feed, sha512: crypto.createHash('sha512').update('x').digest('base64') };
  err = null; try { await download(bad, exe, () => {}, opts); } catch (e) { err = e; }
  ok('wrong checksum is rejected: ' + (err && err.message), err && /checksum/.test(err.message) && !fs.existsSync(out));
  ok('the running exe is never touched', fs.readFileSync(exe, 'utf8') === 'old');
  srv.close(); srv.closeAllConnections && srv.closeAllConnections();
  fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
