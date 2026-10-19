import type { WindowAudio } from './window-audio';

/**
 * The pane menu's audio section (spec 4.4): "Mute Window Audio", a checkbox
 * for this window, followed by a divider. The menu adds it directly above
 * "Pane Settings…", after that group's own divider.
 */
export function appendAudioSection(menu: HTMLElement, audio: Pick<WindowAudio, 'state' | 'setMuted'>, hide: () => void): void {
  const muted = audio.state.muted;
  const item = document.createElement('div');
  item.className = 'split-menu-item';
  item.setAttribute('role', 'menuitemcheckbox');
  item.setAttribute('aria-checked', String(muted));
  item.textContent = `${muted ? '✓' : ' '} Mute Window Audio`;
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    hide();
    audio.setMuted(!muted).catch((err) => console.warn('[audio] mute', err));
  });
  menu.appendChild(item);
  const divider = document.createElement('div');
  divider.className = 'split-menu-divider';
  menu.appendChild(divider);
}
