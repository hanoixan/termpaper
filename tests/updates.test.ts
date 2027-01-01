import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { log } from '../src/log';
import { parseSettings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';
import { checksAtStart, describeUpdate, UPDATE_REPLACED_EVENT, Updates } from '../src/updates';
import type { UpdateStatus } from '../src/updates';
import * as contract from '../src/generated/contract';

const installed: UpdateStatus = { version: '0.1.0', installed: true, supported: true, kind: 'nsis', os: 'windows', restart: false };
/** A copy the updater does not update, of `kind` on `os`. */
const notUpdater = (kind: UpdateStatus['kind'], os = 'linux'): UpdateStatus => ({ ...installed, installed: false, kind, os });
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
    expect(describeUpdate({ kind: 'idle' }, null)).toEqual({ text: '', button: null, busy: false, shown: false, marked: false });
    // A platform with no installers: no Updates section at all.
    expect(describeUpdate({ kind: 'idle' }, { ...notUpdater('none', 'freebsd'), supported: false })).toMatchObject({ shown: false });
    expect(describeUpdate({ kind: 'idle' }, installed)).toMatchObject({ shown: true });
    expect(describeUpdate({ kind: 'idle' }, notUpdater('none', 'windows'))).toMatchObject({ button: null });
    expect(describeUpdate({ kind: 'idle' }, notUpdater('none', 'windows')).text).toContain('not installed by it');
    expect(describeUpdate({ kind: 'idle' }, installed)).toMatchObject({ text: 'Version 0.1.0.', button: 'check' });
    expect(describeUpdate({ kind: 'checking' }, installed)).toMatchObject({ button: 'check', busy: true });
    expect(describeUpdate({ kind: 'current' }, installed).text).toBe('Version 0.1.0 is the latest.');
    const update = { version: '0.2.0', notes: null };
    expect(describeUpdate({ kind: 'available', update }, installed)).toMatchObject({ button: 'install', busy: false, marked: true });
    expect(describeUpdate({ kind: 'installing', update }, installed)).toMatchObject({ button: 'install', busy: true, marked: false });
    expect(describeUpdate({ kind: 'current' }, installed)).toMatchObject({ marked: false });
    expect(describeUpdate({ kind: 'failed', why: 'offline' }, installed)).toMatchObject({ text: 'Could not check for updates: offline', button: 'check' });
  });

  it("says where a package's copy gets its updates, and offers none of the updater's", () => {
    for (const [kind, words] of [['deb', '.deb'], ['rpm', '.rpm'], ['flatpak', '.flatpak']] as const) {
      const view = describeUpdate({ kind: 'idle' }, notUpdater(kind));
      expect(view, kind).toMatchObject({ shown: true, button: null, marked: false });
      expect(view.text, kind).toContain(words);
      expect(view.text, kind).toContain('Version 0.1.0.');
    }
    // A macOS app outside Applications (its disk image, a download folder).
    expect(describeUpdate({ kind: 'idle' }, notUpdater('none', 'macos')).text).toContain('once it is in Applications');
    // The AppImage and the macOS app update themselves, as the per-user installer's copy does.
    for (const kind of ['appimage', 'app'] as const) {
      expect(describeUpdate({ kind: 'idle' }, { ...installed, kind, os: kind === 'app' ? 'macos' : 'linux' })).toMatchObject({ button: 'check' });
    }
  });

  it('offers a restart once a newer program is installed over this one, and marks the gear', async () => {
    const upgraded = { ...notUpdater('deb'), restart: true };
    expect(describeUpdate({ kind: 'idle' }, upgraded)).toMatchObject({ button: 'restart', busy: false, marked: true });
    expect(describeUpdate({ kind: 'idle' }, upgraded).text).toContain('restart to use it');
    // Said the same for an upgrade, a reinstall or a downgrade: which one it is, is not known.
    expect(describeUpdate({ kind: 'idle' }, upgraded).text).toContain('updated or reinstalled');
    // The updater's own install replaces the program too, and restarts by itself: no Restart button then.
    const update = { version: '0.2.0', notes: null };
    expect(describeUpdate({ kind: 'installing', update }, { ...upgraded, installed: true, kind: 'app', os: 'macos' })).toMatchObject({ button: 'install', busy: true });
    const { call, calls } = fakeInvoke({ update_status: upgraded, update_restart: undefined });
    const updates = new Updates(call);
    const views: string[] = [];
    updates.onChange((view) => views.push(`${view.button}:${view.busy}`));
    // No restart before the status says there is one to do.
    await updates.restart();
    expect(calls).toEqual([]);
    await updates.loadStatus();
    await updates.restart();
    expect(calls).toEqual(['update_status', 'update_restart']);
    expect(views[views.length - 1]).toBe('restart:true');
    const failing = new Updates(fakeInvoke({ update_status: upgraded, update_restart: () => { throw 'no'; } }).call);
    let text = '';
    failing.onChange((view) => { text = view.text; });
    await failing.loadStatus();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await failing.restart();
    expect(text).toBe('Could not restart: no');
    expect(warn).toHaveBeenCalledWith('update', 'Termpaper could not restart:', 'no');
    // Asked again (Settings opening, the first window now and then), the status is read anew.
    const again = fakeInvoke({ update_status: upgraded });
    const twice = new Updates(again.call);
    await twice.loadStatus();
    await twice.loadStatus();
    await twice.loadStatus(true);
    expect(again.calls).toEqual(['update_status', 'update_status']);
  });

  it('every window rechecks when the app says the program was replaced', () => {
    // The event name is the Rust side's (updates.rs REPLACED_EVENT).
    expect(UPDATE_REPLACED_EVENT).toBe('update-replaced');
    const rust = readFileSync(resolve(__dirname, '../src-tauri/src/updates.rs'), 'utf8');
    expect(rust).toContain(`pub const REPLACED_EVENT: &str = "${UPDATE_REPLACED_EVENT}";`);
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

  it("includes release candidates in a check only with Settings' Include RCs on, off by default", async () => {
    expect(parseSettings('{}').includeRcs).toBe(false);
    expect(parseSettings('{"includeRcs":true}').includeRcs).toBe(true);
    for (const on of [false, true]) {
      const { call } = fakeInvoke({ update_status: installed, update_check: null });
      await new Updates(call, () => on).check();
      expect((call as unknown as ReturnType<typeof vi.fn>).mock.calls.find((c) => c[0] === 'update_check')).toEqual(['update_check', { includeRcs: on }]);
    }
  });

  it('never asks the endpoint from a copy the installer did not install', async () => {
    const { call, calls } = fakeInvoke({ update_status: notUpdater('none', 'windows') });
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
    for (const cmd of ['update_saved', 'update_restore', 'update_status', 'update_check', 'update_install', 'update_restart']) {
      expect(contract.APP_COMMANDS).toContain(cmd);
    }
    const conf = read('src-tauri/tauri.conf.json');
    expect(conf.mainBinaryName).toBe('termpaper');
    const updater = conf.plugins.updater;
    expect(updater.endpoints).toEqual(['https://github.com/hanoixan/termpaper/releases/latest/download/latest.json']);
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
    for (const file of ['src-tauri/tauri.conf.json', 'src-tauri/tauri.windows.conf.json', 'src-tauri/tauri.release.conf.json', 'src-tauri/tauri.linux.conf.json', 'src-tauri/tauri.macos.conf.json']) {
      expect(readFileSync(resolve(__dirname, '..', file), 'utf8'), file).not.toMatch(/dangerousInsecureTransportProtocol|dangerous-insecure-transport-protocol/);
    }
  });

  it('Linux has its packages, the AppImage and a Flatpak that runs the host\'s shells; macOS its disk image', () => {
    const text = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');
    const linux = read('src-tauri/tauri.linux.conf.json').bundle;
    expect(linux.targets).toEqual(['deb', 'rpm', 'appimage']);
    expect(linux.linux.deb.desktopTemplate).toBe('linux/termpaper.desktop');
    // The .rpm's product-named entry (Tauri's) is hidden; the real one is <program>.desktop.
    expect(linux.linux.rpm.desktopTemplate).toBe('linux/hidden.desktop');
    expect(text('src-tauri/linux/hidden.desktop')).toMatch(/^Hidden=true$/m);
    // The menu entry runs the program and is the windows' own (their app id is the program's name).
    const entry = text('src-tauri/linux/termpaper.desktop');
    expect(entry).toMatch(/^Exec=\{\{exec\}\}$/m);
    expect(entry).toMatch(/^StartupWMClass=\{\{exec\}\}$/m);
    expect(entry).toMatch(/^Icon=\{\{icon\}\}$/m);
    expect(entry).not.toMatch(/^Hidden=/m);
    // Its file is named after that app id in both packages (Wayland desktops find it, and its icon, by that
    // name): build-linux.sh adds it to the .rpm, renames the .deb's, and checks both packages after the build.
    const build = text('scripts/release/build-linux.sh');
    expect(build).toContain('\\"/usr/share/applications/$binary.desktop\\":\\"$entry\\"');
    expect(build).toContain('mv -- "$repack/root/$apps/$product.desktop" "$repack/root/$apps/$binary.desktop"');
    expect(build).toContain('The .deb has no $apps/$binary.desktop');
    // Repacked with gzip, as Tauri makes it: build-flatpak.sh reads the .deb's data.tar.gz.
    expect(build).toContain('dpkg-deb --root-owner-group -Zgzip -b');
    expect(text('scripts/release/build-flatpak.sh')).toContain('data.tar.gz');
    expect(build).toContain('The .rpm has no /$apps/$binary.desktop');
    // The .deb's scripts register and withdraw this identity's own program (the test identity's is not termpaper).
    expect(build).toContain(String.raw`sed "s|/usr/bin/termpaper\b|/usr/bin/$binary|g" "$root/src-tauri/linux/deb/$script"`);
    expect(build).toContain('\\"postInstallScript\\":\\"$target/linux-entry/postinst\\"');
    expect(read('src-tauri/tauri.macos.conf.json').bundle.targets).toEqual(['app', 'dmg']);
    const manifest = text('src-tauri/linux/flatpak/manifest.yml');
    // The Flatpak's entry is named after its ID, which is its windows' app id too (backend.rs's app_id).
    expect(manifest).toContain('install -Dm644 app.desktop /app/share/applications/@ID@.desktop');
    expect(text('src-tauri/linux/flatpak/app.desktop')).toMatch(/^StartupWMClass=@ID@$/m);
    // flatpak-spawn --host needs the Flatpak portal's own bus name; the user's files are the host's.
    expect(manifest).toContain('--talk-name=org.freedesktop.Flatpak');
    expect(manifest).toContain('--filesystem=host');
    expect(manifest).toMatch(/^runtime: org\.gnome\.Platform$/m);
    // The candidate workflow builds every format, each platform's latest.json merged by publish.
    const workflow = text('.github/workflows/release-candidate.yml');
    for (const job of ['windows:', 'linux:', 'flatpak:', 'macos:', 'publish:']) expect(workflow).toContain(`\n  ${job}`);
    expect(workflow).toContain('needs: [version, windows, linux, flatpak, flatpak-sign, macos]');
    // The privileged container is pinned by its digest and gets no secret.
    const flatpakJob = workflow.slice(workflow.indexOf('\n  flatpak:'), workflow.indexOf('\n  flatpak-sign:'));
    expect(flatpakJob).toMatch(/image: \S+@sha256:[0-9a-f]{64}/);
    expect(flatpakJob).not.toContain('secrets.');
    for (const script of ['build-linux.sh', 'build-flatpak.sh', 'build-macos.sh']) expect(workflow).toContain(`scripts/release/${script}`);
    // A candidate is made from develop and published as a prerelease, never the latest release the updater reads.
    expect(workflow).toContain('refs/heads/develop');
    expect(workflow).toContain('--prerelease');
    expect(workflow).not.toContain('--latest');
    // Promote builds nothing: it waits for the owner's approval and publishes the candidate's files as they are.
    const promote = text('.github/workflows/promote.yml');
    expect(promote).toContain('environment: release');
    expect(promote).toContain('gh release download "$CANDIDATE"');
    expect(promote).toContain('--latest');
    expect(promote).not.toMatch(/build-(windows|linux|macos|flatpak)/);
    // The inputs reach scripts as variables only: each use of one is an env entry, never script text.
    for (const file of [workflow, promote]) {
      for (const line of file.split('\n').filter((l) => l.includes('${{ inputs.'))) {
        expect(line).toMatch(/^\s+[A-Z_]+: \$\{\{ inputs\.\w+ \}\}\s*$/);
      }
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
    // No rollback action: before RemoveExistingProducts (right after InstallInitialize) it fails every upgrade
    // with error 2613, after it it would start the app before the old product is back.
    expect(wxs).not.toMatch(/Execute="rollback"/);
    expect(wxs).not.toMatch(/<Custom Action="[^"]*" Before="RemoveExistingProducts"/);
    expect(custom('TermpaperRelaunchOnCancel').slice(1)).toEqual(['OnExit="cancel"', afterClose]);
    expect(custom('TermpaperRelaunchOnError').slice(1)).toEqual(['OnExit="error"', afterClose]);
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
