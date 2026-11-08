/**
 * Text from a saved file, made plain before it reaches a terminal or a dialog: no key a file did not
 * type, and nothing that shows other than it runs. Control characters (C0, C1) would press keys (Enter,
 * Escape); Unicode format characters (bidi embeddings, overrides and isolates, zero-width characters,
 * the byte order mark: general category Cf) and the line and paragraph separators reorder or hide text,
 * so a command could read one way and run another ("Trojan Source").
 */

/** The line and paragraph separators (U+2028, U+2029). */
const SEPARATORS = String.fromCharCode(0x2028, 0x2029);

/** C0 and C1 controls, Unicode format characters and the line and paragraph separators. */
const NOT_PLAIN = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f\\p{Cf}${SEPARATORS}]`, 'gu');

/** Unicode format characters and the separators alone: history keeps its escape sequences (its colours). */
const FORMAT = new RegExp(`[\\p{Cf}${SEPARATORS}]`, 'gu');

/** `text` with no control or format character: what may be typed at a prompt from any file. */
export function withoutControls(text: string): string {
  return text.replace(NOT_PLAIN, '');
}

/** Whether `text` holds a control or format character (a path that does is not used). */
export function hasControls(text: string): boolean {
  return new RegExp(NOT_PLAIN.source, 'u').test(text);
}

/** Saved history with no format character, its escape sequences kept. */
export function withoutFormat(text: string): string {
  return text.replace(FORMAT, '');
}
