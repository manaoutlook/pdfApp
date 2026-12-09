#!/usr/bin/env python3
"""Generate `pdf/scanned_image_only.pdf` — the image-heavy PDF the compress
acceptance gate needs.

Why Python: Pillow embeds JPEG streams directly (DCTDecode), which is exactly
how a scanner app or a "print to PDF" from a photo produces a PDF. Those files
are the only ones where "compress must reduce size by >= 20%" is meaningful;
the synthetic vector PDFs in the corpus grow when rasterized.

Generates two oversampled A4-ish pages (~200 DPI) so the 150-DPI / q0.78
`balanced` profile has real headroom to shrink.

    .venv/bin/python tests/lib/gen-pdf-fixtures.py [--check]
"""

import argparse
import os
import random
import sys

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
PDF_DIR = os.path.normpath(os.path.join(HERE, '..', 'corpus', 'external', 'pdf'))
OUT = os.path.join(PDF_DIR, 'scanned_image_only.pdf')


def scanned_page(seed):
    """A4 at ~200 DPI with scan-like texture, text bars and a 'photo' block."""
    w, h = 1654, 2339
    im = Image.new('RGB', (w, h), (252, 251, 248))
    d = ImageDraw.Draw(im)
    rnd = random.Random(seed)
    # paper grain
    px = im.load()
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            n = rnd.randint(-6, 6)
            px[x, y] = (max(0, 252 + n), max(0, 251 + n), max(0, 248 + n))
    # header rule + body text lines of varying length
    d.rectangle([120, 150, 1534, 210], fill=(30, 41, 59))
    y = 260
    for i in range(46):
        line_w = rnd.randint(700, 1410)
        d.rectangle([120, y, 120 + line_w, y + 22], fill=(70, 70, 78))
        y += 42
        if i % 12 == 11:
            y += 30
    # an embedded 'photo' region with texture
    box = (150, 1700, 1500, 2150)
    for i in range(0, box[2] - box[0], 4):
        for j in range(0, box[3] - box[1], 4):
            c = (60 + (i * 7) % 160, 80 + (j * 3) % 140, 120 + (i + j) % 120)
            d.rectangle([box[0] + i, box[1] + j, box[0] + i + 3, box[1] + j + 3], fill=c)
    return im


def build():
    os.makedirs(PDF_DIR, exist_ok=True)
    pages = [scanned_page(1), scanned_page(2)]
    pages[0].save(OUT, 'PDF', resolution=200.0, quality=92, save_all=True,
                  append_images=pages[1:])
    print(f'Wrote {OUT} ({os.path.getsize(OUT)} bytes)')


def check():
    p = OUT
    if not os.path.exists(p):
        return [f'{p}: MISSING']
    with open(p, 'rb') as fh:
        head = fh.read(5)
    size = os.path.getsize(p)
    ok = head == b'%PDF-' and size > 500_000       # must be genuinely image-heavy
    print(f'{"OK " if ok else "BAD"} scanned_image_only.pdf {size}B'
          f' ({"image-only, large enough for the >=20% gate" if ok else "too small / not a PDF"})')
    return [] if ok else [f'scanned_image_only.pdf: size={size} head={head!r}']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()
    if not args.check:
        build()
    bad = check()
    if bad:
        print('\nFAILED:', *bad, sep='\n  ')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
