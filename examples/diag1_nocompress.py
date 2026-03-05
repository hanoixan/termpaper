#!/usr/bin/env python3
"""
Diagnostic 1: Run the full editor with compression DISABLED.

If this works but normal edit.py doesn't, the root cause is the
async decompression race condition in main.ts.

If this ALSO fails, the issue is in the editor's HTML/CSS/JS itself.
"""
import termpaper.protocol as proto

# Disable gzip compression so the set_content payload takes the
# synchronous (chunked but uncompressed) path in the terminal.
proto.COMPRESS_THRESHOLD = 10_000_000

# Now import and run the editor exactly as normal
import sys
import os
sys.path.insert(0, os.path.dirname(__file__))

from edit import main
main()
