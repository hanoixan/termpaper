/**
 * Termpaper's question before it opens a link whose scheme it does not open at once (links.ts): a dialog over
 * the window, in the window set manager's look, with the link (for a file: link, the real path it resolves
 * to), its scheme, Open and Cancel. Cancel has the keyboard, so an Enter typed on is no Open; Escape and a
 * press outside the dialog cancel too. One question at a time: a new one cancels the one before. The keyboard
 * goes back where it was when it closes.
 */

/** The question showing now: its answer, given when it goes. */
let showing: { overlay: HTMLElement; answer: (open: boolean) => void } | null = null;

/**
 * Asks whether to open `url` (scheme `scheme`, without its colon; a file: link's path, a folder's with
 * `folder`), naming the program that opens it when the system named one (`handler`): true for Open.
 */
export function confirmLink(url: string, scheme: string, folder = false, handler: string | null = null): Promise<boolean> {
  showing?.answer(false);
  return new Promise<boolean>((resolve) => {
    const active = document.activeElement;
    const returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
    const overlay = document.createElement('div');
    overlay.className = 'wsm-overlay link-confirm-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'wsm-dialog link-confirm';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-label', 'Open link');
    dialog.tabIndex = -1;

    const head = document.createElement('div');
    head.className = 'wsm-head';
    const title = document.createElement('span');
    title.className = 'wsm-title';
    title.textContent = 'Open Link';
    head.appendChild(title);

    const text = document.createElement('div');
    text.className = 'wsm-text';
    text.textContent = scheme !== 'file' ? `Open this ${scheme}: link with the program your system opens it with?`
      : folder ? 'Open this folder?' : 'Open this file with the program your system opens it with?';
    const link = document.createElement('div');
    link.className = 'link-confirm-url';
    link.textContent = url;
    const kind = document.createElement('div');
    kind.className = 'link-confirm-scheme';
    kind.textContent = `Scheme: ${scheme}:`;
    const opens = document.createElement('div');
    opens.className = 'link-confirm-handler';
    opens.textContent = handler ? `Opens with: ${handler}` : '';
    opens.hidden = !handler;

    const buttons = document.createElement('div');
    buttons.className = 'wsm-buttons';
    const button = (label: string, cls: string, open: boolean) => {
      const b = document.createElement('button');
      b.className = `wsm-button ${cls}`;
      b.textContent = label;
      b.addEventListener('click', () => answer(open));
      return b;
    };
    const open = button('Open', 'link-confirm-open', true);
    const cancel = button('Cancel', 'link-confirm-cancel', false);
    buttons.append(open, cancel);
    dialog.append(head, text, link, kind, opens, buttons);
    overlay.appendChild(dialog);

    const answer = (yes: boolean) => {
      if (showing?.overlay !== overlay) return;
      showing = null;
      overlay.remove();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      resolve(yes);
    };
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) answer(false);
    });
    // The question's keys are its own: none reaches the pane or the app's shortcuts.
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      answer(false);
    });
    overlay.addEventListener('keyup', (e) => e.stopPropagation());
    showing = { overlay, answer };
    document.body.appendChild(overlay);
    cancel.focus({ preventScroll: true });
  });
}
