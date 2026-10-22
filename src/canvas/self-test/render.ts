import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { SceneResult } from './index';
import { createTerminal } from '../../terminal';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Minimizing the window leaves every pane's size alone: a pane made as the
 * app makes it (createTerminal, its ResizeObserver and fit), filling the
 * window, must not resize while the window is minimized, or its pty would be
 * sent the 2x1 that FitAddon gives a 0-px parent. Records each resize the pty
 * would be sent (the pane's onResize, as split-view's resizePty), with the
 * window's size and visibility. Minimized without activating any window (it
 * never takes the focus), and left so: run last.
 */
export async function minimizeKeepsPtySize(): Promise<SceneResult> {
  const failures: string[] = [];
  const notes: string[] = [];
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', inset: '0', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(host);
  const pane = createTerminal(host);
  const resizes: string[] = [];
  let minimizedAt = 0;
  const sub = pane.terminal.onResize(({ cols, rows }) => {
    const when = minimizedAt ? `+${(performance.now() - minimizedAt).toFixed(0)}ms` : 'before';
    resizes.push(`${cols}x${rows} ${when} (window ${innerWidth}x${innerHeight}, hidden ${document.hidden})`);
  });
  try {
    await sleep(300);
    const before = `${pane.terminal.cols}x${pane.terminal.rows}`;
    notes.push(`before ${before} (window ${innerWidth}x${innerHeight})`);
    resizes.length = 0;
    minimizedAt = performance.now();
    let windowResizes = 0;
    const onWindowResize = () => windowResizes++;
    addEventListener('resize', onWindowResize);
    await invoke('self_test_minimize');
    await sleep(3000);
    removeEventListener('resize', onWindowResize);
    const minimized = await getCurrentWindow().isMinimized().catch((e) => `unknown (${e})`);
    notes.push(`minimized ${minimized}: window ${innerWidth}x${innerHeight} (${windowResizes} resize events), host ${host.clientWidth}x${host.clientHeight}, hidden ${document.hidden} (${document.visibilityState})`);
    if (minimized !== true) failures.push('the window did not minimize');
    notes.push(`resizes while minimized: ${resizes.length ? resizes.join(', ') : 'none'}`);
    const after = `${pane.terminal.cols}x${pane.terminal.rows}`;
    if (after !== before) failures.push(`the pane went ${before} -> ${after} while minimized`);
  } catch (e) {
    failures.push(String(e));
  } finally {
    sub.dispose();
    pane.terminal.dispose();
    host.remove();
  }
  return { name: 'minimizeKeepsPtySize', passed: failures.length === 0, detail: [...failures, ...notes].join('; ') };
}
