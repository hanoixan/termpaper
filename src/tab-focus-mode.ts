/**
 * Tab focus mode: Alt+Up past a tab's top pane gives the keyboard to the tab
 * bar. Alt+Left and Alt+Right move along the tabs (switching to each) and on
 * to the + (new tab) and [+] (new window) buttons; Enter on a button opens
 * its shell list, where the arrows and Enter choose and Escape closes it;
 * Alt+Down, or a pane taking the keyboard, goes back to the panes.
 */
import { bindings } from './key-bindings';
import { BAR_KEYS_EVENT } from './full-screen';

export type NewButtonMode = 'tab' | 'window';

/**
 * Point the shared shell dropdown at the + (new tab) or [+] (new window)
 * button: it opens under that button, and its items act on `data-mode`.
 */
export function setNewDropdownMode(mode: NewButtonMode): void {
  const dropdown = document.getElementById('titlebar-new-dropdown');
  const button = document.getElementById(mode === 'tab' ? 'titlebar-new-tab' : 'titlebar-new-window');
  if (!dropdown || !button) return;
  dropdown.dataset.mode = mode;
  dropdown.style.left = `${button.offsetLeft}px`;
}

/** What the mode needs of the window's tabs. */
interface TabFocusHost {
  readonly tabBar: HTMLElement;
  activeTab(): string | null;
  switchTab(tabId: string): void;
  tabElementOf(tabId: string): HTMLElement | null;
  /** Opens the list of + or [+] as a native menu, answering true; false where the HTML list is the one to open. */
  openNativeNew?(mode: NewButtonMode): boolean;
  /** The active tab's focused pane: its highlight, and the terminal that has (or gets back) the keyboard. */
  activePane(): { clearFocusHighlight(): void; terminal: { focus(): void; textarea?: HTMLTextAreaElement } | null } | null;
}

export class TabFocusMode {
  private active = false;
  /** The mode's keys, listened to on the document while it lasts. */
  private keys: AbortController | null = null;
  /** Which new-tab/new-window button has the keyboard. */
  private newButtonFocused: NewButtonMode | null = null;
  private dropdownOpen = false;
  private dropdownSelectedIndex = -1;
  private newTabBtn = document.getElementById('titlebar-new-tab');
  private newWindowBtn = document.getElementById('titlebar-new-window');
  private newTabDropdown = document.getElementById('titlebar-new-dropdown');

  constructor(private host: TabFocusHost) {}

  get isActive(): boolean {
    return this.active;
  }

  enter(): void {
    if (this.active) return;
    this.active = true;
    const pane = this.host.activePane();

    // Clear pane/iframe focus highlight
    pane?.clearFocusHighlight();

    // Blur the active terminal so keystrokes don't go to the shell
    pane?.terminal?.textarea?.blur();

    // Add visual indicator to active tab
    this.markTab(this.host.activeTab());

    this.keys = new AbortController();
    document.addEventListener('keydown', (e) => this.onKey(e), { capture: true, signal: this.keys.signal });
    // A bar hidden in full screen mode shows while the keyboard is in it (full-screen.ts).
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: true }));
  }

  exit(): void {
    if (!this.active) return;
    this.active = false;
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: false }));

    this.unmarkTabs();

    // Clean up new-tab/new-window button and dropdown state
    this.focusNewButton(null);
    this.closeDropdown();

    this.keys?.abort();
    this.keys = null;

    // On the next frame: the key that ended the mode is still being dispatched.
    const terminal = this.host.activePane()?.terminal;
    if (terminal) requestAnimationFrame(() => terminal.focus());
  }

  private onKey(e: KeyboardEvent): void {
    if (e.type !== 'keydown') return;

    // Dropdown navigation mode (no Alt needed)
    if (this.dropdownOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        this.navigateDropdown(e.key === 'ArrowDown' ? 1 : -1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.selectDropdownItem();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeDropdown();
      }
      return;
    }

    // Enter on + or [+] button (no Alt needed)
    if (e.key === 'Enter' && this.newButtonFocused) {
      e.preventDefault();
      e.stopPropagation();
      this.openDropdown(this.newButtonFocused);
      return;
    }

    // Along the tabs and the + buttons, and back down to the panes: the pane keys as bound (Settings >
    // Keyboard; Alt with an arrow by default), and the plain arrows too.
    const keys = bindings();
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const left = keys.matches('focusLeft', e) || (plain && e.key === 'ArrowLeft');
    const right = keys.matches('focusRight', e) || (plain && e.key === 'ArrowRight');
    const down = keys.matches('focusDown', e) || (plain && e.key === 'ArrowDown') || e.key === 'Escape';
    if (left || right) {
      e.preventDefault();
      e.stopPropagation();
      this.moveAlongBar(right ? 1 : -1);
    } else if (down) {
      e.preventDefault();
      e.stopPropagation();
      this.exit();
    }
  }

  /** Alt+Right (1) or Alt+Left (-1): the next tab, or from the last tab on to + and [+], and back. */
  private moveAlongBar(delta: 1 | -1): void {
    if (this.newButtonFocused === 'window') {
      // ArrowLeft from [+] → +; ArrowRight is a no-op
      if (delta < 0) this.focusNewButton('tab');
    } else if (this.newButtonFocused === 'tab') {
      if (delta > 0) {
        this.focusNewButton('window');
      } else {
        // Move from + button back to last tab
        this.focusNewButton(null);
        const tabEls = this.tabEls();
        const lastId = tabEls[tabEls.length - 1]?.dataset.tabId;
        if (lastId) {
          this.host.switchTab(lastId);
          this.markTab(lastId);
        }
      }
    } else if (delta > 0 && this.tabEls().findIndex((el) => el.dataset.tabId === this.host.activeTab()) === this.tabEls().length - 1) {
      // On the last tab: on to the + button
      this.unmarkTabs();
      this.focusNewButton('tab');
    } else {
      this.switchToAdjacentTab(delta);
    }
  }

  private tabEls(): HTMLElement[] {
    return Array.from(this.host.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab'));
  }

  private markTab(tabId: string | null): void {
    if (tabId) this.host.tabElementOf(tabId)?.classList.add('tab-focused');
  }

  private unmarkTabs(): void {
    this.host.tabBar.querySelectorAll('.tab-focused').forEach((el) => el.classList.remove('tab-focused'));
  }

  private switchToAdjacentTab(delta: number): void {
    const tabEls = this.tabEls();
    const currentIdx = tabEls.findIndex((el) => el.dataset.tabId === this.host.activeTab());
    const newTabId = tabEls[currentIdx + delta]?.dataset.tabId;
    if (!newTabId) return;

    // Remove focus class from old tab, switch, add to new
    this.unmarkTabs();
    this.host.switchTab(newTabId);
    this.markTab(newTabId);
  }

  private focusNewButton(which: NewButtonMode | null): void {
    this.newButtonFocused = which;
    this.newTabBtn?.classList.toggle('tab-focused', which === 'tab');
    this.newWindowBtn?.classList.toggle('tab-focused', which === 'window');
  }

  private openDropdown(mode: NewButtonMode): void {
    // A native menu (macOS's full screen) has the system's keyboard: the mode ends as after a choice.
    if (this.host.openNativeNew?.(mode)) {
      this.exit();
      return;
    }
    if (!this.newTabDropdown) return;
    setNewDropdownMode(mode);
    this.newTabDropdown.classList.add('open');
    this.dropdownOpen = true;
    this.dropdownSelectedIndex = 0;
    this.updateDropdownHighlight();
  }

  private closeDropdown(): void {
    if (!this.newTabDropdown) return;
    this.newTabDropdown.classList.remove('open');
    this.dropdownOpen = false;
    this.dropdownSelectedIndex = -1;
    this.newTabDropdown.querySelectorAll('.dropdown-item-focused').forEach((el) => el.classList.remove('dropdown-item-focused'));
  }

  /** Dropdown items shown for the current mode (presets show only for a new window). */
  private visibleDropdownItems(): HTMLElement[] {
    if (!this.newTabDropdown) return [];
    return Array.from(this.newTabDropdown.querySelectorAll<HTMLElement>('.dropdown-item'))
      .filter((el) => el.getClientRects().length > 0);
  }

  private navigateDropdown(delta: number): void {
    if (!this.newTabDropdown) return;
    const items = this.visibleDropdownItems();
    if (items.length === 0) return;
    this.dropdownSelectedIndex += delta;
    if (this.dropdownSelectedIndex < 0) this.dropdownSelectedIndex = items.length - 1;
    if (this.dropdownSelectedIndex >= items.length) this.dropdownSelectedIndex = 0;
    this.updateDropdownHighlight();
  }

  private updateDropdownHighlight(): void {
    if (!this.newTabDropdown) return;
    const items = this.visibleDropdownItems();
    this.newTabDropdown.querySelectorAll('.dropdown-item-focused').forEach((el) => el.classList.remove('dropdown-item-focused'));
    items.forEach((el, i) => {
      el.classList.toggle('dropdown-item-focused', i === this.dropdownSelectedIndex);
    });
  }

  private selectDropdownItem(): void {
    if (!this.newTabDropdown) return;
    const items = this.visibleDropdownItems();
    const selected = items[this.dropdownSelectedIndex];
    if (selected) {
      selected.click();
    }
    this.closeDropdown();
    this.exit();
  }
}
