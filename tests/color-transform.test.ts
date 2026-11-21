import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { ThemeService } from 'browser/services/ThemeService';
import { CellColorResolver } from 'browser/renderer/shared/CellColorResolver';
import { CellData } from 'common/buffer/CellData';

// The vendored xterm's colour transform (vendor/xterm/PATCHES.md, patch 25): Settings' colour overrides
// on every colour a terminal draws.

/** xterm's colour modes (common/buffer/Constants.ts, a const enum the build leaves no trace of). */
const Attributes = { CM_MASK: 0x3000000, CM_P16: 0x1000000, CM_P256: 0x2000000, CM_RGB: 0x3000000, RGB_MASK: 0xffffff } as const;

/** A transform anyone can check by eye: every channel inverted. */
const invert = (rgb: number) => ~rgb & 0xffffff;
const rgbOf = (c: { rgba: number }) => c.rgba >>> 8;

function themeService(theme: Record<string, string> = {}) {
  const listeners: (() => void)[] = [];
  const options = {
    rawOptions: { theme, minimumContrastRatio: 1 },
    onSpecificOptionChange: (key: string, fn: () => void) => {
      if (key === 'theme') listeners.push(fn);
      return { dispose() {} };
    },
  };
  const service = new ThemeService(options as never);
  const setTheme = (t: Record<string, string>) => {
    options.rawOptions.theme = t;
    for (const fn of listeners) fn();
  };
  return { service, setTheme };
}

describe('the theme service colour transform', () => {
  it('puts every colour shown through it, and keeps the colours before it', () => {
    const { service } = themeService({ foreground: '#102030', background: '#405060', cursor: '#708090', red: '#cd0000', selectionBackground: '#203040' });
    service.setColorTransform(invert);
    const c = service.colors;
    expect(rgbOf(c.foreground)).toBe(invert(0x102030));
    expect(rgbOf(c.background)).toBe(invert(0x405060));
    expect(rgbOf(c.cursor)).toBe(invert(0x708090));
    expect(rgbOf(c.ansi[1]!)).toBe(invert(0xcd0000));
    // The 256-colour palette (208 is #ff8700) and the greys.
    expect(rgbOf(c.ansi[208]!)).toBe(invert(0xff8700));
    expect(rgbOf(c.ansi[255]!)).toBe(invert(0xeeeeee));
    // The selection keeps its alpha, and its opaque blend is over the background shown.
    expect(c.selectionBackgroundTransparent.rgba & 0xff).toBe(service.baseColors.selectionBackgroundTransparent.rgba & 0xff);
    expect(rgbOf(c.selectionBackgroundTransparent)).toBe(invert(rgbOf(service.baseColors.selectionBackgroundTransparent)));
    expect(c.selectionBackgroundOpaque.rgba & 0xff).toBe(0xff);
    expect(rgbOf(service.baseColors.foreground)).toBe(0x102030);
    expect(rgbOf(service.baseColors.ansi[208]!)).toBe(0xff8700);
  });

  it('puts the colours a program sets through it, after a theme change too', () => {
    const { service, setTheme } = themeService({ foreground: '#ffffff' });
    service.setColorTransform(invert);
    service.modifyColors((colors) => {
      colors.ansi[100] = { css: '#ff40c0', rgba: 0xff40c0ff };
      colors.foreground = { css: '#e0b030', rgba: 0xe0b030ff };
    });
    expect(rgbOf(service.colors.ansi[100]!)).toBe(invert(0xff40c0));
    expect(rgbOf(service.colors.foreground)).toBe(invert(0xe0b030));
    setTheme({ foreground: '#000010' });
    expect(rgbOf(service.colors.foreground)).toBe(invert(0x000010));
    service.setColorTransform(undefined);
    expect(rgbOf(service.colors.foreground)).toBe(0x000010);
  });

  it('computes each true colour once, again only after the transform changes', () => {
    const { service } = themeService();
    const transform = vi.fn(invert);
    service.setColorTransform(transform);
    transform.mockClear();
    expect(service.transformRgb(0xc87828)).toBe(invert(0xc87828));
    expect(service.transformRgb(0xc87828)).toBe(invert(0xc87828));
    expect(transform).toHaveBeenCalledTimes(1);
    const other = vi.fn((rgb: number) => rgb ^ 0x010101);
    service.setColorTransform(other);
    expect(service.transformRgb(0xc87828)).toBe(0xc87828 ^ 0x010101);
    service.setColorTransform(undefined);
    expect(service.transformRgb(0xc87828)).toBe(0xc87828);
  });

  it('tells the renderers when the transform changes, and not for the same one again', () => {
    const { service } = themeService();
    const changed = vi.fn();
    service.onChangeColors(changed);
    service.setColorTransform(invert);
    service.setColorTransform(invert);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('the cell colour resolver', () => {
  const resolver = (service: ThemeService) => new CellColorResolver(
    {} as never,
    { rawOptions: { fontSize: 15 } } as never,
    { isCellSelected: () => false } as never,
    { forEachDecorationAtCell: () => {} } as never,
    { dpr: 1, isFocused: true } as never,
    service,
  );
  const cell = (fg: number, bg: number) => {
    const c = CellData.fromCharData([0, 'x', 1, 'x'.charCodeAt(0)]);
    c.fg = fg;
    c.bg = bg;
    return c;
  };

  it('puts true colour cells through the transform, foreground and background', () => {
    const { service } = themeService();
    service.setColorTransform(invert);
    const r = resolver(service);
    r.resolve(cell(Attributes.CM_RGB | 0xc87828, Attributes.CM_RGB | 0x28a05a), 0, 0, 10);
    expect(r.result.fg & Attributes.RGB_MASK).toBe(invert(0xc87828));
    expect(r.result.fg & Attributes.CM_MASK).toBe(Attributes.CM_RGB);
    expect(r.result.bg & Attributes.RGB_MASK).toBe(invert(0x28a05a));
  });

  it('leaves palette cells as indices (their colours are the theme\'s, already through it)', () => {
    const { service } = themeService();
    service.setColorTransform(invert);
    const r = resolver(service);
    r.resolve(cell(Attributes.CM_P256 | 208, Attributes.CM_P16 | 4), 0, 0, 10);
    expect(r.result.fg).toBe(Attributes.CM_P256 | 208);
    expect(r.result.bg).toBe(Attributes.CM_P16 | 4);
  });
});

describe('a terminal with a colour transform', () => {
  const open = () => {
    window.matchMedia ??= (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const t = new Terminal({ cols: 30, rows: 4 });
    return { t, host };
  };
  const write = (t: Terminal, d: string) => new Promise<void>((r) => t.write(d, r));

  it('takes one set before it is opened, and reports a program its own colours', async () => {
    const { t, host } = open();
    t.setColorTransform(invert);
    t.open(host);
    const said: string[] = [];
    t.onData((d) => said.push(d));
    await write(t, '\x1b]4;100;rgb:ff/40/c0\x07\x1b]4;100;?\x07');
    expect(said.join('')).toContain('4;100;rgb:ffff/4040/c0c0');
    const theme = (t as unknown as { _core: { _themeService: ThemeService } })._core._themeService;
    expect(rgbOf(theme.colors.ansi[100]!)).toBe(invert(0xff40c0));
    t.dispose();
    host.remove();
  });

  it('draws true colour through it in the DOM renderer', async () => {
    const { t, host } = open();
    t.open(host);
    t.setColorTransform(invert);
    await write(t, '\x1b[38;2;200;120;40mX\x1b[0m');
    t.refresh(0, t.rows - 1);
    await new Promise((r) => setTimeout(r, 50));
    const span = [...host.querySelectorAll<HTMLElement>('.xterm-rows span')].find((s) => s.textContent === 'X');
    expect(span?.getAttribute('style') ?? '').toContain(`#${invert(0xc87828).toString(16).padStart(6, '0')}`);
    t.dispose();
    host.remove();
  });
});
