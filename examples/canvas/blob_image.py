#!/usr/bin/env python3
"""A blob image (RFC 9.9): sent with data once; a rebuild sends only a reference."""
import struct
import tempfile
import zlib
from pathlib import Path

from _common import draw_in_place, start, wait, write


def png(width: int, height: int) -> bytes:
    """A red-green gradient PNG, made without an imaging library."""
    rows = b"".join(
        b"\x00" + bytes(v for x in range(width) for v in (x * 255 // width, y * 255 // height, 160))
        for y in range(height)
    )

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


PAGE = """<script>termpaper.canvas.then(async (c) => {
  const g = c.getContext('2d');
  const show = async (blob) => { g.drawImage(await createImageBitmap(blob), 0, 0, c.width, c.height); termpaper.invalidate(); };
  termpaper.on('blob', ({ blob }) => show(blob));
  show(await termpaper.blob('picture'));
});</script>"""

path = Path(tempfile.gettempdir()) / "termpaper-blob-image.png"
path.write_bytes(png(320, 160))

tp = start()
print(f"EXPECT: a red-green gradient picture ({path}), and under it how the blob was sent.")
print("Force a rebuild: suspend and resume this program (in WSL: Ctrl+Z, wait 7 seconds, fg).")
print("The redraw may sit a few rows low (the shell's job-control lines); the count line is what to read.")
print("After each rebuild the count by reference goes up by one and the count with data does not: Termpaper still held it.")
tp.canvas(1, PAGE, 320, 160)
tp.blob(1, "picture", path, "image/png")
tp.texture(1, 1, rows=8, cols=32)


def draw() -> None:
    tp.draw_rect(1)
    stats = tp.status()["blobs"]
    write(f"\x1b[2Kblob sent with data {stats['data']} time(s), by reference {stats['refs']} time(s)\n")


draw_in_place(tp, draw, rows=9, lines_under=0)
wait(tp)
