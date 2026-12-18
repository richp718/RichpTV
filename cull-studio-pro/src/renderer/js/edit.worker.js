// Renders one finished JPEG with a style: the full-size photo (RAW files: the camera's embedded preview),
// the approximate preview renderer from develop.mjs, then a 92% quality JPEG. Nothing is written here.
import { render } from './develop.mjs';

self.onmessage = async e => {
  const { id, url, crs, el, seed } = e.data;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Could not read the photo');
    const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'from-image' });
    const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0); bmp.close();
    const img = g.getImageData(0, 0, c.width, c.height);
    render(img.data, c.width, c.height, crs, el, { seed });
    g.putImageData(img, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
    const buf = await blob.arrayBuffer();
    self.postMessage({ id, buf, w: c.width, h: c.height }, [buf]);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};
