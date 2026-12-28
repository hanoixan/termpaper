/**
 * The bar at the top of a pane, under its pane bar, for Settings' Allow Page Content (protocol/content-mode.ts):
 * under Ask First the consent bar asks whether a program may show content there (RFC 6.7), once each time a
 * program runs; under Ignore the same place says the content was not shown, once each time a program runs,
 * until dismissed. Either takes its own room above the terminal (the pane's rows shrink to make it), so it
 * never covers the shell's text.
 */
import { IGNORED_NOTICE } from './protocol/content-mode';

/** The pane's top bar `cls`, made with `fill`, put under the pane bar: at most one of each kind. */
function topBar(container: HTMLElement, cls: string, fill: (bar: HTMLElement, remove: () => void) => void): () => void {
  container.querySelector(`:scope > .pane-top-bar.${cls}`)?.remove();
  const bar = document.createElement('div');
  bar.className = `pane-top-bar ${cls}`;
  const remove = () => bar.remove();
  fill(bar, remove);
  const header = container.querySelector(':scope > .pane-header');
  if (header) header.after(bar);
  else container.prepend(bar);
  return remove;
}

/** A bar of `text` and buttons, each removing the bar and then doing its action (ssh/ssh-pane.ts). */
export function showPaneBar(container: HTMLElement, cls: string, text: string, buttons: readonly (readonly [string, () => void])[]): () => void {
  return topBar(container, cls, (bar, remove) => {
    const label = document.createElement('span');
    label.textContent = text;
    label.className = 'pane-top-bar-text';
    bar.appendChild(label);
    for (const [title, act] of buttons) {
      const button = document.createElement('button');
      button.textContent = title;
      button.addEventListener('click', () => {
        remove();
        act();
      });
      bar.appendChild(button);
    }
  });
}

export function showConsentBar(container: HTMLElement, choose: (consent: 'y' | 'n') => void): () => void {
  return topBar(container, 'consent-bar', (bar, remove) => {
    const label = document.createElement('span');
    label.textContent = 'A program wants to show content here. Its output is paused until you choose.';
    label.className = 'pane-top-bar-text consent-bar-text';
    bar.appendChild(label);
    for (const [text, consent] of [['Allow', 'y'], ['Deny', 'n']] as const) {
      const button = document.createElement('button');
      button.textContent = text;
      button.addEventListener('click', () => {
        remove();
        choose(consent);
      });
      bar.appendChild(button);
    }
  });
}

/**
 * Under Ignore: the pane's notice that a program's content was not shown, where the consent bar would ask,
 * until its × dismisses it (or the next run's takes its place).
 */
export function showIgnoredNotice(container: HTMLElement): () => void {
  return topBar(container, 'content-ignored', (bar, remove) => {
    const label = document.createElement('span');
    label.textContent = IGNORED_NOTICE;
    label.className = 'pane-top-bar-text';
    const close = document.createElement('button');
    close.className = 'pane-top-bar-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Dismiss');
    close.addEventListener('click', remove);
    bar.append(label, close);
  });
}
