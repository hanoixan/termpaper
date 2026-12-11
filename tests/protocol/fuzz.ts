/**
 * Seeded, deterministic fuzzing helpers. The normal suites run a few hundred cases; set
 * TERMPAPER_FUZZ=heavy for many more (and longer inputs).
 */

const HEAVY = typeof process !== 'undefined' && process.env.TERMPAPER_FUZZ === 'heavy';

/** Cases to run: `normal`, or 50x that under TERMPAPER_FUZZ=heavy. */
export function fuzzCases(normal: number): number {
  return HEAVY ? normal * 50 : normal;
}

/** mulberry32: a small seeded generator, the same sequence on every run. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function int(r: () => number, n: number): number {
  return Math.floor(r() * n);
}

/** Pieces of the protocol's framing, so random input hits the parser's states often. */
const PIECES = [
  '\x1b', '\x1b]', '\x1b]1533;', '\x1b\\', '\x07', '\x18', '\x1a', '\x01', '\x011533;', '^', '^A', '^A1533;', '^G',
  '1533', '153', '133', ';', ':', '=', ']', '\\', 'k=1', 'hb', 'c;k=1;i=0;cb=0:', 'AAAA', 'PGI+', '\r\n', 'text ', 'é',
];

/** A random string mixing protocol pieces, random bytes and plain text, about `len` long. */
export function noise(r: () => number, len: number): string {
  let s = '';
  while (s.length < len) {
    const pick = r();
    if (pick < 0.5) s += PIECES[int(r, PIECES.length)];
    else if (pick < 0.7) s += String.fromCharCode(int(r, 256));
    else if (pick < 0.8) s += '9'.repeat(int(r, 12));
    else s += 'abcdefgh'.slice(0, 1 + int(r, 8));
  }
  return s;
}

/** Cuts `bytes` at random places. */
export function chop(r: () => number, bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let at = 0;
  while (at < bytes.length) {
    const n = 1 + int(r, Math.min(64, bytes.length - at));
    out.push(bytes.subarray(at, at + n));
    at += n;
  }
  return out;
}

/** Latin-1 bytes of `s` (each char one byte). */
export function bytesOf(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}
