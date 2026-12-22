"""Generate simple clock-style PNG icons (no dependencies). Run: python3 tools/make_icons.py"""

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "web"
BG, RING, HAND = (20, 33, 61), (252, 163, 17), (245, 245, 245)


def png(size: int) -> bytes:
    c = size / 2
    r_out, r_in = size * 0.36, size * 0.29
    hand_w = size * 0.035
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            dx, dy = x + 0.5 - c, y + 0.5 - c
            d = math.hypot(dx, dy)
            col = BG
            if r_in <= d <= r_out:
                col = RING
            # hour hand (up) and minute hand (right)
            elif (abs(dx) <= hand_w and -r_in * 0.65 <= dy <= hand_w) or \
                 (abs(dy) <= hand_w and -hand_w <= dx <= r_in * 0.8):
                col = HAND
            row += bytes(col)
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b""))


for folder in ("admin", "."):
    for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
        (ROOT / folder / name).write_bytes(png(size))
print("icons written")
