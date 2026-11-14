/**
 * While the window's page is hidden (minimized, covered, on another space: document.visibilityState), no CSS
 * transition or animation runs in it (html.tp-still, src/styles/base.css). WebKit keeps every transition
 * begun while its page is hidden, and the element it moves with its subtree after that is removed, until the
 * page is shown: in the soak's covered windows on the Mac, every closed tab's and pane's divisions and text
 * (13,000 to 18,000 divs in 23 minutes, a CSSTransition and KeyframeEffect for each moving element; leaks
 * --traceTree: CSSTransition <- the document). scripts/repro/transition-churn.html shows it in a bare
 * WKWebView, and that styling them off while hidden keeps nothing.
 */
export function stillWhenHidden(doc: Document = document): void {
  const apply = () => doc.documentElement.classList.toggle('tp-still', doc.visibilityState === 'hidden');
  apply();
  doc.addEventListener('visibilitychange', apply);
}
