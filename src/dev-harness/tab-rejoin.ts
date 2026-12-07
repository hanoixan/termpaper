/**
 * The dev harness's half of a tab dropped into another window (harness/checks/tab-rejoin.json), through the
 * page's own events, with no window focused. Rust's `tab.dropOnWindow` asks the window the tab goes to where
 * on its strip to drop it (`tab.dropPoint`), then the window it comes from to drag it there (`tab.tearTo`):
 * a press on the tab, moves off the strip and the page carrying the drop's screen point, and a release, as a mouse gives
 * them. What happens after the release is the app's own: the tear-off, the drop announced to the windows,
 * and the one under the pointer taking it.
 */

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

function strip(): HTMLElement {
  const el = document.getElementById('titlebar-tabs');
  if (!el) throw new Error('no tab strip');
  return el;
}

/**
 * `tab.dropPoint`: a point on this window's strip to drop a tab at, in the page's CSS px: over the left
 * quarter of tab `before` (so the tab goes before it; 0 by default), or with `before` past the last tab,
 * just past its end. The page's width with it, to scale a logical point by.
 */
export function dropPoint(params: Record<string, unknown>) {
  const s = strip();
  const tabs = [...s.querySelectorAll<HTMLElement>('.titlebar-tab')];
  const before = typeof params.before === 'number' ? params.before : 0;
  const sr = s.getBoundingClientRect();
  const y = sr.top + sr.height / 2;
  const tab = tabs[before];
  let x: number;
  if (tab) {
    const r = tab.getBoundingClientRect();
    x = r.left + r.width / 4;
  } else {
    const last = tabs[tabs.length - 1]?.getBoundingClientRect();
    x = Math.min(sr.right - 2, (last?.right ?? sr.left) + 8);
  }
  return { x, y, innerWidth: window.innerWidth, tabs: tabs.length };
}

/**
 * `tab.tearTo`: tab `from` dragged off this window's strip and let go, the moves' and the release's screen
 * point (`screenX`, `screenY`) the drop's. Each move off the strip is heard by the other windows (the
 * placeholder where the places are known), 60 ms apart, as the drag throttles them. With the grab point a
 * torn-off tab's new window is put under (`anchor`, tab-drag.ts `TearOffAnchor`: the press's point in the
 * tab, moved to the first tab's slot), for `tab.tearOff` to find the window where the pointer puts it.
 */
export async function tearTo(params: Record<string, unknown>) {
  const s = strip();
  const from = typeof params.from === 'number' ? params.from : 0;
  const tab = s.querySelectorAll<HTMLElement>('.titlebar-tab')[from];
  if (!tab) throw new Error(`no tab ${from}`);
  const screenX = Number(params.screenX);
  const screenY = Number(params.screenY);
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) throw new Error('tab.tearTo needs screenX and screenY');
  const t = tab.getBoundingClientRect();
  const x0 = t.left + t.width / 2;
  const y0 = t.top + t.height / 2;
  // As the drag measures it at the press (tab-drag.ts attachTab).
  const slotLeft = s.querySelector<HTMLElement>('.titlebar-tab')?.getBoundingClientRect().left ?? t.left;
  const anchor = { x: slotLeft + (x0 - t.left), y: y0 };
  // Off the strip and off the page, as a real pointer over another window (or none) is: a point in this
  // page's panes would drop the tab into the pane there (pane-drop.ts) instead of tearing it off.
  const off = Math.min(window.innerHeight - 4, s.getBoundingClientRect().bottom + 120);
  const outX = window.innerWidth + 200;
  const ev = (type: string, clientX: number, clientY: number, sx: number, sy: number, buttons: number) =>
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, screenX: sx, screenY: sy, button: 0, buttons });
  tab.dispatchEvent(ev('mousedown', x0, y0, x0, y0, 1));
  document.dispatchEvent(ev('mousemove', x0 + 10, y0 + 10, x0 + 10, y0 + 10, 1));
  await pause(60);
  for (let i = 0; i < 4; i++) {
    document.dispatchEvent(ev('mousemove', outX, off, screenX, screenY, 1));
    await pause(60);
  }
  // The other windows have the last move (and their placeholder) before the drop.
  await pause(300);
  document.dispatchEvent(ev('mouseup', outX, off, screenX, screenY, 0));
  return { from, dragged: tab.dataset.tabId ?? null, anchor };
}
