#!/usr/bin/env python3
"""Redraw the four guide textures in place on macOS.

Install Pillow==10.4.0 and pyobjc-framework-CoreText==12.1.
Run python3 scripts/guide-art.py --previews /path/to/previews
"""

import argparse
from io import BytesIO
from math import ceil
from pathlib import Path

import CoreText as ct
import Quartz as cg
from Foundation import NSAttributedString, NSMutableAttributedString
from PIL import Image

MEDIA = Path(__file__).resolve().parents[1] / 'addon/ForeverLink/Media'
TGA_HEADER = bytes.fromhex('00000a000000000000000000000400021800')
TGA_FOOTER = b'\0' * 8 + b'TRUEVISION-XFILE.\0'
COLOR_SPACE = cg.CGColorSpaceCreateWithName(cg.kCGColorSpaceSRGB)
REGULAR = 'PingFangSC-Regular'
SEMIBOLD = 'PingFangSC-Semibold'
MENTION = '@ForeverLink '

# Original bubble bounds (left, top, right, bottom), font size, baseline spacing, and new lines.
BUBBLES = {
    'ask-en': ((176, 158, 894, 262), 24, 34, (
        '@ForeverLink You can see my gear, right?',
        'Which pieces have no enchant?',
    )),
    'ask-zh': ((176, 158, 894, 262), 24, 34, (
        '你能看到我的装备吧，哪几件没附魔？',
    )),
    'intro-en': ((608, 100, 974, 262), 22, 32, (
        '@ForeverLink You can see',
        'my gear, right? Which pieces',
        'have no enchant?',
    )),
    'intro-zh': ((608, 162, 974, 262), 22, 32, (
        '你能看到我的装备吧，',
        '哪几件没附魔？',
    )),
}
HELPER_LABELS = {
    'intro-en': ((312, 278, 490, 314), 'ForeverLink helper'),
    'intro-zh': ((314, 277, 492, 313), 'ForeverLink 客户端'),
}


def color(rgb):
    components = tuple(channel / 255 for channel in rgb)
    return cg.CGColorCreate(COLOR_SPACE, (*components, 1))


def text_line(text, size, ink=(255, 255, 255)):
    runs = [(text, REGULAR, ink)]
    if text.startswith(MENTION):
        runs = [(MENTION, SEMIBOLD, (164, 210, 255)), (text[len(MENTION):], REGULAR, ink)]
    content = NSMutableAttributedString.alloc().init()
    for words, face, rgb in runs:
        font = ct.CTFontCreateWithName(face, size, None)
        if ct.CTFontCopyPostScriptName(font) != face:
            raise ValueError(f'macOS could not load {face}')
        content.appendAttributedString_(NSAttributedString.alloc().initWithString_attributes_(words, {
            ct.kCTFontAttributeName: font,
            ct.kCTForegroundColorAttributeName: color(rgb),
        }))
    line = ct.CTLineCreateWithAttributedString(content)
    return line, ct.CTLineGetBoundsWithOptions(line, ct.kCTLineBoundsUseGlyphPathBounds)


def background_patch(image, rect):
    left, top, right, bottom = rect
    width, height = right - left, bottom - top
    ctx = cg.CGBitmapContextCreate(None, width, height, 8, width * 4, COLOR_SPACE,
                                  cg.kCGImageAlphaPremultipliedLast)
    cg.CGContextSetFillColorWithColor(ctx, color(image.getpixel((left - 1, top))))
    cg.CGContextFillRect(ctx, ((0, 0), (width, height)))
    return ctx, width, height


def paste_patch(image, rect, ctx, width, height):
    pixels = bytes(cg.CGBitmapContextGetData(ctx).as_buffer(width * height * 4))
    image.paste(Image.frombytes('RGBA', (width, height), pixels).convert('RGB'), rect[:2])


def redraw_bubble(image, rect, size, leading, lines):
    ctx, width, height = background_patch(image, rect)
    runs = [text_line(line, size) for line in lines]
    top = max(bounds.origin.y + bounds.size.height - i * leading for i, (_, bounds) in enumerate(runs))
    bottom = min(bounds.origin.y - i * leading for i, (_, bounds) in enumerate(runs))
    right = max(bounds.origin.x + bounds.size.width for _, bounds in runs)
    padding_x, padding_y = 24, 23
    bubble_w = ceil(right) + 2 * padding_x
    bubble_h = ceil(top - bottom) + 2 * padding_y
    if bubble_w > width or bubble_h > height:
        raise ValueError(f'New chat bubble {bubble_w}x{bubble_h} exceeds {width}x{height}')

    x, y = width - bubble_w, (height - bubble_h) // 2
    rounded = cg.CGPathCreateWithRoundedRect(((x, y), (bubble_w, bubble_h)), 22, 22, None)
    cg.CGContextSetFillColorWithColor(ctx, color((48, 48, 48)))
    cg.CGContextAddPath(ctx, rounded)
    cg.CGContextFillPath(ctx)
    baseline = y + bubble_h - padding_y - top
    for i, (line, _) in enumerate(runs):
        cg.CGContextSetTextPosition(ctx, x + padding_x, baseline - i * leading)
        ct.CTLineDraw(line, ctx)
    paste_patch(image, rect, ctx, width, height)


def redraw_helper(image, rect, label):
    ctx, width, height = background_patch(image, rect)
    line, bounds = text_line(label, 19, (245, 207, 134))
    if bounds.size.width > width or bounds.size.height > height:
        raise ValueError(f'Helper label is too large for {width}x{height}')
    cg.CGContextSetTextPosition(ctx, (width - bounds.size.width) / 2 - bounds.origin.x,
                               (height - bounds.size.height) / 2 - bounds.origin.y)
    ct.CTLineDraw(line, ctx)
    paste_patch(image, rect, ctx, width, height)


def redraw(name):
    source = MEDIA / f'{name}.tga'
    with source.open('rb') as file:
        if file.read(18) != TGA_HEADER:
            raise ValueError(f'{source.name} must be a 1024x512, 24-bit, bottom-left RLE TGA')
    with Image.open(source) as original:
        image = original.copy()
    redraw_bubble(image, *BUBBLES[name])
    if name in HELPER_LABELS:
        redraw_helper(image, *HELPER_LABELS[name])
    buffer = BytesIO()
    image.save(buffer, format='TGA', compression='tga_rle', orientation=-1)
    encoded = buffer.getvalue()
    if encoded[:18] != TGA_HEADER:
        raise ValueError(f'{source.name} encoder changed the TGA header')
    # Pillow appends a TGA 2.0 footer. The source textures use the original format.
    return image, encoded.removesuffix(TGA_FOOTER)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previews', type=Path, help='directory for the four full-size PNGs')
    args = parser.parse_args()
    renders = {name: redraw(name) for name in BUBBLES}
    if args.previews:
        args.previews.mkdir(parents=True, exist_ok=True)
    for name, (image, encoded) in renders.items():
        (MEDIA / f'{name}.tga').write_bytes(encoded)
        if args.previews:
            image.save(args.previews / f'{name}.png')


if __name__ == '__main__':
    main()
