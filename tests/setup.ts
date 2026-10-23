/**
 * Runs before every test file (vite/vitest.config.ts setupFiles).
 *
 * jsdom lacks two things the app touches: window.focus and a canvas context.
 * Each logs "Not implemented" and does nothing, so they are stubbed to do
 * nothing quietly (getContext gives null, as jsdom's does: no 2D, no WebGL).
 *
 * Console output fails the test that made it. The app's warnings and errors go
 * through src/log.ts, which says them on the console in a dev build (a test
 * run is one), so a test that expects one spies on the log, which keeps it
 * quiet and sends nothing to the app log, and asserts the call
 * (`const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})`).
 * The spy goes after the test (restoreLogSpies), so the next one is checked again.
 */
import { format } from 'node:util';
import { afterAll, afterEach, expect, vi } from 'vitest';

if (typeof window !== 'undefined') {
  const noFocus = () => {};
  window.focus = noFocus;
  // A frame's window too (jsdom gives each its own focus), once, so a test can spy on it.
  const stubbed = new WeakSet<Window>();
  const frameWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!;
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
    ...frameWindow,
    get(this: HTMLIFrameElement) {
      const w = frameWindow.get!.call(this) as Window | null;
      if (w && !stubbed.has(w)) {
        stubbed.add(w);
        w.focus = noFocus;
      }
      return w;
    },
  });
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
}

const LEVELS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;

/**
 * What every real pane says under jsdom, which has no WebGL: its renderer falls
 * back to the DOM one (pane-renderer.ts). It is jsdom's, not the test's.
 */
const NO_WEBGL = /^\[render\] webgl: .*could not make a WebGL context$/;

/** What was said, and the test running when it was (none between tests). */
const heard: { line: string; during: string | undefined }[] = [];

function listen(): void {
  for (const level of LEVELS) {
    console[level] = (...args: unknown[]) => {
      const text = format(...args);
      if (level === 'warn' && NO_WEBGL.test(text)) return;
      const during = expect.getState().currentTestName;
      heard.push({ line: `console.${level} (${during ? `during "${during}"` : 'between tests'}): ${text}`, during });
    };
  }
}

/**
 * Fails on what was said. A timer or promise a test left behind may speak during a later test (or
 * after the file's last): each line names the test it came during, and the failure says when that
 * is not the test being checked.
 */
function check(): void {
  const checking = expect.getState().currentTestName;
  const lines = heard.splice(0).map(({ line, during }) =>
    during === checking ? line : `${line}\n  (not the test being checked: left behind by an earlier one?)`);
  if (lines.length > 0) {
    throw new Error(`unexpected console output (a test that expects a warning spies on log.warn, from src/log.ts, and asserts the call):\n${lines.join('\n')}`);
  }
}

listen();

/**
 * Ends a test's spies on the log (src/log.ts), so the next test's warnings are heard. The module comes
 * from the test file's own registry (its mocks applied), imported here only once the file has run.
 */
async function restoreLogSpies(): Promise<void> {
  const { log } = await import('../src/log');
  for (const level of ['warn', 'error'] as const) {
    const method = log[level];
    if (vi.isMockFunction(method)) method.mockRestore();
  }
}

afterEach(async () => {
  await restoreLogSpies();
  listen();
  check();
});

afterAll(check);
