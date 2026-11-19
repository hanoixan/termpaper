import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { parseSettings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';
import { checksAtStart, describeUpdate, Updates } from '../src/updates';
import type { UpdateStatus } from '../src/updates';
import * as contract from '../src/generated/contract';

const installed: UpdateStatus = { version: '0.1.0', installed: true };
const read = (path: string) => JSON.parse(readFileSync(resolve(__dirname, '..', path), 'utf8'));

/** An invoke that answers the update commands as `answers` has them (a function throws to fail). */
function fakeInvoke(answers: Record<string, unknown>) {
  const calls: string[] = [];
  const call = vi.fn(async (cmd: string) => {
    calls.push(cmd);
    const answer = answers[cmd];
    if (typeof answer === 'function') return (answer as () => unknown)();
    return answer;
  });
  return { call: call as never, calls };
}

describe('updates', () => {
  it('says where this copy stands, and which button it offers', () => {
    expect(describeUpdate({ kind: 'idle' }, null)).toEqual({ text: '', button: null, busy: false });
    expect(describeUpdate({ kind: 'idle' }, { version: '0.1.0', installed: false })).toMatchObject({ button: null });
    expect(describeUpdate({ kind: 'idle' }, { version: '0.1.0', installed: false }).text).toContain('not installed by it');
    expect(describeUpdate({ kind: 'idle' }, installed)).toMatchObject({ text: 'Version 0.1.0.', button: 'check' });
    expect(describeUpdate({ kind: 'checking' }, installed)).toMatchObject({ button: 'check', busy: true });
    expect(describeUpdate({ kind: 'current' }, installed).text).toBe('Version 0.1.0 is the latest.');
    const update = { version: '0.2.0', notes: null };
    expect(describeUpdate({ kind: 'available', update }, installed)).toMatchObject({ button: 'install', busy: false });
    expect(describeUpdate({ kind: 'installing', update }, installed)).toMatchObject({ button: 'install', busy: true });
    expect(describeUpdate({ kind: 'failed', why: 'offline' }, installed)).toMatchObject({ text: 'Could not check for updates: offline', button: 'check' });
  });

  it('checks at start only when Settings has it on, in an installed copy, outside a self-test', () => {
    const on = { setting: true, installed: true, firstWindow: true, selfTest: false };
    expect(checksAtStart(on)).toBe(true);
    expect(checksAtStart({ ...on, setting: false })).toBe(false);
    expect(checksAtStart({ ...on, installed: false })).toBe(false);
    expect(checksAtStart({ ...on, firstWindow: false })).toBe(false);
    expect(checksAtStart({ ...on, selfTest: true })).toBe(false);
    expect(parseSettings('{}').checkForUpdates).toBe(true);
    expect(parseSettings('{"checkForUpdates":false}').checkForUpdates).toBe(false);
  });

  it('checks through update_check and installs through update_install', async () => {
    const { call, calls } = fakeInvoke({ update_status: installed, update_check: { version: '0.2.0', notes: 'n' }, update_install: undefined });
    const updates = new Updates(call);
    const states: string[] = [];
    updates.onChange((_, s) => states.push(s.kind));
    await updates.check();
    expect(states).toEqual(['idle', 'idle', 'checking', 'available']);
    await updates.install();
    expect(calls).toEqual(['update_status', 'update_check', 'update_install']);
    expect(states[states.length - 1]).toBe('installing');
  });

  it('never asks the endpoint from a copy the installer did not install', async () => {
    const { call, calls } = fakeInvoke({ update_status: { version: '0.1.0', installed: false } });
    await new Updates(call).check();
    expect(calls).toEqual(['update_status']);
  });

  it('says a failed check in Settings, but only logs one at start', async () => {
    const fail = () => { throw 'offline'; };
    const loud = new Updates(fakeInvoke({ update_status: installed, update_check: fail }).call);
    let last = '';
    loud.onChange((view) => { last = view.text; });
    await loud.check();
    expect(last).toBe('Could not check for updates: offline');
    const quiet = new Updates(fakeInvoke({ update_status: installed, update_check: fail }).call);
    quiet.onChange((view) => { last = view.text; });
    await quiet.check(true);
    expect(last).toBe('Version 0.1.0.');
  });

  it('shows in Settings: the check at start, and a row with Check now, then Install and restart', async () => {
    const { call } = fakeInvoke({ update_status: installed, update_check: { version: '0.2.0', notes: null } });
    const updates = new Updates(call);
    const changed = vi.fn();
    const panel = new SettingsPanel(changed, { windowOpacity: true, updates });
    const box = panel.element.querySelector<HTMLInputElement>('input[data-setting="checkForUpdates"]')!;
    expect(box.parentElement!.textContent).toContain('Check for updates at start');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledWith('checkForUpdates', false);
    panel.loadValues(parseSettings('{}'));
    expect(box.checked).toBe(true);
    await updates.loadStatus();
    const button = panel.element.querySelector<HTMLButtonElement>('.settings-update-button')!;
    const text = panel.element.querySelector('.settings-update-text')!;
    expect(button.textContent).toBe('Check now');
    expect(text.textContent).toBe('Version 0.1.0.');
    await updates.check();
    expect(button.textContent).toBe('Install and restart');
    expect(text.textContent).toContain('0.2.0 is available');
    // A window without updates (none given) has no Updates section.
    expect(new SettingsPanel(changed).element.querySelector('.settings-update-button')).toBeNull();
  });

  it('is wired: the commands in the contract, the updater to GitHub releases with its key, the installers set up', () => {
    for (const cmd of ['update_saved', 'update_restore', 'update_status', 'update_check', 'update_install']) {
      expect(contract.APP_COMMANDS).toContain(cmd);
    }
    const conf = read('src-tauri/tauri.conf.json');
    expect(conf.mainBinaryName).toBe('termpaper');
    expect(conf.plugins.updater.endpoints).toEqual(['https://github.com/hanoixan/Termpaper/releases/latest/download/latest.json']);
    expect(atob(conf.plugins.updater.pubkey)).toMatch(/^untrusted comment: minisign public key/);
    expect(read('src-tauri/tauri.release.conf.json').bundle).toEqual({ active: true, createUpdaterArtifacts: true });
    const windows = read('src-tauri/tauri.windows.conf.json').bundle;
    expect(windows.targets).toEqual(['nsis', 'msi']);
    expect(windows.windows.nsis.installMode).toBe('currentUser');
    expect(windows.windows.wix.upgradeCode).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    // The NSIS hooks replace Tauri's close-by-Restart-Manager with Termpaper's own, by the install folder.
    const hooks = readFileSync(resolve(__dirname, '../src-tauri/windows/hooks.nsh'), 'utf8');
    expect(hooks).toContain('!macroundef CheckIfAppIsRunning');
    expect(hooks).toContain('--installer close "$INSTDIR"');
    expect(hooks).not.toMatch(/KillProcess|taskkill|RmShutdown/);
    // An uninstall leaves nothing for a later silent install to start again.
    expect(hooks).toMatch(/!ifdef __UNINSTALL__\s+ExecWait '[^']*--installer forget "\$INSTDIR"'/);
    // The MSI: the same steps, and an uninstall forgets what its close left (not the old product's removal in an upgrade).
    const wxs = readFileSync(resolve(__dirname, '../src-tauri/windows/fragments.wxs'), 'utf8');
    expect(wxs).toMatch(/<Custom Action="TermpaperClose" Before="InstallValidate">/);
    expect(wxs).toMatch(/<Custom Action="TermpaperForgetOnRemove" After="TermpaperClose"><!\[CDATA\[REMOVE~="ALL" AND NOT UPGRADINGPRODUCTCODE\]\]><\/Custom>/);
    expect(wxs).toMatch(/Id="TermpaperForgetOnRemove"[^>]*--installer forget/);
    const english = readFileSync(resolve(__dirname, '../src-tauri/windows/English.nsh'), 'utf8');
    expect(english).toContain('LangString deleteAppData ${LANG_ENGLISH} "Also delete settings and window sets"');
    const cargo = readFileSync(resolve(__dirname, '../src-tauri/Cargo.toml'), 'utf8');
    expect(cargo).toMatch(/^tauri-plugin-updater = "2"$/m);
  });
});
