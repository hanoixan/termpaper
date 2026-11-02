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

/** The still of ended content, by the method the setting picks, then the other; null for an empty box. */
export function freezeContent(frame: HTMLIFrameElement, size: Size, method: CaptureMethod, capturers: Capturers = defaultCapturers): Promise<Still | null> {
  return timedAsync('capture', () => freezeWith(frame, size, method, capturers));
}
