/**
 * The window's test and diagnostics hooks, each run only when the run asks for it: the dev harness's
 * bridge (a development build), the frame trace (TERMPAPER_TRACE_FRAMES), the app suite (a self-test
 * run) and the split pane wheel-up repro (TERMPAPER_REPRO_SPLIT_WHEEL). Each is imported on demand, so
 * a run without it loads none of its code.
 */
import type { Terminal } from '@xterm/xterm';
import { startFrameTrace } from '../frame-trace';
import { log } from '../log';
import { miniSplitOff } from '../mini-split';
import { transparentPanes } from '../settings';
import type { TabsContext, WindowContext } from './context';

/**
 * A development build's side of the dev harness (dev-harness/bridge.ts), before anything waits on the user
 * (the launch window): a release build defines __DEV_HARNESS__ false, so its bundle has none of it.
 */
export async function startDevHarnessIfBuilt({ launch, tabManager }: TabsContext): Promise<void> {
  if (!__DEV_HARNESS__ || launch.selfTest) return;
  const { startDevHarness } = await import('../dev-harness/bridge');
  await startDevHarness(tabManager).catch((e) => log.warn('dev-harness', 'the bridge did not start:', e));
}

/** TERMPAPER_TRACE_FRAMES=1: a line a second of frame timings in termpaper.log while the window draws. */
export function startFrameTraceIfAsked({ platform, tabManager }: TabsContext): void {
  if (!platform.traceFrames) return;
  startFrameTrace({
    terminals: () => {
      const all: Terminal[] = [];
      tabManager.forEachTerminal((terminal, leaf) => {
        all.push(terminal);
        if (leaf.miniSplit.terminal) all.push(leaf.miniSplit.terminal);
      });
      return all;
    },
    renderers: () => {
      const shown: string[] = [];
      tabManager.forEachTerminal((_, leaf) => {
        if (leaf.container.offsetParent === null) return;
        shown.push(leaf.renderer.mode);
        if (leaf.miniSplit.isOpen) shown.push(`mini split ${leaf.miniSplit.rendererMode ?? 'dom'}`);
      });
      return shown;
    },
    backgroundImage: () => transparentPanes(),
    miniSplitOff,
  });
}

/** The app suite: every window of the run can be read by it; the main window runs it. */
export async function startAppSuiteIfAsked({ appSuite, win, tabManager }: WindowContext): Promise<void> {
  if (!appSuite) return;
  const { installProbe, runAppSuite } = await import('../app-test/index');
  await installProbe(tabManager);
  if (win.label === 'main') runAppSuite(tabManager).catch((e) => log.error('self-test', 'the app suite failed:', e));
}

/** TERMPAPER_REPRO_SPLIT_WHEEL=1: the split pane wheel-up, run by the app (repro-split-wheel.ts). */
export async function startReproIfAsked({ platform, win, appSuite, tabManager }: WindowContext): Promise<void> {
  if (!platform.reproSplitWheel || win.label !== 'main' || appSuite) return;
  const { reproSplitWheel } = await import('../repro-split-wheel');
  reproSplitWheel(tabManager).catch((e) => log.error('repro', 'the split pane wheel-up failed:', e));
}
