/** Settings' Cursor section (cursor-style.ts): the cursor in the pane with the keyboard, and in the others. */
import { FOCUSED_CURSORS, UNFOCUSED_CURSORS } from '../cursor-style';
import type { SectionContext } from '../settings-rows';

export function buildCursorSection({ rows }: SectionContext): void {
  const cursor = rows.addGroup('cursor', 'Cursor');
  rows.addSelect(cursor, 'focusedCursor', 'Focused Cursor', [...FOCUSED_CURSORS]);
  rows.addSelect(cursor, 'unfocusedCursor', 'Unfocused Cursor', [...UNFOCUSED_CURSORS]);
}
