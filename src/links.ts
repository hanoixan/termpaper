/**
 * Links in a pane: the web links Termpaper finds in the text (xterm's web-links addon) and OSC 8 hyperlinks.
 * Every activation of either comes here, the one path (`activateLink`), and only a click that is the user's
 * own (src/trusted.ts), with Ctrl (Cmd on the Mac) and without moving, opens one. The owner's rule, judged on
 * the link normalized first (`normalizeLink`; src-tauri/src/links.rs `judge` has the whole of it):
 *
 * - http:, https: and mailto: links are opened at once by the system's default handler, through the app's
 *   `open_link` command;
 * - refused outright, and logged (by scheme and kind alone: the log never holds what a program sent):
 *   javascript:, vbscript: and data:, a drive's path parsed as a scheme (`C:\...`), Windows' abused protocol
 *   handlers, and (judged by the Rust side, `link_check`) a file: link to a program or a script, to another
 *   machine, or to nothing;
 * - any other scheme, and a file: link to a document or a folder, ask first in Termpaper's own dialog
 *   (link-confirm.ts), which shows the URL, or for a file: link the real path it resolves to.
 *
 * The engine is never asked: xterm's own handlers called `window.open` (the addon's) and `confirm` (OSC 8's),
 * which showed the engine's dialog with the app's internal address and held the window's page until it was
 * answered. The Rust side judges again before it opens, and the engine opens no window and goes to no page
 * of its own (src-tauri/src/engine.rs).
 */
import type { ILinkHandler, Terminal } from '@xterm/xterm';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { invoke } from './invoke';
import { log } from './log';
import { trustedInput } from './trusted';
import { confirmLink } from './link-confirm';
import { ON_MAC } from './keys/pane-keys';
import { REFUSED_LINK_SCHEMES } from './generated/contract';
import { CLICK_SLOP, movedPast } from './click-slop';

/** What becomes of a link: opened at once, judged by the Rust side and asked about, or refused. */
type LinkKind = 'open' | 'ask' | 'refuse';

/** The schemes opened without asking. */
const OPEN_AT_ONCE = new Set(['http', 'https', 'mailto']);
/**
 * The schemes never opened: script and inline documents, remote login and sessions, network file systems, and
 * Windows' abused protocol handlers. One list for both sides: src-tauri/contract.json's, with its sources.
 */
const REFUSED = new Set(REFUSED_LINK_SCHEMES.split(' '));

/** Characters taken out of a link before it is judged: C0 and C1 controls, bidi and zero-width marks. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** A link as judged: hidden characters taken out, and surrounding whitespace. @internal Exported for its tests. */
export function normalizeLink(uri: string): string {
  return uri.replace(HIDDEN, '').trim();
}

/** A link's scheme (lower case, without its colon) and what becomes of it; null when it is not a URL. @internal Exported for its tests. */
export function linkVerdict(uri: string): { scheme: string; kind: LinkKind; url: string } | null {
  const text = normalizeLink(uri);
  // A drive's path (`C:\...`, `d:/...`): refused before it is parsed, as Chromium's parser makes it a file: URL.
  const drive = /^([a-z]):/i.exec(text);
  if (drive) return { scheme: drive[1]!.toLowerCase(), kind: 'refuse', url: text };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  // A scheme of one letter is a drive's path too.
  const kind: LinkKind = REFUSED.has(scheme) || scheme.length === 1 ? 'refuse' : OPEN_AT_ONCE.has(scheme) ? 'open' : 'ask';
  return { scheme, kind, url: parsed.href };
}

/** Where the last press in the document was (its button and point). */
let press: { button: number; x: number; y: number } | null = null;

/** Notes a press, for `isLinkClick` to tell a click from a drag. @internal Exported for its tests. */
export function notePress(e: MouseEvent): void {
  press = { button: e.button, x: e.clientX, y: e.clientY };
}

/**
 * Whether `e` (the release) opens a link: the main button with Ctrl (Cmd on the Mac; neither with Alt, which
 * with them is the rectangle selection's on the Mac), the user's own, released where it was pressed (a Ctrl+drag
 * selects a rectangle, and opens nothing). @internal Exported for its tests.
 */
export function isLinkClick(e: MouseEvent, mac: boolean): boolean {
  const modifier = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const still = !!press && press.button === e.button && !movedPast(press, e, CLICK_SLOP);
  return e.button === 0 && modifier && !e.altKey && still && trustedInput(e);
}

/** What the Rust side made of a link to ask about (`link_check`). */
export interface LinkCheck {
  verdict: LinkKind;
  scheme: string;
  /** The URL, or a file: link's real path. */
  shown: string;
  folder: boolean;
  /** The program that opens a file: link's target, when the system named one. */
  handler?: string | null;
  /** Why it is refused (when it is). */
  why?: string | null;
}

/** What activating a link does outside this module: replaced in its tests. */
export interface LinkActions {
  /**
   * Hands the URL to the system's handler (the `open_link` command); `asked` when the user said Open, with what
   * the question showed (`shown`), which the Rust side holds it to.
   */
  open(url: string, asked: boolean, shown?: string): Promise<void>;
  /** The Rust side's judgment of a link to ask about (`link_check`; a refusal is logged there). */
  check(url: string): Promise<LinkCheck>;
  /** Termpaper's own question: true for Open. */
  confirm(shown: string, scheme: string, folder: boolean, handler: string | null): Promise<boolean>;
  /** Says in the pane why a link was not opened (its strip, as for a paste not made). */
  notice(text: string): void;
  mac: boolean;
}

const actions: LinkActions = {
  open: (url, asked, shown) => invoke('open_link', { url, asked, shown: shown ?? null }),
  check: (url) => invoke<LinkCheck>('link_check', { url }),
  confirm: confirmLink,
  notice: () => {},
  mac: ON_MAC,
};

/** What the pane says for a link the Rust side refused, by its reason (src-tauri/src/links.rs). */
const REFUSALS: Record<string, string> = {
  'no program is set to open it': 'no program is set to open this file',
  'it is a program or a script': 'a program or a script',
  'it opens with a program that runs code or reaches another machine': 'the program that opens it runs code or reaches another machine',
  'it is on another machine': 'on another machine',
  'it is not there': 'it is not there',
  "its place did not answer in time": 'its folder did not answer in time',
  "a previous link's place is not answering": "a previous link's folder is not answering",
};

/** The pane's words for a refusal's reason. @internal Exported for its tests. */
export function refusalNotice(why: string | null | undefined): string {
  if (!why) return 'Not opened';
  return `Not opened: ${REFUSALS[why] ?? why.replace(/^it is /, '')}`;
}

/**
 * A link activated (xterm calls this at a click on one): opened, asked about, refused, or, for a click
 * that is not a Ctrl+click (Cmd+click on the Mac), nothing at all. Resolves once that is done.
 * @internal Exported for its tests.
 */
export async function activateLink(e: MouseEvent, uri: string, using: LinkActions = actions): Promise<void> {
  if (!isLinkClick(e, using.mac)) return;
  e.preventDefault();
  await openLink(uri, using);
}

/**
 * Opens `uri` as a link activated by the user (a Ctrl+click, or a hint chosen by key): opened, asked about, or
 * refused, as `activateLink` decides for a click.
 */
async function openLink(uri: string, using: LinkActions = actions): Promise<void> {
  const verdict = linkVerdict(uri);
  if (!verdict) {
    log.warn('link', 'A link that is not a URL was not opened');
    using.notice('Not opened: not a link');
    return;
  }
  if (verdict.kind === 'refuse') {
    log.warn('link', `A ${verdict.scheme}: link was refused`);
    using.notice(verdict.scheme.length === 1 ? "Not opened: a drive's path, not a link" : `Not opened: ${verdict.scheme}: links are never opened`);
    return;
  }
  try {
    if (verdict.kind === 'ask') {
      const checked = await using.check(verdict.url);
      if (checked.verdict === 'refuse') {
        using.notice(refusalNotice(checked.why));
        return;
      }
      if (!(await using.confirm(checked.shown, checked.scheme, checked.folder, checked.handler ?? null))) return;
      await using.open(verdict.url, true, checked.shown);
      return;
    }
    await using.open(verdict.url, false);
  } catch (err) {
    log.warn('link', `Could not open a ${verdict.scheme}: link:`, err);
    using.notice(`Not opened: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Where each terminal's refused links are said (setLinkNotice). */
const notices = new WeakMap<Terminal, (text: string) => void>();

/** Where `terminal`'s refused links say why: its pane's strip (split-view-leaf.ts). */
export function setLinkNotice(terminal: Terminal, notice: (text: string) => void): void {
  notices.set(terminal, notice);
}

/** Activates a link in `terminal`, its failures logged (xterm's handlers return nothing). */
function activateIn(terminal: Terminal | undefined, e: MouseEvent, uri: string): void {
  const notice = terminal ? notices.get(terminal) : undefined;
  activateLink(e, uri, notice ? { ...actions, notice } : actions).catch((err) => log.warn('link', 'A link was not handled:', err));
}

/** Opens `uri` as chosen in `terminal` by key (hints.ts), its refusals said in its pane. */
export function openLinkIn(terminal: Terminal, uri: string): void {
  const notice = notices.get(terminal);
  openLink(uri, notice ? { ...actions, notice } : actions).catch((err) => log.warn('link', 'A link was not handled:', err));
}

function activate(e: MouseEvent, uri: string): void {
  activateIn(undefined, e, uri);
}

/**
 * The address a link opens, as the tooltip shows it: normalized (hidden characters out) and printed by the URL
 * parser (a punycode host, non-ASCII percent-encoded), so no bidi control can reorder what is read. The link
 * itself where it is not a URL. @internal Exported for its tests.
 */
export function shownAddress(uri: string): string {
  const text = normalizeLink(uri);
  try {
    return new URL(text).href;
  } catch {
    return text;
  }
}

/**
 * An OSC 8 link's address, shown while the pointer is over it when its text is something else (the text can
 * name one address and the link be another): as the hovered element's tooltip, as Termpaper's own buttons have.
 */
function hover(e: MouseEvent, uri: string, range: { start: { x: number; y: number }; end: { x: number; y: number } }, terminal?: Terminal): void {
  const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('.xterm-screen') : null;
  if (!el) return;
  let label = '';
  const buffer = terminal?.buffer.active;
  if (buffer && range.start.y === range.end.y) label = buffer.getLine(range.start.y - 1)?.translateToString(true, range.start.x - 1, range.end.x) ?? '';
  const address = shownAddress(uri);
  if (shownAddress(label) !== address) el.title = address;
}

function leave(e: MouseEvent): void {
  const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('.xterm-screen') : null;
  el?.removeAttribute('title');
}

/** xterm's handler for OSC 8 links (its `linkHandler` option): every scheme comes here, to be judged. */
function oscHandler(terminal?: Terminal): ILinkHandler {
  return { activate: terminal ? (e, uri) => activateIn(terminal, e, uri) : activate, hover: (e, uri, range) => hover(e, uri, range, terminal), leave, allowNonHttpProtocols: true };
}

/** xterm's OSC 8 handler without a terminal (no label read): its tests'. @internal Exported for its tests. */
export const oscLinkHandler: ILinkHandler = oscHandler();

let pressesNoted = false;

/** A terminal's links, both kinds, through `activateLink`: the web links found in its text, and OSC 8's. */
export function attachLinks(terminal: Terminal): void {
  if (!pressesNoted && typeof document !== 'undefined') {
    pressesNoted = true;
    document.addEventListener('mousedown', notePress, true);
  }
  terminal.options.linkHandler = oscHandler(terminal);
  terminal.loadAddon(new WebLinksAddon((e, uri) => activateIn(terminal, e, uri)));
}
