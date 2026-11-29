"""MakerHub 앱 아이콘 원본(1024px PNG)을 그립니다. 바깥 패키지 없이 씁니다.

모양: 먹색 둥근 사각형 위에 강조색 칸 세 개(도구를 꽂는 작업대).
사용: python scripts/make-icon.py src-tauri/app-icon.png
"""
import struct
import sys
import zlib

N = 1024
INK = (29, 29, 27, 255)
ACCENT = (47, 91, 211, 255)
LIGHT = (246, 245, 241, 255)
CLEAR = (0, 0, 0, 0)


def inside_round_rect(x, y, x0, y0, x1, y1, r):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def pixel(x, y):
    if not inside_round_rect(x, y, 64, 64, 960, 960, 200):
        return CLEAR
    # 위쪽 판 (밝은 선)
    if inside_round_rect(x, y, 200, 260, 824, 330, 35):
        return LIGHT
    # 칸 세 개
    for i, x0 in enumerate((200, 432, 664)):
        h0 = (420, 470, 520)[i]
        if inside_round_rect(x, y, x0, h0, x0 + 160, 780, 40):
            return ACCENT if i != 1 else LIGHT
    return INK


def main(out):
    rows = bytearray()
    for y in range(N):
        rows.append(0)
        for x in range(N):
            rows.extend(pixel(x, y))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", N, N, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")
    with open(out, "wb") as f:
        f.write(png)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "app-icon.png")
