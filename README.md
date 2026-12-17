[termpaper-demo-video-tight.webm](https://github.com/user-attachments/assets/67b3b0e0-9e4b-42b9-8658-6174b6793dda)

# Termpaper

<img src="art/termpaper_icon.png" alt="Termpaper icon" width="96" align="right">

Termpaper is a terminal emulator for Windows, macOS and Linux in which command-line programs can show web content: an HTML page in a band of rows, or live pixels from a hidden page bound to ordinary text cells. Programs write OSC 1533 messages to stdout; Termpaper shows the page in a sandboxed frame, and page events come back to the program on stdin. It all goes over the PTY, so it works through SSH and ConPTY, and in a terminal without the protocol the same program prints plain text.

It is built with [Tauri](https://tauri.app/) (Rust) and [xterm.js](https://xtermjs.org/) (TypeScript), and ships a zero-dependency Python client and a single-header C client.

## Features

- **Inline content** over terminal text, positioned with xterm.js markers and scrollable with the buffer
- **Bidirectional messaging** between iframe and PTY process (`termpaper.send` / `termpaper.on`)
- **Maximize/restore** toggle on each iframe (expand to fill the viewport, then shrink back)
- **Close control** on each piece of content; the program is told, not killed
- **Freeze-to-snapshot** captures a static image of the iframe when the process exits, then removes the live iframe to stop JS execution
- **Multipart and compressed payloads** for large content (parts of up to 64 KiB, optional gzip)
- **Rich content from programs**: HTML pages inline in the terminal, over the PTY alone (works through SSH and ConPTY). See [the protocol](https://github.com/hanoixan/termpaper-rfc/blob/main/termpaper-rfc.md).
- **Sandbox security** via CSP and `sandbox="allow-scripts"` on every iframe
- **Split from a pane's edge**: hold the mouse near the inside of a pane's edge and a handle appears; pull it to open a new pane on that side, sized by the pull, in the same folder, running the shell you choose (see [the usage guide](docs/termpaper-usage.md#creating-splits))
- **The launch window, window sets, presets and templates**: at start, a new window in any shell, a window set, or the last state (windows, tabs, splits, folders, pane history and each pane's last command, typed but not run); window sets save groups of windows by name, kept up to date as they change; windows can be saved as presets and tabs as templates, opened from the + and [+] menus (see [the usage guide](docs/termpaper-usage.md#sessions-presets-templates-and-config-files))
- **Consent**: Settings' *Allow Page Content* asks with **Allow** or **Deny** on a bar over the pane once each time a program runs (Ask First, the default), shows programs' content without asking (Always), or never shows it (Ignore, the pane saying so once a run); see the RFC's security considerations for what Always lets output do
- **Cross-language conformance tests**: TypeScript, Python and C all check the shared vectors in `spec/vectors/`

## Quickstart

### Install a release

Supported platforms: Windows 11, macOS on Apple silicon (no Intel Macs), and Linux on x86-64. Windows 11 is supported; Windows 10 may work, but isn't tested or supported.

Termpaper is in alpha, and its releases are published on GitHub. Download the installer for your platform from the [latest release](https://github.com/hanoixan/termpaper/releases/latest), or build Termpaper from source (below):

- **Windows:** `Termpaper_<version>_x64-setup.exe` installs for you alone, with no administrator rights; `Termpaper_<version>_x64_en-US.msi` installs for every user of the machine. Both put `termpaper` on your `PATH`, and their uninstallers take it off.
- **Linux:** `sudo apt install ./Termpaper_<version>_amd64.deb` (Debian, Ubuntu) or `sudo dnf install ./Termpaper-<version>-1.x86_64.rpm` (Fedora, openSUSE), which put `termpaper` at `/usr/bin/termpaper`; or the AppImage or the Flatpak, on any distribution.
- **macOS (Apple silicon):** open `Termpaper_<version>_aarch64.dmg` and drag Termpaper to Applications. A disk image runs no installer, so for `termpaper` on your `PATH`, link it once: `sudo ln -s /Applications/Termpaper.app/Contents/MacOS/termpaper /usr/local/bin/termpaper`.

[INSTALL.md](INSTALL.md) covers each, plus upgrades, updates and uninstalling.

#### Unsigned builds

The alpha releases are not code signed yet, so Windows and macOS warn before the first start:

- **Windows SmartScreen** says "Windows protected your PC": click **More info**, then **Run anyway**.
- **Windows Smart App Control**, when it is on (Windows Security > App & browser control > Smart App Control), blocks unsigned apps outright, with no way past it for one app: Termpaper does not run until Smart App Control is turned off. It is on only on some new installs of Windows 11; most PCs have it off or in evaluation mode.
- **macOS Gatekeeper** says Apple could not verify Termpaper: open System Settings > Privacy & Security and click **Open Anyway** beside Termpaper's name, or run `xattr -d com.apple.quarantine /Applications/Termpaper.app`. The app is signed ad hoc, which Apple silicon needs to run it.

Signing comes in stages: macOS Developer ID signing and notarization next, then Windows code signing. Every release's installers are signed with Termpaper's updater key all the same, and its updates are checked against it.

### Build from source

Prerequisites, on every platform:

- **Node.js** 24 or later, with npm
- **Rust** 1.92 or later ([rustup](https://rustup.rs/))
- **Python** 3.10 or later, for the Python client and examples
- A C compiler, for the C examples: MinGW `gcc` on Windows, `cc` on Linux and macOS

Per platform, Tauri's own [prerequisites](https://v2.tauri.app/start/prerequisites/):

- **Windows:** the Microsoft C++ Build Tools and WebView2 (built into Windows 10 and 11).
- **Linux:** WebKitGTK 4.1 and GTK 3 development packages; on Debian and Ubuntu, `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libxdo-dev libssl-dev build-essential file patchelf`.
- **macOS:** Xcode's command line tools. A release build needs Xcode 26 (the macOS 26 SDK); an older SDK gives the window controls the old, smaller look.

The protocol specification and its conformance vectors live in their own repository, [termpaper-rfc](https://github.com/hanoixan/termpaper-rfc), checked out at `spec/` as a git submodule; the tests need it. Clone with `--recursive`, or in an existing clone run `git submodule update --init`.

Install the dependencies and build:

```bash
git clone --recursive https://github.com/hanoixan/termpaper.git
cd termpaper
git submodule update --init   # only for a clone made without --recursive
npm install
npm run build          # the frontend: vendored xterm, type check, Vite, into dist/
npx tauri dev          # run the app against the Vite dev server
npx tauri build        # or: a release build in src-tauri/target/release/
```

### Run a first example

Open a pane in Termpaper and, from the repository's root, install the Python client and run an example:

```bash
pip install -e clients/python
python examples/calc.py
python examples/rogue.py
```

The same examples in C (Windows with MinGW `gcc`; on Linux, macOS or WSL use `sh examples/c/build.sh`):

```bat
examples\c\build.bat
examples\c\out\banner.exe --style shadow Termpaper
```

`build.bat` builds every C example (the twelve, plus the line feed placement example `footer.c`) into `examples/c/out/` and then checks that each sends the same bytes as its Python twin. Every example takes `--help`. By default (Settings > *Allow Page Content*: Ask First) a bar over the pane asks when an example first sends content: click **Allow**. `banner` and `viewer --mode text` cannot hear the answer: the pane holds what they send until you give it ([examples/README.md](examples/README.md) says more). Outside Termpaper each example prints plain text instead.

## Documentation

| Document | What it covers |
|---|---|
| [docs/termpaper-usage.md](docs/termpaper-usage.md) | Using the app: windows, tabs, splits, the pane menu, copy and paste, settings, backgrounds, sessions, keyboard shortcuts |
| [docs/command-line.md](docs/command-line.md) | The `termpaper` command: opening a window, or a window running a command (`-w`, `-W`), from any shell |
| [examples/README.md](examples/README.md) | The twelve example programs, in Python and C, and the line feed content placement examples |
| [docs/clients.md](docs/clients.md) | The Python client's API and the `termpaper` object every page gets |
| [spec/termpaper-rfc.md](https://github.com/hanoixan/termpaper-rfc/blob/main/termpaper-rfc.md) | The protocol specification, from its own repository, [termpaper-rfc](https://github.com/hanoixan/termpaper-rfc) |
| [docs/protocol-implementation.md](docs/protocol-implementation.md) | How Termpaper and its clients implement the protocol |
| [docs/backgrounds.md](docs/backgrounds.md) | Writing a webpage background |
| [docs/development.md](docs/development.md) | Building, logs and tracing, tests, CI, self-tests, the dev harness and the soak test |
| [INSTALL.md](INSTALL.md) | Installing, updating, building the installers, releasing |
| [docs/architecture-proposals.md](docs/architecture-proposals.md) | Larger changes proposed by the December 2026 review |
| [spec/vectors/README.md](https://github.com/hanoixan/termpaper-rfc/blob/main/vectors/README.md) | The shared conformance vectors |
| [reference/designs/](reference/designs/) | Design documents and their rationale |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute: issues, pull requests, protocol changes |
| [SECURITY.md](SECURITY.md) | Reporting a security problem |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Licenses of vendored and bundled third-party code |

The log, `termpaper.log`, is in `%LOCALAPPDATA%\com.termpaper.app\logs` on Windows, `~/.local/share/com.termpaper.app/logs` on Linux and `~/Library/Logs/com.termpaper.app` on macOS. For a bug report, turn on Settings > **Detailed log (for bug reports)**; [docs/development.md](docs/development.md#logs-and-tracing) has the rest.

## Protocol in short

Programs talk to Termpaper with OSC 1533 messages on stdout; replies come back on stdin, framed by SOH … BEL so they survive ConPTY.

In short:

- A program opens a **scope**: `sc;k=<key>` for output only, or `sc;k=<key>;h` for a handshake, which returns a short id and keeps a heartbeat.
- **Line feed content** (`c`) shows an HTML page in a band of rows; with a handshake, the page and the program exchange `x` messages.
- **Canvas address mode** (`cv`, `td`, `d`, `dr`): a program defines canvases (hidden HTML pages drawing into a pixel canvas) and textures cut from them, then prints ordinary text with a draw pen set; each printed cell shows its piece of the texture, live, and keeps it as the text scrolls or reflows.
- **Blobs and input** (`bl`): a program sends files and bytes to its canvas pages, cached by hash so a rebuild resends only what the terminal lacks; pointer, wheel and keyboard input on interactive cells (`td … in`) reach the page as its own events.
- **Lifetimes** (`l=f|r` on `c` and `cv`): when its program ends or is suspended, each page freezes to a still or disappears; a disappearing page's blank rows are deleted at the next prompt where the shell allows it (WSL and SSH panes, macOS, Linux). An output-only program's pages end at the next prompt.
- If anything gets out of step (the program was suspended, a message was lost, consent was granted later), the heartbeat reply says so, and the program **rebuilds** its display from its own state.

## Security model

- Content frames use `sandbox="allow-scripts"` (no forms, popups, navigation, or same-origin access)
- CSP restricts frames to inline scripts/styles and `data:` images/fonts; all network access is blocked
- Content is shown only inside a scope, and only with consent: Settings' *Allow Page Content* (Ask First, the default, asks once each time a program runs; Always shows it without asking; Ignore shows none)
- Content takes the keyboard only when you click it (or move to it with Alt+Up), never when it loads, so a page cannot pose as a prompt and catch what you were typing
- The terminal writes to a program's stdin only to reply, or to a live handshake scope, so stray output can't make it type into the shell
- The freeze-to-snapshot mechanism ensures terminated processes cannot continue running JS in the background

## Project structure

```
termpaper/
├── src/                     # TypeScript frontend (about 120 modules at the top level; the groups below)
│   ├── main.ts, window/*.ts   #   A window's start: settings, tabs, menus, and the Tauri events it listens to
│   ├── tab-manager.ts, tab-*.ts, tear-off.ts      # Tabs: sessions, saving, the strip, dragging, carrying, tearing off, focus mode
│   ├── split-view*.ts, pane-*.ts, edge-split.ts   # Panes: the split tree, each pane's terminal, bar, menu, drag and drop
│   ├── terminal.ts, pane-renderer.ts              # xterm.js setup and its WebGL renderer
│   ├── settings*.ts, settings-sections/, theme.ts # Settings: stored values, the panel and its sections, search, themes
│   ├── window-*.ts, frame.ts, full-screen.ts      # Windows: sessions, saved sets, the frame and full screen
│   ├── segment-manager.ts, consent-prompt.ts      # Program content: placing its frames, and the consent bar
│   ├── protocol/            #   The Termpaper protocol (no DOM, except handlers/)
│   │   ├── stream.ts        #     Splits PTY bytes into text and 1533 messages
│   │   ├── wire.ts          #     Message grammar, numbers, Base64, gzip
│   │   ├── limits.ts        #     Every protocol limit (RFC 3.8)
│   │   ├── multipart.ts     #     Part assembly by routing keys, transfer limits
│   │   ├── scopes.ts        #     Scopes, short ids, chained hash, lapse
│   │   ├── metadata.ts      #     mq values, ms subscriptions, PTY pixel size
│   │   ├── pane-protocol.ts #     Per-pane dispatcher and stdin gate
│   │   ├── page-runtime.ts  #     The `termpaper` script injected into every page (built from runtime/)
│   │   └── handlers/        #     Line feed content and canvas mode
│   ├── canvas/              #   Canvas mode: registry, canvas host and pages, provider, self-test
│   ├── keys/, audio/, freeze/, fonts/, styles/    # Key encoding, sound, frozen pages, the symbol font, CSS
│   ├── app-test/            #   The app self-test's scenes (--self-test app)
│   ├── harness/             #   The self-tests' runner, waits and input
│   ├── dev-harness/         #   The dev harness's side, in development builds only
│   ├── invoke.ts            #   Tauri invoke, for the commands in src-tauri/contract.json only
│   ├── log.ts               #   Info lines, warnings and errors, into termpaper.log
│   └── generated/           #   contract.ts, written from src-tauri/contract.json by build.rs
├── src-tauri/               # Rust backend
│   ├── contract.json        #   What both sides share: browser arguments, commands, watermarks
│   ├── src/lib.rs           #   Tauri commands (create_session, write_to_pty, …)
│   ├── src/window_commands.rs # The window commands: corners, opacity, frame, primary selection
│   ├── src/platform/        #   Win32 bindings shared across modules (win.rs)
│   ├── src/pty.rs, pty/     #   PTY spawn, read loop, foreground watch (Unix); pty/ holds its tests
│   ├── src/echo_strip.rs    #   Removes ConPTY's echo of input messages
│   ├── src/conpty_host.rs   #   Logs which console host each pane runs under
│   ├── src/applog.rs        #   termpaper.log: levels, an hourly budget, moved aside at 1 MB
│   ├── src/frontend_log.rs  #   The frontend's lines in it: app windows only, bounded
│   ├── conpty/              #   Vendored Microsoft ConPTY (x64), shipped beside the exe
│   ├── src/session.rs, session/ # Session state manager; session/ holds its tests
│   └── src/shell.rs         #   Default shell detection
├── clients/python/          # Python client library (zero dependencies)
│   └── src/termpaper/
│       ├── client.py        #   The Termpaper class: scopes, rebuild, sending, job control (lock order in its docstring)
│       ├── _transport.py, _scope.py, _heartbeat.py # Its output and reader, scope state, and heartbeat
│       ├── wire.py          #   Message bodies and encoding
│       ├── key.py, fnv.py   #   Scope keys and the chained hash
│       └── stdin_reader.py  #   Reads replies and page messages from stdin
├── clients/c/termpaper.h    # Single-header C client
├── art/                     # The app icon's art (npm run icons makes src-tauri/icons from it)
├── vendor/xterm/            # xterm.js 5.5 and its WebGL addon, vendored and patched for canvas mode; see PATCHES.md
├── examples/                # Example programs
├── tests/                   # TypeScript tests (tests/protocol/ for the protocol)
├── spec/                    # Submodule: termpaper-rfc, the protocol RFC and its shared conformance vectors (vectors/)
├── docs/                    # User and developer documentation
├── reference/designs/       # Design documents
├── harness/                 # The dev harness (development only; see docs/development.md)
│   ├── src-tauri/           #   The harness app: check lists, runner, results, listener
│   ├── protocol/            #   Its wire, shared with Termpaper's dev-harness feature
│   ├── ui/                  #   Its window: a row per step, and the scripted user
│   └── checks/              #   Check lists (<name>.json) and scripted users' answers
├── vite/                    # Vite/Vitest config
└── index.html               # App shell
```

## License

Termpaper is licensed under either of

- Apache License, Version 2.0 ([LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt) or <https://www.apache.org/licenses/LICENSE-2.0>)
- MIT license ([LICENSES/MIT.txt](LICENSES/MIT.txt) or <https://opensource.org/licenses/MIT>)

at your option. The protocol specification is licensed separately, under CC BY 4.0. Vendored and bundled third-party code keeps its own license: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The repository follows the [REUSE](https://reuse.software/) specification: the license texts are in `LICENSES/`, and [REUSE.toml](REUSE.toml) says which license and copyright cover which files, third-party ones included.

### Contribution

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
