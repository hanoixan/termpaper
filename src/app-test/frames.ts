/**
 * Reading content frames: each sandboxed frame runs out of process, as a
 * DevTools target of its own, so a scene reads it over an attached session.
 */
import { cdp } from '../harness/input';

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
}

/**
 * `visit` run with a DevTools session attached to each out-of-process frame of window `label` (this one
 * when null), until it returns true. A frame that goes away meanwhile is passed over.
 */
async function eachFrame(label: string | null, visit: (session: string, t: TargetInfo) => Promise<boolean | void>): Promise<void> {
  const { targetInfos } = await cdp<{ targetInfos: TargetInfo[] }>('Target.getTargets', {}, label);
  for (const t of targetInfos.filter((x) => x.type === 'iframe')) {
    let sessionId: string | null = null;
    try {
      ({ sessionId } = await cdp<{ sessionId: string }>('Target.attachToTarget', { targetId: t.targetId, flatten: true }, label));
      if (await visit(sessionId, t)) return;
    } catch {
      // A frame that went away meanwhile.
    } finally {
      if (sessionId) await cdp('Target.detachFromTarget', { sessionId }, label).catch(() => {});
    }
  }
}

function evalInFrame<T>(label: string | null, session: string, expression: string): Promise<T | undefined> {
  return cdp<{ result?: { value?: T } }>('Runtime.evaluate', { expression, returnByValue: true }, label, session).then((r) => r.result?.value);
}

/**
 * `expression` evaluated in each out-of-process frame of window `label` (this
 * one when null); the first value that is not null or undefined, or null.
 */
export async function frameEval<T>(label: string | null, expression: string): Promise<T | null> {
  let found: T | null = null;
  await eachFrame(label, async (session) => {
    const value = await evalInFrame<T>(label, session, expression);
    if (value === null || value === undefined) return false;
    found = value;
    return true;
  });
  return found;
}

/** `expression` evaluated in every out-of-process frame of window `label`; each frame's value (by its URL). */
export async function frameEvalAll<T>(label: string | null, expression: string): Promise<{ url: string; value: T }[]> {
  const out: { url: string; value: T }[] = [];
  await eachFrame(label, async (session, t) => {
    out.push({ url: t.url, value: (await evalInFrame<T>(label, session, expression)) as T });
  });
  return out;
}

/**
 * Keys sent straight to window `label`'s out-of-process frames (each frame's own DevTools session), for a
 * page that has the keyboard: DevTools key events sent to the window go to the frame Chromium counts as
 * focused, which, while the window is not the OS's active one, is not always the frame the app focused.
 */
export async function frameKeys(label: string | null, events: object[]): Promise<number> {
  let sent = 0;
  await eachFrame(label, async (session) => {
    for (const e of events) await cdp('Input.dispatchKeyEvent', { ...e }, label, session);
    sent++;
  });
  return sent;
}

/** The center, in window client pixels, of the element `selector` in a frame whose element sits at `frameRect`. */
export async function elementInFrame(label: string | null, frameRect: { left: number; top: number }, selector: string): Promise<{ x: number; y: number } | null> {
  const r = await frameEval<{ x: number; y: number }>(label,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  return r ? { x: frameRect.left + r.x, y: frameRect.top + r.y } : null;
}
