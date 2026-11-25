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

/** A gear: a pane's settings (pane-header.ts), drawn as the title bar's Settings gear (index.html). */
export const GEAR_ICON = `<svg ${SVG}><path d="M6.88 3.13L7.06 1.32A6.75 6.75 0 0 1 8.94 1.32L9.12 3.13A5 5 0 0 1 10.65 3.76L12.06 2.61A6.75 6.75 0 0 1 13.39 3.94L12.24 5.35A5 5 0 0 1 12.87 6.88L14.68 7.06A6.75 6.75 0 0 1 14.68 8.94L12.87 9.12A5 5 0 0 1 12.24 10.65L13.39 12.06A6.75 6.75 0 0 1 12.06 13.39L10.65 12.24A5 5 0 0 1 9.12 12.87L8.94 14.68A6.75 6.75 0 0 1 7.06 14.68L6.88 12.87A5 5 0 0 1 5.35 12.24L3.94 13.39A6.75 6.75 0 0 1 2.61 12.06L3.76 10.65A5 5 0 0 1 3.13 9.12L1.32 8.94A6.75 6.75 0 0 1 1.32 7.06L3.13 6.88A5 5 0 0 1 3.76 5.35L2.61 3.94A6.75 6.75 0 0 1 3.94 2.61L5.35 3.76A5 5 0 0 1 6.88 3.13Z"/><circle cx="8" cy="8" r="2.25"/></svg>`;

/** Arrows to the previous and the next file in the background's folder (background-files.ts). */
export const PREVIOUS_ICON = `<svg ${SVG}><path d="M10 3.5L5.5 8l4.5 4.5"/></svg>`;
export const NEXT_ICON = `<svg ${SVG}><path d="M6 3.5l4.5 4.5L6 12.5"/></svg>`;
