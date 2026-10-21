/**
 * Asks once per pane whether a program may show content there (RFC 6.7),
 * when "Always allow content from programs" is off.
 */
import { CARRIED_CONSENT_PREFIX } from './carried';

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

const carriedKey = (sessionId: string) => `${CARRIED_CONSENT_PREFIX}${sessionId}`;

/** A pane torn off to another window keeps the user's Allow or Deny (`null`: nothing to carry). */
export function carryConsent(storage: Pick<Storage, 'setItem' | 'removeItem'>, sessionId: string, consent: 'y' | 'n' | null): void {
  if (consent) storage.setItem(carriedKey(sessionId), consent);
  else storage.removeItem(carriedKey(sessionId));
}

/** The consent a torn-off pane carried, taken once by the window that adopts it. */
export function takeCarriedConsent(storage: Pick<Storage, 'getItem' | 'removeItem'>, sessionId: string): 'y' | 'n' | null {
  const value = storage.getItem(carriedKey(sessionId));
  storage.removeItem(carriedKey(sessionId));
  return value === 'y' || value === 'n' ? value : null;
}
