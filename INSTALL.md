# Installing Termpaper

Termpaper is installed from its GitHub releases. Windows has an installer today; Linux and macOS installers come next.

## Windows

### Install

Download `Termpaper_<version>_x64-setup.exe` from the [latest release](https://github.com/hanoixan/Termpaper/releases/latest) and run it. It installs for you alone, with no administrator rights, in `%LOCALAPPDATA%\Termpaper`, with a Start menu shortcut (and a desktop shortcut if you tick it on the last page). Termpaper needs Microsoft's WebView2 runtime, which Windows 10 and 11 have; the installer fetches it if it is missing.

From a script, the same installer runs without a window:

| Command | What it does |
|---|---|
| `Termpaper_<version>_x64-setup.exe /S` | silent install (or upgrade) |
| `Termpaper_<version>_x64-setup.exe /P` | passive: a progress bar, no questions |
| `Termpaper_<version>_x64-setup.exe /S /D=C:\Tools\Termpaper` | silent, into another folder (`/D=` last, unquoted) |

A silent or passive install also puts a shortcut on the desktop (the installer's window asks on its last page instead).

An MSI is published too, `Termpaper_<version>_x64_en-US.msi`, for machine-wide installs and software deployment (`msiexec /i Termpaper_<version>_x64_en-US.msi /qn`). It installs in `C:\Program Files\Termpaper` and needs administrator rights. Its upgrade code is fixed, so each newer MSI is a major upgrade that replaces the one installed. Install one or the other, not both: an MSI installed after the per-user installer goes into the per-user installer's folder (`%LOCALAPPDATA%\Termpaper`, which it finds recorded), over that copy, and Termpaper's own updates (below) come only to the per-user installer's copy; the MSI's is updated with the next MSI.

### Upgrade

Run the newer installer over the installed one, in its window or with `/S`. Your settings and window sets are kept: they are not in the install folder but in `%APPDATA%\com.termpaper.app`.

If Termpaper is running from the install folder, the installer asks it to save its window sets and close (in its window it asks you first; with `/S` or `/P` it does so at once), upgrades, and starts it again: a silent or passive upgrade starts it itself, and in the installer's window the last page's "Run Termpaper" does. It comes back with its windows: each window of a window set with Auto-update on is written to its set as it is (a set with Auto-update off stays as you saved it, and its windows come back as the set has them), and the last state is restored at once, without the launch window. A Termpaper that does not close within 30 seconds is ended, after you agree in the installer's window, at once in silent mode.

Only the Termpaper that runs from the install folder is closed: the folder's own `termpaper.exe`, and nothing else in it. A copy run from anywhere else (a build of your own, another install) is never touched, whatever its name. An install that stops after closing it (a file it cannot replace, a step you cancel) starts it again. Starting it again is never done elevated: an installer run as administrator starts it as the desktop's user. When that cannot be done, it is not started, and you start it yourself: with UAC turned off (the desktop itself runs elevated), or with the installer elevated with another administrator's credentials (the desktop is another user's). The MSI closes it the same way before it upgrades, but without asking first, as an MSI is mostly installed unattended; whatever is still running then is left to Windows Installer, which asks about files in use.

### Updates

Termpaper checks for a newer release 15 seconds after it starts (Settings > Updates > "Check for updates at start", on by default) and puts a dot on the gear when there is one. Settings > Updates shows the version, with "Check now", or "Install and restart" when an update is there: it downloads the release's installer, checks its signature, saves every window, and runs the installer passive; Termpaper starts again with its windows. Only a copy the per-user installer installed updates itself: a build of your own, or the MSI's copy, shows where its updates come from instead.

The updates are the releases' installers, signed with Termpaper's updater key (minisign, through [Tauri's updater](https://v2.tauri.app/plugin/updater/)); the app has the public key and installs nothing whose signature does not match it. The app reads `latest.json` from the latest published release, so it finds updates only once the repository is public.

### Uninstall

Uninstall Termpaper from Settings > Apps (or run `uninstall.exe` in the install folder). It closes the Termpaper that runs from the install folder, as an upgrade does, and keeps your settings and window sets unless you tick "Also delete settings and window sets" (unticked by default). A silent uninstall (`uninstall.exe /S`) keeps them. Ticked, it deletes `%APPDATA%\com.termpaper.app` (settings, window sets, saved windows, presets and templates) and `%LOCALAPPDATA%\com.termpaper.app` (the log and WebView2's data). A Termpaper you build and run yourself uses the same two folders.

The MSI's uninstall keeps them always. An uninstall that fails after closing Termpaper starts it again (the MSI's leaves it closed).

## Building the installers

On Windows, with the [prerequisites](README.md#prerequisites) and `npm ci` done:

```powershell
powershell -File scripts/release/build-windows.ps1               # tauri.conf.json's version
powershell -File scripts/release/build-windows.ps1 -Version 0.2.0
```

It builds the release program and both installers, signs the updater's bundles, and puts in `release/windows/<version>/`: `Termpaper_<version>_x64-setup.exe` and `Termpaper_<version>_x64_en-US.msi`, their updater signatures (`.sig`), and `latest.json` for that release (`scripts/release/latest-json.mjs`), whose URLs are the GitHub release `v<version>`'s assets. Tauri fetches NSIS and WiX the first time. A plain `npx tauri build` builds the program alone, as before (`src-tauri/tauri.release.conf.json`, which the script adds, turns the installers and the updater's files on).

What the installers do beyond Tauri's own is in `src-tauri/windows/`: `hooks.nsh` (the NSIS installer's and uninstaller's steps), `English.nsh` (their text) and `fragments.wxs` (the MSI's steps). The steps themselves are `termpaper.exe --installer list|close|kill|relaunch|forget <install folder>` (`src-tauri/src/installer.rs`), which touch only the processes whose program is exactly `termpaper.exe` in that folder (not its uninstaller, nor any other file there); the app's side (saving and quitting when asked, the restore at the next start, the updater) is `src-tauri/src/updates.rs` and `src/updates.ts`.

### Updater key

The updater's key pair was made with `npx tauri signer generate`. Its public key is in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`). The private key and its password are kept outside the repository, in `Termpaper-keys\` beside the repository's folder (`termpaper-updater.key`, `termpaper-updater.password`); never commit them (`.gitignore` refuses `*.key` and `*.password`). The build script finds them there, or takes `-KeyFile`, or the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` variables (CI's secrets). Losing the private key means installed copies can no longer be updated: a new key needs a release made with the old one that carries the new public key.

### Code signing

The installers are not code signed yet, so Windows SmartScreen warns on the first runs. To sign them, set `WINDOWS_CERTIFICATE_THUMBPRINT` to a code-signing certificate's thumbprint in your certificate store (and `WINDOWS_TIMESTAMP_URL`, default DigiCert's) before running the build script: the program, the installers and the uninstaller are then signed (Tauri's `certificateThumbprint`, SHA-256, timestamped). In GitHub Actions, the `WINDOWS_CERTIFICATE` (a base64 `.pfx`) and `WINDOWS_CERTIFICATE_PASSWORD` secrets do it.

## Releasing

`.github/workflows/release.yml` builds the installers on GitHub's runners and makes a draft release `v<version>` with them, their signatures and `latest.json`. It runs only when started by hand: Actions > Release > Run workflow, with the version (empty for `tauri.conf.json`'s). Publish the draft to make it the latest release, which the updater reads. It needs the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets (the key file's text, and its password) and, to sign the code, the certificate's. The Linux and macOS jobs come with their installers.

Bump `version` in `src-tauri/tauri.conf.json` (and `package.json`, `src-tauri/Cargo.toml`) for each release; the updater offers only a later version.

### Before the first public release

1. Run the updater test (below, "Updater test") on the release candidate.
2. Run one MSI pass on a test machine with the test identity (`build-windows.ps1 -TestIdentity`, two versions), the app running each time, through the MSI paths the install tests have not run:
   - an upgrade that ends in `TermpaperRelaunch` (quiet `/qn`);
   - an upgrade rolled back after `TermpaperClose` (a failing file, or `msiexec ... /qn` killed after InstallInitialize): `TermpaperRelaunchOnRollback` must start the app;
   - an upgrade cancelled from its progress window (`TermpaperRelaunchOnCancel`), and one that fails before InstallInitialize (`TermpaperRelaunchOnError`);
   - a quiet uninstall (`/x ... /qn`) with the app running: `TermpaperForgetOnRemove` leaves no record.

   In each, check where `records_dir()` looks: the rollback action runs in the installer's service, so check (in `termpaper.log`) that it reads the user's `%LOCALAPPDATA%\<identifier>\update-quit`, not the system's, and starts the app as the user.

## Install tests

The installers are tested on a real Windows desktop, as a separate app, so the tests never touch a Termpaper you use: `build-windows.ps1 -TestIdentity` builds them as "Termpaper Install Test" (identifier `com.termpaper.installtest`, its own upgrade code), which installs in `%LOCALAPPDATA%\Termpaper Install Test` and keeps its settings in `%APPDATA%\com.termpaper.installtest`, still as `termpaper.exe`, so the tests also show that a Termpaper elsewhere is not closed. Started with `--unfocused`, its windows never take the focus, and the installer starts it again so. A Termpaper running from `src-tauri\target\release` (the tests' decoy) locks that folder, so meanwhile the test installers are built with `CARGO_TARGET_DIR` set to `src-tauri\target-itest` (ignored, like `target`). The tests: install the earlier build; run it with a window set; upgrade over it in the installer's window and with `/S` while it runs; check the settings and window sets are kept and it comes back with its windows; uninstall with and without "Also delete settings and window sets"; install the MSI and upgrade it with the next one.

### Updater test

The updater is tested end to end before a release, on one machine and with nothing published: `scripts/release/updater-e2e.ps1 -Prepare` makes a signing key of the test's own (never the real one) and builds the test identity's installers at 0.1.1 and 0.1.2, with an updater that trusts that key and reads `latest.json` from `http://127.0.0.1:17633/` (plain HTTP is allowed for these builds alone); `-Serve` serves 0.1.2 there (`scripts/release/serve-updates.mjs`, this machine only). Install 0.1.1 with its per-user installer, start it, and it finds 0.1.2: Settings > Updates > "Install and restart" downloads it, checks its signature, saves the windows and runs the installer, and Termpaper 0.1.2 comes back with its windows. Everything is in `release\updater-e2e\`, which git ignores.
