/**
 * An element's text set in place: its one Text node's data changed, not a new Text node made. WebKit keeps
 * every Text node an element's `textContent` replaces, on a list of the document's, until the list holds
 * 100,000 nodes (about 10 MB; reference/designs/webkit-iframe-leaks.md, pattern 4): the tabs' activity
 * glyphs and titles, changing several times a second, filled it within hours. Unchanged text is left alone.
 */
export function setText(el: Element, text: string): void {
  const only = el.firstChild;
  if (only && only === el.lastChild && only.nodeType === Node.TEXT_NODE) {
    const node = only as Text;
    if (node.data !== text) node.data = text;
    return;
  }
  if (el.textContent !== text) el.textContent = text;
}
