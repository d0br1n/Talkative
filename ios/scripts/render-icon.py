"""Render the app icon: render-icon.py <out.png>

The voice bars of the app (VoiceBars.shape and VoiceBars.outlines in TalkativeCore), a little
slimmer, amber on dark brown, 1024x1024 and opaque. Needs Pillow.
"""
import math
import sys
from PIL import Image, ImageDraw

SIZE = 1024
GROUND, BARS = (0x14, 0x10, 0x0B), (0xFF, 0xAE, 0x33)
SHAPE = [0.42, 0.78, 1, 0.62, 0.34]
HEIGHT = 640  # of the tallest bar
SMOOTH = 4  # drawn this many times larger, then scaled down


def bars(height):
    """As VoiceBars.outlines, whose bars are a fifth as wide as the mark is tall. The gaps are half a bar."""
    w = height * 0.148
    step, slant = w * 1.5, math.tan(math.radians(10))
    left = -((len(SHAPE) - 1) * step + w) / 2
    for b, h in enumerate(SHAPE):
        x, y = left + b * step, h * height / 2
        yield [(x + y * slant, -y), (x + w + y * slant, -y), (x + w - y * slant, y), (x - y * slant, y)]


def main(out):
    big = Image.new("RGB", (SIZE * SMOOTH, SIZE * SMOOTH), GROUND)
    draw = ImageDraw.Draw(big)
    for corners in bars(HEIGHT):
        draw.polygon([((x + SIZE / 2) * SMOOTH, (y + SIZE / 2) * SMOOTH) for x, y in corners], fill=BARS)
    big.resize((SIZE, SIZE), Image.LANCZOS).save(out, "PNG")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: render-icon.py <out.png>")
    main(sys.argv[1])
