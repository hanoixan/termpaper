/**
 * FNV-1a 64, for the chained state hash (RFC 6.5). The 64-bit value is kept
 * as two unsigned 32-bit halves so no BigInt is needed. The prime is
 * 2^40 + 0x1b3, so h * prime = h * 0x1b3 + (h << 40).
 */
export interface Fnv64 {
  readonly hi: number;
  readonly lo: number;
}

export const FNV_BASIS: Fnv64 = { hi: 0xcbf29ce4, lo: 0x84222325 };

/** Continue the hash over the bytes of `text`, which is ASCII. */
export function fnvUpdate(h: Fnv64, text: string): Fnv64 {
  let hi = h.hi;
  let lo = h.lo;
  for (let i = 0; i < text.length; i++) {
    lo = (lo ^ (text.charCodeAt(i) & 0xff)) >>> 0;
    const low = lo * 0x1b3; // < 2^41, exact in a double
    const carry = Math.floor(low / 0x100000000);
    hi = (hi * 0x1b3 + carry + ((lo << 8) >>> 0)) >>> 0;
    lo = low >>> 0;
  }
  return { hi, lo };
}

export function fnvHex(h: Fnv64): string {
  return h.hi.toString(16).padStart(8, '0') + h.lo.toString(16).padStart(8, '0');
}
