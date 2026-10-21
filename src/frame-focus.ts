/**
 * Pages get the keyboard only from the user (RFC 11.3).
 */

/**
 * The frame whose page posted from `source`, if that frame has the keyboard;
 * null otherwise. A page's keyboard shortcuts (`_nav_key`) count only from a
 * page the user is typing into: any other page could post them at load.
 */
export function focusedFrameOf(source: MessageEventSource | null, doc: Document = document): HTMLIFrameElement | null {
  const active = doc.activeElement;
  if (!source || !(active instanceof HTMLIFrameElement) || active.contentWindow !== source) return null;
  return active;
}
