/**
 * The dev harness's record of xterm's cursor blink timers (vendor/xterm's CursorBlinkStateManager, made by
 * the WebGL renderer's `_updateCursorBlink`): each one made, paused and resumed, and the focus events the
 * page hears, with the focus as xterm saw it then. `pane.cursor`'s live reading (ui-design.ts) reports the
 * last of them, to say why a blink did not run.
 */
import { CursorBlinkStateManager } from 'browser/renderer/shared/CursorBlinkStateManager';
import { WebglRenderer } from 'xterm-webgl/WebglRenderer';

interface Browser {
  isFocused: boolean;
  _isFocused?: boolean;
}

interface Manager {
  _coreBrowserService: Browser;
  _blinkInterval?: number;
  _blinkStartTimeout?: number;
}

/**
 * One entry, as `t what focus`: ms from the page's start; what happened; xterm's focus then (F focused,
 * t its textarea's alone, - neither) and the window's (W, or -).
 */
type BlinkEvent = string;

const KEPT = 200;
const events: BlinkEvent[] = [];
let installed = false;

/** The last `count` events. */
export function blinkEvents(count = 30): BlinkEvent[] {
  return events.slice(-count);
}

function push(what: string, browser: Browser | undefined): void {
  const xterm = browser?.isFocused ? 'F' : browser?._isFocused ? 't' : '-';
  events.push(`${Math.round(performance.now())} ${what} ${xterm}${document.hasFocus() ? 'W' : '-'}`);
  if (events.length > KEPT) events.splice(0, events.length - KEPT);
}

/** Records the blink timers' life from now on (once a page). */
export function traceBlinks(): void {
  if (installed) return;
  installed = true;
  for (const type of ['focus', 'blur']) {
    window.addEventListener(type, (e) => {
      const target = e.target === window ? 'window' : (e.target as Element).tagName?.toLowerCase() ?? '?';
      push(`${type} ${target}`, undefined);
    }, true);
  }
  const proto = CursorBlinkStateManager.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of ['pause', 'resume']) {
    const was = proto[name]!;
    proto[name] = function (this: Manager, ...args: unknown[]) {
      push(name, this._coreBrowserService);
      return was.apply(this, args);
    };
  }
  const renderer = WebglRenderer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const update = renderer._updateCursorBlink!;
  renderer._updateCursorBlink = function (this: { _cursorBlinkStateManager: { value?: Manager }; _coreBrowserService: Browser }, ...args: unknown[]) {
    const result = update.apply(this, args);
    const m = this._cursorBlinkStateManager.value;
    push(m ? (m._blinkStartTimeout || m._blinkInterval ? 'made, running' : 'made, paused') : 'none', this._coreBrowserService);
    return result;
  };
}
