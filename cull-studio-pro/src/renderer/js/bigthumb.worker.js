// Makes the sharp 1600 px grid thumbnails off the main thread: decode the full preview, resize with
// high quality, encode JPEG and store it in the cache. The window never waits for this.
self.onmessage = async e => {
  const { id, src, dst, edge } = e.data;
  try {
    const have = await fetch(dst, { cache: 'no-store' }).catch(() => null);
    if (have && have.ok) { self.postMessage({ id, url: dst }); return; }
    const r = await fetch(src); if (!r.ok) throw new Error('preview ' + r.status);
    const full = await createImageBitmap(await r.blob());
    const k = Math.min(1, edge / Math.max(full.width, full.height));
    const w = Math.max(1, Math.round(full.width * k)), h = Math.max(1, Math.round(full.height * k));
    const small = await createImageBitmap(full, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
    full.close();
    const c = new OffscreenCanvas(w, h); c.getContext('2d').drawImage(small, 0, 0); small.close();
    const put = await fetch(dst, { method: 'PUT', body: await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }) });
    if (!put.ok) throw new Error('cache write ' + put.status);
    self.postMessage({ id, url: dst });
  } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
