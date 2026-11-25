/**
 * The arrows over the background's file, in Settings and in Pane Settings: the previous and the next file
 * of its kind (an image, a webpage) in the current file's own folder, alphabetically, looping past either
 * end. The folder is read by Termpaper itself, again at each press (background_files.rs
 * `background_next_file`); the page has no file access of its own.
 *
 * Only a local file has a folder: a full path, `~/...` or a `file:` address. For an `http(s)` address, or
 * one with no folder, the arrows are off, and their tooltip says why.
 */

import { invoke } from './invoke';
import { warnWith } from './log';
import { NEXT_ICON, PREVIOUS_ICON } from './icons';

/** What the background shows, as Settings' Background type names it. */
type FileKind = 'image' | 'webpage';

/**
 * Why the arrows are off for `address`, or null: it is a local file, which has a folder.
 * @internal Exported for its tests.
 */
export function arrowsOff(address: string): string | null {
  const text = address.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!text) return 'No file chosen: there is no folder to go through';
  if (/^https?:\/\//i.test(text)) return 'An http(s) address has no folder: only a local file has a previous and next file';
  if (/^file:/i.test(text)) return null;
  if (text.includes('://')) return 'Only a local file has a previous and next file';
  // A full path (Windows' with its drive or a share's \\, or a Unix one), or one in the home folder.
  if (/^~[\\/]/.test(text) || text.startsWith('/') || text.startsWith('\\\\') || /^[a-z]:[\\/]/i.test(text)) return null;
  return 'No folder: give the file\'s full path for a previous and next file';
}

/**
 * The two arrows, ‹ and ›, in Termpaper's own buttons: `show` gives them the address they go from; a
 * press gives `onStep` the address of the folder's file before or after it.
 */
export class FileArrows {
  readonly element: HTMLElement;
  private readonly buttons: HTMLButtonElement[];
  private address = '';

  constructor(private readonly kind: FileKind, private readonly onStep: (address: string) => void) {
    this.element = document.createElement('div');
    this.element.className = 'file-arrows';
    this.element.dataset.arrows = kind;
    this.buttons = [false, true].map((forward) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `file-arrow file-arrow-${forward ? 'next' : 'previous'}`;
      button.innerHTML = forward ? NEXT_ICON : PREVIOUS_ICON;
      button.setAttribute('aria-label', forward ? 'Next file' : 'Previous file');
      button.addEventListener('click', () => this.step(forward));
      return button;
    });
    this.element.append(...this.buttons);
    this.show('');
  }

  /** The address the arrows go from: on for a local file, off with why for any other. */
  show(address: string): void {
    this.address = address;
    const why = arrowsOff(address);
    for (const button of this.buttons) {
      button.disabled = why !== null;
      // A disabled button may show no tooltip of its own: the arrows' box says why too.
      button.title = why ?? button.getAttribute('aria-label') ?? '';
    }
    this.element.title = why ?? '';
  }

  /** The file before (`forward` false) or after this one in its folder; an answer for an address since changed is dropped. */
  private step(forward: boolean): void {
    const from = this.address;
    if (arrowsOff(from) !== null) return;
    invoke<string | null>('background_next_file', { current: from, mode: this.kind, forward }).then((next) => {
      if (next && this.address === from) this.onStep(next);
    }).catch(warnWith('settings', `Could not find the ${forward ? 'next' : 'previous'} file:`));
  }
}
