#!/usr/bin/env python3
"""A sign with depth from a flat logo, in the way of public/pool-logos/: the front stands at the
lower left, its side goes up and to the right, thin dark lines around both.

  sprite.py LOGO STEM [--out public/pool-logos] [--coin] [--ground #ffffff]
  sprite.py SIGN STEM --drawn

A logo with a transparent ground keeps its own shape. One that fills its square, or with --coin,
becomes a coin. With --drawn the picture has its depth already: only its ground is cleaned and it is
put into the square of the others. Writes <out>/256/<STEM>.webp and <out>/96/<STEM>.webp. STEM is the name of the
image file in the registry without its ending: the app finds the sign by it. Needs Pillow and numpy.
"""
import argparse
import os

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

N = 1024                                # drawn large, then made small
DEEP, RISE = 74, 0.62                   # how far the side goes to the right, and up for each step
LINE = (14, 24, 32)


def flat(path, coin, ground):
    im = Image.open(path).convert('RGBA')
    a = np.asarray(im)[..., 3]
    full = (a[2:-2, 2:-2] > 200).mean() > 0.97
    if not (coin or full):
        return im.crop(im.getchannel('A').point(lambda v: 255 if v > 12 else 0).getbbox())
    side = N
    sq = Image.new('RGBA', (side, side), (*ground, 255))
    if full:
        k = side / min(im.size)
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
        im = im.crop(((im.width - side) // 2, (im.height - side) // 2, (im.width - side) // 2 + side, (im.height - side) // 2 + side))
    else:                               # a sign on a ground of its own gets some air
        im = im.crop(im.getchannel('A').point(lambda v: 255 if v > 12 else 0).getbbox())
        k = side * 0.70 / max(im.size)
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    sq.alpha_composite(im, ((side - im.width) // 2, (side - im.height) // 2))
    sq = sq.resize((N, N), Image.LANCZOS)
    m = Image.new('L', (N, N), 0)
    ImageDraw.Draw(m).ellipse((1, 1, N - 2, N - 2), fill=255)
    sq.putalpha(m)
    return sq


def raise_up(im):
    room = N - DEEP - 24
    k = min(room / im.width, (N - DEEP * RISE - 24) / im.height)
    im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    w, h = im.width + DEEP + 24, im.height + round(DEEP * RISE) + 24
    x0, y0 = 12, h - im.height - 12
    solid = im.getchannel('A').point(lambda v: 255 if v > 110 else 0)
    # The side takes the colour of the edge next to it, so the colours of the logo stay its own.
    rgb = np.asarray(im.convert('RGB')).astype(float)
    # (a side as black as a black front would leave nothing to see on a dark page: it gets some grey)
    lift = np.clip((64 - rgb @ np.array([0.30, 0.59, 0.11])) / 64, 0, 1)[..., None]
    dark = Image.fromarray((rgb * 0.56 + np.array([8, 14, 20]) * 0.44 + lift * np.array([44, 49, 54])).clip(0, 255).astype('uint8'))
    light = Image.fromarray((rgb * 0.80 + np.array([8, 14, 20]) * 0.20 + lift * np.array([88, 94, 100])).clip(0, 255).astype('uint8'))
    out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    body = Image.new('L', (w, h), 0)
    for i in range(DEEP, 0, -1):
        body.paste(255, (x0 + i, y0 - round(i * RISE)), solid)
    ring = body.filter(ImageFilter.MaxFilter(15))
    ring.paste(255, (x0, y0), solid.filter(ImageFilter.MaxFilter(3)))
    front = Image.new('L', (w, h), 0)
    front.paste(solid, (x0, y0))
    out.paste(Image.new('RGBA', (w, h), (*LINE, 255)), (0, 0), ImageChops.lighter(ring, front.filter(ImageFilter.MaxFilter(15))))
    # Faces that look up are lighter than those that look to the right.
    up = np.asarray(solid).astype(int)
    look_up = Image.fromarray((np.clip(up - np.roll(up, 26, axis=0), 0, 255)).astype('uint8')).filter(ImageFilter.GaussianBlur(6))
    side = Image.composite(light, dark, look_up)
    for i in range(DEEP, 0, -1):
        out.paste(side, (x0 + i, y0 - round(i * RISE)), solid)
    # A line where the front ends, then the front.
    rim = ImageChops.subtract(solid.filter(ImageFilter.MaxFilter(9)), solid.filter(ImageFilter.MinFilter(3)))
    out.paste(Image.new('RGBA', im.size, (*LINE, 255)), (x0, y0), rim)
    inner = Image.new('RGBA', im.size, (0, 0, 0, 0))
    inner.paste(im.convert('RGB'), (0, 0), solid.filter(ImageFilter.MinFilter(3)))
    out.alpha_composite(inner, (x0, y0))
    return out


def drawn(path):
    """A finished sign on a transparent ground: faint dust goes, what is almost solid becomes solid."""
    im = Image.open(path).convert('RGBA')
    im.putalpha(im.getchannel('A').point(lambda v: 0 if v < 14 else (255 if v > 240 else v)))
    return im.crop(im.getchannel('A').getbbox())


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('logo'), p.add_argument('stem')
    p.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'pool-logos'))
    p.add_argument('--coin', action='store_true')
    p.add_argument('--ground', default='#ffffff')
    p.add_argument('--drawn', action='store_true')
    a = p.parse_args()
    g = a.ground.lstrip('#')
    im = drawn(a.logo) if a.drawn else raise_up(flat(a.logo, a.coin, tuple(int(g[i:i + 2], 16) for i in (0, 2, 4))))
    for size in (256, 96):
        q = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        s = im.copy()
        room = size - (size // 128 if a.drawn else size // 32)
        s.thumbnail((room, room), Image.LANCZOS)
        q.alpha_composite(s, ((size - s.width) // 2, (size - s.height) // 2))
        path = os.path.join(a.out, str(size), a.stem + '.webp')
        q.save(path, quality=92, method=6)
        print(path, os.path.getsize(path))


if __name__ == '__main__':
    main()
