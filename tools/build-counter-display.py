#!/usr/bin/env python3
"""Generate the Inter 4.1 numeric subset with Pillow 12.0.0."""

import hashlib
import io
import json
import urllib.request

from PIL import Image, ImageDraw, ImageFont, __version__


UPSTREAM = ("https://raw.githubusercontent.com/rsms/inter/"
            "e3a3d4c57d5ecc01453a575621882a384c1995a3")
SOURCE = UPSTREAM + "/docs/font-files/InterVariable.ttf"
SHA256 = "4989b125924991b90d05b2d16e0e388c48f7d5bb8b30539bbf9c755278d0ccaf"
LICENSE_SHA256 = "262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a"
WIDTH, HEIGHT = 34, 48
CHARS = "0123456789/ "


def fetch(url, digest):
    with urllib.request.urlopen(url, timeout=30) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit("Inter upstream digest mismatch: " + url)
    return data


def main():
    if __version__ != "12.0.0":
        raise SystemExit("Pillow 12.0.0 required")
    data = fetch(SOURCE, SHA256)
    notice = fetch(UPSTREAM + "/LICENSE.txt", LICENSE_SHA256).decode("utf-8")
    font = ImageFont.truetype(io.BytesIO(data), 48, layout_engine=ImageFont.Layout.BASIC)
    font.set_variation_by_axes([32, 600])
    digit_advance = max(round(font.getlength(c)) for c in CHARS[:10])
    print("// Generated with tools/build-counter-display.py; Inter 4.1, SIL OFL 1.1.")
    print("export const displayGlyphs = {")
    for char in CHARS:
        advance = digit_advance if char.isdigit() else round(font.getlength(char))
        image = Image.new("L", (WIDTH, HEIGHT))
        left, top, right, bottom = font.getbbox(char, anchor="ls")
        x = (advance - (right - left)) // 2 - left
        assert advance <= WIDTH and x + left >= 0 and x + right <= advance
        assert top + 41 >= 0 and bottom + 41 <= HEIGHT
        ImageDraw.Draw(image).text((x, 41), char, fill=255, font=font, anchor="ls")
        coverage = [(pixel * 15 + 127) // 255 for pixel in image.tobytes()]
        packed = bytes(a * 16 + b for a, b in zip(coverage[::2], coverage[1::2]))
        print(f"  {json.dumps(char)}: [{advance}, '{packed.hex()}'],")
    print("};")
    print("export const displayNotice = " + json.dumps(notice) + ";")


if __name__ == "__main__":
    main()
