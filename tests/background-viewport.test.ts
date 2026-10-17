import { describe, it, expect } from 'vitest';
import { applyViewportBackgrounds } from '../src/settings';

describe('applyViewportBackgrounds', () => {
  it('without a loaded image leaves the viewport its own opaque colour, never the desktop', () => {
    const viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    viewport.style.backgroundColor = 'rgb(30, 30, 46)';
    document.body.appendChild(viewport);
    applyViewportBackgrounds();
    expect(viewport.style.backgroundColor).toBe('rgb(30, 30, 46)');
    expect(viewport.style.backgroundImage).toBe('');
    viewport.remove();
  });
});
