/**
 * Settings' Keyboard section: Termpaper's own key bindings (settings-keys.ts), each action's list of keys,
 * in a fold-out under the section's heading, closed at first (a search opens it to show what it found).
 */
import type { SectionContext } from '../settings-rows';
import { KeyboardSettings } from '../settings-keys';

export function buildKeyboardSection({ rows, onChanged }: SectionContext): KeyboardSettings {
  const keys = rows.addGroup('keyboard', 'Keyboard');
  const bindingsSection = rows.addSection(keys, 'Key bindings');
  (bindingsSection.previousElementSibling as HTMLElement).dataset.key = 'keyBindingLists';
  return new KeyboardSettings(bindingsSection, (lists) => onChanged('keyBindingLists', lists));
}
