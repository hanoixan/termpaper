/**
 * Termpaper's own icons, drawn in SVG in the text's colour (currentColor), as the
 * title bar's are: they look the same on every system and need no font (an emoji
 * shows nothing where no colour emoji font is installed, as on many Linux systems).
 */

const SVG = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

/** A tab's bell: a bell rang in one of its panes (tab-manager.ts). */
export const BELL_ICON = `<svg ${SVG}><path d="M4 11.5V7.2a4 4 0 0 1 8 0v4.3l1.3 1.3H2.7z"/><path d="M6.6 14.3a1.5 1.5 0 0 0 2.8 0"/></svg>`;

/** A page's speaker: its sound was blocked until a click (audio/speaker.ts, spec 4.4). */
export const SPEAKER_ICON = `<svg ${SVG}><path d="M2.5 6.2h2.3L8.3 3.3v9.4L4.8 9.8H2.5z" fill="currentColor"/><path d="M10.6 5.8a3 3 0 0 1 0 4.4"/><path d="M12.4 4a5.6 5.6 0 0 1 0 8"/></svg>`;

/** An X: deletes the item it is on (the window set manager's sets). */
export const DELETE_ICON = `<svg ${SVG}><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>`;
