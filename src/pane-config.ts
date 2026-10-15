/**
 * Per-pane settings, opened from the pane's right-click menu: the shell, the
 * folder to start in and a command to run at start, plus the (global) pane
 * bar height. Shell, folder and command apply when the pane next starts
 * (a restore, or a preset); the running shell is never restarted.
 */

import { invoke } from '@tauri-apps/api/core';
import { getSettings, updateSetting } from './settings';
import { listShells, pickerEntries } from './shell-picker';
import { paneMeta } from './split-view';
import type { ViewLeaf } from './split-view';

let open: HTMLElement | null = null;

export function closePaneConfig(): void {
  open?.remove();
  open = null;
}

export async function openPaneConfig(leaf: ViewLeaf): Promise<void> {
  closePaneConfig();
  const panel = document.createElement('div');
  panel.className = 'pane-config';
  open = panel;

  const title = document.createElement('div');
  title.className = 'pane-config-title';
  title.textContent = 'Pane settings';
  panel.appendChild(title);

  const row = (label: string, control: HTMLElement) => {
    const el = document.createElement('label');
    el.className = 'pane-config-row';
    const text = document.createElement('span');
    text.textContent = label;
    el.append(text, control);
    panel.appendChild(el);
  };

  const saveMeta = () => {
    const meta = paneMeta(leaf.shellPath, { paneId: leaf.paneId, startCwd: leaf.startCwd, command: leaf.initialCommand });
    invoke('set_session_meta', { sessionId: leaf.sessionId, meta }).catch(() => {});
  };

  const shell = document.createElement('select');
  const { entries, selected } = pickerEntries(await listShells(), leaf.shellPath);
  for (const entry of entries) {
    const option = document.createElement('option');
    option.value = entry.path;
    option.textContent = entry.name;
    shell.appendChild(option);
  }
  shell.selectedIndex = selected;
  shell.addEventListener('change', () => {
    leaf.shellPath = shell.value;
    saveMeta();
  });
  row('Shell', shell);

  const text = (value: string | null, placeholder: string, set: (v: string | null) => void) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    input.value = value ?? '';
    input.placeholder = placeholder;
    input.addEventListener('change', () => {
      set(input.value.trim() || null);
      saveMeta();
    });
    return input;
  };
  row('Starting folder', text(leaf.startCwd, 'Last folder, else default', (v) => { leaf.startCwd = v; }));
  row('Initial command', text(leaf.initialCommand, 'None', (v) => { leaf.initialCommand = v; }));

  const height = document.createElement('input');
  height.type = 'number';
  height.min = '1';
  height.max = '48';
  height.value = String(getSettings().paneHeaderHeight);
  height.addEventListener('change', () => {
    const v = Math.max(1, Math.min(48, Math.round(Number(height.value) || 1)));
    height.value = String(v);
    updateSetting('paneHeaderHeight', v);
  });
  row('Pane bar height (all panes)', height);

  const note = document.createElement('div');
  note.className = 'pane-config-note';
  note.textContent = 'Shell, folder and command apply the next time this pane starts.';
  panel.appendChild(note);

  const done = document.createElement('button');
  done.className = 'pane-config-done';
  done.textContent = 'Done';
  done.addEventListener('click', finish);
  panel.appendChild(done);

  function finish(): void {
    // Commit a field still being edited.
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.removeEventListener('mousedown', onOutside, true);
    closePaneConfig();
    requestAnimationFrame(() => leaf.terminal.focus());
  }
  function onOutside(e: MouseEvent): void {
    if (!panel.contains(e.target as Node)) finish();
  }

  panel.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      finish();
    }
  });
  panel.addEventListener('keyup', (e) => e.stopPropagation());

  leaf.container.appendChild(panel);
  document.addEventListener('mousedown', onOutside, true);
  shell.focus();
}
