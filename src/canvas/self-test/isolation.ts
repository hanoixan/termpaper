import type { SceneResult } from '../../harness/runner';
import { KEY, makeTestPane } from './pane';
import { isBackground } from './seams';
import { nth } from '../../bounds';

/**
 * A data: document a canvas page navigates itself to. It tries the network and
 * reports whether the content policy stopped it.
 */
const DATA_DOCUMENT = `<script>
let violated = false;
document.addEventListener('securitypolicyviolation', () => { violated = true; });
fetch('http://127.0.0.1:9/').catch(() => {}).finally(() => setTimeout(() => {
  parent.postMessage({ type: 'termpaper', name: 'escaped', data: { via: 'data', violated } }, '*');
}, 100));
</script>`;

/** A page that draws one frame, then navigates itself to `url`. */
const navigating = (url: string) => `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d'); g.fillStyle = '#0c0'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate();
  setTimeout(() => { location.href = ${JSON.stringify(url)}; }, 300);
});</script>`;

/**
 * A canvas page that navigates itself away cannot shed its content policy
 * (RFC 11). An http document without the policy (public/self-test/escape.html,
 * on the app's own origin) is refused, so it never runs or sends a message; a
 * data: document inherits the policy, so its fetch is refused. Either way the
 * canvas keeps its last frame.
 */
export async function navigationBlocked(): Promise<SceneResult> {
  const pane = await makeTestPane();
  const reports: { via?: unknown; violated?: unknown }[] = [];
  const onMessage = (e: MessageEvent) => {
    if (e.data?.type === 'termpaper' && e.data.name === 'escaped') reports.push(e.data.data ?? {});
  };
  window.addEventListener('message', onMessage);
  try {
    const http = new URL('/self-test/escape.html', location.href).href;
    await pane.send(`cv;k=${KEY};v=1;w=16;h=16`, navigating('data:text/html,' + encodeURIComponent(DATA_DOCUMENT)));
    await pane.send(`cv;k=${KEY};v=2;w=16;h=16`, navigating(http));
    await pane.send(`td;k=${KEY};t=1;v=1;r=1;c=2`);
    await pane.send(`td;k=${KEY};t=2;v=2;r=1;c=2`);
    await pane.send(`dr;k=${KEY};t=1`);
    await pane.send(`dr;k=${KEY};t=2`);
    await pane.settle();
    const at = (row: number) => pane.pixel(pane.cell.width, Math.floor((row + 0.5) * pane.cell.height));
    const before = [at(0), at(1)];
    await new Promise((r) => setTimeout(r, 2000));
    await pane.settle();
    const after = [at(0), at(1)];
    const fromHttp = reports.filter((r) => r.via === 'http');
    const fromData = reports.filter((r) => r.via === 'data');
    const dataContained = fromData.every((r) => r.violated === true);
    const kept = before.every((p, i) => !isBackground(p) && p.join() === nth(after, i).join());
    return {
      name: 'navigationBlocked',
      passed: fromHttp.length === 0 && dataContained && kept,
      detail: `http document: ${fromHttp.length ? 'loaded and sent a message' : 'never ran'}; ` +
        `data: document: ${fromData.length ? JSON.stringify(fromData) : 'never ran'}; ` +
        `textures ${before.join(' / ')} → ${after.join(' / ')}`,
    };
  } finally {
    window.removeEventListener('message', onMessage);
    pane.dispose();
  }
}
