/**
 * Settings' About Termpaper section, the last, after Experimental (shown only when a flag is declared): the version, the copyright and the license, and the
 * license files Termpaper ships (src-tauri/src/licenses.rs), each shown in the section at a press of its
 * button. The macOS menu bar's About Termpaper (the app menu's and Help's) opens Settings here
 * (SettingsPanel.openAbout).
 */
import { invoke } from '../invoke';
import { warnWith } from '../log';
import type { SectionContext } from '../settings-rows';

/** The section's id (its entry in the table of contents). */
export const ABOUT_SECTION = 'about';

/** The files shown, by the name license_text knows, with their button's text. @internal Exported for its tests. */
export const LICENSE_FILES: readonly (readonly [name: string, label: string])[] = [
  ['MIT.txt', 'MIT License'],
  ['Apache-2.0.txt', 'Apache License 2.0'],
  ['THIRD_PARTY_NOTICES.md', 'Third-party notices'],
  ['THIRD_PARTY_LICENSES.md', 'Third-party licenses'],
];

/** What `name` reads, or a line saying this build has no such file (a development build lacks the generated one). */
async function licenseText(name: string): Promise<string> {
  const text = await invoke<string | null>('license_text', { name });
  return text ?? `${name} is not in this build: a release build has it.`;
}

export function buildAboutSection({ rows }: SectionContext): void {
  const parent = rows.addGroup(ABOUT_SECTION, 'About Termpaper');
  parent.classList.add('settings-about-section');
  const line = (text: string, className = 'settings-about-line') => {
    const row = document.createElement('div');
    row.className = `settings-row ${className}`;
    const span = document.createElement('span');
    span.className = 'settings-label settings-label-wide';
    span.textContent = text;
    row.appendChild(span);
    row.dataset.searchLabel = text;
    parent.appendChild(row);
    return span;
  };
  line(`Termpaper ${__APP_VERSION__}`, 'settings-about-version');
  line('Copyright 2026 Sean Dunn');
  line('Licensed under the MIT License or the Apache License 2.0, at your option (MIT OR Apache-2.0).');

  const buttons = document.createElement('div');
  buttons.className = 'settings-row settings-about-files';
  buttons.dataset.searchLabel = 'Licenses third-party notices';
  const shown = document.createElement('pre');
  shown.className = 'settings-about-text';
  shown.hidden = true;
  let showing: string | null = null;
  for (const [name, label] of LICENSE_FILES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-button';
    button.textContent = label;
    button.dataset.license = name;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => {
      const again = showing === name;
      showing = again ? null : name;
      for (const b of buttons.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === button && !again));
      if (again) {
        shown.hidden = true;
        shown.textContent = '';
        return;
      }
      shown.hidden = false;
      shown.textContent = 'Loading...';
      licenseText(name).then((text) => {
        if (showing === name) shown.textContent = text;
      }, (err: unknown) => {
        if (showing === name) shown.textContent = `${label} could not be read.`;
        warnWith('about', 'license_text failed:')(err);
      });
    });
    buttons.appendChild(button);
  }
  parent.append(buttons, shown);
}
