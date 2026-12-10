/** Settings' Content section: what line feed content a program may show (RFC 11), and how ended content is frozen. */
import { CONTENT_MODES } from '../protocol/content-mode';
import type { SectionContext } from '../settings-rows';

export function buildContentSection({ rows }: SectionContext): void {
  const content = rows.addGroup('page-content', 'Content');
  rows.addSelect(content, 'allowPageContent', 'Allow Page Content', CONTENT_MODES.map(({ value, label }) => ({ value, label })));
  // RFC 11: say what each lets output do.
  rows.addHint(content, CONTENT_MODES.map((m) => `${m.label}: ${m.note}.`).join(' '));
  // How ended line feed content becomes a still (spec 2.6).
  rows.addSelect(content, 'frozenContentCapture', 'Frozen Content Capture', [
    { value: 'page', label: 'Page render' },
    { value: 'screen', label: 'Screen capture' },
  ]);
}
