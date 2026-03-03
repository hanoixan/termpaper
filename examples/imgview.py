#!/usr/bin/env python3
"""
Image viewer example for Termpaper.

Usage:
    python imgview.py <image_path>

Displays an image inline in the terminal using Termpaper's iframe support.
Requires Pillow for image loading: pip install Pillow
"""

import sys
import base64
from pathlib import Path

from termpaper import Termpaper


def load_image_as_data_uri(path: str) -> str:
    """Load an image file and return a data: URI."""
    p = Path(path)
    suffix = p.suffix.lower()
    mime_types = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
    }
    mime = mime_types.get(suffix, "image/png")
    data = p.read_bytes()
    b64 = base64.b64encode(data).decode("ascii")
    return f"data:{mime};base64,{b64}"


def main():
    if len(sys.argv) < 2:
        print("Usage: python imgview.py <image_path>")
        sys.exit(1)

    image_path = sys.argv[1]
    data_uri = load_image_as_data_uri(image_path)

    tp = Termpaper()

    html = f"""
    <style>
        html, body {{
            margin: 0;
            padding: 0;
            height: 100%;
            background: #1e1e2e;
            overflow: hidden;
            display: flex;
            justify-content: center;
            align-items: center;
        }}
        img {{
            height: 100%;
            max-width: 100%;
            object-fit: contain;
            border-radius: 4px;
        }}
        .controls {{
            position: absolute;
            bottom: 8px;
            display: flex;
            gap: 8px;
        }}
        button {{
            padding: 4px 12px;
            background: #45475a;
            color: #cdd6f4;
            border: none;
            border-radius: 4px;
            cursor: pointer;
        }}
        button:hover {{ background: #585b70; }}
    </style>
    <img src="{data_uri}" alt="Image" />
    <div class="controls">
        <button onclick="termpaper.send('close')">Close</button>
    </div>
    """

    tp.set_content(html, rows=20)

    @tp.on("close")
    def on_close(data):
        tp.close()
        tp._running = False

    tp.run()


if __name__ == "__main__":
    main()
