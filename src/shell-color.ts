/**
 * A shell's color, for the tab's layout icon (tab-layout-icon.ts): its icon's fill, found by drawing the
 * icon small and taking its most common opaque color (the box fill covers most of a shell icon), so it
 * holds for the icons Termpaper makes and for any SVG or PNG a shells file names. And the color a box
 * blinks to: the same hue and saturation, its lightness moved BLINK_LIGHTNESS (the user's rule, 2027-01-02;
 * 25 points since 2027-01-02, first 40).
 */

/** The color of a pane whose shell's icon is not known yet or cannot be drawn: the stand-in icon's fill. */
export const STAND_IN_SHELL_COLOR = '#3b3f4c';

/** How far a box's blink color is from its color, in HSL lightness (0 to 1): 25 points. */
const BLINK_LIGHTNESS = 0.25;

/** The side of the square an icon is drawn into to be sampled, in px. */
const SAMPLE_PX = 16;
/** The least alpha a sampled pixel needs to count: edges drawn part see-through are not the fill. */
const OPAQUE_ALPHA = 200;

const hex2 = (n: number): string => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0');

/**
 * `#rrggbb` of the most common pixel of `rgba` (RGBA bytes) whose alpha is at least OPAQUE_ALPHA; null if none.
 * @internal Exported for its tests.
 */
export function dominantColor(rgba: Uint8ClampedArray): string | null {
  const counts = new Map<number, number>();
  let best = -1;
  let bestCount = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3]! < OPAQUE_ALPHA) continue;
    const key = (rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n > bestCount) {
      bestCount = n;
      best = key;
    }
  }
  return best < 0 ? null : `#${hex2(best >> 16)}${hex2((best >> 8) & 0xff)}${hex2(best & 0xff)}`;
}

/**
 * The color a box blinks to from `color` (`#rrggbb`): the same hue and saturation, its HSL lightness
 * BLINK_LIGHTNESS lower if it is 50% or more, else that much higher (90% → 65%, 5% → 30%).
 */
export function alternateColor(color: string): string {
  const v = parseInt(color.slice(1, 7), 16);
  const r = ((v >> 16) & 0xff) / 255;
  const g = ((v >> 8) & 0xff) / 255;
  const b = (v & 0xff) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const l2 = l >= 0.5 ? l - BLINK_LIGHTNESS : l + BLINK_LIGHTNESS;
  const c = (1 - Math.abs(2 * l2 - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l2 - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${hex2((r1 + m) * 255)}${hex2((g1 + m) * 255)}${hex2((b1 + m) * 255)}`;
}

/** Each icon's color, by its URL: found once (the icons are data: URLs, so a changed icon is a new URL). */
const colors = new Map<string, Promise<string>>();

/** The fill color of the icon at `url` (`dominantColor` of it drawn 16 px square); the stand-in if it cannot be drawn. */
export function shellIconColor(url: string): Promise<string> {
  let found = colors.get(url);
  if (!found) {
    found = new Promise<string>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = SAMPLE_PX;
          canvas.height = SAMPLE_PX;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve(STAND_IN_SHELL_COLOR);
          ctx.drawImage(img, 0, 0, SAMPLE_PX, SAMPLE_PX);
          resolve(dominantColor(ctx.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX).data) ?? STAND_IN_SHELL_COLOR);
        } catch {
          resolve(STAND_IN_SHELL_COLOR);
        }
      };
      img.onerror = () => resolve(STAND_IN_SHELL_COLOR);
      img.src = url;
    });
    colors.set(url, found);
  }
  return found;
}
