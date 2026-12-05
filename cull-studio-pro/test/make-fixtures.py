"""Build a test shoot from real sample photos plus controlled variants.

Usage: python3 make-fixtures.py <source images dir> <output dir> [copies]
Creates blurred, motion-blurred, over/under-exposed variants, a burst, an exact
duplicate, a rotated (EXIF orientation 6) JPEG, a corrupted JPEG, a PNG without
metadata, a TIFF, duplicate filenames in two folders, and Nikon-style RAW containers
(TIFF structure + embedded full-size JPEG preview + fake sensor data) with and
without a paired JPEG. Real NEF files from a Z6 III are NOT included (none available).
"""
import os, sys, struct, random, io, datetime
from PIL import Image, ImageFilter, ImageEnhance

src, out = sys.argv[1], sys.argv[2]
copies = int(sys.argv[3]) if len(sys.argv) > 3 else 1
os.makedirs(out, exist_ok=True)
rnd = random.Random(7)
base_time = datetime.datetime(2026, 6, 20, 14, 0, 0)

def exif_bytes(dt, sub=0, orientation=1, make='NIKON CORPORATION', model='NIKON Z6_3', iso=800, f=2.8, shutter=(1, 500), focal=85, lens='NIKKOR Z 85mm f/1.8 S'):
    ex = Image.Exif()
    ex[271] = make; ex[272] = model; ex[274] = orientation
    ex[306] = dt.strftime('%Y:%m:%d %H:%M:%S')
    ifd = ex.get_ifd(0x8769)
    ifd[36867] = dt.strftime('%Y:%m:%d %H:%M:%S')
    ifd[37521] = '%02d' % sub
    ifd[34855] = iso
    ifd[33437] = f
    ifd[33434] = shutter[0] / shutter[1]
    ifd[37386] = focal
    ifd[42036] = lens
    return ex.tobytes()

def save_jpeg(img, path, dt, sub=0, **kw):
    img.convert('RGB').save(path, 'JPEG', quality=90, exif=exif_bytes(dt, sub, **kw))

def big(img, edge=2400):
    k = edge / max(img.size)
    return img.resize((round(img.width * k), round(img.height * k)), Image.LANCZOS) if k > 1 else img

def motion(img, n=21):
    # horizontal box blur = linear motion
    from PIL import ImageChops
    acc = None
    for dx in range(-(n // 2), n // 2 + 1, 2):
        s = ImageChops.offset(img, dx, 0)
        acc = s if acc is None else Image.blend(acc, s, 1 / ((dx + n // 2) / 2 + 1))
    return acc

def nef(path, jpeg_bytes, dt, orientation=1, raw_mb=6):
    """Minimal NEF-like TIFF: IFD0 (Make/Model/Orientation/ExifIFD/SubIFDs) + JPEG preview + fake sensor data."""
    entries0 = []
    blobs = []
    def ascii(tag, s):
        b = s.encode() + b'\0'
        return (tag, 2, len(b), b)
    make, model = ascii(271, 'NIKON CORPORATION'), ascii(272, 'NIKON Z6_3')
    # layout: header(8) | IFD0 | exifIFD | subIFD | data...
    def ifd_size(n): return 2 + n * 12 + 4
    n0, ne, ns = 6, 6, 3
    off_ifd0 = 8
    off_exif = off_ifd0 + ifd_size(n0)
    off_sub = off_exif + ifd_size(ne)
    off_data = off_sub + ifd_size(ns)
    data = bytearray()
    def put(b):
        nonlocal data
        o = off_data + len(data)
        data += b
        if len(data) % 2: data += b'\0'
        return o
    mk_off = put(make[3]); md_off = put(model[3])
    dto = put(dt.strftime('%Y:%m:%d %H:%M:%S').encode() + b'\0')
    lens = put(b'NIKKOR Z 24-70mm f/2.8 S\0')
    fnum = put(struct.pack('<II', 28, 10)); expo = put(struct.pack('<II', 1, 250)); foc = put(struct.pack('<II', 50, 1))
    # fake sensor data with stray SOI-looking bytes before the preview
    junk = bytearray(rnd.getrandbits(8) for _ in range(4096))
    junk[100:103] = b'\xff\xd8\xff'
    put(bytes(junk))
    jpg_off = put(jpeg_bytes)
    raw_off = put(bytes(rnd.getrandbits(8) for _ in range(raw_mb * 1024 * 64)) * 16)
    def ent(tag, typ, cnt, val): return struct.pack('<HHI', tag, typ, cnt) + (val if isinstance(val, bytes) else struct.pack('<I', val))
    ifd0 = struct.pack('<H', n0) + ent(254, 4, 1, 1) + ent(271, 2, len(make[3]), mk_off) + ent(272, 2, len(model[3]), md_off) \
        + ent(274, 3, 1, struct.pack('<HH', orientation, 0)) + ent(330, 4, 1, off_sub) + ent(34665, 4, 1, off_exif) + struct.pack('<I', 0)
    exif = struct.pack('<H', ne) + ent(33434, 5, 1, expo) + ent(33437, 5, 1, fnum) + ent(34855, 3, 1, struct.pack('<HH', 1600, 0)) \
        + ent(36867, 2, 20, dto) + ent(37386, 5, 1, foc) + ent(42036, 2, 25, lens) + struct.pack('<I', 0)
    sub = struct.pack('<H', ns) + ent(254, 4, 1, 1) + ent(513, 4, 1, jpg_off) + ent(514, 4, 1, len(jpeg_bytes)) + struct.pack('<I', 0)
    with open(path, 'wb') as fh:
        fh.write(b'II*\0' + struct.pack('<I', off_ifd0) + ifd0 + exif + sub + bytes(data))

def jpeg_bytes(img, q=92):
    b = io.BytesIO(); img.convert('RGB').save(b, 'JPEG', quality=q); return b.getvalue()

imgs = {n: Image.open(os.path.join(src, n)).convert('RGB') for n in os.listdir(src) if n.lower().endswith(('.jpg', '.png'))}
portrait = big(imgs['portrait.jpg'])
t = base_time
for c in range(copies):
    d = os.path.join(out, f'set{c + 1:02d}') if copies > 1 else out
    os.makedirs(os.path.join(d, 'ceremony'), exist_ok=True)
    os.makedirs(os.path.join(d, 'reception'), exist_ok=True)
    n = 0
    def name():
        global n
        n += 1
        return f'DSC_{4800 + n + c * 100:04d}'
    # Burst of 5 portraits 0.2 s apart; frame 3 is blurred (missed focus)
    for i in range(5):
        im = portrait.crop((i * 6, i * 4, portrait.width - 30 + i * 6, portrait.height - 20 + i * 4))
        if i == 2: im = im.filter(ImageFilter.GaussianBlur(5))
        if i == 4: im = im.filter(ImageFilter.GaussianBlur(1.2))
        save_jpeg(im, os.path.join(d, 'ceremony', name() + '.JPG'), t, i * 20)
    t += datetime.timedelta(seconds=40)
    # exact duplicate of a frame
    nm = name(); save_jpeg(portrait, os.path.join(d, 'ceremony', nm + '.JPG'), t)
    save_jpeg(portrait, os.path.join(d, 'ceremony', name() + '.JPG'), t + datetime.timedelta(milliseconds=100))
    t += datetime.timedelta(seconds=30)
    # exposure problems
    save_jpeg(ImageEnhance.Brightness(portrait).enhance(2.6), os.path.join(d, 'ceremony', name() + '.JPG'), t); t += datetime.timedelta(seconds=25)
    save_jpeg(ImageEnhance.Brightness(portrait).enhance(0.18), os.path.join(d, 'ceremony', name() + '.JPG'), t); t += datetime.timedelta(seconds=25)
    # motion blur, heavy blur
    save_jpeg(motion(portrait), os.path.join(d, 'ceremony', name() + '.JPG'), t); t += datetime.timedelta(seconds=25)
    save_jpeg(portrait.filter(ImageFilter.GaussianBlur(9)), os.path.join(d, 'ceremony', name() + '.JPG'), t); t += datetime.timedelta(seconds=25)
    # Unrelated scenes a second apart (must NOT group): scenes with and without people
    for k in ['messi5.jpg', 'cats_and_dogs.jpg', 'building.jpg', 'fruits.jpg', 'home.jpg', 'starry_night.jpg', 'baboon.jpg', 'multi_objects.jpg', 'pointing_up.jpg', 'thumb_up.jpg', 'burger.jpg', 'cat.jpg']:
        if k in imgs:
            save_jpeg(big(imgs[k]), os.path.join(d, 'reception', name() + '.JPG'), t, model='NIKON Z6_3'); t += datetime.timedelta(seconds=1)
    # EXIF orientation 6: stored sideways, should display upright
    save_jpeg(big(imgs['portrait.jpg']).transpose(Image.ROTATE_90), os.path.join(d, 'reception', name() + '.JPG'), t, orientation=6); t += datetime.timedelta(seconds=20)
    # Nikon-style RAW with embedded preview, alone and paired with a JPEG
    nm = name(); nef(os.path.join(d, 'reception', nm + '.NEF'), jpeg_bytes(big(imgs['messi5.jpg'], 2000)), t); t += datetime.timedelta(seconds=20)
    nm = name(); nef(os.path.join(d, 'reception', nm + '.NEF'), jpeg_bytes(big(imgs['cats_and_dogs.jpg'], 2000)), t)
    save_jpeg(big(imgs['cats_and_dogs.jpg'], 2000), os.path.join(d, 'reception', nm + '.JPG'), t); t += datetime.timedelta(seconds=20)
    # RAW shot in portrait orientation (preview stored landscape, orientation 8)
    nm = name(); nef(os.path.join(d, 'reception', nm + '.NEF'), jpeg_bytes(big(imgs['portrait.jpg'], 2000).transpose(Image.ROTATE_270)), t, orientation=8); t += datetime.timedelta(seconds=20)
    # Corrupted JPEG and an unreadable RAW
    good = jpeg_bytes(portrait)
    with open(os.path.join(d, 'reception', name() + '.JPG'), 'wb') as fh: fh.write(good[:len(good) // 3])
    with open(os.path.join(d, 'reception', name() + '.NEF'), 'wb') as fh: fh.write(b'II*\0' + bytes(rnd.getrandbits(8) for _ in range(50000)))
    # No metadata: PNG and TIFF
    big(imgs['fruits.jpg'], 1600).save(os.path.join(d, 'reception', name() + '.png'))
    big(imgs['home.jpg'], 1600).save(os.path.join(d, 'reception', name() + '.tif'), compression='tiff_deflate')
    # Duplicate file name in two folders
    save_jpeg(big(imgs['baboon.jpg']), os.path.join(d, 'ceremony', 'DSC_9999.JPG'), t)
    save_jpeg(big(imgs['starry_night.jpg']), os.path.join(d, 'reception', 'DSC_9999.JPG'), t + datetime.timedelta(minutes=5))
    t += datetime.timedelta(minutes=10)
print('fixtures in', out)
