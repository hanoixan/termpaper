/**
 * Termpaper canvas mode (RFC 9.7): the texture pass, drawn after the background
 * rectangles and before the glyphs. Each region of bound cells is one mesh with
 * shared vertices (Geometry.ts); the fragment shader mirrors Geometry's
 * wrapAxis, sourcePoint and taps.
 */
import { IRenderDimensions } from 'browser/renderer/shared/Types';
import { throwIfFalsy } from 'browser/renderer/shared/RendererUtils';
import { Disposable, toDisposable } from 'common/Lifecycle';
import { IWebGL2RenderingContext } from '../Types';
import { createProgram } from '../WebglUtils';
import { buildMesh, buildRegions, IRegion, placement, regionKey } from './Geometry';
import { ITextureInfo, ITextureProvider } from './Types';

const VERTEX = `#version 300 es
layout (location = 0) in vec2 a_position;
layout (location = 1) in vec2 a_rect;
uniform vec2 u_canvas;
out vec2 v_rect;
void main() {
  v_rect = a_rect;
  gl_Position = vec4(a_position.x / u_canvas.x * 2.0 - 1.0, 1.0 - a_position.y / u_canvas.y * 2.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 v_rect;
uniform sampler2D u_image;
uniform sampler2D u_fg;
uniform vec2 u_cell;
uniform vec2 u_cells;
uniform vec4 u_src;
uniform vec4 u_place;
uniform ivec2 u_tile;
uniform int u_tint;
uniform float u_height;
out vec4 outColor;

// Tiling can round to exactly size (or just below 0); fold those back so a
// tiled point is always in [0, size) and a tiled texel index in [0, size).
float wrapAxis(float p, float size, int tile) {
  if (tile != 1) return clamp(p, 0.0, size);
  float r = p - size * floor(p / size);
  if (r >= size) r -= size;
  if (r < 0.0) r += size;
  return clamp(r, 0.0, size);
}

int inside(int k, int size, int tile) {
  if (tile != 1) return clamp(k, 0, size - 1);
  int r = k - size * int(floor(float(k) / float(size)));
  if (r >= size) r -= size;
  if (r < 0) r += size;
  return clamp(r, 0, size - 1);
}

// A page can resize its canvas, or send a frame of another size, below the
// source rectangle: never read outside the texture.
vec4 texel(int x, int y) {
  ivec2 last = textureSize(u_image, 0) - 1;
  return texelFetch(u_image, clamp(ivec2(int(u_src.x) + x, int(u_src.y) + y), ivec2(0), last), 0);
}

void main() {
  vec2 rectSize = u_cells * u_cell;
  vec2 p = v_rect * u_cell;
  p = vec2(wrapAxis(p.x, rectSize.x, u_tile.x), wrapAxis(p.y, rectSize.y, u_tile.y));
  vec2 uv = (p - u_place.zw) / u_place.xy;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > u_src.z || uv.y > u_src.w) discard;
  vec2 t = uv - 0.5;
  vec2 i = floor(t);
  vec2 f = t - i;
  int x0 = inside(int(i.x), int(u_src.z), u_tile.x);
  int x1 = inside(int(i.x) + 1, int(u_src.z), u_tile.x);
  int y0 = inside(int(i.y), int(u_src.w), u_tile.y);
  int y1 = inside(int(i.y) + 1, int(u_src.w), u_tile.y);
  vec4 c = mix(mix(texel(x0, y0), texel(x1, y0), f.x), mix(texel(x0, y1), texel(x1, y1), f.x), f.y);
  if (u_tint == 1) {
    ivec2 cell = ivec2(floor(gl_FragCoord.x / u_cell.x), floor((u_height - gl_FragCoord.y) / u_cell.y));
    vec4 fg = texelFetch(u_fg, cell, 0);
    if (fg.a == 0.0) discard;
    outColor = vec4(fg.rgb, fg.a * c.a);
  } else {
    outColor = c;
  }
}`;

const UNIFORMS = ['u_canvas', 'u_image', 'u_fg', 'u_cell', 'u_cells', 'u_src', 'u_place', 'u_tile', 'u_tint', 'u_height'] as const;

interface IMeshBuffers {
  key: string;
  handle: number;
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  count: number;
}

interface ICanvasTexture {
  texture: WebGLTexture;
  frame: number;
  source: TexImageSource | null;
}

export class TextureRenderer extends Disposable {
  private readonly _gl: WebGL2RenderingContext;
  private readonly _program: WebGLProgram;
  private readonly _u = new Map<string, WebGLUniformLocation | null>();
  private _regions: IRegion[] = [];
  private _meshes: IMeshBuffers[] = [];
  private readonly _textures = new Map<number, ICanvasTexture>();
  private readonly _fgTexture: WebGLTexture;

  constructor(gl: IWebGL2RenderingContext, private _dimensions: IRenderDimensions) {
    super();
    this._gl = gl as unknown as WebGL2RenderingContext;
    this._program = throwIfFalsy(createProgram(gl, VERTEX, FRAGMENT));
    for (const name of UNIFORMS) this._u.set(name, this._gl.getUniformLocation(this._program, name));
    this._fgTexture = throwIfFalsy(this._gl.createTexture());
    this._onUnit(1, () => this._initTexture(this._fgTexture));
    this.register(toDisposable(() => {
      for (const mesh of this._meshes) this._deleteMesh(mesh);
      for (const entry of this._textures.values()) this._gl.deleteTexture(entry.texture);
      this._gl.deleteTexture(this._fgTexture);
      this._gl.deleteProgram(this._program);
    }));
  }

  /** The cell size changed: rebuild every mesh. */
  public setDimensions(dimensions: IRenderDimensions): void {
    this._dimensions = dimensions;
    this._rebuildMeshes(true);
  }

  /** The viewport's bindings changed (3 ints per cell): regroup, keeping unchanged meshes. */
  public updateRegions(bindings: Int32Array, cols: number, rows: number): void {
    this._regions = buildRegions(bindings, cols, rows);
    this._rebuildMeshes(false);
  }

  /** Per-cell tint colours, RGBA, for tn textures (RFC 9.7.4). */
  public updateForeground(colors: Uint8Array, cols: number, rows: number): void {
    const gl = this._gl;
    this._onUnit(1, () => {
      gl.bindTexture(gl.TEXTURE_2D, this._fgTexture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, colors);
    });
  }

  public render(provider: ITextureProvider | undefined): void {
    const used = new Set<number>();
    if (provider && this._meshes.length) this._draw(provider, used);
    for (const [id, entry] of this._textures) {
      if (!used.has(id)) {
        this._gl.deleteTexture(entry.texture);
        this._textures.delete(id);
      }
    }
  }

  private _draw(provider: ITextureProvider, used: Set<number>): void {
    const gl = this._gl;
    const cell = this._dimensions.device.cell;
    const canvas = this._dimensions.device.canvas;
    // The glyph renderer binds its atlas pages only when they change: put units 0 and 1 back afterwards.
    const active = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    gl.activeTexture(gl.TEXTURE1);
    const saved1 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    gl.bindTexture(gl.TEXTURE_2D, this._fgTexture);
    gl.activeTexture(gl.TEXTURE0);
    const saved0 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    // The glyph renderer sets its blend function once, at creation: put it back afterwards.
    const blending = gl.isEnabled(gl.BLEND);
    const blend = [gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA].map((p) => gl.getParameter(p) as number);

    // Termpaper canvas mode (RFC 9): restore the units even if a draw throws.
    try {
      gl.useProgram(this._program);
      gl.enable(gl.BLEND);
      gl.uniform2f(this._u.get('u_canvas')!, canvas.width, canvas.height);
      gl.uniform1i(this._u.get('u_image')!, 0);
      gl.uniform1i(this._u.get('u_fg')!, 1);
      gl.uniform2f(this._u.get('u_cell')!, cell.width, cell.height);
      gl.uniform1f(this._u.get('u_height')!, canvas.height);
      for (const mesh of this._meshes) {
        const info = provider.texture(mesh.handle);
        if (!info || !info.canvas.source || info.w <= 0 || info.h <= 0) continue;
        const texture = this._upload(info);
        if (!texture) continue;
        used.add(info.canvas.id);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        const place = placement(info.cols * cell.width, info.rows * cell.height, info.w, info.h, info.scale, info.justify);
        gl.uniform2f(this._u.get('u_cells')!, info.cols, info.rows);
        gl.uniform4f(this._u.get('u_src')!, info.x, info.y, info.w, info.h);
        gl.uniform4f(this._u.get('u_place')!, place.sx, place.sy, place.ox, place.oy);
        gl.uniform2i(this._u.get('u_tile')!, info.edges[0] === 't' ? 1 : 0, info.edges[1] === 't' ? 1 : 0);
        gl.uniform1i(this._u.get('u_tint')!, info.tint ? 1 : 0);
        if (info.tint) {
          // Tinted textures are foreground: blended exactly as the glyph renderer blends glyphs (RFC 9.7.4).
          gl.blendFuncSeparate(blend[0], blend[1], blend[2], blend[3]);
        } else {
          // Alpha adds the texture's own, so over a transparent background (a background
          // image) a pixel keeps alpha a rather than a².
          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
      }
    } finally {
      gl.blendFuncSeparate(blend[0], blend[1], blend[2], blend[3]);
      if (!blending) gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, saved0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, saved1);
      gl.activeTexture(active);
    }
  }

  /**
   * The canvas's texture, re-uploaded only when it has a new frame. Unit 0 is active.
   * Undefined when the upload failed (a closed ImageBitmap, say): the texture is
   * dropped, so the next frame uploads afresh instead of drawing a stale or empty one.
   */
  private _upload(info: ITextureInfo): WebGLTexture | undefined {
    const gl = this._gl;
    let entry = this._textures.get(info.canvas.id);
    if (!entry) {
      entry = { texture: throwIfFalsy(gl.createTexture()), frame: -1, source: null };
      this._initTexture(entry.texture);
      this._textures.set(info.canvas.id, entry);
    }
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    if (entry.frame !== info.canvas.frame || entry.source !== info.canvas.source) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, info.canvas.source!);
      } catch {
        gl.deleteTexture(entry.texture);
        this._textures.delete(info.canvas.id);
        return undefined;
      }
      entry.frame = info.canvas.frame;
      entry.source = info.canvas.source;
    }
    return entry.texture;
  }

  private _initTexture(texture: WebGLTexture): void {
    const gl = this._gl;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Run `fn` on texture unit `unit`, then restore that unit's binding and the active unit. */
  private _onUnit(unit: number, fn: () => void): void {
    const gl = this._gl;
    const active = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    gl.activeTexture(gl.TEXTURE0 + unit);
    const previous = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    fn();
    gl.bindTexture(gl.TEXTURE_2D, previous);
    gl.activeTexture(active);
  }

  private _rebuildMeshes(all: boolean): void {
    const old = new Map(this._meshes.map((m) => [m.key, m]));
    const next: IMeshBuffers[] = [];
    for (const region of this._regions) {
      const key = regionKey(region);
      const kept = all ? undefined : old.get(key);
      if (kept) {
        old.delete(key);
        next.push(kept);
      } else {
        next.push(this._createMesh(region, key));
      }
    }
    for (const mesh of old.values()) this._deleteMesh(mesh);
    this._meshes = next;
  }

  private _createMesh(region: IRegion, key: string): IMeshBuffers {
    const gl = this._gl;
    const mesh = buildMesh(region, this._dimensions.device.cell.width, this._dimensions.device.cell.height);
    const vao = throwIfFalsy(gl.createVertexArray());
    gl.bindVertexArray(vao);
    const buffer = (target: number, data: ArrayBufferView): WebGLBuffer => {
      const b = throwIfFalsy(gl.createBuffer());
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return b;
    };
    const positions = buffer(gl.ARRAY_BUFFER, mesh.positions);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const rect = buffer(gl.ARRAY_BUFFER, mesh.rect);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    const indices = buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
    gl.bindVertexArray(null);
    return { key, handle: region.handle, vao, buffers: [positions, rect, indices], count: mesh.indices.length };
  }

  private _deleteMesh(mesh: IMeshBuffers): void {
    this._gl.deleteVertexArray(mesh.vao);
    for (const b of mesh.buffers) this._gl.deleteBuffer(b);
  }
}
