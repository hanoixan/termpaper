/**
 * Links in a pane: the web links Termpaper finds in the text (xterm's web-links addon) and OSC 8 hyperlinks.
 * Every activation of either comes here, the one path (`activateLink`), and only a Ctrl+click (Cmd+click on
 * the Mac) that is the user's own (src/trusted.ts) opens one:
 *
 * - http:, https: and mailto: links are opened at once by the system's default handler, through the app's
 *   `open_link` command (src-tauri/src/links.rs);
 * - any other scheme (file:, ssh:, an app's scheme such as vscode:) asks first, in Termpaper's own dialog
 *   (link-confirm.ts), showing the link and its scheme, with Open and Cancel;
 * - javascript: and data: links are refused outright, and logged (by scheme alone: the log never holds what
 *   a program sent).
 *
 * The engine is never asked: xterm's own handlers called `window.open` (the addon's) and `confirm` (OSC 8's),
 * which showed the engine's dialog with the app's internal address and held the window's page until it was
 * answered. The Rust side refuses the same schemes again, and the engine opens no window and goes to no page
 * of its own (src-tauri/src/engine.rs).
 */
import type { ILinkHandler, Terminal } from '@xterm/xterm';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { invoke } from './invoke';
import { log } from './log';
import { trustedInput } from './trusted';
import { confirmLink } from './link-confirm';
import { ON_MAC } from './keys/pane-keys';

/** What becomes of a link: opened at once, asked about first, or refused. */
type LinkKind = 'open' | 'ask' | 'refuse';

/** The schemes opened without asking. */
const OPEN_AT_ONCE = new Set(['http', 'https', 'mailto']);
/** The schemes never opened: script and inline documents, which no system handler should be given. */
const REFUSED = new Set(['javascript', 'data']);

/** A link's scheme (lower case, without its colon) and what becomes of it; null when it is not a URL. @internal Exported for its tests. */
export function linkVerdict(uri: string): { scheme: string; kind: LinkKind; url: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  const kind: LinkKind = REFUSED.has(scheme) ? 'refuse' : OPEN_AT_ONCE.has(scheme) ? 'open' : 'ask';
  return { scheme, kind, url: parsed.href };
}

/** Whether `e` is the press that opens a link: the main button with Ctrl (Cmd on the Mac), the user's own. @internal Exported for its tests. */
export function isLinkClick(e: MouseEvent, mac: boolean): boolean {
  const modifier = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  return e.button === 0 && modifier && trustedInput(e);
}

/** What activating a link does outside this module: replaced in its tests. */
export interface LinkActions {
  /** Hands the URL to the system's handler (the `open_link` command); `asked` when the user said Open. */
  open(url: string, asked: boolean): Promise<void>;
  /** Termpaper's own question before a scheme that is not opened at once: true for Open. */
  confirm(url: string, scheme: string): Promise<boolean>;
  mac: boolean;
}

const actions: LinkActions = {
  open: (url, asked) => invoke('open_link', { url, asked }),
  confirm: confirmLink,
  mac: ON_MAC,
};

/**
 * A link activated (xterm calls this at a click on one): opened, asked about, refused, or, for a click
 * that is not a Ctrl+click (Cmd+click on the Mac), nothing at all. Resolves once that is done.
 * @internal Exported for its tests.
 */
export async function activateLink(e: MouseEvent, uri: string, using: LinkActions = actions): Promise<void> {
  if (!isLinkClick(e, using.mac)) return;
  e.preventDefault();
  const verdict = linkVerdict(uri);
  if (!verdict) {
    log.warn('link', 'A link that is not a URL was not opened');
    return;
  }
  if (verdict.kind === 'refuse') {
    log.warn('link', `A ${verdict.scheme}: link was refused`);
    return;
  }
  if (verdict.kind === 'ask' && !(await using.confirm(verdict.url, verdict.scheme))) return;
  try {
    await using.open(verdict.url, verdict.kind === 'ask');
  } catch (err) {
    log.warn('link', `Could not open a ${verdict.scheme}: link:`, err);
  }
}

/** Activates a link, its failures logged (xterm's handlers return nothing). */
function activate(e: MouseEvent, uri: string): void {
  activateLink(e, uri).catch((err) => log.warn('link', 'A link was not handled:', err));
}

/** xterm's handler for OSC 8 links (its `linkHandler` option): every scheme comes here, to be judged. @internal Exported for its tests. */
export const oscLinkHandler: ILinkHandler = { activate, allowNonHttpProtocols: true };

/** A terminal's links, both kinds, through `activateLink`: the web links found in its text, and OSC 8's. */
export function attachLinks(terminal: Terminal): void {
  terminal.options.linkHandler = oscLinkHandler;
  terminal.loadAddon(new WebLinksAddon(activate));
}
