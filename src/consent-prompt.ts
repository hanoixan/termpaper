/**
 * Asks once per pane whether a program may show content there (RFC 6.7),
 * when "Always allow content from programs" is off.
 */

export function showConsentBar(container: HTMLElement, choose: (consent: 'y' | 'n') => void): () => void {
  const bar = document.createElement('div');
  bar.className = 'consent-bar';

  const label = document.createElement('span');
  label.textContent = 'A program wants to show content here. Its output is paused until you choose.';
  label.className = 'consent-bar-text';
  bar.appendChild(label);

  const remove = () => bar.remove();
  for (const [text, consent] of [['Allow', 'y'], ['Deny', 'n']] as const) {
    const button = document.createElement('button');
    button.textContent = text;
    button.addEventListener('click', () => {
      remove();
      choose(consent);
    });
    bar.appendChild(button);
  }

  container.appendChild(bar);
  return remove;
}
