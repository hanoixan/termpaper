/**
 * The key bindings in force (keys/bindings.ts), from Settings' keyBindingLists: made again when they change.
 */
import { Bindings, type ActionId } from './keys/bindings';
import { getSettings } from './settings';

let made: { from: unknown; bindings: Bindings } | null = null;

/** Termpaper's own key bindings now. */
export function bindings(): Bindings {
  const user = getSettings().keyBindingLists;
  if (!made || made.from !== user) made = { from: user, bindings: new Bindings(user) };
  return made.bindings;
}

/** Actions a page keeps its own keys for: its fields' copy and paste, and its own zoom and selection. */
const PAGE_OWN: readonly ActionId[] = ['copy', 'paste', 'fontBigger', 'fontSmaller', 'fontReset', 'selectionCursor'];

/** The chords a page with the keyboard leaves to Termpaper (the pages' runtime, protocol/page-runtime.ts). */
export function pageChords(): string[] {
  const b = bindings();
  return [...new Set(b.allChords().filter((c) => !PAGE_OWN.includes(b.actionOfChord(c)!)))];
}

/** Every page in the window told the keys it leaves to Termpaper again (Settings > Keyboard changed). */
export function tellPagesKeys(doc: Document = document): void {
  const data = pageChords();
  for (const frame of doc.querySelectorAll('iframe')) frame.contentWindow?.postMessage({ type: 'termpaper', name: '_keys', data }, '*');
}
