import type { WindowAudio } from './window-audio';
import { log } from '../log';

/**
 * The pane menu's audio section (spec 4.4): "Mute Window Audio", a checkbox
 * for this window, followed by a divider. The menu adds it directly above
 * "Pane Settings…", after that group's own divider. Until the window's audio
 * has started, its state is not known, so the item is shown disabled and
 * unchecked rather than claiming the window is unmuted.
 */
export function appendAudioSection(menu: HTMLElement, audio: Pick<WindowAudio, 'ready' | 'state' | 'setMuted'>, hide: () => void): void {
  const ready = audio.ready;
  const muted = ready && audio.state.muted;
  const item = document.createElement('div');
  item.className = 'split-menu-item';
  item.setAttribute('role', 'menuitemcheckbox');
  item.setAttribute('aria-checked', String(muted));
  if (!ready) item.setAttribute('aria-disabled', 'true');
  item.textContent = `${muted ? '✓' : ' '} Mute Window Audio`;
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    hide();
    if (!ready) return;
    audio.setMuted(!muted).catch((err) => log.warn('audio', 'Could not mute the window:', err));
  });
  menu.appendChild(item);
  const divider = document.createElement('div');
  divider.className = 'split-menu-divider';
  menu.appendChild(divider);
}
