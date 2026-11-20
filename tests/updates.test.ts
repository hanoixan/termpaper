import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { parseSettings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';
import { checksAtStart, describeUpdate, Updates } from '../src/updates';
import type { UpdateStatus } from '../src/updates';
import * as contract from '../src/generated/contract';

const installed: UpdateStatus = { version: '0.1.0', installed: true, supported: true };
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
    expect(describeUpdate({ kind: 'idle' }, null)).toEqual({ text: '', button: null, busy: false, shown: false });
    // Linux and macOS have no installer yet: no Updates section at all.
    expect(describeUpdate({ kind: 'idle' }, { version: '0.1.0', installed: false, supported: false })).toMatchObject({ shown: false });
    expect(describeUpdate({ kind: 'idle' }, installed)).toMatchObject({ shown: true });
    expect(describeUpdate({ kind: 'idle' }, { version: '0.1.0', installed: false, supported: true })).toMatchObject({ button: null });
    expect(describeUpdate({ kind: 'idle' }, { version: '0.1.0', installed: false, supported: true }).text).toContain('not installed by it');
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
    const { call, calls } = fakeInvoke({ update_status: { version: '0.1.0', installed: false, supported: true } });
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
    const section = panel.element.querySelector<HTMLElement>('.settings-updates-section')!;
    expect(section.hidden).toBe(true);
    expect(box.parentElement!.textContent).toContain('Check for updates at start');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledWith('checkForUpdates', false);
    panel.loadValues(parseSettings('{}'));
    expect(box.checked).toBe(true);
    await updates.loadStatus();
    expect(section.hidden).toBe(false);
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
    const updater = conf.plugins.updater;
    expect(updater.endpoints).toEqual(['https://github.com/hanoixan/Termpaper/releases/latest/download/latest.json']);
    expect(atob(updater.pubkey)).toMatch(/^untrusted comment: minisign public key/);
    // The signature names the version it was signed for: an old, validly signed release cannot pass for a later one.
    expect(updater.requireSignedVersion).toBe(true);
    expect(updater.windows.installMode).toBe('passive');
    // Signed bundles in a release build only (scripts/release/build-windows.ps1): not in every `tauri build`.
    expect(read('src-tauri/tauri.release.conf.json').bundle).toEqual({ active: true, createUpdaterArtifacts: true });
    expect(conf.bundle.createUpdaterArtifacts).toBeUndefined();
    const windows = read('src-tauri/tauri.windows.conf.json').bundle;
    expect(windows.targets).toEqual(['nsis', 'msi']);
    expect(windows.windows.nsis.installMode).toBe('currentUser');
    expect(windows.windows.nsis.installerHooks).toBe('windows/hooks.nsh');
    expect(windows.windows.wix.upgradeCode).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const cargo = readFileSync(resolve(__dirname, '../src-tauri/Cargo.toml'), 'utf8');
    expect(cargo).toMatch(/^tauri-plugin-updater = "2"$/m);
    // Plain HTTP is for the updater test's own builds (scripts/release/updater-e2e.ps1), never a shipped one.
    for (const file of ['src-tauri/tauri.conf.json', 'src-tauri/tauri.windows.conf.json', 'src-tauri/tauri.release.conf.json']) {
      expect(readFileSync(resolve(__dirname, '..', file), 'utf8'), file).not.toMatch(/dangerousInsecureTransportProtocol|dangerous-insecure-transport-protocol/);
    }
  });

  it('the NSIS hooks close only the folder\'s Termpaper, and start it again on every way out after a close', () => {
    const hooks = readFileSync(resolve(__dirname, '../src-tauri/windows/hooks.nsh'), 'utf8');
    // Tauri's close-by-Restart-Manager replaced; no other way to end a process.
    expect(hooks).toContain('!macroundef CheckIfAppIsRunning');
    expect(hooks).not.toMatch(/KillProcess|taskkill|RmShutdown/);
    // The folder always as "$INSTDIR\.": a drive's root cannot escape its quote.
    const calls = hooks.match(/--installer \S+ "[^"]*"/g)!;
    expect(calls.length).toBeGreaterThan(5);
    for (const call of calls) expect(call).toMatch(/"\$INSTDIR\\\."$/);
    // A failed check is not taken for "not running".
    expect(hooks).toMatch(/\$\(termpaperCheckFailed\)/);
    // Every abort after a close starts the app again first; so do a failed install and a failed uninstall.
    const close = hooks.slice(hooks.indexOf('!macro TermpaperClose'), hooks.indexOf('!macroend', hooks.indexOf('!macro TermpaperClose')));
    // From the close to the branch where the check itself failed (nothing closed there).
    const afterClose = close.slice(close.indexOf('--installer close'), close.indexOf('${Else}', close.indexOf('--installer close')));
    expect(afterClose).not.toMatch(/^\s*Abort/m);
    expect(afterClose.match(/TermpaperRelaunchAndAbort/g)!.length).toBe(2);
    expect(hooks).toMatch(/!macro TermpaperRelaunchAndAbort\s+ExecWait '[^']*--installer relaunch[^']*'\s+Abort/);
    expect(hooks).toMatch(/Function \.onInstFailed[\s\S]*?--installer relaunch[\s\S]*?FunctionEnd/);
    expect(hooks).toMatch(/Function un\.onUninstFailed[\s\S]*?--installer relaunch[\s\S]*?FunctionEnd/);
    // An uninstall forgets what its close left, once it has finished (not before: a failed one starts it again).
    expect(hooks).toMatch(/!macro NSIS_HOOK_POSTUNINSTALL[\s\S]*?--installer forget[\s\S]*?!macroend/);
  });

  it('the MSI closes, starts again after a failure or a cancel, and forgets on an uninstall', () => {
    const wxs = readFileSync(resolve(__dirname, '../src-tauri/windows/fragments.wxs'), 'utf8');
    const custom = (id: string) => wxs.match(new RegExp(`<Custom Action="${id}" ([^>]*)>(?:<!\\[CDATA\\[)?(.*?)(?:\\]\\]>)?</Custom>`))!;
    expect(custom('TermpaperClose')[1]).toBe('Before="InstallValidate"');
    expect(custom('TermpaperForgetOnRemove').slice(1)).toEqual(['After="TermpaperClose"', 'REMOVE~="ALL" AND NOT UPGRADINGPRODUCTCODE']);
    const afterClose = '(Installed OR WIX_UPGRADE_DETECTED) AND NOT (REMOVE~="ALL")';
    expect(custom('TermpaperRelaunchOnRollback').slice(1)).toEqual(['Before="RemoveExistingProducts"', afterClose]);
    expect(custom('TermpaperRelaunchOnCancel').slice(1)).toEqual(['OnExit="cancel"', afterClose]);
    expect(custom('TermpaperRelaunchOnError').slice(1)).toEqual(['OnExit="error"', afterClose]);
    expect(wxs).toMatch(/Id="TermpaperRelaunchOnRollback"[^>]*Execute="rollback"[^>]*--installer relaunch/);
    for (const call of wxs.match(/--installer \S+ "[^"]*"/g)!) expect(call).toMatch(/"\[INSTALLDIR\]\."$/);
  });

  it('English.nsh has every string of the Tauri CLI\'s own, and its own, with no placeholder left', () => {
    const english = readFileSync(resolve(__dirname, '../src-tauri/windows/English.nsh'), 'utf8');
    const keys = (text: string) => new Set([...text.matchAll(/LangString (\w+) \$\{LANG_ENGLISH\}/g)].map((m) => m[1]));
    const ours = keys(english);
    // The installed Tauri CLI carries its English.nsh in its program: a key it adds must be added here too.
    const cliDir = resolve(__dirname, '../node_modules/@tauri-apps');
    const cli = readdirSync(cliDir).filter((d) => d.startsWith('cli-')).flatMap((d) => readdirSync(resolve(cliDir, d)).filter((f) => f.endsWith('.node')).map((f) => resolve(cliDir, d, f)));
    expect(cli.length).toBeGreaterThan(0);
    const tauri = keys(readFileSync(cli[0]!).toString('latin1'));
    expect(tauri.size).toBeGreaterThan(20);
    for (const key of tauri) expect(ours, key).toContain(key);
    expect(english).toContain('LangString deleteAppData ${LANG_ENGLISH} "Also delete settings and window sets"');
    expect(english).not.toContain('{{');
  });
});
