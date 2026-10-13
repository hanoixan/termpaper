import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { setNewDropdownMode } from '../src/tab-manager';

describe('setNewDropdownMode', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="titlebar-new-tab-wrapper">
        <button id="titlebar-new-tab">+</button>
        <button id="titlebar-new-window">[+]</button>
        <div id="titlebar-new-dropdown"></div>
      </div>`;
    Object.defineProperty(document.getElementById('titlebar-new-tab')!, 'offsetLeft', { value: 0 });
    Object.defineProperty(document.getElementById('titlebar-new-window')!, 'offsetLeft', { value: 36 });
  });

  it('opens under the [+] button in window mode', () => {
    setNewDropdownMode('window');
    const dropdown = document.getElementById('titlebar-new-dropdown')!;
    expect(dropdown.dataset.mode).toBe('window');
    expect(dropdown.style.left).toBe('36px');
  });

  it('opens under the + button in tab mode', () => {
    setNewDropdownMode('window');
    setNewDropdownMode('tab');
    const dropdown = document.getElementById('titlebar-new-dropdown')!;
    expect(dropdown.dataset.mode).toBe('tab');
    expect(dropdown.style.left).toBe('0px');
  });
});
