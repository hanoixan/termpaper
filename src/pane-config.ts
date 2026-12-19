/**
 * Per-pane settings, opened from the pane's gear or its menu: the shell, the
 * folder to start in and a command to run at start. They slide in from the
 * pane's right, under its bar, as Settings does from the window's, with its
 * header (the title, and × to close them). A shell chosen here
 * replaces the running one at once, after a warning that the pane's programs
 * end and its history is cleared (the pane's own shell chosen: restarted, its
 * history kept). Folder and command apply when the pane next starts (a
 * restore, a preset, or a shell chosen here).
 *
 * Its sections (Shell, Background) are named in a table of contents at its left (settings-toc.ts). Its
 * Background section is Settings' background for this pane alone (pane-backdrop.ts): the type, the image or
 * the page's address, the page's settings, its network access, the opacity and screen space, each "Use the
 * window's" until set here, and applied at once. The page's address has Settings' Browse... beside it.
 * Over the image and the page, arrows to the previous and next file in its folder (background-files.ts):
 * the pane's own from then on.
 */

import { isExperimentalEnabled } from './experimental';
import { setSshOption } from './ssh/ssh-pane';
import { optionsOf, PageOptionsArea, withOptions } from './background-options';
import { FileArrows } from './background-files';
import { listShells, pickerEntries, pickShell } from './shell-picker';
import type { ShellInfo } from './shell-picker';
import type { PaneMeta } from './session';
import { warnWith } from './log';
import { fieldMenuShown, hideFieldMenu, inFieldMenu } from './context-menu';
import { invoke } from './invoke';
import { getSettings } from './settings';
import { wireSlider } from './slider';
import type { PaneBackground } from './layout';
import { SettingsToc } from './settings-toc';
import { KeyNav } from './settings-keynav';

let open: HTMLElement | null = null;
/** The open panel's close, as Escape closes it (the pane's terminal takes the keyboard back). */
let closeOpen: (() => void) | null = null;

/**
 * How long Pane Settings take to slide in and out: the Settings panel's (settings.css, dialogs.css: 0.2 s,
 * ease).
 * @internal Exported for its tests.
 */
export const PANEL_SLIDE_MS = 200;

/** Panels sliding out: gone once their slide ends (or a little after, should no transition end come). */
const closing = new Set<HTMLElement>();

/**
 * Close the panel shown: it slides out to the pane's right, as the Settings panel does to the window's, and
 * goes; one still sliding out goes at once when another opens.
 */
function closePaneConfig(): void {
  for (const panel of closing) panel.remove();
  closing.clear();
  const panel = open;
  open = null;
  closeOpen = null;
  if (!panel) return;
  closing.add(panel);
  panel.classList.remove('pane-config-open');
  panel.classList.add('pane-config-closing');
  const gone = () => {
    clearTimeout(late);
    closing.delete(panel);
    panel.remove();
  };
  const late = setTimeout(gone, PANEL_SLIDE_MS + 100);
  panel.addEventListener('transitionend', (e) => { if (e.target === panel) gone(); });
}

/**
 * The pane settings shown in `container` take the keyboard again (their first control), as the Open Pane
 * Settings key does while they show: true when they were shown there.
 */
export function focusPaneConfigIn(container: HTMLElement): boolean {
  if (!open || !container.contains(open) || closing.has(open)) return false;
  open.querySelector<HTMLElement>('select, input, button:not(.settings-close):not(.settings-toc-item)')?.focus({ preventScroll: true });
  return true;
}

/** Closes the pane settings shown in `container`, as Escape does; whether they were shown there (the pane's gear toggles them). */
export function closePaneConfigIn(container: HTMLElement): boolean {
  if (!open || !closeOpen || !container.contains(open)) return false;
  closeOpen();
  return true;
}

/** A pane, as its settings see it: what it starts with, where the panel shows, and its terminal (back to it after). */
type ConfiguredPane = PaneMeta & { container: HTMLElement; terminal: { focus(): void } };

/** What the panel can do to the pane. */
interface PaneConfigActions {
  /**
   * Start `shellPath` in the pane in place of its shell, its history kept or cleared (SplitViewTree.restartPane):
   * the new pane, or null if it did not start (the pane keeps its shell).
   */
  restart(shellPath: string | null, keepHistory: boolean): Promise<unknown>;
  /** The pane's own background (pane-backdrop.ts), or null: the window's. */
  background(): PaneBackground | null;
  /** The pane's own background from now on (null: the window's), applied at once. */
  setBackground(own: PaneBackground | null): void;
}

/** Each background field's setting, under `background` in the pane's layout (PaneBackground). */
const BACKGROUND_KEYS = {
  type: 'type', image: 'imagePath', page: 'pageUrl', network: 'pageNetwork', opacity: 'opacity', screen: 'screenSpace',
} as const satisfies Record<string, keyof PaneBackground>;

/** What each background field says while it is the window's. */
const WINDOWS = 'Use the window\'s';

/** A file's name, from its full path. */
const fileName = (path: string) => path.replace(/\\/g, '/').split('/').pop() || path;

/**
 * One of Pane Settings' sections (settings-order.md), in `body` (its scroll view): a box with its heading,
 * named in the table of contents `toc`; its settings go in the box returned.
 */
function addGroup(body: HTMLElement, toc: SettingsToc, id: string, title: string): HTMLElement {
  const group = document.createElement('div');
  group.className = 'pane-config-group';
  group.dataset.section = id;
  const heading = document.createElement('div');
  heading.className = 'pane-config-section';
  heading.textContent = title;
  group.appendChild(heading);
  body.appendChild(group);
  toc.add(id, title, group);
  return group;
}

/**
 * Pane settings' Background, in `panel` (its section): each field the pane's own once set, the window's
 * ("Use the window's") until then; a change applies at once (`actions.setBackground`).
 */
function addBackground(panel: HTMLElement, actions: PaneConfigActions): void {
  const own: PaneBackground = { ...(actions.background() ?? {}) };

  const rows: Record<'type' | 'image' | 'page' | 'network' | 'opacity' | 'screen', HTMLElement> = {} as never;
  /** A field's row, under its label; with `arrows` at the label's right (a box, not a label: a click on the label's text is no arrow's). */
  const row = (key: keyof typeof rows, label: string, control: HTMLElement, arrows?: FileArrows) => {
    const el = document.createElement(arrows ? 'div' : 'label');
    el.className = 'pane-config-row';
    el.dataset.background = key;
    el.dataset.key = `background.${BACKGROUND_KEYS[key]}`;
    const text = document.createElement('span');
    text.textContent = label;
    if (arrows) {
      const head = document.createElement('div');
      head.className = 'pane-config-head';
      head.append(text, arrows.element);
      el.append(head, control);
    } else {
      el.append(text, control);
    }
    panel.appendChild(el);
    rows[key] = el;
  };
  const set = <K extends keyof PaneBackground>(key: K, value: PaneBackground[K] | undefined) => {
    if (value === undefined) delete own[key];
    else own[key] = value;
    actions.setBackground(Object.keys(own).length > 0 ? { ...own } : null);
    refresh();
  };
  /** A list of the window's choice and the pane's own ones. */
  const choice = (key: 'type' | 'pageNetwork' | 'screenSpace', options: [string, string][], toValue: (v: string) => PaneBackground[typeof key]) => {
    const select = document.createElement('select');
    select.className = 'pane-config-select';
    const all: [string, string][] = [['', WINDOWS], ...options];
    for (const [value, label] of all) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    }
    const now = own[key];
    select.value = now === undefined ? '' : typeof now === 'boolean' ? (now ? 'on' : 'off') : now;
    select.addEventListener('change', () => set(key, select.value ? toValue(select.value) : undefined));
    return select;
  };
  const onOff = (v: string) => v === 'on';

  row('type', 'Background type', choice('type', [['image', 'Image'], ['webpage', 'Webpage'], ['none', 'None (the color alone)']], (v) => v as PaneBackground['type']));

  // The image: its file's name, ... to pick one, x for the window's again.
  const imageRow = document.createElement('div');
  imageRow.className = 'pane-config-file';
  const imageName = document.createElement('span');
  imageName.className = 'pane-config-filename';
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.className = 'pane-config-button pane-config-pick';
  pick.textContent = '...';
  pick.addEventListener('click', () => {
    invoke<string | null>('pick_image_file').then((path) => { if (path) set('imagePath', path); }).catch(warnWith('pane', 'Could not pick an image:'));
  });
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'pane-config-button pane-config-clear';
  clear.textContent = '\u00d7';
  clear.addEventListener('click', () => set('imagePath', undefined));
  imageRow.append(imageName, pick, clear);
  const imageArrows = new FileArrows('image', (path) => set('imagePath', path));
  row('image', 'Background image', imageRow, imageArrows);

  // The page's address, taken as it is committed (Enter, or leaving the field): each change loads it again.
  const page = document.createElement('input');
  page.type = 'text';
  page.spellcheck = false;
  page.placeholder = WINDOWS;
  page.value = own.pageUrl ?? '';
  page.setAttribute('aria-label', 'Background webpage');
  page.addEventListener('change', () => set('pageUrl', page.value.trim() || undefined));
  /** A page the arrows or Browse... gave: the pane's own from now on (the window's is left as it is). */
  const ownPage = (url: string) => {
    page.value = url;
    set('pageUrl', url);
  };
  // Browse...: Settings' (background_page.rs `pick_background_page`), a file dialog that opens in the folder of
  // the backgrounds installed with Termpaper, the page picked as its file:// address.
  const browse = document.createElement('button');
  browse.type = 'button';
  browse.className = 'pane-config-button pane-config-browse';
  browse.textContent = 'Browse…';
  browse.addEventListener('click', () => {
    invoke<string | null>('pick_background_page').then((url) => { if (url) ownPage(url); }).catch(warnWith('pane', 'Could not pick a background page:'));
  });
  const pageRow = document.createElement('div');
  pageRow.className = 'pane-config-file';
  pageRow.append(page, browse);
  // From the pane's page, or the window's while it has none: the one the arrows reach becomes the pane's.
  const pageArrows = new FileArrows('webpage', ownPage);
  row('page', 'Background webpage', pageRow, pageArrows);

  // The page's quality and its own settings, the pane's over the window's (background-options.ts).
  const options = new PageOptionsArea(
    (address, change) => {
      const map = withOptions(own.pageOptions, address, change);
      set('pageOptions', Object.keys(map).length ? map : undefined);
    },
    (address) => optionsOf(own.pageOptions, address),
    (address) => optionsOf(getSettings().backgroundPageOptions, address),
    'settings-page-options pane-config-page-options',
  );
  options.element.dataset.background = 'options';
  options.element.dataset.key = 'background.pageOptions';
  panel.appendChild(options.element);

  row('network', 'Background has network access', choice('pageNetwork', [['on', 'On'], ['off', 'Off']], onOff));

  // The opacity: Termpaper's slider; a double click gives the window's back.
  const opacityLabel = document.createElement('span');
  const opacity = document.createElement('input');
  opacity.type = 'range';
  opacity.min = '0';
  opacity.max = '100';
  opacity.step = '1';
  opacity.className = 'settings-slider pane-config-opacity';
  opacity.addEventListener('input', () => set('opacity', Number(opacity.value)));
  wireSlider(opacity, () => set('opacity', undefined));
  const opacityBox = document.createElement('div');
  opacityBox.className = 'pane-config-slider';
  opacityBox.append(opacityLabel, opacity);
  row('opacity', 'Background opacity', opacityBox);

  row('screen', 'Screen space', choice('screenSpace', [['on', 'On'], ['off', 'Off']], onOff));

  /** What each field shows, and which show for the type the pane has. */
  function refresh(): void {
    const window = getSettings();
    imageName.textContent = own.imagePath ? fileName(own.imagePath) : `${WINDOWS}${window.backgroundImagePath ? ` (${fileName(window.backgroundImagePath)})` : ''}`;
    imageName.classList.toggle('pane-config-own', !!own.imagePath);
    clear.disabled = !own.imagePath;
    imageArrows.show(own.imagePath ?? window.backgroundImagePath);
    pageArrows.show(own.pageUrl ?? window.backgroundPageUrl);
    const value = own.opacity ?? window.backgroundImageOpacity;
    if (document.activeElement !== opacity) opacity.value = String(value);
    opacityLabel.textContent = own.opacity === undefined ? `${WINDOWS} (${value}%)` : `${value}%`;
    const type = own.type ?? window.backgroundType;
    rows.image.hidden = type !== 'image';
    rows.page.hidden = type !== 'webpage';
    rows.network.hidden = type !== 'webpage';
    options.element.hidden = type !== 'webpage';
    options.show(type === 'webpage' ? own.pageUrl ?? window.backgroundPageUrl : '');
    rows.opacity.hidden = type === 'none';
    rows.screen.hidden = type === 'none';
  }
  refresh();
}

/**
 * What a switch carries to the new shell, said in its warning: the pane's starting folder and initial
 * command, those set (null when neither is: no more is said).
 */
function carriedWarning(startCwd: string | null, initialCommand: string | null): string | null {
  const parts = [
    ...(startCwd ? [`starting folder (${startCwd})`] : []),
    ...(initialCommand ? [`initial command (${initialCommand})`] : []),
  ];
  if (parts.length === 0) return null;
  const them = parts.length > 1 ? 'them' : 'it';
  return `This pane's ${parts.join(' and ')} will be used by the new shell, which may not understand ${them} as the old one did: clear ${them} first if ${them === 'them' ? 'they are' : 'it is'} not meant for it.`;
}

/**
 * The warning before the pane's shell is replaced, in `panel`: `confirm` to go on, Cancel (or Esc) to
 * leave the shell as it is; `carried`, what the new shell is given too (`carriedWarning`). Resolves
 * with the answer.
 */
function askToReplace(panel: HTMLElement, title: string, text: string, confirm: string, carried: string | null = null): Promise<boolean> {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'pane-config-confirm';
    box.setAttribute('role', 'alertdialog');
    const heading = document.createElement('div');
    heading.className = 'pane-config-confirm-title';
    heading.textContent = title;
    const body = document.createElement('div');
    body.className = 'pane-config-confirm-text';
    body.textContent = text;
    const more = carried === null ? [] : [Object.assign(document.createElement('div'), { className: 'pane-config-confirm-text pane-config-confirm-carried', textContent: carried })];
    const buttons = document.createElement('div');
    buttons.className = 'pane-config-confirm-buttons';
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'pane-config-button';
    yes.textContent = confirm;
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'pane-config-button';
    no.textContent = 'Cancel';
    buttons.append(yes, no);
    box.append(heading, body, ...more, buttons);
    const answer = (go: boolean) => {
      box.remove();
      resolve(go);
    };
    yes.addEventListener('click', () => answer(true));
    no.addEventListener('click', () => answer(false));
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      // The warning's: Pane settings stay open.
      e.preventDefault();
      e.stopPropagation();
      answer(false);
    });
    panel.appendChild(box);
    // Cancel has the keyboard: Enter at once leaves the pane as it is.
    no.focus({ preventScroll: true });
  });
}

export async function openPaneConfig(leaf: ConfiguredPane, actions: PaneConfigActions): Promise<void> {
  closePaneConfig();
  const panel = document.createElement('div');
  panel.className = 'pane-config';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Pane settings');
  open = panel;

  // Its header, as the Settings panel's: the title, and × to close it.
  const header = document.createElement('div');
  header.className = 'settings-header pane-config-header';
  const title = document.createElement('span');
  title.className = 'settings-title pane-config-title';
  title.textContent = 'Pane settings';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'pane-config-close';
  close.textContent = '×';
  close.title = 'Close';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => finish());
  header.append(title, close);
  const body = document.createElement('div');
  body.className = 'pane-config-body';
  // Its table of contents (settings-toc.ts) at the left of its settings.
  const toc = new SettingsToc(body, 'pane-config-toc');
  const main = document.createElement('div');
  main.className = 'pane-config-main';
  main.append(toc.element, body);
  panel.append(header, main);

  // The sections, in the owner's order (settings-order.md).
  const shellGroup = addGroup(body, toc, 'shell', 'Shell');
  const row = (key: string, label: string, control: HTMLElement) => {
    const el = document.createElement('label');
    el.className = 'pane-config-row';
    el.dataset.key = key;
    const text = document.createElement('span');
    text.textContent = label;
    el.append(text, control);
    shellGroup.appendChild(el);
  };

  // The shell: Termpaper's own list (any shell may be chosen, the pane's own included, to restart it).
  const shells = await listShells();
  // Closed, or another pane's opened, while the shells were listed: this one is not shown.
  if (open !== panel) return;
  const current = (): ShellInfo | undefined => {
    const { entries, selected } = pickerEntries(shells, leaf.shellPath);
    return entries[selected];
  };
  const shell = document.createElement('button');
  shell.type = 'button';
  shell.className = 'pane-config-shell';
  shell.textContent = current()?.name ?? 'Default';
  shell.addEventListener('click', () => { chooseShell().catch(warnWith('pane', 'Could not change the pane\'s shell:')); });
  row('shell', 'Shell', shell);

  const text = (value: string | null, placeholder: string, set: (v: string | null) => void) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    input.value = value ?? '';
    input.placeholder = placeholder;
    input.addEventListener('change', () => {
      set(input.value.trim() || null);
    });
    return input;
  };
  row('startCwd', 'Starting folder', text(leaf.startCwd, 'Last folder, else default', (v) => { leaf.startCwd = v; }));
  row('initialCommand', 'Initial command', text(leaf.initialCommand, 'None', (v) => { leaf.initialCommand = v; }));

  // An SSH host's options (experimental: ssh/ssh-pane.ts), kept in the user's shells file for every pane
  // of the host, from its next connection.
  const host = current();
  if (host?.sshHost && isExperimentalEnabled('sshHosts')) {
    const check = (key: 'sshMarks' | 'sshTmux', on: boolean) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = on;
      box.addEventListener('change', () => { setSshOption(host, key, box.checked).catch(warnWith('ssh', 'Could not keep the option:')); });
      return box;
    };
    row('sshMarks', 'Prompt marks over ssh', check('sshMarks', host.sshMarks === true));
    row('sshTmux', 'tmux session per pane', check('sshTmux', host.sshTmux === true));
  }

  const note = document.createElement('div');
  note.className = 'pane-config-note';
  note.textContent = 'Starting folder and initial command apply the next time this pane starts.';
  shellGroup.appendChild(note);

  addBackground(addGroup(body, toc, 'background', 'Background'), actions);
  toc.refresh();
  // The keys between its controls, and a field's selection and typing (settings-keynav.ts), as Settings has them.
  // Its document listeners go with the panel (`finish`).
  const navListening = new AbortController();
  const nav = new KeyNav({ root: panel, toc, view: body }, navListening.signal);

  /** The shell list, then the warning; on yes, the chosen shell replaces the pane's. */
  async function chooseShell(): Promise<void> {
    const was = current();
    const choice = await pickShell(panel, shells, leaf.shellPath, 'Shell');
    if (!choice || open !== panel) {
      shell.focus({ preventScroll: true });
      return;
    }
    const same = was !== undefined && choice.path === was.path;
    const go = same
      ? await askToReplace(panel, `Restart ${choice.name}?`, 'Running programs in this pane end. Its history is kept.', 'Restart')
      : await askToReplace(panel, `Switch to ${choice.name}?`, 'Running programs in this pane end, and its history is cleared.', 'Switch',
        carriedWarning(leaf.startCwd, leaf.initialCommand));
    if (!go || open !== panel) {
      shell.focus({ preventScroll: true });
      return;
    }
    finish(false);
    // Not started (the shell failed, or a restart is under way): the pane takes the keyboard back.
    if (!(await actions.restart(choice.path, same))) leaf.terminal.focus();
  }

  /** Close the panel; the pane's terminal takes the keyboard back unless `refocus` is false (its shell is being replaced). */
  function finish(refocus = true): void {
    // A field still being edited commits its value.
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.removeEventListener('mousedown', onOutside, true);
    leaf.container.removeEventListener('scroll', keepUnscrolled);
    navListening.abort();
    closePaneConfig();
    if (refocus) requestAnimationFrame(() => leaf.terminal.focus());
  }
  /** The pane never scrolls under the panel, whatever brings it into view: it lies over the pane, moving nothing. */
  function keepUnscrolled(): void {
    if (leaf.container.scrollLeft !== 0) leaf.container.scrollLeft = 0;
    if (leaf.container.scrollTop !== 0) leaf.container.scrollTop = 0;
  }
  function onOutside(e: MouseEvent): void {
    // Its fields' menu (context-menu.ts) is its own, though drawn on the page's body.
    if (panel.contains(e.target as Node) || inFieldMenu(e.target)) return;
    // The pane's own gear: its click closes the panel (closePaneConfigIn), rather than closing and opening it.
    if (e.target instanceof Element && e.target.closest('.pane-header-gear') && leaf.container.contains(e.target)) return;
    finish();
  }

  panel.addEventListener('keydown', (e) => {
    e.stopPropagation();
    // Esc with a field's menu open closes the menu alone.
    if (e.key === 'Escape' && fieldMenuShown()) {
      e.preventDefault();
      hideFieldMenu();
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    // A field being typed in goes back to its selection; else Esc closes the panel.
    if (!nav.escape()) finish();
  });
  panel.addEventListener('keyup', (e) => e.stopPropagation());

  // Under the pane's bar, along the pane's right side, from which it slides in (`pane-config-open`).
  const bar = leaf.container.querySelector<HTMLElement>(':scope > .pane-header');
  panel.style.setProperty('--tp-pane-config-top', `${bar?.offsetHeight ?? 0}px`);
  leaf.container.appendChild(panel);
  leaf.container.addEventListener('scroll', keepUnscrolled);
  void panel.offsetWidth;
  panel.classList.add('pane-config-open');
  closeOpen = () => finish();
  document.addEventListener('mousedown', onOutside, true);
  // Without a scroll: the panel starts off the pane's right edge, and a focus that scrolled it into view
  // would scroll the pane's (hidden) overflow, its contents pushed left until the slide ended.
  shell.focus({ preventScroll: true });
}

/** A box as getBoundingClientRect gives it. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
}

/**
 * The slide-in's width (dialogs.css), or the pane's where it is narrower: its settings' 272 px and its table
 * of contents' 98.
 * @internal Exported for its tests.
 */
export const PANEL_PX = 370;

/**
 * Whether Pane Settings (`panel`'s box) lie as they slide in to in `pane`: along its right side, from the
 * bottom of its bar (`barBottom`) to the pane's bottom, PANEL_PX wide or the pane's width, within a pixel.
 * @internal Exported for the scenes and the dev harness.
 */
export function slidIn(panel: Box, pane: Box, barBottom: number): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  return near(panel.right, pane.right) && near(panel.top, barBottom) && near(panel.bottom, pane.bottom)
    && near(panel.width, Math.min(PANEL_PX, pane.width));
}
