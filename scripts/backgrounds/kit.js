// ---- Termpaper background kit: the same in every page of backgrounds/ (scripts/backgrounds/kit.js;
// node scripts/backgrounds/sync-kit.mjs puts it in each). One WebGL2 context, drawn at a capped frame
// rate and a capped number of pixels (scaled up to the window), paused while hidden, and a still
// picture where WebGL2 is missing or lost.
//
// The rule for a page: its frame is a pure function of (seed, time, settings, quality, size), with sound
// only an additive, momentary modifier on top. No state carried from one frame to the next, no
// Math.random, no counting frames: time is `now()` (the exact local clock, or the `t` the page was given),
// randomness is `rand(seed, ...keys)`, and the same inputs draw the same picture in every window. ----
const Kit = (() => {
  'use strict';
  const query = new URLSearchParams(location.search);
  // What Termpaper hands the page through its runtime: its quality, its settings' values (saved per page
  // address; over the query's and the page's own defaults) and its seed, and their changes.
  const host = window.termpaperParams && typeof window.termpaperParams.get === 'function' ? window.termpaperParams : null;
  let given = host ? host.get() : null;
  const changed = new Set();
  if (host) host.onChange((p) => { given = p; for (const f of changed) f(); });
  /** The page's own settings and their defaults (its `application/termpaper-params` block). */
  const declared = (() => {
    try {
      const block = document.querySelector('script[type="application/termpaper-params"]');
      return block ? JSON.parse(block.textContent || '[]') : [];
    } catch (e) { return []; }
  })();
  /** Setting `name`: Termpaper's saved value, else the query's, else the page's declared default, else `fallback`. */
  const param = (name, fallback) => {
    const saved = given && given.values ? given.values[name] : undefined;
    if (saved !== undefined) return saved;
    if (query.has(name)) return query.get(name);
    const own = declared.find((d) => d && d.id === name);
    return own && own.default !== undefined ? own.default : fallback;
  };
  /** Whether setting `name` is given (saved, or in the query), not left to the page. */
  const has = (name) => (given && given.values && given.values[name] !== undefined) || query.has(name);
  /** Setting `name` as a number within lo..hi, or `fallback` when it is not given. */
  const num = (name, fallback, lo = -Infinity, hi = Infinity) => {
    const v = parseFloat(String(param(name, '')));
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  };
  /** The quality, 0 to 1: Termpaper's, or the `quality` parameter; 0.6 draws the pages' own sizes. */
  const quality = () => Math.min(1, Math.max(0, given && Number.isFinite(given.quality) ? given.quality : num('quality', 0.6, 0, 1)));
  /** The page's seed: its window's (Termpaper's), or the `seed` parameter, or 413. */
  const seed = () => (given && Number.isFinite(given.seed) ? given.seed >>> 0 : num('seed', 413) >>> 0);
  /** The forced time (`t`: an ISO date or milliseconds since the epoch), as the local clock reads it then. */
  const forced = (() => {
    const t = query.get('t');
    if (!t) return null;
    const utc = /^-?\d+$/.test(t) ? Number(t) : Date.parse(t);
    return Number.isFinite(utc) ? utc - new Date(utc).getTimezoneOffset() * 60000 : null;
  })();
  /** The exact local time, in milliseconds since the epoch plus the local offset (or the forced time). */
  const now = () => (forced !== null ? forced
    : window.termpaperClock ? window.termpaperClock.now() : Date.now() - new Date().getTimezoneOffset() * 60000);
  const html = document.documentElement;
  /** What the page says of itself (Termpaper's runtime hands it to the window as `stats`). */
  const state = { page: '', fps: 0, width: 0, height: 0, gl: 'none', drawn: 0, paused: false, sound: 'none', error: null, gpuMs: null, quality: 0, seed: 0, pixels: null, budget: 0, withinBudget: true };
  let more = () => null;
  window.termpaperInfo = () => ({ ...state, extra: more() });

  // Sound: Termpaper's spectrum (32 bands and a level, 0 to 1) while it gives one, else the page's own.
  const BANDS = 32;
  const sound = { bands: new Float32Array(BANDS), level: 0, live: false };
  const heard = new Float32Array(BANDS);
  let heardLevel = 0;
  let heardAt = -1e9;
  const listen = () => {
    state.sound = 'self';
    const s = window.termpaperSound;
    if (!s || typeof s.listen !== 'function') return;
    s.listen((f) => {
      for (let i = 0; i < BANDS; i++) heard[i] = f.bands[i] || 0;
      heardLevel = f.level || 0;
      heardAt = performance.now();
    });
  };
  const hear = (t) => {
    sound.live = performance.now() - heardAt < 750;
    state.sound = sound.live ? 'live' : 'self';
    if (sound.live) {
      sound.bands.set(heard);
      sound.level = heardLevel;
      return;
    }
    // By itself: a slow beat in the low bands, and a drift through the rest.
    const beat = Math.pow(1 - ((t * 0.9) % 1), 3);
    for (let i = 0; i < BANDS; i++) {
      const x = i / BANDS;
      const drift = 0.5 + 0.5 * Math.sin(t * (0.31 + x * 0.7) + i * 1.7) * Math.sin(t * 0.13 + i * 0.5);
      sound.bands[i] = Math.max(0, Math.min(1, (0.45 - 0.25 * x) * drift + (x < 0.2 ? beat * (0.6 - x * 2) : 0)));
    }
    sound.level = 0.25 + 0.2 * beat + 0.1 * Math.sin(t * 0.21);
  };

  /**
   * A number 0..1 from a seed and any keys (numbers or text), the same for the same ones each time: the
   * page's randomness (rand(seed, star, 'x')).
   */
  const rand = (s, ...keys) => {
    let h = (s >>> 0) ^ 0x9e3779b9;
    for (const k of keys) {
      const text = String(k);
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
      h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
      h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
      h ^= h >>> 16;
    }
    h = Math.imul(h ^ (h >>> 15), h | 1);
    h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
  };

  /** A seeded stream of numbers 0..1, each call the next: state carried, so outside the rule (older pages). */
  const stream = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // Column-major 4x4 matrices.
  const m4 = {
    perspective(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2);
      const nf = 1 / (near - far);
      return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
    },
    lookAt(eye, at, up) {
      let zx = eye[0] - at[0], zy = eye[1] - at[1], zz = eye[2] - at[2];
      let l = Math.hypot(zx, zy, zz) || 1;
      zx /= l; zy /= l; zz /= l;
      let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
      l = Math.hypot(xx, xy, xz) || 1;
      xx /= l; xy /= l; xz /= l;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      return new Float32Array([
        xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
        -(xx * eye[0] + xy * eye[1] + xz * eye[2]), -(yx * eye[0] + yy * eye[1] + yz * eye[2]), -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1,
      ]);
    },
    multiply(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
      return o;
    },
  };

  const glsl = {
    /** A full-screen triangle with no attributes: vUv 0..1 over the screen. */
    screen: 'out vec2 vUv;\nvoid main() {\n  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n  vUv = p;\n  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n}\n',
    /** Hashes, value noise, fbm and curl noise. */
    noise: `
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec2 hash22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
vec3 hash33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y),
    mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y),
    u.z);
}
float fbm2(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise2(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
float fbm3(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise3(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
vec3 noise3v(vec3 p) { return vec3(noise3(p), noise3(p + vec3(31.4, 7.1, 3.3)), noise3(p + vec3(-5.2, 17.8, -11.4))) * 2.0 - 1.0; }
vec3 curl(vec3 p) {
  const float e = 0.1;
  vec3 x0 = noise3v(p - vec3(e, 0, 0)), x1 = noise3v(p + vec3(e, 0, 0));
  vec3 y0 = noise3v(p - vec3(0, e, 0)), y1 = noise3v(p + vec3(0, e, 0));
  vec3 z0 = noise3v(p - vec3(0, 0, e)), z1 = noise3v(p + vec3(0, 0, e));
  return vec3((y1.z - y0.z) - (z1.y - z0.y), (z1.x - z0.x) - (x1.z - x0.z), (x1.y - x0.y) - (y1.x - y0.x)) / (2.0 * e);
}
`,
  };

  const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

  /**
   * Runs the page: `o.name`, its frame rate cap `o.fps` (the `fps` parameter may lower it), its pixel
   * budget `o.pixels` (or `o.lines`, a fixed height in pixels; the `scale` parameter may lower either),
   * `o.pixelated` to scale up without smoothing, `o.depth` for a depth buffer, `o.sound` to listen, the
   * still picture `o.still` (CSS) for no WebGL2, and `o.setup(api)`, which returns { draw(t, dt), resize? }.
   */
  function start(o) {
    state.page = o.name;
    const cap = Math.max(1, o.fps || 30);
    const fps = Math.min(cap, num('fps', cap, 1, cap));
    state.fps = fps;
    const scale = num('scale', 1, 0.1, 1);
    // The render size by quality: a page's own size (`pixels`, 640 x 360 by default) at 0.6, from a
    // sixteenth of it at 0 (160 x 90) to 2.25 times it at 1 (960 x 540), its sides growing evenly. A page
    // drawn on a fixed grid of its own (`lines` and `pixelated`) keeps it.
    const sides = () => (120 + 600 * quality()) / 480;
    const budget = () => (o.pixels || 640 * 360) * scale * sides() * sides();
    let gl = null;
    let app = null;
    let running = false;
    let told = false;
    let timer = 0;
    let raf = 0;
    let due = 0;
    let last = 0;
    const stop = () => {
      running = false;
      clearTimeout(timer);
      if (raf) cancelAnimationFrame(raf);
      timer = 0;
      raf = 0;
    };
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;display:block'
      + (o.pixelated ? ';image-rendering:crisp-edges;image-rendering:pixelated' : '');
    document.body.appendChild(canvas);
    const still = (why, kind) => {
      stop();
      state.gl = kind;
      state.error = why;
      canvas.style.display = 'none';
      html.style.background = o.still || '#000';
      html.dataset.background = kind;
      if (why) html.dataset.error = why;
    };
    if (o.sound) listen();
    try {
      gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: !!o.depth, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    } catch (e) { gl = null; }
    if (!gl) return still('no WebGL2', 'none');
    const size = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, innerWidth * dpr);
      const h = Math.max(1, innerHeight * dpr);
      let cw, ch;
      if (o.lines) {
        ch = Math.max(1, Math.round(o.lines * Math.sqrt(scale) * (o.pixelated ? 1 : sides())));
        cw = Math.max(1, Math.round(ch * w / h));
      } else {
        const s = Math.min(1, Math.sqrt(budget() / (w * h)), 2048 / Math.max(w, h));
        cw = Math.max(1, Math.round(w * s));
        ch = Math.max(1, Math.round(h * s));
      }
      // The pixels the quality allows, and whether the picture keeps to them.
      state.budget = o.lines ? Math.round(ch * w / h) * ch : Math.round(budget());
      state.withinBudget = cw * ch <= state.budget * 1.02 + cw + ch;
      if (cw === canvas.width && ch === canvas.height && state.width) return;
      canvas.width = cw;
      canvas.height = ch;
      state.width = cw;
      state.height = ch;
      if (app && app.resize) app.resize(cw, ch);
    };
    size();

    const vao = gl.createVertexArray();
    const program = (vs, fs, varyings) => {
      const shader = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, HEAD + src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
          throw new Error(`${type === gl.VERTEX_SHADER ? 'vertex' : 'fragment'} shader: ${gl.getShaderInfoLog(s)}`);
        }
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, shader(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs || 'out vec4 o;\nvoid main() { o = vec4(0.0); }\n'));
      if (varyings) gl.transformFeedbackVaryings(p, varyings, gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`link: ${gl.getProgramInfoLog(p)}`);
      const found = new Map();
      p.u = new Proxy({}, {
        get: (_, name) => {
          if (!found.has(name)) found.set(name, gl.getUniformLocation(p, name));
          return found.get(name);
        },
      });
      return p;
    };
    const buffer = (data, usage) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return b;
    };
    /** A vertex array for `prog` from parts: { buffer, layout: [[name, floats]...], divisor }. */
    const mesh = (prog, parts) => {
      const v = gl.createVertexArray();
      gl.bindVertexArray(v);
      for (const part of parts) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        const stride = part.layout.reduce((s, [, n]) => s + n, 0) * 4;
        let off = 0;
        for (const [name, n] of part.layout) {
          const loc = gl.getAttribLocation(prog, name);
          if (loc >= 0) {
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, off);
            gl.vertexAttribDivisor(loc, part.divisor || 0);
          }
          off += n * 4;
        }
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return v;
    };
    /**
     * Particles moved on the GPU by transform feedback: `layout` of floats each ([[name, n]...]), first
     * state `data`; `step(prog, set)` runs an update program whose outputs follow the layout, and
     * `drawer(prog, divisor, more)` gives a function that binds the current state for drawing.
     */
    const particles = (layout, data) => {
      const per = layout.reduce((s, [, n]) => s + n, 0);
      const count = data.length / per;
      const bufs = [buffer(data, gl.DYNAMIC_COPY), buffer(data, gl.DYNAMIC_COPY)];
      const tf = gl.createTransformFeedback();
      const updates = new Map();
      let cur = 0;
      return {
        count,
        step(prog, set) {
          if (!updates.has(prog)) updates.set(prog, bufs.map((b) => mesh(prog, [{ buffer: b, layout }])));
          gl.useProgram(prog);
          if (set) set(prog.u);
          gl.enable(gl.RASTERIZER_DISCARD);
          gl.bindVertexArray(updates.get(prog)[cur]);
          gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
          gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, bufs[1 - cur]);
          gl.beginTransformFeedback(gl.POINTS);
          gl.drawArrays(gl.POINTS, 0, count);
          gl.endTransformFeedback();
          gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
          gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
          gl.bindVertexArray(null);
          gl.disable(gl.RASTERIZER_DISCARD);
          cur = 1 - cur;
        },
        drawer(prog, divisor = 0, extra = []) {
          const vaos = bufs.map((b) => mesh(prog, [{ buffer: b, layout, divisor }, ...extra]));
          return () => gl.bindVertexArray(vaos[cur]);
        },
      };
    };
    const api = {
      gl, canvas, sound, num, param, has, query, rand, stream, now, m4, glsl, program, buffer, mesh, particles,
      get seed() { return seed(); },
      get quality() { return quality(); },
      get width() { return canvas.width; },
      get height() { return canvas.height; },
      /** What `termpaperInfo` adds of the page's own (`extra`). */
      info(f) { more = f; },
      /** Draws the full-screen triangle (glsl.screen) with the program in use. */
      fullscreen() {
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      still('the WebGL context was lost', 'lost');
    });
    try {
      app = o.setup(api);
    } catch (e) {
      return still(String((e && e.message) || e), 'failed');
    }
    state.gl = 'webgl2';
    html.dataset.background = 'running';
    // With the gputime parameter, each frame's GPU time where the engine can tell it (a timer query).
    const gpuTimer = num('gputime', 0) ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    const timing = [];
    const timed = (draw) => {
      if (!gpuTimer) return draw();
      const q = gl.createQuery();
      gl.beginQuery(gpuTimer.TIME_ELAPSED_EXT, q);
      try { draw(); } finally { gl.endQuery(gpuTimer.TIME_ELAPSED_EXT); }
      timing.push(q);
      while (timing.length && gl.getQueryParameter(timing[0], gl.QUERY_RESULT_AVAILABLE)) {
        const done = timing.shift();
        if (!gl.getParameter(gpuTimer.GPU_DISJOINT_EXT)) {
          const ms = gl.getQueryParameter(done, gl.QUERY_RESULT) / 1e6;
          state.gpuMs = state.gpuMs === null ? ms : Math.round((state.gpuMs * 0.9 + ms * 0.1) * 1000) / 1000;
        }
        gl.deleteQuery(done);
      }
      if (timing.length > 8) gl.deleteQuery(timing.shift());
    };
    addEventListener('resize', () => { if (state.gl === 'webgl2') size(); });

    // With the pixelhash parameter, a hash of what each frame drew (the harness compares windows' with it).
    const hashing = num('pixelhash', 0) > 0;
    const pixelHash = () => {
      const w = canvas.width, h = canvas.height;
      let hash = 0x811c9dc5;
      // A 64 x 64 grid of samples over the picture, read a row at a time.
      for (let y = 0; y < 64; y++) {
        const row = Math.floor((y + 0.5) * h / 64);
        const one = new Uint8Array(4 * w);
        gl.readPixels(0, row, w, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
        for (let x = 0; x < 64; x++) {
          const at = 4 * Math.floor((x + 0.5) * w / 64);
          for (let c = 0; c < 3; c++) hash = Math.imul(hash ^ one[at + c], 0x01000193);
        }
      }
      return (hash >>> 0).toString(16);
    };
    // A change of quality or settings: the size follows; the page hears it (`onParams`).
    changed.add(() => {
      state.quality = quality();
      state.seed = seed();
      if (state.gl === 'webgl2') size();
    });
    state.quality = quality();
    state.seed = seed();
    const interval = 1000 / fps;
    const plan = () => {
      timer = setTimeout(() => {
        timer = 0;
        raf = requestAnimationFrame(frame);
      }, Math.max(0, due - performance.now() - 4));
    };
    const frame = (now) => {
      raf = 0;
      if (!running) return;
      // The time: the local clock's seconds into the hour, small enough for a shader's float to keep its
      // steps (a page that needs longer cycles reads now()).
      const t = (((Kit.now() % 3600000) + 3600000) % 3600000) / 1000;
      const dt = last ? Math.min(0.25, (now - last) / 1000) : 1 / fps;
      last = now;
      if (o.sound) hear(t);
      try {
        timed(() => app.draw(t, dt));
      } catch (e) {
        return still(String((e && e.message) || e), 'failed');
      }
      state.drawn++;
      if (hashing) state.pixels = pixelHash();
      due = Math.max(due + interval, now + interval * 0.5);
      plan();
    };
    // Paused while the page is hidden, or Termpaper says its window is (hide and show).
    const follow = () => {
      if (told || document.visibilityState === 'hidden') {
        stop();
        state.paused = true;
      } else if (!running && state.gl === 'webgl2') {
        running = true;
        state.paused = false;
        last = 0;
        due = performance.now();
        plan();
      }
    };
    document.addEventListener('visibilitychange', follow);
    addEventListener('message', (e) => {
      if (e.source !== window.parent || !e.data) return;
      const what = e.data.termpaperBackground;
      if (what !== 'hide' && what !== 'show') return;
      told = what === 'hide';
      follow();
    });
    follow();
  }

  /** Calls `f` at each change of the page's quality, settings or seed; a function that stops it. */
  const onParams = (f) => { changed.add(f); return () => changed.delete(f); };

  return { start, num, param, has, query, rand, stream, now, onParams, m4, glsl, get seed() { return seed(); }, get quality() { return quality(); } };
})();
// ---- end of the kit ----
