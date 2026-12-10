import { createIframePage } from '../page';
import { guardFrame } from '../../frame-focus';
import { nextFrames } from './pixels';
import type { SceneResult } from '../../harness/runner';

/** A canvas page as a program would write one: it draws on every animation frame, green channel 200. */
const PAGE = `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  let n = 0;
  const draw = () => {
    n++;
    g.fillStyle = 'rgb(' + (64 + n % 128) + ',200,40)';
    g.fillRect(0, 0, c.width, c.height);
    requestAnimationFrame(draw);
  };
  draw();
});</script>`;

interface Measure { fps: number; pixel: number[]; error?: string }

/** Frames per second and the center pixel of a hidden page made by createIframePage, as canvas mode makes them. */
async function measure(): Promise<Measure> {
  // Same placement as the canvas host (spec 4.1): full size, in the viewport, invisible.
  const layer = document.createElement('div');
  Object.assign(layer.style, { position: 'fixed', inset: '0', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(layer);
  const page = createIframePage(PAGE, 64, 64, layer);
  // Outside canvas mode (attach.ts guards its pages): guarded here, as every frame is (RFC 11.3).
  guardFrame(page.element as HTMLIFrameElement);
  let frames = 0;
  const onMessage = (e: MessageEvent) => {
    if (e.source !== page.window || e.data?.name !== '_frame') return;
    frames++;
    page.frame(e.data.data);
  };
  window.addEventListener('message', onMessage);
  try {
    // Let the page load and start drawing (up to 2 s), then settle.
    for (let waited = 0; frames === 0 && waited < 2000; waited += 50) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    frames = 0;
    await new Promise((r) => setTimeout(r, 1000));
    const fps = frames;
    await nextFrames(2);
    const copy = document.createElement('canvas');
    copy.width = 64;
    copy.height = 64;
    const g = copy.getContext('2d')!;
    if (page.source) g.drawImage(page.source as CanvasImageSource, 0, 0);
    return { fps, pixel: [...g.getImageData(32, 32, 1, 1).data] };
  } finally {
    window.removeEventListener('message', onMessage);
    page.destroy();
    layer.remove();
  }
}

/**
 * The probe passes only if the path canvas pages use delivers frames at display rate, with what was drawn.
 * @internal Exported for its tests.
 */
export function frameVerdict(m: Measure): SceneResult {
  const passed = !m.error && m.fps >= 50 && m.pixel[1] === 200;
  return {
    name: 'probeFrameTransport',
    passed,
    detail: `bitmap frames: ${m.fps} fps, pixel ${m.pixel}${m.error ? `, error ${m.error}` : ''} (${passed ? 'ok' : 'FAIL'})`,
  };
}

/** Can a hidden sandboxed canvas page hand over frames at display rate (spec 6.2, D4, D5)? */
export async function probeFrameTransport(): Promise<SceneResult> {
  return frameVerdict(await measure().catch((e) => ({ fps: 0, pixel: [0, 0, 0, 0], error: String(e) })));
}
