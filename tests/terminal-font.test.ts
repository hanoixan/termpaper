import { describe, it, expect } from 'vitest';
import { fontStack, paneFontSize, MIN_FONT_SIZE, MAX_FONT_SIZE } from '../src/terminal';

describe('paneFontSize', () => {
  it('adds the pane offset to the Settings size', () => {
    expect(paneFontSize(14, 2)).toEqual({ size: 16, offset: 2 });
    expect(paneFontSize(14, -3)).toEqual({ size: 11, offset: -3 });
  });

  it('clamps and trims the offset so zooming back responds at once', () => {
    expect(paneFontSize(14, 100)).toEqual({ size: MAX_FONT_SIZE, offset: MAX_FONT_SIZE - 14 });
    expect(paneFontSize(14, -100)).toEqual({ size: MIN_FONT_SIZE, offset: MIN_FONT_SIZE - 14 });
  });

  it('keeps each pane offset when the Settings size changes', () => {
    expect(paneFontSize(20, 2).size).toBe(22);
  });
});

describe('fontStack', () => {
  it('puts the chosen family first with fallbacks', () => {
    expect(fontStack('Consolas')).toBe('"Consolas", "Cascadia Code", "Fira Code", "Termpaper Symbols", monospace');
  });

  it('falls back when no family is set', () => {
    expect(fontStack('')).toBe('"Cascadia Code", "Fira Code", "Termpaper Symbols", monospace');
  });
});
