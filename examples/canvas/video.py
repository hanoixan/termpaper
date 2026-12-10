#!/usr/bin/env python3
"""A video from a file, as a blob (RFC 9.9, spec 4.1). Optional argument: the video file (.mp4 or .webm)."""
import sys
from pathlib import Path

from _common import draw_in_place, start, wait

# The same file from Windows, or from WSL (or Linux) through /mnt/c.
DEFAULT = (r"C:\Users\Sean\Downloads\Big_Buck_Bunny_720_10s_5MB.mp4" if sys.platform == "win32"
           else "/mnt/c/Users/Sean/Downloads/Big_Buck_Bunny_720_10s_5MB.mp4")
clip = Path(sys.argv[1] if len(sys.argv) > 1 else DEFAULT)
if not clip.is_file():
    print(f"Video file not found: {clip}")
    print("Give the path of an .mp4 or .webm file as the argument: python video.py <file>")
    sys.exit(1)
mime = "video/webm" if clip.suffix.lower() == ".webm" else "video/mp4"

PAGE = """<script>termpaper.blob('movie').then((b) => termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.src = URL.createObjectURL(b);
  video.play();
  const draw = () => {
    if (video.readyState >= 2) g.drawImage(video, 0, 0, c.width, c.height);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}));</script>"""

tp = start()
print(f"EXPECT: {clip.name} playing, muted and looping, in a 40 x 12 block. No '@frame-error' or 'blob-error' line appears.")
tp.on("@frame-error", lambda data: print(f"@frame-error: {data}"), canvas=True)
tp.on("blob-error", lambda data: print(f"blob-error: {data}"), canvas=True)
tp.canvas(1, PAGE, 320, 180)
tp.blob(1, "movie", clip, mime)
tp.texture(1, 1, rows=12, cols=40)
draw_in_place(tp, lambda: tp.draw_rect(1), rows=12, lines_under=0)  # redrawn after a rebuild
wait(tp)
