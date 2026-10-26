/**
 * Settings' sliders (range inputs), dragged by Termpaper itself rather than
 * by the engine. The engine's own drag lost track of the mouse in WebKit on
 * macOS: a fast move or a turn back dropped the drag, a release went unseen
 * and later moves still changed the value, and the next slider dragged moved
 * the one before. Here the press is the slider's (the engine's drag never
 * starts), the pointer is captured, and the drag ends at the release, at a
 * cancel, when the capture is lost, or at a move with no button held (a
 * release that never came). A double click (its second click) gives the slider its default.
 * The keyboard is the engine's: the arrow keys and Home and End still work.
 */

/**
 * The thumb's width in px: `--tp-slider-thumb` in settings.css. Its centre runs from one end to the other.
 * @internal Exported for its tests.
 */
export const SLIDER_THUMB_PX = 12;

/** The sliders being dragged now: their values are the pointer's, not those loaded meanwhile. */
const dragging = new WeakSet<HTMLInputElement>();

/** Whether `input` is being dragged. */
export function isDragging(input: HTMLInputElement): boolean {
  return dragging.has(input);
}

/** The value of `input` at client x `x`: the thumb's centre there, in steps, between its minimum and maximum. */
function valueAt(input: HTMLInputElement, x: number): number {
  const min = Number(input.min);
  const max = Number(input.max);
  const step = Number(input.step) || 1;
  const box = input.getBoundingClientRect();
  const run = box.width - SLIDER_THUMB_PX;
  const share = run > 0 ? (x - box.left - SLIDER_THUMB_PX / 2) / run : 0;
  const raw = min + Math.max(0, Math.min(1, share)) * (max - min);
  const stepped = min + Math.round((raw - min) / step) * step;
  return Math.max(min, Math.min(max, stepped));
}

/** Set `input` to `value`, and tell its listeners as the engine would (an `input` event), if it changed. */
function setValue(input: HTMLInputElement, value: number): void {
  if (input.value === String(value)) return;
  input.value = String(value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Drag `input` as Termpaper's own; `reset` gives it its default (at a double click). */
export function wireSlider(input: HTMLInputElement, reset: () => void): void {
  let pointer: number | null = null;
  const end = () => {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    dragging.delete(input);
    try {
      if (input.hasPointerCapture?.(id)) input.releasePointerCapture(id);
    } catch {
      // The pointer is gone already.
    }
  };
  input.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || input.disabled) return;
    // The press is the slider's: the engine's own drag never starts, nor its text selection.
    e.preventDefault();
    end();
    pointer = e.pointerId;
    dragging.add(input);
    input.focus({ preventScroll: true });
    try {
      input.setPointerCapture(e.pointerId);
    } catch {
      // No capture (the pointer is gone, or a test's event): the moves over the slider still drag it.
    }
    setValue(input, valueAt(input, e.clientX));
  });
  input.addEventListener('pointermove', (e) => {
    if (pointer === null || e.pointerId !== pointer) return;
    // No button held: the release was never seen. The drag is over.
    if ((e.buttons & 1) === 0) {
      end();
      return;
    }
    setValue(input, valueAt(input, e.clientX));
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) input.addEventListener(type, end);
  // The engine's mouse drag, where a cancelled pointerdown does not stop it.
  input.addEventListener('mousedown', (e) => { if (e.button === 0) e.preventDefault(); });
  // The second click of a double click: WebKit may fire no dblclick after a cancelled pointerdown, but
  // always fires the click.
  input.addEventListener('click', (e) => {
    if (e.detail !== 2) return;
    e.preventDefault();
    end();
    reset();
  });
}
