// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { TextureRenderer } from 'xterm-webgl/canvas/TextureRenderer';

const TEXTURE0 = 0x84c0;
const ACTIVE_TEXTURE = 0x84e0;
const TEXTURE_BINDING_2D = 0x8069;
const ONE = 1;
const SRC_ALPHA = 0x0302;
const ONE_MINUS_SRC_ALPHA = 0x0303;
const BLEND = 0x0be2;
const BLEND_FACTORS = { BLEND_SRC_RGB: 0x80c9, BLEND_DST_RGB: 0x80c8, BLEND_SRC_ALPHA: 0x80cb, BLEND_DST_ALPHA: 0x80ca };
const BLEND_PARAMS = Object.values(BLEND_FACTORS);

/** A WebGL2 stand-in that tracks texture units, the VAO and blending, and can fail canvas uploads. */
function fakeGl() {
  const state = {
    active: TEXTURE0,
    units: new Map<number, unknown>(),
    vao: null as unknown,
    failUploads: true,
    uploads: 0,
    draws: 0,
    blending: true,
    /** Source and destination factors for colour, then for alpha. */
    blend: [SRC_ALPHA, ONE_MINUS_SRC_ALPHA, SRC_ALPHA, ONE_MINUS_SRC_ALPHA],
    drawBlends: [] as number[][],
  };
  const impl: Record<string, unknown> = {
    TEXTURE0,
    ACTIVE_TEXTURE,
    TEXTURE_BINDING_2D,
    ONE,
    SRC_ALPHA,
    ONE_MINUS_SRC_ALPHA,
    BLEND,
    ...BLEND_FACTORS,
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getParameter: (p: number) => (p === ACTIVE_TEXTURE ? state.active : p === TEXTURE_BINDING_2D ? state.units.get(state.active) ?? null
      : BLEND_PARAMS.includes(p) ? state.blend[BLEND_PARAMS.indexOf(p)] : 0),
    isEnabled: (cap: number) => cap === BLEND && state.blending,
    enable: (cap: number) => { if (cap === BLEND) state.blending = true; },
    disable: (cap: number) => { if (cap === BLEND) state.blending = false; },
    blendFunc: (src: number, dst: number) => { state.blend = [src, dst, src, dst]; },
    blendFuncSeparate: (...factors: number[]) => { state.blend = factors; },
    activeTexture: (unit: number) => { state.active = unit; },
    bindTexture: (_target: number, texture: unknown) => { state.units.set(state.active, texture); },
    bindVertexArray: (vao: unknown) => { state.vao = vao; },
    texImage2D: (...args: unknown[]) => {
      if (args.length !== 6) return; // the tint texture's upload
      state.uploads++;
      if (state.failUploads) throw new Error('The image source is detached');
    },
    drawElements: () => {
      state.draws++;
      state.drawBlends.push(state.blending ? [...state.blend] : []);
    },
  };
  let next = 1;
  const gl = new Proxy(impl, {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      if (typeof prop === 'string' && /^[A-Z0-9_]+$/.test(prop)) return 0x1000 + prop.length;
      return () => ({ id: next++ });
    },
  });
  return { gl, state };
}

const dimensions = { device: { cell: { width: 8, height: 16 }, canvas: { width: 32, height: 32 } } } as any;

const info = {
  canvas: { id: 7, width: 4, height: 4, frame: 1, source: {} as TexImageSource },
  x: 0, y: 0, w: 4, h: 4, rows: 1, cols: 2,
  scale: 'stretch' as const, justify: 'cc', edges: 'cc', noFg: false, tint: false,
};
const provider = { texture: () => info, onFrame: () => ({ dispose() {} }), onChange: () => ({ dispose() {} }) };

function setup() {
  const { gl, state } = fakeGl();
  const renderer = new TextureRenderer(gl as any, dimensions);
  // Cells (0,0) and (1,0) bound to handle 1 in a 4x2 viewport.
  const bindings = new Int32Array(4 * 2 * 3);
  bindings.set([1, 0, 0], 0);
  bindings.set([1, 0, 1], 3);
  renderer.updateRegions(bindings, 4, 2);
  // The glyph renderer's state: atlas pages on units 0 and 1, unit 3 active.
  const atlas0 = { atlas: 0 };
  const atlas1 = { atlas: 1 };
  state.units.set(TEXTURE0, atlas0);
  state.units.set(TEXTURE0 + 1, atlas1);
  state.active = TEXTURE0 + 3;
  return { renderer, state, atlas0, atlas1 };
}

describe('TextureRenderer when a canvas upload throws (RFC 9.7)', () => {
  it('does not throw, and restores texture units 0 and 1, the active unit and the VAO', () => {
    const { renderer, state, atlas0, atlas1 } = setup();
    expect(() => renderer.render(provider)).not.toThrow();
    expect(state.units.get(TEXTURE0)).toBe(atlas0);
    expect(state.units.get(TEXTURE0 + 1)).toBe(atlas1);
    expect(state.active).toBe(TEXTURE0 + 3);
    expect(state.vao).toBeNull();
    expect(state.draws).toBe(0);
  });

  it('retries the upload on the next frame and draws once it succeeds', () => {
    const { renderer, state } = setup();
    renderer.render(provider);
    renderer.render(provider);
    expect(state.uploads).toBe(2);
    state.failUploads = false;
    renderer.render(provider);
    expect(state.uploads).toBe(3);
    expect(state.draws).toBe(1);
  });
});

describe('TextureRenderer blending (spec 3.6)', () => {
  it('keeps the texture alpha as the destination alpha over a transparent background, then restores the blend function', () => {
    const { renderer, state } = setup();
    state.failUploads = false;
    renderer.render(provider);
    // Colour blends as usual; alpha adds the texture's own, so over alpha 0 it stays a, not a².
    expect(state.drawBlends).toEqual([[SRC_ALPHA, ONE_MINUS_SRC_ALPHA, ONE, ONE_MINUS_SRC_ALPHA]]);
    // The glyph renderer set its blend function once and relies on it.
    expect(state.blend).toEqual([SRC_ALPHA, ONE_MINUS_SRC_ALPHA, SRC_ALPHA, ONE_MINUS_SRC_ALPHA]);
    expect(state.blending).toBe(true);
  });

  it('blends a tinted texture exactly as the glyph renderer blends glyphs (RFC 9.7.4)', () => {
    const { renderer, state } = setup();
    state.failUploads = false;
    const tinted = { ...provider, texture: () => ({ ...info, tint: true }) };
    renderer.render(tinted);
    expect(state.drawBlends).toEqual([[SRC_ALPHA, ONE_MINUS_SRC_ALPHA, SRC_ALPHA, ONE_MINUS_SRC_ALPHA]]);
  });
});
