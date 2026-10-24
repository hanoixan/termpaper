/**
 * The cursor while something is dragged across the window (a divider, an
 * edge pull): the drag's own over every element, the terminal's text cursor
 * included (`.termpaper-dragging` in base.css), and no text selected on the way.
 */

/** Shows `cursor` everywhere until the returned function is called. */
export function holdDragCursor(cursor: string): () => void {
  const body = document.body;
  body.style.cursor = cursor;
  body.style.userSelect = 'none';
  body.classList.add('termpaper-dragging');
  return () => {
    body.style.cursor = '';
    body.style.userSelect = '';
    body.classList.remove('termpaper-dragging');
  };
}
