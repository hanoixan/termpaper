/**
 * Settings' Allow Page Content (RFC 6.7): whether a program's page content shows, and who decides.
 * - Ask First: the pane's consent bar asks when a program first sends content, once each time it runs (each
 *   program's scope): its later content in that run shows, or not, as answered. The default (RFC 11: a terminal
 *   should not show content unasked by default, as any output can carry it).
 * - Always: content shows without asking.
 * - Ignore: content never shows, and nothing asks; the pane says so once each time a program runs, at its top
 *   where the consent bar asks (consent-prompt.ts), until dismissed.
 */
import type { Consent } from './scopes';

export type ContentMode = 'ask' | 'always' | 'ignore';

/** The modes as Settings lists them, with each one's note. */
export const CONTENT_MODES: readonly { value: ContentMode; label: string; note: string }[] = [
  { value: 'ask', label: 'Ask First', note: 'a program asks when it first sends page content, once each time it runs' },
  { value: 'always', label: 'Always', note: 'any program\'s output can show page content without asking' },
  { value: 'ignore', label: 'Ignore', note: 'page content is not shown and nothing asks; the pane says so once each time a program runs' },
];

export const DEFAULT_CONTENT_MODE: ContentMode = 'ask';

/** The notice a pane shows under Ignore, once each time a program runs, where the consent bar asks. */
export const IGNORED_NOTICE = 'Page content ignored (Settings > Allow Page Content)';

/** A saved mode, or the default for anything else. */
export function contentModeOf(value: unknown): ContentMode {
  return CONTENT_MODES.some((m) => m.value === value) ? (value as ContentMode) : DEFAULT_CONTENT_MODE;
}

/** The consent a pane starts with under `mode`: y, p (the bar asks) or n. */
export function consentOf(mode: ContentMode): Consent {
  return mode === 'always' ? 'y' : mode === 'ignore' ? 'n' : 'p';
}
