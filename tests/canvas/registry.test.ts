// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseTexture } from '../../src/canvas/keys';
import { CanvasRef, TextureRegistry } from '../../src/canvas/registry';
import type { DrawMask } from '../../src/canvas/types';
import { parseBody } from '../../src/protocol/wire';
import { loadVectors } from '../protocol/vectors';

interface Vectors {
  td: { name: string; canvas: [number, number]; body: string; count?: number; textures: Record<string, Record<string, unknown>> }[];
  malformed: string[];
  glyphs: { grid: string; pen: { t: number; u: number; n?: number }; cases: [number, number | null][] }[];
}
const v = loadVectors<Vectors>('canvas');

const SCOPE = 1;

/** A mask as the vectors write it: its m value (RFC 9.3). */
function maskText(mask: DrawMask): string {
  switch (mask.kind) {
    case 'any': return '*';
    case 'default': return 'd';
    case 'palette': return String(mask.index);
    case 'rgb': return '#' + mask.rgb.toString(16).padStart(6, '0');
  }
}
function define(reg: TextureRegistry<CanvasRef>, canvas: CanvasRef, body: string): boolean {
  const parsed = parseTexture(parseBody(body)!.keys)!;
  return reg.define(SCOPE, parsed.t, { ...parsed.keys, canvas }) === 'defined';
}

describe('td keys and definitions (canvas.json)', () => {
  it.each(v.td)('$name', ({ canvas: [w, h], body, count, textures }) => {
    const reg = new TextureRegistry<CanvasRef>();
    expect(define(reg, { id: 1, width: w, height: h }, body)).toBe(true);
    expect(reg.size).toBe(count ?? 1);
    for (const [id, want] of Object.entries(textures)) {
      const def = reg.lookup(SCOPE, Number(id))!;
      const got = { ...def, mask: maskText(def.mask) } as Record<string, unknown>;
      for (const [key, value] of Object.entries(want)) expect([id, key, got[key]]).toEqual([id, key, value]);
    }
  });

  it.each(v.malformed)('rejects %s', (body) => {
    expect(parseTexture(parseBody(body)!.keys)).toBeNull();
  });

  it.each(v.glyphs)('selects glyph textures by code point', ({ grid, pen, cases }) => {
    const reg = new TextureRegistry<CanvasRef>();
    define(reg, { id: 1, width: 256, height: 512 }, grid);
    const p = reg.glyphPen(SCOPE, pen.t, pen.u, pen.n)!;
    for (const [cp, id] of cases) {
      const i = cp - pen.u;
      const bound = i >= 0 && (pen.n === undefined || i < pen.n) && i < p.glyph!.handles.length ? p.glyph!.handles[i] : 0;
      expect(bound).toBe(id === null ? 0 : reg.lookup(SCOPE, id)!.handle);
    }
  });
});

describe('TextureRegistry', () => {
  const canvas = { id: 1, width: 100, height: 100 };

  it('updates a texture in place, keeping its handle, so drawn cells follow', () => {
    const reg = new TextureRegistry<CanvasRef>();
    define(reg, canvas, 'td;k=1;t=1;v=1');
    const handle = reg.lookup(SCOPE, 1)!.handle;
    define(reg, canvas, 'td;k=1;t=1;x=5;r=3');
    expect(reg.lookup(SCOPE, 1)).toMatchObject({ handle, x: 5, rows: 3, w: 95 });
  });

  it('cuts a grid of one from its updated source rectangle', () => {
    const reg = new TextureRegistry<CanvasRef>();
    define(reg, canvas, 'td;k=1;t=1;v=1');
    define(reg, canvas, 'td;k=1;t=1;x=50;w=50');
    define(reg, canvas, 'td;k=1;t=1;g=2x1');
    expect(reg.lookup(SCOPE, 1)).toMatchObject({ x: 50, w: 25 });
    expect(reg.lookup(SCOPE, 2)).toMatchObject({ x: 75, w: 25 });
  });

  it('keeps no-foreground set when an update omits nf (RFC 9.3.1)', () => {
    const reg = new TextureRegistry<CanvasRef>();
    define(reg, canvas, 'td;k=1;t=1;v=1;nf');
    define(reg, canvas, 'td;k=1;t=1;x=5');
    expect(reg.lookup(SCOPE, 1)!.noFg).toBe(true);
  });

  it('ignores a new id without a canvas', () => {
    const reg = new TextureRegistry<CanvasRef>();
    expect(reg.define(SCOPE, 1, {})).toBe('ignored');
  });

  it('gives each scope its own handles, and keeps released definitions for drawn cells', () => {
    const reg = new TextureRegistry<CanvasRef>();
    reg.define(1, 1, { canvas });
    reg.define(2, 1, { canvas });
    const [a, b] = [reg.lookup(1, 1)!.handle, reg.lookup(2, 1)!.handle];
    expect(a).not.toBe(b);
    reg.release(1, 1);
    expect(reg.lookup(1, 1)).toBeUndefined();
    expect(reg.get(a)).toBeDefined();
    reg.releaseScope(2);
    expect(reg.size).toBe(0);
  });

  it('re-cuts a grid: leaving ids are released, joining ids replace other textures', () => {
    const reg = new TextureRegistry<CanvasRef>();
    reg.define(SCOPE, 5, { canvas });
    const loner = reg.lookup(SCOPE, 5)!.handle;
    reg.define(SCOPE, 1, { canvas, grid: [2, 2] });
    const kept = reg.lookup(SCOPE, 1)!.handle;
    reg.define(SCOPE, 1, { grid: [5, 1], tint: true });
    expect(reg.lookup(SCOPE, 1)!.handle).toBe(kept);
    expect(reg.lookup(SCOPE, 5)!.handle).not.toBe(loner);
    expect(reg.lookup(SCOPE, 5)).toMatchObject({ x: 80, w: 20, h: 100, tint: true });
    expect(reg.size).toBe(5);
  });

  it('skips released ids in a glyph run', () => {
    const reg = new TextureRegistry<CanvasRef>();
    reg.define(SCOPE, 10, { canvas, grid: [3, 1] });
    reg.release(SCOPE, 11);
    expect(reg.glyphPen(SCOPE, 10, 65)!.glyph!.handles).toEqual([reg.lookup(SCOPE, 10)!.handle, 0, reg.lookup(SCOPE, 12)!.handle]);
  });

  it('refuses definitions past the limit, telling a full registry from an ignored definition (RFC 3.8)', () => {
    const reg = new TextureRegistry<CanvasRef>(3);
    reg.define(SCOPE, 0, { canvas, grid: [3, 1] });
    expect(reg.define(SCOPE, 3, { canvas })).toBe('full');
    expect(reg.define(SCOPE, 0, { grid: [2, 2] })).toBe('full');
    expect(reg.define(SCOPE, 0, { tint: true })).toBe('defined');
    expect(reg.define(SCOPE, 65535, { canvas, grid: [2, 1] })).toBe('ignored');
    expect(reg.size).toBe(3);
  });

  it('clips source rectangles when a canvas shrinks', () => {
    const reg = new TextureRegistry<{ id: number; width: number; height: number }>();
    const shrinking = { id: 2, width: 100, height: 100 };
    reg.define(SCOPE, 1, { canvas: shrinking, x: 50, w: 50 });
    shrinking.width = 60;
    reg.clip(shrinking);
    expect(reg.lookup(SCOPE, 1)).toMatchObject({ x: 50, w: 10 });
  });

  it('sweeps released definitions no cell uses, and reports the canvases still referenced', () => {
    const reg = new TextureRegistry<CanvasRef>();
    const other = { id: 2, width: 10, height: 10 };
    reg.define(SCOPE, 1, { canvas });
    reg.define(SCOPE, 2, { canvas: other });
    const [h1, h2] = [reg.lookup(SCOPE, 1)!.handle, reg.lookup(SCOPE, 2)!.handle];
    reg.release(SCOPE, 1, 2);
    reg.sweep(new Set([h2]));
    expect(reg.get(h1)).toBeUndefined();
    expect(reg.get(h2)).toBeDefined();
    expect(reg.canvasesInUse()).toEqual(new Set([other]));
  });

  it('builds a plain pen with the texture mask and the offset', () => {
    const reg = new TextureRegistry<CanvasRef>();
    reg.define(SCOPE, 1, { canvas, mask: { kind: 'default' } });
    expect(reg.pen(SCOPE, 1, [1, -2])).toEqual({ handle: reg.lookup(SCOPE, 1)!.handle, mask: { kind: 'default' }, offset: [1, -2] });
    expect(reg.pen(SCOPE, 9, [0, 0])).toBeUndefined();
  });

  it('lists the handles, live and released, of the textures cut from a canvas', () => {
    const reg = new TextureRegistry<{ id: number; width: number; height: number }>();
    const a = { id: 1, width: 10, height: 10 };
    const b = { id: 2, width: 10, height: 10 };
    reg.define(1, 1, { canvas: a });
    reg.define(1, 2, { canvas: b });
    reg.define(1, 3, { canvas: a });
    const [h1, , h3] = [1, 2, 3].map((t) => reg.lookup(1, t)!.handle);
    reg.release(1, 3);
    expect(reg.handlesOf(a)).toEqual(new Set([h1, h3]));
  });
});
