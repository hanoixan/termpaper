import { describe, expect, it } from 'vitest';
import { iconPlace, SpeakerIcon } from '../../src/audio/speaker';
import { loadAppStyles } from '../fixtures/app-styles';

const viewport = { left: 0, top: 0, right: 800, bottom: 600 };

describe('iconPlace (spec 4.4)', () => {
  it('puts the icon at the right edge of the area, at its vertical middle', () => {
    expect(iconPlace({ left: 100, top: 50, right: 300, bottom: 150 }, viewport)).toEqual({ left: 274, top: 88, right: 298, bottom: 112 });
  });

  it('follows the part still visible as the area scrolls out of view', () => {
    expect(iconPlace({ left: 100, top: -50, right: 300, bottom: 50 }, viewport)).toEqual({ left: 274, top: 13, right: 298, bottom: 37 });
    expect(iconPlace({ left: 600, top: 500, right: 900, bottom: 700 }, viewport)).toEqual({ left: 774, top: 538, right: 798, bottom: 562 });
  });

  it('is null when no part of the area is visible', () => {
    expect(iconPlace({ left: 100, top: -150, right: 300, bottom: -50 }, viewport)).toBeNull();
    expect(iconPlace({ left: 100, top: 50, right: 100, bottom: 150 }, viewport)).toBeNull();
  });
});

describe('SpeakerIcon', () => {
  it('is opaque for 5 seconds after a blocked attempt, then half, and lets clicks through', () => {
    loadAppStyles();
    const icon = new SpeakerIcon();
    // An SVG drawing with a name for assistive technology, and no text for a font to draw.
    expect(icon.element.querySelector('svg')).not.toBeNull();
    expect(icon.element.getAttribute('aria-label')).toBe('Sound blocked: click to allow');
    expect(icon.element.textContent).toBe('');
    icon.bump(1000);
    icon.place({ left: 10, top: 20, right: 34, bottom: 44 }, 5999);
    const s = icon.element.style;
    expect([s.display, s.left, s.top, s.opacity]).toEqual(['block', '10px', '20px', '1']);
    // Clicks pass through it to the page (its stylesheet's pointer-events: none).
    expect(getComputedStyle(icon.element).pointerEvents).toBe('none');
    icon.place({ left: 10, top: 20, right: 34, bottom: 44 }, 6000);
    expect(s.opacity).toBe('0.5');
    icon.place(null, 6000);
    expect(s.display).toBe('none');
    icon.remove();
    expect(icon.element.isConnected).toBe(false);
  });
});
