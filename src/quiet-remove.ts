/**
 * An element taken out of the document with its animations and transitions stopped first. WebKit keeps a
 * removed element alive, with its subtree, when it had a running CSS transition or animation whose style
 * script had read (reference/designs/webkit-iframe-leaks.md): in the soak's windows on the Mac, every closed
 * tab's and pane's divisions and text (13,000 to 18,000 divs in 23 minutes, with a CSSTransition or a
 * KeyframeEffect for each element that was moving). Styled off before it goes, nothing is kept.
 */

/** The class that stops every animation and transition under it (src/styles/base.css). */
const QUIET_CLASS = 'tp-quiet';

export function quietRemove(el: Element | null | undefined): void {
  if (!el) return;
  if (el.isConnected) {
    el.classList.add(QUIET_CLASS);
    try {
      // Script-made animations too; then the style is read once, so the engine has let go of them.
      const all = (el as Element & { getAnimations?: (o?: { subtree: boolean }) => Animation[] }).getAnimations?.({ subtree: true }) ?? [];
      for (const a of all) a.cancel();
      if (el instanceof HTMLElement) void el.offsetWidth;
    } catch {
      // An engine without getAnimations: the class alone stops the CSS ones.
    }
  }
  el.remove();
}
