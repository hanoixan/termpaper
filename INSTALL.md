# Installing Termpaper

Termpaper is installed from its GitHub releases ([latest release](https://github.com/hanoixan/termpaper/releases/latest)). It is in alpha: releases are published, and each may change things the one before had. It can also be built from source (README.md, "Build from source").

Supported platforms: Windows 11, macOS on Apple silicon (no Intel Macs), and Linux on x86-64. Windows 11 is supported; Windows 10 may work, but isn't tested or supported.

Each release has the installers usual on its platform:

| Platform | Download | Updates |
|---|---|---|
| Windows | `Termpaper_<version>_x64-setup.exe` (per user), or `Termpaper_<version>_x64_en-US.msi` (per machine) | itself (the per-user installer's copy) |
| Linux, Debian and Ubuntu | `Termpaper_<version>_amd64.deb` | apt, with the next release's `.deb` |
| Linux, Fedora, openSUSE and the like | `Termpaper-<version>-1.x86_64.rpm` | dnf, zypper or rpm, with the next `.rpm` |
| Linux, any | `Termpaper_<version>_amd64.AppImage` | itself |
| Linux, any with Flatpak | `Termpaper_<version>_x86_64.flatpak` | flatpak, with the next `.flatpak` |
| macOS | `Termpaper_<version>_aarch64.dmg` (Apple silicon) | itself, once in Applications |

Every one keeps your settings and window sets through an upgrade and an uninstall: they are in your own folders, never the install's.

What was decided for the installers:

- **Updates:** Tauri's updater, for the copies that can replace themselves (the per-user Windows installer's, the AppImage, the macOS app in Applications); the packages are updated by their package managers. Every update is checked against Termpaper's updater key.
- **Uninstalling** keeps settings and window sets. Only the per-user Windows uninstaller offers to delete them, unticked by default.
- **Windows install scope:** per user by default (the `-setup.exe`, no administrator rights); the MSI is per machine, for deployment.
- **`termpaper` on `PATH`:** the Windows installers, the `.deb` and the `.rpm` put it there, and their uninstallers take it away. The AppImage and the macOS app, which no installer runs, are linked by hand (one command each, below); the Flatpak cannot put a program on the host's `PATH`.
- **Signing** is staged, and every stage ships: unsigned first (README.md, "Unsigned builds"), then macOS Developer ID signing and notarization, then Windows code signing. The release automation signs only when the signing secrets exist.

## Windows

### Install

Download `Termpaper_<version>_x64-setup.exe` from the [latest release](https://github.com/hanoixan/termpaper/releases/latest) and run it. It installs for you alone, with no administrator rights, in `%LOCALAPPDATA%\Termpaper`, with a Start menu shortcut (and a desktop shortcut if you tick it on the last page). Termpaper needs Microsoft's WebView2 runtime, which Windows 10 and 11 have; the installer fetches it if it is missing.

From a script, the same installer runs without a window:

| Command | What it does |
|---|---|
| `Termpaper_<version>_x64-setup.exe /S` | silent install (or upgrade) |
| `Termpaper_<version>_x64-setup.exe /P` | passive: a progress bar, no questions |
| `Termpaper_<version>_x64-setup.exe /S /D=C:\Tools\Termpaper` | silent, into another folder (`/D=` last, unquoted) |

A silent or passive install also puts a shortcut on the desktop (the installer's window asks on its last page instead).

The installer adds its folder to your own `PATH` (the user's `Path` in the registry, every other entry kept as it was), so `termpaper -w` and `termpaper -W` work from any shell started after the install; a shell open during it does not see the change until it is started again. The uninstaller takes the folder off (an upgrade leaves it).

Termpaper is not code signed yet. SmartScreen says "Windows protected your PC" at the installer's first run: click **More info**, then **Run anyway**. Smart App Control, where it is on, blocks unsigned programs outright, with no exception for one app: Termpaper cannot run until it is turned off (Windows Security > App & browser control > Smart App Control).

An MSI is published too, `Termpaper_<version>_x64_en-US.msi`, for machine-wide installs and software deployment (`msiexec /i Termpaper_<version>_x64_en-US.msi /qn`). It installs in `C:\Program Files\Termpaper` and needs administrator rights, and adds that folder to the system `PATH` for as long as it is installed. Its upgrade code is fixed, so each newer MSI is a major upgrade that replaces the one installed. Install one or the other, not both: an MSI installed after the per-user installer goes into the per-user installer's folder (`%LOCALAPPDATA%\Termpaper`, which it finds recorded), over that copy, and Termpaper's own updates (below) come only to the per-user installer's copy; the MSI's is updated with the next MSI.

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

Both uninstallers take the install folder off `PATH`, and, if Termpaper is the default terminal (Settings, or `termpaper --default-terminal on`), put back the default terminal from before it, so Windows does not hand console programs to a program that is gone. The MSI does that for the user who uninstalls it; another user who made it their default terminal gets Windows' own console back once Termpaper is gone.

## Linux

All four are for 64-bit x86 Linux, built on Ubuntu 22.04, so they run on it and on anything newer. The `.deb`, the `.rpm` and the Flatpak install a desktop entry (the packages' `termpaper.desktop`, named after the windows' app id, with `StartupWMClass=termpaper`; the Flatpak's is `io.github.hanoixan.Termpaper.desktop`) and the hicolor icons, so the app menu and the taskbar show Termpaper's icon. Your settings and window sets are in `~/.local/share/com.termpaper.app` (`$XDG_DATA_HOME`), the Flatpak's in `~/.var/app/io.github.hanoixan.Termpaper/data/com.termpaper.app`.

### .deb (Debian, Ubuntu, Mint, Pop!_OS)

| Command | What it does |
|---|---|
| `sudo apt install ./Termpaper_<version>_amd64.deb` | install, with what it needs (WebKitGTK 4.1, GTK 3); or upgrade over an older one, in place |
| `sudo apt remove termpaper` | uninstall (your settings and window sets are kept) |

It puts the program at `/usr/bin/termpaper`, on your `PATH` (`termpaper -w`, `termpaper -W`).

### .rpm (Fedora, RHEL and its rebuilds, openSUSE)

| Command | What it does |
|---|---|
| `sudo dnf install ./Termpaper-<version>-1.x86_64.rpm` | install, with what it needs; or upgrade over an older one (`sudo zypper install ...` on openSUSE, `sudo rpm -U ...` anywhere) |
| `sudo dnf remove termpaper` | uninstall (your settings and window sets are kept) |

It puts the program at `/usr/bin/termpaper` too. When the release's `.rpm` is GPG signed (`Termpaper-<version>-1.x86_64.rpm.asc` beside it), import the release key first (`sudo rpm --import <key>`) so dnf checks it.

### AppImage (any distribution)

`chmod +x Termpaper_<version>_amd64.AppImage`, then run it; nothing is installed. It needs FUSE 2 (`libfuse2`, `libfuse2t64` on Ubuntu 24.04 and later), which most desktops have; without it, run it with `--appimage-extract-and-run`. It updates itself (below): keep it in a folder of your own that you can write to, such as `~/Applications`. For `termpaper` on your `PATH`, link it: `ln -s ~/Applications/Termpaper_<version>_amd64.AppImage ~/.local/bin/termpaper` (the updater replaces the file under the same name). At its first start it adds a menu entry for the file, `~/.local/share/applications/termpaper.desktop`, and its icons, which the desktop needs to show Termpaper's icon on its windows (made again if the file moves, and removed once a `.deb` or `.rpm` is installed). Beside an AppImage manager's own entry for the same file (AppImageLauncher, Gear Lever), Termpaper's is kept out of the menu, so Termpaper is listed once.

### Flatpak (any distribution with Flatpak)

| Command | What it does |
|---|---|
| `flatpak install --user ./Termpaper_<version>_x86_64.flatpak` | install; Flatpak fetches the GNOME runtime it needs from Flathub (once) |
| `flatpak install --user --reinstall ./Termpaper_<newer>_x86_64.flatpak` | upgrade (your settings and window sets are kept) |
| `flatpak run io.github.hanoixan.Termpaper` | start it from a shell (the app menu has it too) |
| `flatpak uninstall --user io.github.hanoixan.Termpaper` | uninstall, keeping your settings and window sets; with `--delete-data`, deleting them |

Its panes run your own shells on the host, outside the sandbox (`flatpak-spawn --host`), in your folders and with your session's environment, so they see your system as any terminal's do. The sandbox gives it that, Wayland and X11, the GPU, sound and your files (Flatpak shows these permissions as it installs). Running programs on the host is the point of a terminal, so this sandbox is no security boundary: anything in a pane runs as you, outside it. The sandbox cannot see the host's processes itself, so a small shell of Termpaper's on the host reports each pane's shell, its foreground program and its children: closing a window with a program still running in a pane warns as elsewhere. It sees a new program too late for the handshake scopes, though: in the Flatpak a pane's handshake scopes do not lapse on a new foreground program (RFC 6.6), only when their heartbeats stop, so a scope a program left open stays open for 6 seconds after it ends. `termpaper -w` and `-W` are not available from its panes: the host has no `termpaper` program for them (install the `.deb` or the `.rpm` for those).

### Upgrade and restart

A `.deb`, an `.rpm` or a Flatpak installed while Termpaper runs leaves it running, as Linux does for any program: the new version runs from its next start. Termpaper sees a package's new program (the `.deb`'s and `.rpm`'s) and puts a dot on the gear; Settings > Updates then offers "Restart", which saves every window (a window set with Auto-update on is written as it is) and starts the new version with them, as an update on Windows does. Nothing ever stops a Termpaper you run from anywhere else.

## macOS

Open the disk image and drag Termpaper to Applications. Termpaper is not yet signed with an Apple Developer ID (the app is signed ad hoc, which Apple silicon needs to run it), so the first start says Apple could not verify it: open System Settings > Privacy & Security and click "Open Anyway" beside Termpaper's name (or run `xattr -d com.apple.quarantine /Applications/Termpaper.app`). Later releases, signed and notarized, open at once.

For `termpaper` on your `PATH` (`termpaper -w`, `termpaper -W`): `sudo ln -s /Applications/Termpaper.app/Contents/MacOS/termpaper /usr/local/bin/termpaper`.

Your settings and window sets are in `~/Library/Application Support/com.termpaper.app`, the log in `~/Library/Logs/com.termpaper.app`. Uninstall by dragging Termpaper from Applications to the Trash: they are kept (delete those folders, and `~/Library/WebKit/com.termpaper.app` and `~/Library/Caches/com.termpaper.app`, to remove them too).

A copy in Applications (`/Applications` or `~/Applications`) updates itself (below). To upgrade by hand, drag the newer one over it; if Termpaper was running, Settings > Updates offers "Restart", which comes back with every window, as on Linux. A copy run from the disk image or from any other folder does not update itself, and says so.

## Updates on Linux and macOS

The AppImage and the macOS app in Applications check for a newer release 15 seconds after they start (Settings > Updates > "Check for updates at start", on by default) and put a dot on the gear when there is one. With "Include RCs" (off by default) the update offered is the latest release or release candidate, whichever was published last. "Install and restart" downloads it, checks its signature (the same updater key as Windows'), replaces the AppImage file or the app in Applications, and starts Termpaper again with its windows: every window saves first (a window set with Auto-update on is written as it is), and the new version restores them at once. A `.deb`, an `.rpm` or a Flatpak never updates itself: Settings > Updates says how its package manager does.

## Building the installers

On Windows, with the [prerequisites](README.md#build-from-source) and `npm ci` done:

```powershell
powershell -File scripts/release/build-windows.ps1               # tauri.conf.json's version
powershell -File scripts/release/build-windows.ps1 -Version 0.2.0
```

It builds the release program and both installers, signs the updater's bundles, and puts in `release/windows/<version>/`: `Termpaper_<version>_x64-setup.exe` and `Termpaper_<version>_x64_en-US.msi`, their updater signatures (`.sig`), and `latest.json` for that release (`scripts/release/latest-json.mjs`), whose URLs are the GitHub release `v<version>`'s assets. Tauri fetches NSIS and WiX the first time. A plain `npx tauri build` builds the program alone, as before (`src-tauri/tauri.release.conf.json`, which the script adds, turns the installers and the updater's files on).

### Which backgrounds ship

`backgrounds/ship.json` names the backgrounds the installers ship, by file name in `backgrounds/`: pages and images alike (every installer: NSIS, MSI, `.deb`, `.rpm`, AppImage, Flatpak, the Mac's app and disk image). `README.html`, the pages' guide, always ships. It is a JSON object with a `comment` and the `ship` list:

```json
{ "comment": "...", "ship": ["aquarium.html", "gyroid.html"] }
```

Every cargo build of the app stages those files, and nothing else, into `target/ship-backgrounds/` at the repository's root (`src-tauri/src/ship_backgrounds.rs`, from `build.rs`), and the release scripts bundle that folder instead of the whole one (`src-tauri/tauri.ship.conf.json`, which `scripts/release/build-*` add). A file listed but not in the folder fails the build, naming it; a background in the folder but not listed is left out, and the build says so (a cargo warning). Development and dev-harness builds keep every page of the folder. Settings' **Browse...** and the background's arrows read the folder the app has, so an installed Termpaper offers the shipped ones alone.

What the installers do beyond Tauri's own is in `src-tauri/windows/`: `hooks.nsh` (the NSIS installer's and uninstaller's steps), `English.nsh` (their text) and `fragments.wxs` (the MSI's steps). The steps themselves are `termpaper.exe --installer list|close|kill|relaunch|forget|path-add|path-remove <install folder>` (`src-tauri/src/installer.rs`; the `PATH` steps are `src-tauri/src/user_path.rs`, the NSIS installer's alone: the MSI uses Windows Installer's `Environment` table), which touch only the processes whose program is exactly `termpaper.exe` in that folder (not its uninstaller, nor any other file there); the app's side (saving and quitting when asked, the restore at the next start, the updater) is `src-tauri/src/updates.rs` and `src/updates.ts`.

### Linux

On Ubuntu 22.04 (GitHub's `ubuntu-22.04` runner, or WSL's Ubuntu 22.04), with Tauri's [Linux prerequisites](https://v2.tauri.app/start/prerequisites/#linux) (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev`, `build-essential`, `file`, `patchelf`) and `npm ci` done:

```bash
bash scripts/release/build-linux.sh                    # tauri.conf.json's version
bash scripts/release/build-linux.sh --version 0.2.0
```

It puts in `release/linux/<version>/` the `.deb`, the `.rpm`, the AppImage and the AppImage's updater signature, and `latest.json` with the AppImage as `linux-x86_64`. With `--appimage-sources` (the release gives it) it also makes `Termpaper_<version>_AppImage-sources.tar`, the source of every library the AppImage bundles, which the GPL and LGPL ask to go with it (THIRD_PARTY_NOTICES.md): `scripts/release/appimage-sources.sh` finds each library's Ubuntu package (dpkg), fetches its source package at the installed version (`apt-get source`, with `deb-src` lines of its own, no root; Launchpad when the archive has moved past that version), and writes `MANIFEST.tsv` beside the sources. It takes a few minutes and makes a tar of about 420 MB. Build on the oldest Ubuntu the packages are for: a program built against a newer glibc does not start on an older one. Tauri fetches linuxdeploy the first time (for the AppImage), and runs it unpacked, so the build needs no FUSE. On a machine without Node (WSL here), build the frontend elsewhere (`npm run build`, then the `dist` folder is the repository's), give the Tauri CLI as `TAURI_CLI` (`cargo install tauri-cli --version <package.json's> --locked --root <a folder of its own>`) and `--no-frontend`; it then writes no `latest.json` (`node scripts/release/latest-json.mjs --platform linux-x86_64 ...` on another machine). Under WSL, set `CARGO_TARGET_DIR` off the Windows drive, and give the updater key with `--key-file` (WSL's git does not read a Windows worktree).

The Flatpak is made from the `.deb`, on a machine with `flatpak`, `flatpak-builder` and the GNOME runtime (`org.gnome.Platform` and `org.gnome.Sdk`, version 50):

```bash
bash scripts/release/build-flatpak.sh --deb release/linux/0.2.0/Termpaper_0.2.0_amd64.deb
```

It writes `Termpaper_<version>_x86_64.flatpak` beside the `.deb` (`--out-dir` for another folder). `--install-deps` lets flatpak-builder fetch the runtime and SDK from Flathub for the user, as CI does; without it a missing runtime stops the build. Its manifest, desktop entry and metainfo are in `src-tauri/linux/flatpak/`; the program is the `.deb`'s, repackaged, and runs the panes' shells on the host (`src-tauri/src/flatpak.rs`).

What the packages hold beyond Tauri's own: `src-tauri/tauri.linux.conf.json` (the formats, the category, the descriptions) and `src-tauri/linux/termpaper.desktop` (the menu entry). How a copy knows what installed it (Tauri's bundle mark in the program, the AppImage's `APPIMAGE`, the Flatpak's sandbox) is `updates.rs`'s `Kind`.

### macOS

On an Apple silicon Mac with Xcode 26 (the macOS 26 SDK: an older SDK gives the controls an old look) and `npm ci` done:

```bash
bash scripts/release/build-macos.sh
```

It puts in `release/macos/<version>/` the disk image `Termpaper_<version>_<arch>.dmg`, the app as the updater installs it (`Termpaper_<version>_<arch>.app.tar.gz`) and its signature, and `latest.json`, adding its platform (`darwin-aarch64`) to one there of the same version. The disk image's window is not laid out by Finder (that would ask for Automation permission on the Mac it is built on): it shows the app and the Applications link. `src-tauri/tauri.macos.conf.json` has the formats.

### Updater key

The updater's key pair was made with `npx tauri signer generate`. Its public key is in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`). The private key and its password are kept outside the repository, in `Termpaper-keys\` beside the repository's folder (`termpaper-updater.key`, `termpaper-updater.password`); never commit them (`.gitignore` refuses `*.key` and `*.password`). Every platform's builds use the same key. The build scripts find them there, or take `-KeyFile` (`--key-file`), or the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` variables (CI's secrets). Losing the private key means installed copies can no longer be updated: a new key needs a release made with the old one that carries the new public key.

### Code signing

The installers are not code signed yet, so Windows SmartScreen warns on the first runs and Smart App Control blocks them (README.md, "Unsigned builds"). To sign them, set `WINDOWS_CERTIFICATE_THUMBPRINT` to a code-signing certificate's thumbprint in your certificate store (and `WINDOWS_TIMESTAMP_URL`, default DigiCert's) before running the build script: the program, the installers and the uninstaller are then signed (Tauri's `certificateThumbprint`, SHA-256, timestamped). In GitHub Actions, the `WINDOWS_CERTIFICATE` (a base64 `.pfx`) and `WINDOWS_CERTIFICATE_PASSWORD` secrets do it.

On Linux, the files can be GPG signed (off unless a key is given): set `LINUX_GPG_KEY_ID` to a secret key in your GPG keyring (and `LINUX_GPG_PASSPHRASE`) before `build-linux.sh` and `build-flatpak.sh`. The `.rpm` then carries its own signature (which rpm and dnf check once the public key is imported), the Flatpak bundle is signed (by `build-flatpak.sh`; in CI it gets its `.asc` alone, below), and each file gets a detached `<file>.asc`; `build-linux.sh` also writes `SHA256SUMS` and `SHA256SUMS.asc` for the `.deb`, the `.rpm`, the AppImage and the AppImage's sources tar (not the Flatpak, the updater's `.sig` files or the other platforms' installers). A `.deb` downloaded on its own is not signed in itself (apt checks signatures of repositories, not of files): its `.asc` is the check. Publish the public key with the release. In GitHub Actions, the `LINUX_GPG_PRIVATE_KEY` (the key, ASCII armored) and `LINUX_GPG_PASSPHRASE` secrets do it (`scripts/release/import-gpg.sh`). The passphrase reaches gpg on its standard input, never on a command line. The `flatpak` job's privileged container (pinned by its digest) gets no secret: its bundle is signed with a detached `.asc` by the `flatpak-sign` job, on the runner itself.

On macOS, without a Developer ID the app is signed ad hoc. To sign it, set `APPLE_SIGNING_IDENTITY` to a "Developer ID Application: <name> (<team>)" identity in your keychain; to notarize it as well, `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID`, or an App Store Connect API key (`APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH`). These are Tauri's own variables: it signs with the hardened runtime, notarizes and staples the app. In GitHub Actions, the `APPLE_CERTIFICATE` (a base64 `.p12`), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID` secrets do it; Tauri imports the certificate into a keychain of its own.

## Releasing

A release is made in two steps, both started by hand, so what ships is exactly what was tested:

1. **Release candidate** (`.github/workflows/release-candidate.yml`): Actions > Release candidate > Run workflow on `develop`, with the version (empty for `tauri.conf.json`'s). It checks that the version is the one in `src-tauri/tauri.conf.json`, `package.json` and `src-tauri/Cargo.toml` and is not released yet (`scripts/release/release.sh`), builds the installers on GitHub's runners, tags the commit `v<version>-rc.<n>` (the next `n`) and publishes a prerelease with the installers, their signatures and `latest.json`. A prerelease is never the latest release, so installed copies are not offered it, except those with Settings > Updates > "Include RCs" on: they take the latest release or candidate, whichever was created last, and tell a candidate from the release promoted from it by the commit each program was built from (`src-tauri/build.rs`, `src-tauri/src/update_channel.rs`); test its installers (Install tests, below). Another candidate of the same version, after fixes on `develop`, is `-rc.<n+1>`.
2. **Promote** (`.github/workflows/promote.yml`): Actions > Promote release > Run workflow, with the candidate's tag and its version typed again. It waits for the owner's approval (the `release` environment, which takes runs from `develop` only), then merges the candidate's commit into `main` by a pull request (`main`'s ruleset takes nothing else; the commit's checks already passed on `develop`), tags it `v<version>` and publishes the candidate's files, unchanged, as the latest release, which the updater reads. The files carry the plain version and `latest.json` names them at `v<version>`, so nothing is rebuilt. It needs the repository's "Allow GitHub Actions to create and approve pull requests" setting, for its pull request.

The candidate workflow needs the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets (the key file's text, and its password) and, to sign, the certificates' and keys' (Code signing, above). Its jobs: `windows`; `linux` (Ubuntu 22.04: the `.deb`, the `.rpm`, the AppImage and its sources tar); `flatpak` (from `linux`'s `.deb`, in Flathub's `flatpak-github-actions:gnome-50` image, pinned by its digest); `flatpak-sign` (the Flatpak's `.asc`); `macos` (Apple silicon, `macos-26`, Xcode 26); `publish`, which merges their `latest.json` (`windows-x86_64`, `linux-x86_64`, `darwin-aarch64`) into one.

Every package ships Termpaper's licenses in its `licenses` folder (Settings > About Termpaper shows them): `LICENSES/MIT.txt`, `LICENSES/Apache-2.0.txt`, `THIRD_PARTY_NOTICES.md`, and `THIRD_PARTY_LICENSES.md`, which each build script makes first with `scripts/release/notices.py` (cargo-about 0.9.3 for the Rust crates, from `scripts/release/notices/about.toml`, and the npm packages from `node_modules`), so it is current. A build machine needs cargo-about: `cargo install cargo-about --locked --version 0.9.3 --features cli` (each job of `release-candidate.yml` installs it). `scripts/release/check-package-licenses.py <package>...` checks that built packages hold the four files; `release-candidate.yml` runs it on each platform's packages. Its first step, `reuse lint`, stops a release with a file that has no license (`scripts/ci.ps1` and `scripts/ci-linux.sh` run it too).

Bump `version` in `src-tauri/tauri.conf.json` (and `package.json`, `src-tauri/Cargo.toml`) for each release; the updater offers only a later version.

### Before the first public release

1. Run the updater test (below, "Updater test") on the release candidate.
2. Run one MSI pass on a test machine with the test identity (`build-windows.ps1 -TestIdentity`, two versions), the app running each time, through the MSI paths the install tests have not run:
   - an upgrade that ends in `TermpaperRelaunch` (quiet `/qn`);
   - an upgrade over an older MSI install (RemoveExistingProducts runs: no error 2613);
   - an upgrade rolled back after `TermpaperClose` (a failing file): `TermpaperRelaunchOnError` must start the app once the files are back (an `msiexec` killed partway leaves it closed: there is no rollback action, `src-tauri/windows/fragments.wxs` says why);
   - an upgrade canceled from its progress window (`TermpaperRelaunchOnCancel`), and one that fails before InstallInitialize (`TermpaperRelaunchOnError`);
   - a quiet uninstall (`/x ... /qn`) with the app running: `TermpaperForgetOnRemove` leaves no record.

   In each, check where `records_dir()` looks: the OnExit actions of a quiet install run in the installer's service, so check (in `termpaper.log`) that it reads the user's `%LOCALAPPDATA%\<identifier>\update-quit`, not the system's, and starts the app as the user.
3. Run the Linux and macOS install tests (below) on the release candidate, and the `.rpm`'s on Fedora.
4. Check the build images, or move them to the current ones: GitHub's `ubuntu-22.04` runner (the `linux` job's: the oldest glibc the packages run on; when GitHub retires it, build in an Ubuntu 22.04 container instead) and `macos-26` (the `macos` job's; Xcode 26 for the macOS 26 SDK); Flathub's `flatpak-github-actions:gnome-50` image (the `flatpak` job's, pinned by its digest in `release-candidate.yml`: look up the tag's current digest and review the change before moving it); and that the GNOME runtime of `build-flatpak.sh --runtime` (50) is still supported.
5. Decide on the release's GPG key and Apple Developer ID (Code signing, above), and add their secrets, or release unsigned (README.md, "Unsigned builds", says what users see).
6. Test the default-terminal switch from an installed copy, with the per-user installer and with the MSI, on a Windows 11 with Windows Terminal: `termpaper-handoff.dll` is in the install folder; turning the switch on (Settings, or `termpaper --default-terminal on`) makes a console program started from Explorer (`cmd.exe` from Win+R) open in Termpaper; an upgrade to the next build keeps the switch on and working; uninstalling puts back the default terminal from before (Settings > Privacy & security > For developers > Terminal shows it), and a console program opens there again.
7. Test `termpaper` on `PATH` from each Windows installer: after the install, a new shell runs `termpaper -W`; an upgrade leaves one entry; uninstalling takes it off, every other entry kept as it was.

## Install tests

The installers are tested on a real Windows desktop, as a separate app, so the tests never touch a Termpaper you use: `build-windows.ps1 -TestIdentity` builds them as "Termpaper Install Test" (identifier `com.termpaper.installtest`, its own upgrade code), which installs in `%LOCALAPPDATA%\Termpaper Install Test` and keeps its settings in `%APPDATA%\com.termpaper.installtest`, still as `termpaper.exe`, so the tests also show that a Termpaper elsewhere is not closed. Started with `--unfocused`, its windows never take the focus, and the installer starts it again so. A Termpaper running from `src-tauri\target\release` (the tests' decoy) locks that folder, so meanwhile the test installers are built with `CARGO_TARGET_DIR` set to `src-tauri\target-itest` (ignored, like `target`). The tests: install the earlier build; run it with a window set; upgrade over it in the installer's window and with `/S` while it runs; check the settings and window sets are kept and it comes back with its windows; uninstall with and without "Also delete settings and window sets"; install the MSI and upgrade it with the next one.

On Linux and macOS the same test identity is built by `build-linux.sh --test-identity` (program `termpaper-installtest`, package `termpaper-install-test`, so it is never the `termpaper` on your `PATH`; settings in `~/.local/share/com.termpaper.installtest`) and `build-macos.sh --test-identity` ("Termpaper Install Test.app"; settings in `~/Library/Application Support/com.termpaper.installtest`). Its launches never reach a Termpaper you run, nor yours it: a build of another identity has channels of its own. The tests are scripts, each stage a few steps run for you with one click asked of you at most, every wait bounded, every process it stops one it started (found by its program's path); they take the builds `updater-e2e.sh --prepare` makes (two versions, 0.1.1 and 0.1.2):

| Script, stage | Where | What it does |
|---|---|---|
| `install-test-linux.sh deb` | a Debian or Ubuntu desktop (sudo) | installs 0.1.1, starts it, installs 0.1.2 over it as it runs (it runs on), Restart (your click) brings back 0.1.2 with its windows; removes it, the data kept |
| `install-test-linux.sh appimage` | any Linux desktop | runs 0.1.1's AppImage from `~/termpaper-itest/apps`, which finds 0.1.2 (served on 127.0.0.1); Install and restart (your click) replaces the file and comes back with its windows |
| `install-test-linux.sh flatpak` | a desktop with Flatpak and the GNOME runtime | installs 0.1.1's bundle for the user, checks its pane runs the host's shell, installs 0.1.2 over it, uninstalls it, the data kept |
| `install-test-linux.sh cleanup` | | removes the test identity's data and `~/termpaper-itest` |
| `install-test-macos.sh updater` | a Mac | puts 0.1.1 in Applications, which finds 0.1.2; Install and restart (your click) replaces the app and comes back with its windows |
| `install-test-macos.sh replace` | a Mac | 0.1.1 in Applications, replaced by 0.1.2 as it runs (as a drag does); Restart (your click) comes back as 0.1.2 with its windows; removes it, the data kept |
| `install-test-macos.sh cleanup` | | removes the app and the test identity's data |

The `.rpm` is tested in a Fedora container (`dnf install`, `dnf upgrade` of the next one, `dnf remove`), which has no desktop: the program is checked to be in place and to answer `--version`.

### Updater test

The updater is tested end to end before a release, on one machine and with nothing published: `scripts/release/updater-e2e.ps1 -Prepare` makes a signing key of the test's own (never the real one) and builds the test identity's installers at 0.1.1 and 0.1.2, with an updater that trusts that key and reads `latest.json` from `http://127.0.0.1:17633/` (plain HTTP is allowed for these builds alone); `-Serve` serves 0.1.2 there (`scripts/release/serve-updates.mjs`, this machine only). Install 0.1.1 with its per-user installer, start it, and it finds 0.1.2: Settings > Updates > "Install and restart" downloads it, checks its signature, saves the windows and runs the installer, and Termpaper 0.1.2 comes back with its windows. Everything is in `release\updater-e2e\`, which git ignores.

On Linux and macOS, `scripts/release/updater-e2e.sh --prepare` does the same with `build-linux.sh` (the AppImage) or `build-macos.sh` (the app), in `release/updater-e2e-<os>/` (`--work` for another folder), and `--serve` serves the newer one (`serve-updates.mjs`, or Python's `http.server` where there is no Node, both on 127.0.0.1 alone). `install-test-linux.sh appimage` and `install-test-macos.sh updater` run the test itself.
