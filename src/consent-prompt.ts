/**
 * Asks once per pane whether a program may show content there (RFC 6.7),
 * when "Always allow content from programs" is off.
 */

export function showConsentBar(container: HTMLElement, choose: (consent: 'y' | 'n') => void): () => void {
  const bar = document.createElement('div');
  bar.className = 'consent-bar';
  Object.assign(bar.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    right: '0',
    zIndex: '30',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '4px 8px',
    background: '#313244',
    color: '#cdd6f4',
    font: '12px system-ui, sans-serif',
  } satisfies Partial<CSSStyleDeclaration>);

  const label = document.createElement('span');
  label.textContent = 'A program wants to show content here.';
  label.style.flex = '1';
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
