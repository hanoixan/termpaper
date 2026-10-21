/** The Base62 digits, in value order: the one alphabet of handles, scope keys and short ids. */
export const BASE62_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** `n` (a non-negative integer below 2^53) in Base62, left-padded with "0" to `width`. */
export function encodeBase62(n: number, width = 0): string {
  let text = '';
  do {
    text = BASE62_DIGITS[n % 62] + text;
    n = Math.floor(n / 62);
  } while (n > 0);
  return text.padStart(width, '0');
}

/** Exactly `min` to `max` Base62 characters (`max` defaults to `min`): the grammars of RFC 5.1, 6.1 and 6.3. */
export function base62Pattern(min: number, max = min): RegExp {
  return new RegExp(`^[0-9A-Za-z]{${min},${max}}$`);
}

export function isBase62(text: string): boolean {
  return /^[0-9A-Za-z]+$/.test(text);
}
