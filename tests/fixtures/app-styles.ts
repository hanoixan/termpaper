/**
 * The app's stylesheets (src/styles, in index.css's order) in the test's
 * document, so getComputedStyle answers as in the app for what jsdom
 * computes (it resolves no custom properties and no :hover).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

const dir = resolve(__dirname, '../../src/styles');

export function loadAppStyles(doc: Document = document): void {
  if (doc.getElementById('termpaper-test-styles')) return;
  const index = readFileSync(resolve(dir, 'index.css'), 'utf8');
  const files = Array.from(index.matchAll(/@import '\.\/([^']+)';/g), (m) => m[1]);
  const style = doc.createElement('style');
  style.id = 'termpaper-test-styles';
  style.textContent = files.map((f) => readFileSync(resolve(dir, f), 'utf8')).join('\n');
  doc.head.appendChild(style);
}

/** The text of one of the app's stylesheets. */
export function appStylesheet(file: string): string {
  return readFileSync(resolve(dir, file), 'utf8');
}
