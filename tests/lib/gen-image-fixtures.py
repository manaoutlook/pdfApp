#!/usr/bin/env python3
"""Generate the REAL-WORLD image fixtures for tests/corpus/external/images/.

Why Python: Node's `canvas` can only *write* 8-bit RGB(A) PNG and baseline
JPEG. Formats that actually break converters in the field — 16-bit PNG, 1-bit
bilevel, ICC-profiled JPEG, LZW/multi-page TIFF, lossless WebP, AVIF,
JPEG-2000, ICO, EXIF-rotated photos — need encoders Node does not ship.
Pillow (already in .venv) provides them.

Usage
-----
    .venv/bin/python tests/lib/gen-image-fixtures.py          # write fixtures
    .venv/bin/python tests/lib/gen-image-fixtures.py --check  # verify only

Every fixture is deterministic (seeded noise, no clock/random state) so
re-running reproduces byte-identical output.

Formats SmartPDF cannot decode (IMAGE_UNSUPPORTED in
main/ipc-handlers/convert-to-handler.js) are generated on purpose: the runner
asserts they are rejected with a clear message instead of crashing.
"""

import argparse
import os
import random
import subprocess
import sys

from PIL import Image, ImageDraw, ImageCms

OUT = os.path.normpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'corpus', 'external', 'images')
)


def photo(w, h, seed=7, noise=12):
    """Deterministic 'photographic' content: gradient + noise + shapes.

    Real entropy matters — a flat gradient compresses to nothing and makes
    JPEG-quality fixtures meaningless. `noise` is lowered for LOSSLESS output
    (PNG/TIFF/ICO/WebP-lossless) so the fixtures stay small enough to commit.
    """
    im = Image.new('RGB', (w, h))
    px = im.load()
    rnd = random.Random(seed)
    for y in range(h):
        for x in range(w):
            r = (x * 255) // max(w - 1, 1)
            g = (y * 255) // max(h - 1, 1)
            b = ((x + y) * 255) // max(w + h - 2, 1)
            n = rnd.randint(-noise, noise) if noise else 0
            px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n)), max(0, min(255, b + n)))
    d = ImageDraw.Draw(im)
    d.rectangle([w // 12, h // 12, w // 3, h // 3], fill=(220, 40, 40))
    d.ellipse([w // 2, h // 3, w - w // 12, h - h // 12], fill=(40, 120, 220))
    d.line([0, h - 1, w - 1, 0], fill=(255, 255, 255), width=max(1, w // 200))
    return im


def write(im, name, **kw):
    path = os.path.join(OUT, name)
    im.save(path, **kw)
    return path


def write_bytes(name, data):
    path = os.path.join(OUT, name)
    with open(path, 'wb') as fh:
        fh.write(data)
    return path


def build():
    made = []

    # ---- REPLACE the two ineffective fixtures ------------------------------
    # 1) jpeg_exif_orientation.jpg was a byte-identical copy of the baseline
    #    fixture with ZERO EXIF. Phones tag nearly every photo Orientation=6/8;
    #    ignoring it renders the PDF sideways. 800x1200 pixels tagged
    #    Orientation=6 (rotate 90 CW) must DISPLAY as 1200x800 landscape.
    exif = Image.Exif()
    exif[274] = 6            # Orientation: rotate 90 CW for display
    exif[271] = 'SmartPDF'   # Make
    exif[272] = 'EXIF-Rotation Probe'
    made.append(write(photo(800, 1200, seed=11), 'jpeg_exif_orientation.jpg',
                      quality=92, exif=exif))

    # 2) jpeg_quality75.jpg was also a copy of the baseline fixture. Encode a
    #    genuinely different q75 image so baseline/q75/q95 differ in bytes.
    made.append(write(photo(1200, 800, seed=23), 'jpeg_quality75.jpg', quality=75))

    # ---- PORTRAIT orientation (every pre-existing fixture was landscape) ---
    made.append(write(photo(800, 1200, seed=31), 'portrait_800x1200.jpg', quality=90))
    made.append(write(photo(800, 1200, seed=32, noise=3), 'portrait_800x1200.png'))

    # ---- JPEG metadata variants -------------------------------------------
    srgb = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    made.append(write(photo(1200, 800, seed=41), 'jpeg_icc_profile.jpg',
                      quality=88, icc_profile=srgb))
    made.append(write(photo(1200, 800, seed=42), 'photo_300dpi.jpg',
                      quality=88, dpi=(300, 300)))

    # ---- extension-casing variants (code branches on the extension) --------
    made.append(write(photo(900, 600, seed=51), 'image.jpeg', quality=85))
    made.append(write(photo(700, 500, seed=52), 'UPPERCASE.JPG', quality=85))

    # ---- bit-depth / colour-model variants --------------------------------
    made.append(write(photo(800, 600, seed=61, noise=3).convert('L').convert('I;16'), 'grayscale_16bit.png'))
    made.append(write(photo(1000, 700, seed=62, noise=3).convert('1'), 'bilevel_1bit.png'))

    # ---- geometry extremes ------------------------------------------------
    made.append(write(Image.new('RGB', (10000, 10), (10, 90, 200)), 'extreme_aspect_10000x10.png'))
    made.append(write(Image.new('RGB', (1, 1), (255, 0, 0)), 'pixel_1x1.png'))

    # ---- filename encoding (macOS NFD vs Windows path handling) -----------
    made.append(write(photo(640, 480, seed=71, noise=3), '\u1ea3nh-vi\u1ec7t-nam.png'))

    # ---- robustness: truncated JPEG (partial decode), and a file that is not
    # an image at all despite its extension (must be rejected, never crash) ----
    with open(os.path.join(OUT, 'jpeg_quality95.jpg'), 'rb') as fh:
        head = fh.read(3000)
    made.append(write_bytes('corrupt_truncated.jpg', head))
    rnd = random.Random(1337)
    made.append(write_bytes('corrupt_garbage.jpg', bytes(rnd.randrange(256) for _ in range(2048))))
    made.append(write_bytes('zero-byte.png', b''))

    # ---- formats present in the wild but NOT decodable by node-canvas -----
    made.append(write(photo(256, 256, seed=81, noise=3), 'sample.ico', sizes=[(256, 256)]))
    made.append(write(photo(800, 600, seed=82, noise=3), 'sample_lossless.webp',
                      lossless=True, quality=100))
    made.append(write(photo(1200, 800, seed=83), 'sample.avif', quality=60))
    made.append(write(photo(1200, 800, seed=84), 'sample.jp2', quality_mode='rates',
                      quality_layers=[20]))

    # ---- HEIC: the iPhone default capture format -------------------------
    # Pillow cannot encode HEIC; macOS `sips` can. The file is committed, so a
    # missing `sips` (Linux/CI) is not fatal — it is only refreshed on macOS.
    heic = os.path.join(OUT, 'iphone_default.heic')
    tmp_png = os.path.join(OUT, '_heic_source.png')
    photo(1200, 800, seed=85, noise=3).save(tmp_png)
    try:
        subprocess.run(['sips', '-s', 'format', 'heic', tmp_png, '--out', heic],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        made.append(heic)
    except (OSError, subprocess.CalledProcessError):
        print('WARNING: sips unavailable — keeping the committed iphone_default.heic')
    finally:
        if os.path.exists(tmp_png):
            os.remove(tmp_png)

    # ---- TIFF variants (supported: decoded with the pure-JS `utif`) ------
    made.append(write(photo(800, 600, seed=91, noise=3), 'tiff_lzw.tiff', compression='tiff_lzw'))
    two = [photo(700, 500, seed=92, noise=3), photo(700, 500, seed=93, noise=3)]
    p = os.path.join(OUT, 'multipage.tiff')
    two[0].save(p, save_all=True, append_images=[two[1]], compression='tiff_deflate')
    made.append(p)

    # ---- SVG (the pre-existing fixture is a 2-shape toy) -----------------
    svg = os.path.join(OUT, 'svg-rich.svg')
    with open(svg, 'w', encoding='utf-8') as fh:
        fh.write(RICH_SVG)
    made.append(svg)

    return made


# Rich SVG: gradient, text, transform, clip path + embedded raster (data URI).
RICH_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 400 300">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1e3a8a"/><stop offset="1" stop-color="#f59e0b"/>
    </linearGradient>
    <clipPath id="c"><circle cx="200" cy="150" r="120"/></clipPath>
  </defs>
  <rect width="400" height="300" fill="url(#g)"/>
  <g clip-path="url(#c)" transform="rotate(8 200 150)">
    <circle cx="200" cy="150" r="120" fill="#ffffff" fill-opacity="0.25"/>
    <text x="200" y="155" font-family="Helvetica, Arial, sans-serif" font-size="34"
          text-anchor="middle" fill="#111827">SmartPDF SVG</text>
    <text x="200" y="190" font-family="Helvetica, Arial, sans-serif" font-size="14"
          text-anchor="middle" fill="#374151">gradient + text + raster + clip</text>
  </g>
  <image x="20" y="20" width="48" height="32"
         href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="/>
  <rect x="0" y="288" width="400" height="12" fill="#111827"/>
</svg>
"""


# name -> (format, width, height) so --check proves every fixture is genuine.
EXPECTED = {
    'jpeg_exif_orientation.jpg': ('JPEG', 800, 1200),
    'jpeg_quality75.jpg': ('JPEG', 1200, 800),
    'portrait_800x1200.jpg': ('JPEG', 800, 1200),
    'portrait_800x1200.png': ('PNG', 800, 1200),
    'jpeg_icc_profile.jpg': ('JPEG', 1200, 800),
    'photo_300dpi.jpg': ('JPEG', 1200, 800),
    'image.jpeg': ('JPEG', 900, 600),
    'UPPERCASE.JPG': ('JPEG', 700, 500),
    'grayscale_16bit.png': ('PNG', 800, 600),
    'bilevel_1bit.png': ('PNG', 1000, 700),
    'extreme_aspect_10000x10.png': ('PNG', 10000, 10),
    'pixel_1x1.png': ('PNG', 1, 1),
    '\u1ea3nh-vi\u1ec7t-nam.png': ('PNG', 640, 480),
    'sample.ico': ('ICO', 256, 256),
    'sample_lossless.webp': ('WEBP', 800, 600),
    'sample.avif': ('AVIF', 1200, 800),
    'sample.jp2': ('JPEG2000', 1200, 800),
    'tiff_lzw.tiff': ('TIFF', 800, 600),
    'multipage.tiff': ('TIFF', 700, 500),
}


def check():
    bad = []
    for name, (fmt, w, h) in EXPECTED.items():
        p = os.path.join(OUT, name)
        if not os.path.exists(p):
            bad.append(f'{name}: MISSING')
            continue
        try:
            with Image.open(p) as im:
                ok = im.format == fmt and im.size == (w, h)
                frames = getattr(im, 'n_frames', 1)
                note = f' n_frames={frames}' if fmt in ('TIFF', 'WEBP', 'GIF') else ''
                print(f'{"OK " if ok else "BAD"} {name:30s} {im.format:9s} '
                      f'{im.size[0]}x{im.size[1]}{note} {os.path.getsize(p)}B')
                if not ok:
                    bad.append(f'{name}: expected {fmt} {w}x{h}, got {im.format} {im.size}')
        except Exception as exc:                              # noqa: BLE001
            bad.append(f'{name}: {exc}')
    # Fixtures that exist only to be rejected.
    for name, expect_empty in (('corrupt_truncated.jpg', False), ('corrupt_garbage.jpg', False),
                               ('zero-byte.png', True)):
        p = os.path.join(OUT, name)
        size = os.path.getsize(p) if os.path.exists(p) else -1
        if expect_empty and size != 0:
            bad.append(f'{name}: expected 0 bytes, got {size}')
        if not expect_empty and size <= 0:
            bad.append(f'{name}: expected truncated content, got {size}')
        print(f'OK  {name:30s} raw       {size}B (must be rejected gracefully)')

    # HEIC magic-byte check — Pillow cannot open HEIC without pillow-heif.
    heic = os.path.join(OUT, 'iphone_default.heic')
    if os.path.exists(heic):
        with open(heic, 'rb') as fh:
            head = fh.read(32)
        ok = b'ftyp' in head
        print(f'{"OK " if ok else "BAD"} {"iphone_default.heic":30s} HEIC      '
              f'{os.path.getsize(heic)}B (must be rejected gracefully)')
        if not ok:
            bad.append('iphone_default.heic: not an ISO-BMFF/HEIF file')
    else:
        bad.append('iphone_default.heic: MISSING')
    return bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true', help='verify fixtures instead of writing them')
    args = ap.parse_args()

    os.makedirs(OUT, exist_ok=True)
    if not args.check:
        paths = build()
        print(f'Wrote {len(paths)} fixtures to {OUT}')
    bad = check()
    if bad:
        print('\nFAILED:', *bad, sep='\n  ')
        return 1
    print('\nAll image fixtures verified.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
