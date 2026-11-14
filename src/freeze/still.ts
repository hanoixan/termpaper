/**
 * Stills (spec 2.2): what ended l=f line feed content becomes. A Still is a
 * bitmap with alpha, at device pixels; it is shown as an <img> at the content's
 * rows and size, from a PNG data: URL so the pane can carry it to another window.
 * Both fill the item (.termpaper-still, .termpaper-still-empty: src/styles/panes.css).
 */

export interface Still {
  /** The picture: a bitmap, or the page's own PNG (a page render, which sends no bitmap: page-render.ts). */
  readonly bitmap?: ImageBitmap;
  readonly png?: Blob;
  /** The bitmap's size, in device pixels (CSS size × devicePixelRatio), from either method. */
  readonly width: number;
  readonly height: number;
}

/** CSS pixels. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * What content becomes when neither method could freeze it (spec 2.5): an empty box of its size.
 * @internal Exported for its tests.
 */
export function emptyBox(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'termpaper-still-empty';
  return box;
}

function image(url: string): HTMLImageElement {
  const img = document.createElement('img');
  img.className = 'termpaper-still';
  img.src = url;
  return img;
}

/** The PNG of a still, encoded off the UI thread (toBlob), as a data: URL. */
async function dataUrl(still: Still): Promise<string> {
  if (still.png) return blobUrl(still.png);
  if (!still.bitmap) throw new Error('no picture');
  const canvas = document.createElement('canvas');
  canvas.width = still.width;
  canvas.height = still.height;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('no 2D context');
  g.drawImage(still.bitmap, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
  canvas.width = canvas.height = 0;
  return blobUrl(blob);
}

/** A PNG as a data: URL. */
function blobUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The still as an <img>, decoded before it is shown so the swap never blinks; an empty box without one. Closes the bitmap. */
export async function stillPicture(still: Still | null): Promise<HTMLElement> {
  if (!still) return emptyBox();
  try {
    const img = image(await dataUrl(still));
    await img.decode();
    return img;
  } catch {
    return emptyBox();
  } finally {
    still.bitmap?.close();
  }
}

/** A still saved with the pane (SavedContent): an <img>, or an empty box for ''. */
export function savedPicture(url: string): HTMLElement {
  return url ? image(url) : emptyBox();
}
