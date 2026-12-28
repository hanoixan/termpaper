/**
 * Settings' Background section: behind the panes an image, or a webpage (background-page.ts), with the
 * opacity of either, the rows of the type not chosen hidden; the page's own settings, Screen space, and
 * what a page may do (a GPU, the system's sound, the network).
 */
import { FileArrows } from '../background-files';
import { optionsOf, PageOptionsArea, withOptions } from '../background-options';
import { invoke } from '../invoke';
import { warnWith } from '../log';
import { percent, type KeysOf, type SectionContext, type SectionLoader } from '../settings-rows';

/** The line under Screen space where it can be had. */
const SCREEN_SPACE_HINT = 'The background spans every monitor as one picture; each window shows its own part of it.';

/** The Background section: its loader, and what the window tells it. */
export interface BackgroundSection {
  load: SectionLoader;
  /** Why the background webpage is not shown (null: it is, or none is asked for). */
  showBackgroundError(why: string | null): void;
  /**
   * Why Screen space did not work after all in this window (KWin did not report its place: the background
   * stays in the window), or null: it does.
   */
  showScreenSpaceError(why: string | null): void;
}

export function buildBackgroundSection(ctx: SectionContext): BackgroundSection {
  const { rows, platform } = ctx;
  const background = rows.addGroup('background', 'Background');
  rows.addSelect(background, 'backgroundType', 'Background type', [
    { value: 'image', label: 'Image' },
    { value: 'webpage', label: 'Webpage' },
  ]);
  /** The opacity's row, dimmed without an image or a page. */
  let opacityRow: HTMLElement | null = null;
  const setOpacityEnabled = (hasImage: boolean): void => {
    if (!opacityRow) return;
    // Dimmed, its slider off, without an image or a page.
    opacityRow.classList.toggle('settings-block-disabled', !hasImage);
    const input = rows.controls.backgroundImageOpacity;
    if (input) input.disabled = !hasImage;
  };
  const image = addFilePicker(ctx, background, 'backgroundImagePath', 'Background image', setOpacityEnabled);
  const page = addPageUrl(ctx, background);
  /** The background's rows for an image (its file) and for a webpage (its URL, its network access), shown by Background type. */
  const imageRows = [image.row];
  const pageRows = [page.row];
  opacityRow = rows.addSlider(background, 'backgroundImageOpacity', 'Background opacity', 0, 100, 1, percent, 1, 12);
  const pageOptions = addPageOptions(ctx, background);
  pageRows.push(pageOptions.element);
  const screenSpaceHint = addScreenSpace(ctx, background);
  pageRows.push(
    rows.addCheckbox(background, 'backgroundSoftwareGl', 'Animate without a GPU'),
    rows.addHint(background, 'Where WebGL is drawn in software (no GPU, or a remote or virtual machine), a page shows a '
      + 'still picture. On: it animates anyway, on the CPU.'),
    rows.addCheckbox(background, 'backgroundSound', 'Backgrounds may react to sound'),
    rows.addHint(background, 'On: a page that reacts to sound is given what the system plays, as its loudness, its beat and the '
      + 'hits in it, while it shows; never the sound itself. Off: nothing is listened to.'),
    rows.addCheckbox(background, 'backgroundPageNetwork', 'Background has network access'),
    rows.addHint(background, 'Off: only the page itself loads, from its folder or address, and nothing else reaches the network. '
      + 'On: it loads as a page does, but keeps no cookies or storage, and shows no frames from other sites.'),
  );

  return {
    load: (settings) => {
      const isPage = settings.backgroundType === 'webpage';
      for (const row of imageRows) row.hidden = isPage;
      for (const row of pageRows) row.hidden = !isPage;
      image.display(settings.backgroundImagePath);
      image.arrows.show(settings.backgroundImagePath);
      page.arrows.show(settings.backgroundPageUrl);
      if (document.activeElement !== page.input) page.input.value = settings.backgroundPageUrl;
      ctx.setLoaded(settings);
      pageOptions.show(isPage ? settings.backgroundPageUrl : '');
      if (rows.controls.backgroundScreenSpace) rows.controls.backgroundScreenSpace.checked = settings.backgroundScreenSpace && !platform.screenSpaceOff;
      setOpacityEnabled(isPage ? !!settings.backgroundPageUrl.trim() : !!settings.backgroundImagePath);
    },
    showBackgroundError: (why) => {
      const row = page.error;
      row.hidden = why === null;
      const text = row.querySelector('.settings-error');
      if (text) text.textContent = why ?? '';
    },
    showScreenSpaceError: (why) => {
      if (platform.screenSpaceOff) return;
      screenSpaceHint.textContent = why ?? SCREEN_SPACE_HINT;
      screenSpaceHint.classList.toggle('settings-error', why !== null);
    },
  };
}

/** The background image's row: its file's name, a file dialog (...), and × for none; with the arrows to its folder's other images. */
function addFilePicker(
  { rows, onChanged }: SectionContext, parent: HTMLElement, key: KeysOf<string>, label: string, setOpacityEnabled: (hasImage: boolean) => void,
): { row: HTMLElement; arrows: FileArrows; display(path: string): void } {
  const row = document.createElement('div');
  row.className = 'settings-block';

  const lbl = document.createElement('div');
  lbl.textContent = label;
  lbl.className = 'settings-label settings-label-above';

  const controlRow = document.createElement('div');
  controlRow.className = 'settings-file-row';

  const filenameEl = document.createElement('span');
  filenameEl.textContent = 'None';
  filenameEl.className = 'settings-mono settings-filename';
  const display = (path: string): void => {
    if (!path) {
      filenameEl.textContent = 'None';
    } else {
      const name = path.replace(/\\/g, '/').split('/').pop() || path;
      filenameEl.textContent = name;
    }
    filenameEl.classList.toggle('settings-filename-chosen', !!path);
  };

  const browseBtn = document.createElement('button');
  browseBtn.textContent = '...';
  browseBtn.className = 'settings-button settings-browse';
  browseBtn.addEventListener('click', () => {
    invoke<string | null>('pick_image_file').then((path) => {
      if (path) {
        onChanged(key, path);
        display(path);
        setOpacityEnabled(true);
      }
    }).catch(warnWith('settings', 'Could not pick an image:'));
  });

  const clearBtn = document.createElement('button');
  clearBtn.textContent = '×';
  clearBtn.className = 'settings-button settings-clear';
  clearBtn.addEventListener('click', () => {
    onChanged(key, '');
    display('');
    setOpacityEnabled(false);
  });

  controlRow.appendChild(filenameEl);
  controlRow.appendChild(browseBtn);
  controlRow.appendChild(clearBtn);
  // Over the file: the previous and next image in its folder.
  const arrows = new FileArrows('image', (path) => {
    onChanged(key, path);
    display(path);
    setOpacityEnabled(true);
  });
  row.appendChild(rows.fileHead(lbl, arrows));
  row.appendChild(controlRow);
  row.dataset.searchLabel = label;
  row.dataset.key = key;
  parent.appendChild(row);
  return { row, arrows, display };
}

/**
 * The background webpage's place: a full path, a `file:` URL or an `http(s)` one. Taken as it is
 * committed (Enter, or leaving the field), not at each key: each change loads the page again.
 */
function addPageUrl({ rows, platform, onChanged }: SectionContext, parent: HTMLElement): { row: HTMLElement; input: HTMLInputElement; arrows: FileArrows; error: HTMLElement } {
  const row = document.createElement('div');
  row.className = 'settings-block';
  const lbl = document.createElement('div');
  lbl.textContent = 'Background webpage';
  lbl.className = 'settings-label settings-label-above';
  // Over the address: the previous and next page in its folder, which load as one picked would.
  const arrows = new FileArrows('webpage', (url) => {
    input.value = url;
    onChanged('backgroundPageUrl', url);
  });
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'settings-text';
  input.dataset.setting = 'backgroundPageUrl';
  input.placeholder = 'A path, file:// or http(s):// address';
  input.addEventListener('change', () => onChanged('backgroundPageUrl', input.value.trim()));
  // Browse...: a page from a file dialog that opens in the folder of those installed with Termpaper, as a
  // file:// address (background_page.rs `pick_background_page`).
  const browse = document.createElement('button');
  browse.type = 'button';
  browse.className = 'settings-button settings-browse settings-page-browse';
  browse.textContent = 'Browse…';
  browse.addEventListener('click', () => {
    invoke<string | null>('pick_background_page').then((url) => {
      if (!url) return;
      input.value = url;
      onChanged('backgroundPageUrl', url);
    }).catch(warnWith('settings', 'Could not pick a background page:'));
  });
  const field = document.createElement('div');
  field.className = 'settings-file-row';
  field.append(input, browse);
  // A local page reads its own folder and the folders under it, never a hidden one.
  const hint = document.createElement('div');
  hint.className = 'settings-hint settings-hint-flush';
  hint.textContent = 'A full path, ~/..., file:// or http(s)://. A local page can read the files of its own folder: give it a folder of its own.';
  // Why the page is not shown, then Load again on a line of its own under it, at the field's left edge.
  const error = document.createElement('div');
  error.className = 'settings-page-error';
  error.hidden = true;
  const why = document.createElement('div');
  why.className = 'settings-hint settings-hint-flush settings-error';
  const again = document.createElement('button');
  again.type = 'button';
  again.className = 'settings-button settings-browse';
  again.textContent = 'Load again';
  again.addEventListener('click', () => platform.backgroundRetry?.());
  error.append(why, again);
  row.append(rows.fileHead(lbl, arrows), field, hint, error);
  row.dataset.searchLabel = 'Background webpage';
  row.dataset.key = 'backgroundPageUrl';
  parent.appendChild(row);
  return { row, input, arrows, error };
}

/**
 * Page settings, under the webpage's address: its Quality, and the settings the page declares, each saved
 * for the address it has (`backgroundPageOptions`).
 */
function addPageOptions({ onChanged, loaded }: SectionContext, parent: HTMLElement): PageOptionsArea {
  const area = new PageOptionsArea(
    (address, options) => onChanged('backgroundPageOptions', withOptions(loaded()?.backgroundPageOptions, address, options)),
    (address) => optionsOf(loaded()?.backgroundPageOptions, address),
  );
  area.element.dataset.key = 'backgroundPageOptions';
  parent.appendChild(area.element);
  return area;
}

/**
 * Screen space, for either background (screen-space.ts): off, with why, where a window cannot know its
 * place; then it shows unticked, whatever is saved. The line under it, returned: what it does, why it is
 * off here, or why it did not work after all.
 */
function addScreenSpace({ rows, platform }: SectionContext, parent: HTMLElement): HTMLElement {
  const why = platform.screenSpaceOff ?? null;
  const row = rows.addCheckbox(parent, 'backgroundScreenSpace', 'Screen space');
  const input = rows.controls.backgroundScreenSpace;
  if (why && input) {
    input.disabled = true;
    row.classList.add('settings-block-disabled');
    row.title = why;
  }
  return rows.addHint(parent, why ?? SCREEN_SPACE_HINT);
}
