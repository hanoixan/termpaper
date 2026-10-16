const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** `n` (a non-negative integer below 2^53) in Base62, left-padded with "0" to `width`. */
export function encodeBase62(n: number, width = 0): string {
  let text = '';
  do {
    text = DIGITS[n % 62] + text;
    n = Math.floor(n / 62);
  } while (n > 0);
  return text.padStart(width, '0');
}

export function isBase62(text: string): boolean {
  return /^[0-9A-Za-z]+$/.test(text);
}
