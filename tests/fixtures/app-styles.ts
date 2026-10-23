/**
 * The app's stylesheets (src/styles, in index.css's order, then xterm.css, as
 * the built page has them) in the test's document, so getComputedStyle
 * answers for what jsdom computes. It is not the browser's cascade: jsdom
 * resolves no custom properties and no :hover, and ignores specificity (a
 * later rule wins over a more specific earlier one). The app suite's
 * uiSnapshots, which compares the computed styles WebView2 gives, is the real
 * guard; these tests check that some rule gives the value at all.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

const dir = resolve(__dirname, '../../src/styles');
const xtermCss = resolve(__dirname, '../../vendor/xterm/css/xterm.css');

export function loadAppStyles(doc: Document = document): void {
  if (doc.getElementById('termpaper-test-styles')) return;
  const index = readFileSync(resolve(dir, 'index.css'), 'utf8');
  const files = Array.from(index.matchAll(/@import '\.\/([^']+)';/g), (m) => resolve(dir, m[1]));
  const style = doc.createElement('style');
  style.id = 'termpaper-test-styles';
  style.textContent = [...files, xtermCss].map((f) => readFileSync(f, 'utf8')).join('\n');
  doc.head.appendChild(style);
}

/** The text of one of the app's stylesheets. */
export function appStylesheet(file: string): string {
  return readFileSync(resolve(dir, file), 'utf8');
}
