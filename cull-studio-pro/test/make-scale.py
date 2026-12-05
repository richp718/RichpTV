"""Scale fixtures: N photos of a given size cut from the sample images, with EXIF capture
times in bursts (so grouping work is realistic). Usage: make-scale.py <src> <out> <N> <width>"""
import os, sys, random, datetime
from PIL import Image, ImageFilter, ImageEnhance
src, out, N, W = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
H = W * 2 // 3
os.makedirs(out, exist_ok=True)
rnd = random.Random(1)
bases = []
for n in sorted(os.listdir(src)):
    im = Image.open(os.path.join(src, n)).convert('RGB')
    k = max(W / im.width, H / im.height) * 1.15
    bases.append(im.resize((int(im.width * k) + 1, int(im.height * k) + 1), Image.BICUBIC))
t = datetime.datetime(2026, 6, 20, 12, 0, 0)
i = 0
while i < N:
    b = rnd.choice(bases)
    burst = rnd.choice([1, 1, 1, 3, 5])
    t += datetime.timedelta(seconds=rnd.randint(4, 90))
    for k in range(min(burst, N - i)):
        x, y = rnd.randint(0, b.width - W), rnd.randint(0, b.height - H)
        im = b.crop((x, y, x + W, y + H))
        r = rnd.random()
        if r < 0.08: im = im.filter(ImageFilter.GaussianBlur(W / 600))
        elif r < 0.12: im = ImageEnhance.Brightness(im).enhance(rnd.choice([0.3, 2.2]))
        ex = Image.Exif(); ex[271] = 'NIKON CORPORATION'; ex[272] = 'NIKON Z6_3'
        e = ex.get_ifd(0x8769); ts = t + datetime.timedelta(milliseconds=k * 120)
        e[36867] = ts.strftime('%Y:%m:%d %H:%M:%S'); e[37521] = '%02d' % (ts.microsecond // 10000)
        im.save(os.path.join(out, f'DSC_{i + 1:05d}.JPG'), 'JPEG', quality=88, exif=ex.tobytes())
        i += 1
print(out, N)
