"""Blobs (RFC 9.9): hashes, the cache token, and where a blob's bytes come from."""
from __future__ import annotations

import base64
import hashlib
import os
import secrets
from pathlib import Path

_TOKEN: str | None = None


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def blob_token() -> str:
    """The blob cache token (bc): 128 random bits, chosen once per process and kept for its life."""
    global _TOKEN
    if _TOKEN is None:
        _TOKEN = _b64url(secrets.token_bytes(16))
    return _TOKEN


def blob_hash(data: bytes) -> str:
    """A blob's h: the first 16 bytes of the SHA-256 of its bytes, Base64url without padding."""
    return _b64url(hashlib.sha256(data).digest()[:16])


def file_hash(path: str) -> str:
    """blob_hash of a file's contents, streamed rather than read whole."""
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return _b64url(digest.digest()[:16])


class BlobSource:
    """A blob's bytes: a file, read only when the terminal lacks them, or bytes kept in memory."""

    def __init__(self, source: "str | os.PathLike[str] | bytes | bytearray | memoryview", mime: str | None = None):
        if isinstance(source, (bytes, bytearray, memoryview)):
            self.data: bytes | None = bytes(source)
            self.path: str | None = None
        else:
            self.data = None
            self.path = os.fspath(source)
        self.mime = mime
        self.hash: str | None = None
        self._stat: tuple[int, int] | None = None

    def current_hash(self, force: bool = False) -> str:
        """The hash of the source as it is now. A file is hashed again only when its size or mtime changed."""
        if self.data is not None:
            if self.hash is None or force:
                self.hash = blob_hash(self.data)
            return self.hash
        st = os.stat(self.path)
        stat = (st.st_size, st.st_mtime_ns)
        if force or self.hash is None or stat != self._stat:
            self.hash = file_hash(self.path)
            self._stat = stat
        return self.hash

    def chunks(self, size: int):
        """The bytes in pieces of `size`; a file's are read as they are asked for."""
        if self.data is not None:
            for start in range(0, len(self.data), size):
                yield self.data[start:start + size]
            return
        with open(self.path, "rb") as f:
            while chunk := f.read(size):
                yield chunk

    def read(self) -> bytes:
        """All the bytes at once."""
        return self.data if self.data is not None else Path(self.path).read_bytes()
