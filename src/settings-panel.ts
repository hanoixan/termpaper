import { invoke } from '@tauri-apps/api/core';
import type { Settings } from './settings';
import { fontStack } from './terminal';

/** The settings whose value is of type `T`. */
type KeysOf<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];

/** A setting changed in the panel: its key, and its new value. */
export type SettingChanged = <K extends keyof Settings>(key: K, value: Settings[K]) => void;

export class SettingsPanel {
  private el: HTMLElement;
  private onChanged: SettingChanged;
  /** The checkboxes, sliders and colour pickers, by setting. */
  private controls: Partial<Record<keyof Settings, HTMLInputElement>> = {};
  /** The drop-down lists, by setting. */
  private selects: Partial<Record<keyof Settings, HTMLSelectElement>> = {};
  private labels: Partial<Record<keyof Settings, HTMLElement>> = {};
  private bgImageFilenameEl: HTMLElement | null = null;
  private bgOpacityRow: HTMLElement | null = null;
  private fontSelect: HTMLSelectElement | null = null;
  private fontPreview: HTMLElement | null = null;
  private isOpen = false;

  constructor(onChanged: SettingChanged) {
    this.onChanged = onChanged;
    this.el = document.createElement('div');
    this.el.style.cssText = `
      position: fixed; top: 36px; right: -280px; width: 280px; height: calc(100vh - 36px);
      background: #181825; border-left: 1px solid #313244; z-index: 50;
      transition: right 0.2s ease; overflow-y: auto; font-family: 'Segoe UI', sans-serif;
      color: #cdd6f4; font-size: 12px;
    `;

    // Header
    const header = document.createElement('div');
    header.style.cssText = `
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 12px; border-bottom: 1px solid #313244;
    `;

    const title = document.createElement('span');
    title.textContent = 'Settings';
    title.style.cssText = 'font-size: 14px; font-weight: 600; color: #cdd6f4;';

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '\u00d7';
    closeBtn.style.cssText = `
      background: transparent; border: none; color: #6c7086; font-size: 18px;
      cursor: pointer; width: 24px; height: 24px; display: flex; align-items: center;
      justify-content: center; border-radius: 4px; transition: background 0.1s, color 0.1s;
    `;
    closeBtn.addEventListener('mouseenter', () => { closeBtn.style.background = '#313244'; closeBtn.style.color = '#cdd6f4'; });
    closeBtn.addEventListener('mouseleave', () => { closeBtn.style.background = 'transparent'; closeBtn.style.color = '#6c7086'; });
    closeBtn.addEventListener('click', () => this.close());

    header.appendChild(title);
    header.appendChild(closeBtn);
    this.el.appendChild(header);

    const body = document.createElement('div');
    body.style.cssText = 'padding: 8px 12px;';

    this.addCheckbox(body, 'windowAudioStartsMuted', 'Window Audio Starts Muted', false);
    this.addCheckbox(body, 'restoreSession', 'Restore windows and panes on start', false);
    this.addCheckbox(body, 'alwaysAllowContent', 'Always allow content from programs', false);
    // RFC 11: say what turning it on lets output do.
    this.addHint(body, 'Off: each pane asks first. On: any output shows content without asking, a file shown with cat or a remote server over SSH included, and its pages run scripts (sandboxed, no network).');

    this.addSeparator(body);

    // 3. Window opacity
    this.addSlider(body, 'windowOpacity', 'Window opacity', 10, 100, 1, (v) => `${v}%`);

    this.addSeparator(body);

    // 5. Background color
    this.addColorPicker(body, 'backgroundColor', 'Background color');

    // 6. Background image file picker
    this.addFilePicker(body, 'backgroundImagePath', 'Background image');

    // 7. Background image opacity slider
    this.bgOpacityRow = this.addSlider(body, 'backgroundImageOpacity', 'Background image opacity', 0, 100, 1, (v) => `${v}%`, undefined, 12);

    this.addSeparator(body);

    this.addFontSelect(body);
    this.addSlider(body, 'fontSize', 'Font size', 8, 32, 1, (v) => `${v}px`);
    this.addFontPreview(body);
    this.addSlider(body, 'terminalPadding', 'Terminal padding', 0, 32, 1, (v) => `${v}px`);

    this.addSeparator(body);

    // 9. Default text color
    this.addColorPicker(body, 'defaultTextColor', 'Default text color');

    // 10. Temperature
    this.addSlider(body, 'overrideTemperature', 'Temperature', -100, 100, 1, (v) => {
      const mapped = (v / 100).toFixed(2);
      return `${mapped}`;
    }, (v) => v / 100);

    // 11. Saturation
    this.addSlider(body, 'overrideSaturation', 'Saturation override', 0, 100, 1, (v) => `${v}%`);

    // 12. Brightness
    this.addSlider(body, 'overrideBrightness', 'Brightness override', 0, 100, 1, (v) => `${v}%`);

    this.addSeparator(body);

    // 13. Show tab activity
    this.addCheckbox(body, 'showTabActivity', 'Show tab activity', false);

    this.addCheckbox(body, 'equalizePanes', 'Equal pane sizes on split/close', false);
    this.addSlider(body, 'paneHeaderHeight', 'Pane bar height', 1, 48, 1, (v) => `${v}px`);
    this.addCheckbox(body, 'paneHeaderHoverOnly', 'Show pane bar only on hover', false);
    this.addSlider(body, 'focusMinWidth', 'Focused pane min width', 0, 95, 5, (v) => (v === 0 ? 'Off' : `${v}%`));
    this.addSlider(body, 'focusMinHeight', 'Focused pane min height', 0, 95, 5, (v) => (v === 0 ? 'Off' : `${v}%`));
    this.addSlider(body, 'miniSplitRows', 'Mini split rows', 0, 20, 1, (v) => (v === 0 ? 'Off' : `${Math.max(2, v)} rows`));

    this.addSeparator(body);

    // 14. Spawn behavior
    this.addSelect(body, 'spawnBehavior', 'Spawn behavior', [
      { value: 'newWindow', label: 'New Window' },
      { value: 'newTab', label: 'New Tab' },
    ]);

    this.addSeparator(body);

    // Last (spec 2.6): how ended line feed content becomes a still.
    this.addSelect(body, 'frozenContentCapture', 'Frozen Content Capture', [
      { value: 'page', label: 'Page render' },
      { value: 'screen', label: 'Screen capture' },
    ]);

    this.el.appendChild(body);
  }

  get element(): HTMLElement {
    return this.el;
  }

  /** Installed monospace fonts, each listed in its own face; applied as soon as it is selected. */
  private addFontSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 6px 0;';
    const lbl = document.createElement('span');
    lbl.textContent = 'Font';
    lbl.style.cssText = 'color: #a6adc8; flex: 1;';
    const select = document.createElement('select');
    select.style.cssText = 'background: #313244; border: 1px solid #45475a; color: #cdd6f4; border-radius: 4px; padding: 2px 6px; font-size: 12px; cursor: pointer; max-width: 150px;';
    const apply = () => this.onChanged('fontFamily', select.value);
    select.addEventListener('input', apply);
    select.addEventListener('change', apply);
    this.fontSelect = select;
    row.appendChild(lbl);
    row.appendChild(select);
    parent.appendChild(row);

    invoke<string[]>('list_monospace_fonts').then((fonts) => {
      // Rebuild in sorted order; keep the saved font even if it isn't installed.
      const current = select.value;
      select.replaceChildren();
      for (const family of fonts) this.ensureFontOption(family);
      if (current) {
        this.ensureFontOption(current);
        select.value = current;
      }
    }).catch((err) => console.warn('Failed to list fonts:', err));
  }

  private ensureFontOption(family: string): void {
    if (!this.fontSelect) return;
    if (Array.from(this.fontSelect.options).some((o) => o.value === family)) return;
    const option = document.createElement('option');
    option.value = family;
    option.textContent = family;
    option.style.fontFamily = `"${family}", monospace`;
    this.fontSelect.appendChild(option);
  }

  private addFontPreview(parent: HTMLElement): void {
    const preview = document.createElement('div');
    preview.textContent = 'The quick brown fox 0O 1lI {}[] => !=';
    preview.style.cssText = 'padding: 6px 8px; margin: 2px 0 6px; background: #11111b; border-radius: 4px; color: #cdd6f4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
    this.fontPreview = preview;
    parent.appendChild(preview);
  }

  private addSeparator(parent: HTMLElement): void {
    const sep = document.createElement('div');
    sep.style.cssText = 'height: 1px; background: #313244; margin: 8px 0;';
    parent.appendChild(sep);
  }

  /** A line of small text under the control before it. */
  private addHint(parent: HTMLElement, text: string): void {
    const hint = document.createElement('div');
    hint.textContent = text;
    hint.style.cssText = 'font-size: 11px; line-height: 1.35; color: #6c7086; padding: 0 0 6px 24px;';
    parent.appendChild(hint);
  }

  private addCheckbox(parent: HTMLElement, key: KeysOf<boolean>, label: string, disabled: boolean): void {
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 6px 0;';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.disabled = disabled;
    input.style.cssText = disabled ? 'opacity: 0.4; cursor: not-allowed;' : 'cursor: pointer;';
    this.controls[key] = input;

    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.style.cssText = disabled ? 'opacity: 0.4;' : '';

    row.appendChild(input);
    row.appendChild(lbl);

    if (disabled) {
      const badge = document.createElement('span');
      badge.textContent = 'Coming soon';
      badge.style.cssText = `
        font-size: 10px; color: #6c7086; background: #313244; padding: 1px 6px;
        border-radius: 3px; margin-left: auto;
      `;
      row.appendChild(badge);
    }

    input.addEventListener('change', () => {
      this.onChanged(key, input.checked);
    });

    parent.appendChild(row);
  }

  private addSlider(
    parent: HTMLElement,
    key: KeysOf<number>,
    label: string,
    min: number,
    max: number,
    step: number,
    formatValue: (v: number) => string,
    mapValue?: (v: number) => number,
    indent?: number,
  ): HTMLElement {
    const row = document.createElement('div');
    row.style.cssText = `padding: 6px 0;${indent ? ` padding-left: ${indent}px;` : ''}`;

    const labelRow = document.createElement('div');
    labelRow.style.cssText = 'display: flex; justify-content: space-between; margin-bottom: 4px;';

    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.style.cssText = 'color: #a6adc8;';

    const val = document.createElement('span');
    val.textContent = formatValue(min);
    val.style.cssText = 'color: #6c7086;';
    this.labels[key] = val;

    labelRow.appendChild(lbl);
    labelRow.appendChild(val);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.style.cssText = 'width: 100%; accent-color: #89b4fa; cursor: pointer;';
    this.controls[key] = input;

    input.addEventListener('input', () => {
      const raw = Number(input.value);
      val.textContent = formatValue(raw);
      const mapped = mapValue ? mapValue(raw) : raw;
      this.onChanged(key, mapped);
    });

    row.appendChild(labelRow);
    row.appendChild(input);
    parent.appendChild(row);
    return row;
  }

  private addColorPicker(parent: HTMLElement, key: KeysOf<string>, label: string): void {
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 6px 0;';

    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.style.cssText = 'color: #a6adc8; flex: 1;';

    const hexLabel = document.createElement('span');
    hexLabel.style.cssText = 'color: #6c7086; font-family: "Cascadia Code", monospace; font-size: 11px;';
    this.labels[key] = hexLabel;

    const input = document.createElement('input');
    input.type = 'color';
    input.style.cssText = `
      width: 28px; height: 28px; border: 1px solid #313244; border-radius: 4px;
      background: transparent; cursor: pointer; padding: 0;
    `;
    this.controls[key] = input;

    input.addEventListener('input', () => {
      hexLabel.textContent = input.value;
      this.onChanged(key, input.value);
    });

    row.appendChild(lbl);
    row.appendChild(hexLabel);
    row.appendChild(input);
    parent.appendChild(row);
  }

  private addFilePicker(parent: HTMLElement, key: KeysOf<string>, label: string): void {
    const row = document.createElement('div');
    row.style.cssText = 'padding: 6px 0;';

    const lbl = document.createElement('div');
    lbl.textContent = label;
    lbl.style.cssText = 'color: #a6adc8; margin-bottom: 4px;';

    const controlRow = document.createElement('div');
    controlRow.style.cssText = 'display: flex; align-items: center; gap: 4px;';

    const filenameEl = document.createElement('span');
    filenameEl.textContent = 'None';
    filenameEl.style.cssText = `
      flex: 1; color: #6c7086; font-family: "Cascadia Code", monospace; font-size: 11px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl;
      text-align: left;
    `;
    this.bgImageFilenameEl = filenameEl;

    const browseBtn = document.createElement('button');
    browseBtn.textContent = '...';
    browseBtn.style.cssText = `
      background: #313244; border: 1px solid #45475a; color: #cdd6f4; border-radius: 4px;
      padding: 2px 8px; cursor: pointer; font-size: 11px;
      transition: background 0.1s;
    `;
    browseBtn.addEventListener('mouseenter', () => { browseBtn.style.background = '#45475a'; });
    browseBtn.addEventListener('mouseleave', () => { browseBtn.style.background = '#313244'; });
    browseBtn.addEventListener('click', async () => {
      try {
        const path = await invoke<string | null>('pick_image_file');
        if (path) {
          this.onChanged(key, path);
          this.displayFilename(path);
          this.updateBgOpacityEnabled(true);
        }
      } catch (e) {
        console.warn('Failed to pick image:', e);
      }
    });

    const clearBtn = document.createElement('button');
    clearBtn.textContent = '\u00d7';
    clearBtn.style.cssText = `
      background: #313244; border: 1px solid #45475a; color: #cdd6f4; border-radius: 4px;
      padding: 2px 6px; cursor: pointer; font-size: 14px; line-height: 1;
      transition: background 0.1s;
    `;
    clearBtn.addEventListener('mouseenter', () => { clearBtn.style.background = '#45475a'; });
    clearBtn.addEventListener('mouseleave', () => { clearBtn.style.background = '#313244'; });
    clearBtn.addEventListener('click', () => {
      this.onChanged(key, '');
      this.displayFilename('');
      this.updateBgOpacityEnabled(false);
    });

    controlRow.appendChild(filenameEl);
    controlRow.appendChild(browseBtn);
    controlRow.appendChild(clearBtn);
    row.appendChild(lbl);
    row.appendChild(controlRow);
    parent.appendChild(row);
  }

  private addSelect<K extends KeysOf<string>>(parent: HTMLElement, key: K, label: string, options: { value: Settings[K]; label: string }[]): void {
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 6px 0;';
    const lbl = document.createElement('span');
    lbl.textContent = label;
    lbl.style.cssText = 'color: #a6adc8; flex: 1;';
    const select = document.createElement('select');
    select.style.cssText = 'background: #313244; border: 1px solid #45475a; color: #cdd6f4; border-radius: 4px; padding: 2px 6px; font-size: 12px; cursor: pointer;';
    for (const opt of options) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      select.appendChild(o);
    }
    this.selects[key] = select;
    select.addEventListener('change', () => {
      const chosen = options.find((o) => o.value === select.value);
      if (chosen) this.onChanged(key, chosen.value);
    });
    row.appendChild(lbl);
    row.appendChild(select);
    parent.appendChild(row);
  }

  private displayFilename(path: string): void {
    if (!this.bgImageFilenameEl) return;
    if (!path) {
      this.bgImageFilenameEl.textContent = 'None';
      this.bgImageFilenameEl.style.color = '#6c7086';
    } else {
      const name = path.replace(/\\/g, '/').split('/').pop() || path;
      this.bgImageFilenameEl.textContent = name;
      this.bgImageFilenameEl.style.color = '#cdd6f4';
    }
  }

  private updateBgOpacityEnabled(hasImage: boolean): void {
    if (!this.bgOpacityRow) return;
    this.bgOpacityRow.style.opacity = hasImage ? '1' : '0.4';
    const input = this.controls.backgroundImageOpacity;
    if (input) {
      input.disabled = !hasImage;
      input.style.cursor = hasImage ? 'pointer' : 'not-allowed';
    }
  }

  loadValues(settings: Settings): void {
    // Checkboxes
    for (const key of ['windowAudioStartsMuted', 'restoreSession', 'paneHeaderHoverOnly', 'alwaysAllowContent'] as const) {
      if (this.controls[key]) this.controls[key].checked = settings[key];
    }
    if (this.controls.showTabActivity) {
      this.controls.showTabActivity.checked = settings.showTabActivity;
    }
    if (this.controls.equalizePanes) {
      this.controls.equalizePanes.checked = settings.equalizePanes;
    }

    // Sliders
    this.setSlider('windowOpacity', settings.windowOpacity, (v) => `${v}%`);
    this.setSlider('overrideTemperature', settings.overrideTemperature * 100, (v) => `${(v / 100).toFixed(2)}`);
    this.setSlider('overrideSaturation', settings.overrideSaturation, (v) => `${v}%`);
    this.setSlider('overrideBrightness', settings.overrideBrightness, (v) => `${v}%`);
    this.setSlider('backgroundImageOpacity', settings.backgroundImageOpacity, (v) => `${v}%`);
    this.setSlider('terminalPadding', settings.terminalPadding, (v) => `${v}px`);
    this.setSlider('fontSize', settings.fontSize, (v) => `${v}px`);
    this.setSlider('paneHeaderHeight', settings.paneHeaderHeight, (v) => `${v}px`);
    this.setSlider('focusMinWidth', settings.focusMinWidth, (v) => (v === 0 ? 'Off' : `${v}%`));
    this.setSlider('focusMinHeight', settings.focusMinHeight, (v) => (v === 0 ? 'Off' : `${v}%`));
    this.setSlider('miniSplitRows', settings.miniSplitRows, (v) => (v === 0 ? 'Off' : `${Math.max(2, v)} rows`));

    // Font
    if (this.fontSelect) {
      this.ensureFontOption(settings.fontFamily);
      this.fontSelect.value = settings.fontFamily;
    }
    if (this.fontPreview) {
      this.fontPreview.style.fontFamily = fontStack(settings.fontFamily);
      this.fontPreview.style.fontSize = `${settings.fontSize}px`;
    }

    // Color pickers
    this.setColor('backgroundColor', settings.backgroundColor);
    this.setColor('defaultTextColor', settings.defaultTextColor);

    // Background image
    this.displayFilename(settings.backgroundImagePath);
    this.updateBgOpacityEnabled(!!settings.backgroundImagePath);

    // Select controls
    for (const key of ['spawnBehavior', 'frozenContentCapture'] as const) {
      const select = this.selects[key];
      if (select) select.value = settings[key];
    }
  }

  private setSlider(key: KeysOf<number>, value: number, format: (v: number) => string): void {
    const input = this.controls[key];
    if (input) {
      input.value = String(value);
      const label = this.labels[key];
      if (label) label.textContent = format(value);
    }
  }

  private setColor(key: KeysOf<string>, value: string): void {
    const input = this.controls[key];
    if (input) {
      input.value = value;
      const label = this.labels[key];
      if (label) label.textContent = value;
    }
  }

  open(): void {
    this.isOpen = true;
    this.el.style.right = '0px';
  }

  close(): void {
    this.isOpen = false;
    this.el.style.right = '-280px';
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }
}
