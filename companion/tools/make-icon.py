#!/usr/bin/env python3
"""Build the Vetro Root Companion icon from the official Vetro icon.

The companion is Vetro's glass knot on a graphite plate instead of the royal
blue one: same mark, colder light, so the two sit in the same app list as a
family and nobody has to read a label to tell which is which.

Nothing is redrawn. The plate mask comes from the official raster (the blue is
the only saturated thing in it), the original lighting is kept and only mapped
through a graphite ramp, and the glass is left almost alone. Re-running this on
the same reference reproduces src/icon.png byte for byte.

    python3 tools/make-icon.py --from ../design/icon-reference.png
"""
import argparse
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Graphite ramp, darkest first. The bottom stop is lifted on purpose: a Samsung
# grid sits on black, and a plate that reaches black loses its own edge.
RAMP = np.array([
    [0.055, 0.078, 0.102],
    [0.082, 0.110, 0.140],
    [0.118, 0.157, 0.196],
    [0.165, 0.227, 0.290],
    [0.235, 0.329, 0.424],
], dtype=np.float32)


def plate_mask(im):
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    blueness = np.clip((b - r) * 2.6, 0.0, 1.0)
    bright = np.clip((r + g + b) / 3.0, 0.0, 1.0)
    plate = np.clip(blueness * (1.0 - np.clip((bright - 0.62) / 0.38, 0.0, 1.0)), 0.0, 1.0)
    blur = Image.fromarray((plate * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(3))
    return np.asarray(blur).astype(np.float32) / 255.0


def recolour(src):
    im = np.asarray(src.convert('RGB')).astype(np.float32) / 255.0
    b = im[..., 2]
    plate = plate_mask(im)

    # The original blue channel is the lighting: keep its shape, change its colour.
    t = np.clip((b - 0.05) / 0.85, 0.0, 1.0)
    xs = np.linspace(0.0, 1.0, len(RAMP))
    newplate = np.stack([np.interp(t, xs, RAMP[:, c]) for c in range(3)], axis=-1)

    # A cold breath where the knot lets the light through.
    h, w = t.shape
    yy, xx = np.mgrid[0:h, 0:w]
    d = np.sqrt(((xx - w * 0.5) / (w * 0.62)) ** 2 + ((yy - h * 0.52) / (h * 0.62)) ** 2)
    glow = np.clip(1.0 - d, 0.0, 1.0) ** 2
    newplate = newplate + np.stack([glow * 0.030, glow * 0.075, glow * 0.135], axis=-1)

    out = im * (1.0 - plate[..., None]) + newplate * plate[..., None]

    # The glass keeps its iridescence; only the warm sparks cool down a little.
    glass = 1.0 - plate[..., None]
    warm = np.clip(out[..., 0] - out[..., 2], 0.0, 1.0)[..., None]
    out = out - warm * 0.35 * glass * np.array([0.9, 0.35, 0.0], dtype=np.float32)

    img = Image.fromarray((np.clip(out, 0.0, 1.0) * 255).astype(np.uint8))

    # A hairline of light on the tile edge, so the square survives a black menu.
    edge = Image.new('RGB', img.size, (0, 0, 0))
    width = max(2, img.size[0] // 420)
    ImageDraw.Draw(edge).rectangle([0, 0, img.size[0] - 1, img.size[1] - 1],
                                   outline=(150, 190, 230), width=width)
    edge = edge.filter(ImageFilter.GaussianBlur(max(1, img.size[0] // 700)))
    out = np.clip(np.asarray(img).astype(np.float32) / 255.0
                  + np.asarray(edge).astype(np.float32) / 255.0 * 0.30, 0.0, 1.0)
    return Image.fromarray((out * 255).astype(np.uint8))


def rounded(img, size, radius_frac=0.10):
    """What the TV grid shows: the icon inside a rounded tile, on black."""
    s = 4
    big = img.resize((size * s, size * s), Image.LANCZOS)
    mask = Image.new('L', (size * s, size * s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size * s - 1, size * s - 1],
                                           radius=int(size * s * radius_frac), fill=255)
    out = Image.new('RGB', (size * s, size * s), (0, 0, 0))
    out.paste(big, (0, 0), mask)
    return out.resize((size, size), Image.LANCZOS)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--from', dest='src', required=True,
                    help='the official Vetro icon, design/icon-reference.png (1254x1254) in the app repo')
    ap.add_argument('--out', default=os.path.join(HERE, 'src', 'icon.png'))
    ap.add_argument('--sheet', default=None, help='also write a comparison sheet here')
    args = ap.parse_args()

    icon = recolour(Image.open(args.src))
    master = icon.resize((512, 512), Image.LANCZOS)
    master.save(args.out, optimize=True)
    master.resize((256, 256), Image.LANCZOS).save(
        os.path.join(os.path.dirname(args.out), 'icon-256.png'), optimize=True)
    master.resize((117, 117), Image.LANCZOS).save(
        os.path.join(os.path.dirname(args.out), 'icon-117.png'), optimize=True)
    print('wrote', args.out, master.size)

    if args.sheet:
        official = Image.open(args.src)
        sheet = Image.new('RGB', (760, 300), (0, 0, 0))
        sheet.paste(rounded(master, 200), (20, 50))
        sheet.paste(rounded(official, 200), (250, 50))
        sheet.paste(rounded(master, 117), (500, 50))
        sheet.paste(rounded(official, 117), (630, 50))
        sheet.save(args.sheet)
        print('wrote', args.sheet)


if __name__ == '__main__':
    main()
