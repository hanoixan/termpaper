/** Freezing line feed content (spec 2): freezeContent and the two methods it chooses between. */
import { pageRender } from './page-render';
import { type CaptureMethod, type Capturers, freezeWith } from './policy';
import { ScreenCapture } from './screen-capture';
import type { Size, Still } from './still';
import { timedAsync } from '../frame-trace';

const screen = new ScreenCapture();

export const defaultCapturers: Capturers = {
  page: (frame, size) => pageRender(frame, size),
  screen: (frame, size) => screen.capture(frame, size),
};

/**
 * The window's freezes so far: the stills each method made, and the freezes neither could (an empty box). The
 * dev harness reads them (pane.placement) to tell which method froze a check's content.
 */
export const freezesMade = { page: 0, screen: 0, none: 0 };

/** The still of ended content, by the method the setting picks, then the other; null for an empty box. */
export async function freezeContent(frame: HTMLIFrameElement, size: Size, method: CaptureMethod, capturers: Capturers = defaultCapturers): Promise<Still | null> {
  let made: CaptureMethod | null = null;
  const counted = (which: CaptureMethod) => async (f: HTMLIFrameElement, s: Size) => {
    const still = await capturers[which](f, s);
    if (still) made = which;
    return still;
  };
  const still = await timedAsync('capture', () => freezeWith(frame, size, method, { page: counted('page'), screen: counted('screen') }));
  freezesMade[still && made ? made : 'none']++;
  return still;
}
