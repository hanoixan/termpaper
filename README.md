# Termpaper

A terminal emulator that lets CLI programs render rich HTML inline. Built with [Tauri](https://tauri.app/) (Rust) and [xterm.js](https://xtermjs.org/) (TypeScript), with a zero-dependency Python client and a single-header C client.

Programs write OSC 1338 messages to stdout; Termpaper intercepts them and displays the HTML payload in a sandboxed frame over rows the program reserved. The page and the program talk both ways: page messages come back to the program on stdin.

To install Termpaper, download the installer for your platform from the [latest release](https://github.com/hanoixan/Termpaper/releases/latest): the `-setup.exe` (or the `.msi`) on Windows; the `.deb`, the `.rpm`, the AppImage or the Flatpak on Linux; the `.dmg` on macOS. [INSTALL.md](INSTALL.md) has how to install each, upgrades, updates, uninstalling, and what an unsigned build shows the first time.

## Features

- **Inline content** over terminal text, positioned with xterm.js markers and scrollable with the buffer
- **Bidirectional messaging** between iframe and PTY process (`termpaper.send` / `termpaper.on`)
- **Maximize/restore** toggle on each iframe (expand to fill the viewport, then shrink back)
- **Close control** on each piece of content; the program is told, not killed
- **Freeze-to-snapshot** captures a static image of the iframe when the process exits, then removes the live iframe to stop JS execution
- **Multipart and compressed payloads** for large content (parts of up to 64 KiB, optional gzip)
- **Rich content from programs**: HTML pages inline in the terminal, over the PTY alone (works through SSH and ConPTY). See [the protocol](reference/designs/termpaper-rfc.md).
- **Sandbox security** via CSP and `sandbox="allow-scripts"` on every iframe
- **Split from a pane's edge**: hold the mouse near the inside of a pane's edge and a handle appears; pull it to open a new pane on that side, sized by the pull, in the same folder, running the shell you choose (see [docs/termpaper-usage.md](docs/termpaper-usage.md#creating-splits))
- **The launch window, window sets, presets and templates**: at start, a new window in any shell, a window set, or the last state (windows, tabs, splits, folders, pane history and each pane's last command, typed but not run); window sets save groups of windows by name, kept up to date as they change; windows can be saved as presets and tabs as templates, opened from the + and [+] menus (see [docs/termpaper-usage.md](docs/termpaper-usage.md#sessions-presets-templates-and-config-files))
- **Consent**: Settings' *Allow Page Content* shows programs' content without asking (Always, the default), asks with **Allow** or **Deny** on a bar over the pane once each time a program runs (Ask First), or never shows it (Ignore, the pane saying so once a run); see the RFC's security considerations for what Always lets output do
- **Cross-language conformance tests**: TypeScript, Python and C all check the shared vectors in `fixtures/1338/`

## Prerequisites

- **Node.js** >= 18
- **Rust** toolchain (install via [rustup](https://rustup.rs/))
- **Python** >= 3.10 (for the client library and examples)

## Project Structure

```
termpaper/
├── src/                     # TypeScript frontend
│   ├── main.ts              #   App entry point, PTY event loop
│   ├── terminal.ts          #   xterm.js setup (Cascadia Code, WebGL addon)
│   ├── protocol/            #   The Termpaper protocol (no DOM, except handlers/)
│   │   ├── stream.ts        #     Splits PTY bytes into text and 1338 messages
│   │   ├── wire.ts          #     Message grammar, numbers, Base64, gzip
│   │   ├── limits.ts        #     Every protocol limit (RFC 3.8)
│   │   ├── multipart.ts     #     Part assembly by routing keys, transfer limits
│   │   ├── live-pages.ts    #     Live-page limits and the order pages end in
│   │   ├── x-rate.ts        #     Token bucket pacing x from programs
│   │   ├── scopes.ts        #     Scopes, short ids, chained hash, lapse
│   │   ├── metadata.ts      #     mq values, ms subscriptions, PTY pixel size
│   │   ├── pane-protocol.ts #     Per-pane dispatcher and stdin gate
│   │   ├── page-runtime.ts  #     `termpaper` script injected into every page
│   │   └── handlers/line-feed.ts # Line feed content and its channels
│   ├── canvas/              #   Canvas mode: registry, canvas host and pages, provider, self-test
│   ├── segment-manager.ts   #   Positions content frames, maximize and close
│   ├── consent-prompt.ts    #   The per-pane consent bar
│   ├── cell-metrics.ts      #   Cell size from xterm.js
│   ├── invoke.ts            #   Tauri invoke, for the commands in src-tauri/contract.json only
│   ├── log.ts               #   Info lines, warnings and errors, into termpaper.log (and a dev build's console)
│   └── generated/           #   contract.ts, written from src-tauri/contract.json by build.rs
├── src-tauri/               # Rust backend
│   ├── contract.json        #   What both sides share: browser arguments, commands, watermarks
│   ├── src/lib.rs           #   Tauri commands (create_session, write_to_pty, …)
│   ├── src/pty.rs           #   PTY spawn, read loop, foreground watch (Unix)
│   ├── src/echo_strip.rs    #   Removes ConPTY's echo of input messages
│   ├── src/conpty_host.rs   #   Logs which console host each pane runs under
│   ├── src/applog.rs        #   termpaper.log: levels, an hourly budget, moved aside at 1 MB
│   ├── src/frontend_log.rs  #   The frontend's lines in it: app windows only, bounded
│   ├── conpty/              #   Vendored Microsoft ConPTY (x64), shipped beside the exe
│   ├── src/session.rs       #   Session state manager
│   └── src/shell.rs         #   Default shell detection
├── clients/python/          # Python client library (zero dependencies)
│   └── src/termpaper/
│       ├── client.py        #   The Termpaper class: scopes, heartbeat, rebuild
│       ├── wire.py          #   Message bodies and encoding
│       ├── key.py, fnv.py   #   Scope keys and the chained hash
│       └── stdin_reader.py  #   Reads replies and page messages from stdin
├── clients/c/termpaper.h    # Single-header C client
├── art/                     # The app icon's art (npm run icons makes src-tauri/icons from it)
├── vendor/xterm/            # xterm.js 5.5 and its WebGL addon, vendored and patched for canvas mode; see PATCHES.md
├── examples/                # Example programs
├── tests/                   # TypeScript tests (tests/protocol/ for the protocol)
├── fixtures/1338/           # Shared conformance vectors
├── reference/designs/       # The protocol RFC and design documents
├── e2e/                     # E2E test scenarios
├── harness/                 # The dev harness (development only; see "Dev harness")
│   ├── src-tauri/           #   The harness app: check lists, runner, results, listener
│   ├── protocol/            #   Its wire, shared with Termpaper's dev-harness feature
│   ├── ui/                  #   Its window: a row per step, and the scripted user
│   └── checks/              #   Check lists (<name>.json) and scripted users' answers
├── vite/                    # Vite/Vitest config
└── index.html               # App shell
```

## Getting Started

### Install Dependencies

```bash
npm install
cd clients/python && pip install -e .
```

### Run in Development Mode

```bash
npx tauri dev
```

This starts the Vite dev server on `http://localhost:5173` and launches the Tauri desktop window with your default shell.

### Build for Production

```bash
npx tauri build
```

The binary is written to `src-tauri/target/release/`. For the installers with the updater's signed files, `scripts/release/build-windows.ps1` (see [INSTALL.md](INSTALL.md#building-the-installers)); releases are made by `.github/workflows/release.yml` ([INSTALL.md](INSTALL.md#releasing)).

The app's icon is `art/termpaper_icon.png`. Every icon made from it (`src-tauri/icons`: the Windows `.ico` for the executable, its windows and the taskbar; the macOS `.icns` for the app bundle, up to 1024 px; the PNGs for the windows on Linux and macOS and for the Linux bundles) is made again with `npm run icons` (`scripts/icons.mjs`, Tauri's `icon` command). A larger art file put in its place, 1024 px square or more, and that run again sharpens them all. The `.icns` is the one icon Tauri does not write the same way twice, so it is replaced only when the art changed (`src-tauri/icons/.art-sha256` holds the art's hash). Run from outside an app bundle, macOS's Dock shows the same icon. On Linux, a window has its icon under X11; under Wayland (and WSLg, in the Windows taskbar) the desktop takes it from the app's `.desktop` entry. An installer puts that in place; a release build run in place writes its own at start, `~/.local/share/applications/termpaper.desktop` (`$XDG_DATA_HOME`) with the hicolor icons, again when the program has moved, marked as Termpaper's own; once an installer's entry is there, that one and its icons are removed (it would shadow the installer's) and none is written again. An entry not made by Termpaper is never touched, and nothing is written from an AppImage, Flatpak or Snap, from a debug build or from a run with a profile (every self-test) (`src-tauri/src/desktop_entry.rs`). A desktop may show it only from the next start.

On Windows, Termpaper ships Microsoft's ConPTY (`conpty.dll` and `OpenConsole.exe` from the `Microsoft.Windows.Console.ConPTY` NuGet package, MIT, vendored in `src-tauri/conpty/`) beside `termpaper.exe`, because the ConPTY built into Windows repaints the screen on every resize, overwriting reflowed lines, and can deliver a program's OSC messages ahead of the text printed before them. Every build copies the two files next to the exe; if they are missing, panes fall back to the built-in ConPTY, and `termpaper.log` (in `%LOCALAPPDATA%\com.termpaper.app\logs`) says which one each pane uses.

On Linux, Termpaper needs no D-Bus session bus. Before GTK starts it looks where GLib will: `DBUS_SESSION_BUS_ADDRESS`, else a socket of yours at `$XDG_RUNTIME_DIR/bus` (or GLib's `~/.cache/bus` when `XDG_RUNTIME_DIR` is unset). If GLib would find a bus, nothing changes. If it would not but systemd's user bus is at `/run/user/<uid>/bus`, Termpaper names that one for GLib (a real bus: your panes keep the address). Otherwise it gives GTK an address that fails at once and turns accessibility's bus off (`NO_AT_BRIDGE=1`), so GLib never tries to start a bus (`dbus-launch --autolaunch`, which can hang), and the panes' shells get neither of those values: programs in them see the system as it is. WSL works without systemd. Opening a file in Settings (the background image) uses the desktop portal's file chooser where the session bus has one (KDE, GNOME); without a bus, or with no portal on it (WSLg), GTK's own file chooser opens instead (`src-tauri/src/file_dialog.rs`).

**The log.** `termpaper.log` (on Windows in `%LOCALAPPDATA%\com.termpaper.app\logs`, on Linux in `~/.local/share/com.termpaper.app/logs`, on macOS in `~/Library/Logs/com.termpaper.app`) has three levels, the word after the time and process id: `info` (what a step did: the display backend, the window frame, a KWin placement, the macOS title bar, the start), `warn` and `error`; the frontend's lines say theirs after `frontend` (`frontend warn [main] tab: ...`). A release build writes warnings and errors only. For a bug report, ask it for info lines too: Settings > **Detailed log (for bug reports)**, which applies at once, or `TERMPAPER_LOG=info` in its environment (on macOS `open -n --env TERMPAPER_LOG=info -a Termpaper`). Dev builds and dev-harness builds (the harness, the soak) always write them. A run that writes no info lines still says its version and log, just before its first warning or error. The Rust side's lines and the frontend's each have an hourly byte budget (512 KB of warnings and errors, 64 KB of info lines; past it, a notice and a trickle of errors and warnings), and the file is moved aside to `termpaper.log.old` once past 1 MB, at a start and as it runs, one old file kept.

To find a stall, start the app with `TERMPAPER_TRACE_FRAMES=1` in its environment (`src/frame-trace.ts`). Each second in which a window draws, `termpaper.log` gets a line: the frames drawn, the longest frame and the longest gap between frames, the engine's longest rendering after a frame, how long the main thread was held (none is counted while the window is hidden, whose timers are throttled), the time and count of each part (the scroll bar; the mini split's sync and its own open, fill, place, wheel and close; xterm's parse, render and wheel handling; WebGL contexts made; xterm's texture atlas and glyphs; captures), WebGL contexts lost, the wheel and scroll events, each shown pane's renderer, whether a background image is set, and whether the window was focused. A hold of a second or more is written at once, as `main thread held N ms, until T; before it: …`, with the last things that ran before it and their times. Off, it costs a flag check and a closure where the timed code runs. `TERMPAPER_NO_MINI_SPLIT=1` turns the mini split off whatever the setting, to compare. Quit Termpaper first: a running one takes the launch, with its own environment. On macOS, `open -n --env TERMPAPER_TRACE_FRAMES=1 -a Termpaper` (add `--env TERMPAPER_NO_MINI_SPLIT=1` for the comparison), and the log is `~/Library/Logs/com.termpaper.app/termpaper.log`.

`TERMPAPER_REPRO_SPLIT_WHEEL=1`, in a run with a scratch profile (`--profile <folder>`; without one it is refused, and logged), runs the split pane wheel-up of nov7 in the app itself, where no input can be sent from outside: an H split, `ls -la` in the lower pane, then bursts of wheel events at its bottom rows for 60 s, a line a second in `termpaper.log`, and its windows unfocused (`src/repro-split-wheel.ts`). A pane's shell does not get it, nor `TERMPAPER_TRACE_FRAMES` or `TERMPAPER_NO_MINI_SPLIT`. `scripts/repro/` has the runs that sample the processes meanwhile: `split-wheel-windows.ps1` (through the app suite), `split-wheel-linux.sh` (a systemd scope capped at 2 GB) and `split-wheel-macos.sh`.

## Examples

Install the Python client first, then run examples inside a Termpaper pane:

```bash
cd clients/python && pip install -e .
```

| Example | What it shows |
|---|---|
| `python examples/calc.py -l 12` | A scientific calculator with keyboard support and a recursive-descent parser (no `eval`); click it before typing |
| `python examples/cube.py -l 15` | A WebGL cube spinning in real time; Ctrl+C freezes it as a snapshot |
| `python examples/drop_demo.py` | Drop a file on the page; the program reports its name, size and type |
| `python examples/echo_test.py` | Keys typed into the page echo back from the program; click the page first |
| `python examples/edit.py <file>` | A text editor whose state lives in the program; survives Ctrl+Z and `fg`; click it before typing |
| `python examples/imgdrop.py` | Drop an image or video on the page to show it |
| `python examples/viewer.py photo.png` | A picture three ways (`--mode text`, `canvas`, `mask`); it stays in the scrollback |
| `python examples/rogue.py` | A small roguelike drawn with a tile atlas; the map is ASCII that copies as text |
| `python examples/player.py clip.webm` | A video player with controls and a status line |
| `python examples/banner.py "Hello"` | Big letters in a tinted font that stay real text |
| `python examples/pacman.py` | A Pac-Man game; click it to play; the program prints the score at game over |
| `python examples/sysmon.py` | CPU and memory sparklines; the history follows the pane width (`ms`) |
| `python examples/resume.py` | The scope, the heartbeat's hash check, and a rebuild after Ctrl+Z / `fg` |
| `type examples\hello-world.tans` (or `cat`) | A raw capture: two messages and five line feeds, no program needed. In a pane that has not allowed content yet it shows the consent bar, and **Allow** shows the content |

`viewer`, `rogue`, `player` and `banner` also come in C, and `examples/README.md` explains all four (build the C versions with `examples/c/build.bat` or `examples/c/build.sh`). The C client also has `clients/c/examples/hello.c` (build with `clients/c/examples/build.bat` or `build.sh`).

## Opening a Window from a Shell

On Linux and macOS, `termpaper` (with or without `--shell <shell>`) typed at a prompt opens the window and gives the prompt back at once, printing nothing, whether or not Termpaper is already running: with Termpaper running it hands the request to it, else it starts Termpaper detached from the terminal (a session of its own, no terminal input or output, your home folder, the environment a normal launch would have) and returns once its first window is open. Two at once leave one Termpaper with both windows. Only the launcher's own failures are said, on stderr with a nonzero exit: a mistyped option, or a Termpaper that could not start, in one line with the reason it logged (or how it ended: its exit code or signal) and the log to look in (`Termpaper could not start: no display (no DISPLAY, and no Wayland socket) (see ~/.local/share/com.termpaper.app/logs/termpaper.log)`); a channel it cannot reach is said too, and a Termpaper of its own is still started, which hears no later launch. `--help` and `--version` print to stdout. On macOS the app is started through LaunchServices (`open -n -a` on its bundle, found through a link such as `/usr/local/bin/termpaper`). "From a terminal" means stdin, stdout or stderr is one: an X session started with `startx` from a text console gives every program it starts that console, so its desktop launches count as from a terminal too (they open their window as well, detached). A launch from Finder, the Dock, a desktop launcher or anything else without a terminal runs Termpaper in place, as does a debug build (`npx tauri dev`, whose tooling needs the process; one that cannot start says why on its terminal); Windows is unchanged (Termpaper is a windowed program a console never waits for). Termpaper's log goes only to `termpaper.log` in its log folder, never to the terminal.

`termpaper -w <command>` opens a new Termpaper window, the size of the one you typed it in, whose pane runs `<command>` in the same kind of shell, folder and environment, as if you had typed it at that shell's prompt; `termpaper -w` alone opens that shell. It works from a Termpaper pane or any other terminal, and starts Termpaper if none is running. That run opens only the window asked for until you open Termpaper as you usually do (the Start menu, the Dock, a launcher, `termpaper`): then its main window opens and offers your saved session, as at any start. The app it starts has the environment a normal launch would give it, not your terminal's: on macOS it is started through LaunchServices (`open -a`), on Windows with your default environment, on Linux with the systemd user manager's (`systemctl --user show-environment`) plus your display variables; where Linux has no systemd user manager, it keeps your terminal's environment (less that terminal's own variables) for its later panes. Only the request's own pane gets your terminal's environment.

| | Linux, macOS | Windows |
|---|---|---|
| `termpaper -w <command>` | Waits, and exits with the command's status. Ctrl+C here interrupts the command (and `termpaper` exits with its status, or 130 if it has not ended within 2 s; a second Ctrl+C ends `termpaper` at once); Ctrl+Z stops the wait (the command goes on in its window) and `bg` / `fg` resume it, as for any job | Not available (Termpaper is a windowed program, which a console does not wait for): says so and exits 2 |
| `termpaper -W <command>` | Returns at once; a waiter stays in the background and exits with the command's status | The same |

Everything after `-w` or `-W` is the command: `termpaper -w ls -la --color`. One argument is a command line as it is (`termpaper -w 'make | less'`); several are each quoted for the shell (`termpaper -w ls "a b"`). Termpaper's own options go before it (`termpaper --profile ~/p -W top`).

In the new pane, bash and zsh (Linux, macOS) start as they always do, with your startup files (bash: the system's bashrc, then `~/.bashrc`), and run the command under their job control: Ctrl+C, Ctrl+Z, `fg`, `bg` and `jobs` work there as at that prompt. When the command ends the shell exits with its status; stopped with Ctrl+Z, the shell stays, and exits at the first prompt after the job has ended. cmd.exe runs it with `/c`, PowerShell with `-EncodedCommand` (your profile loaded), other shells with `-c`. Then the pane does what any pane does when its program exits: exit 0 closes it (and its window, if it was the last pane), any other status keeps it with a notice. A startup file that `exec`s another program (`exec tmux`, `exec fish` at the end of `~/.bashrc` or `~/.zshrc`) never comes back to run the command: the pane is that program, and the caller waits until it ends.

The pane gets your environment, but not the other terminal's own variables (`TERM`, `TERM_PROGRAM`, `COLORTERM`, `TMUX`, `STY`, `KITTY_*`, `WT_SESSION`, `VSCODE_*`, `ITERM_*` and the like, listed in `src-tauri/src/spawn/termenv.rs`): it has Termpaper's, as every pane does (`COLORTERM=truecolor`, `TERM_PROGRAM=Termpaper`, and off Windows `TERM=xterm-256color`; Windows sets no `TERM`, as Windows Terminal does not). If the folder you ran it in is gone, the command runs in `$PWD` if that is a folder, else your home, and the pane says so. Ctrl+C before the window's pane has started cancels the request (the window closes, and `termpaper` exits 130). Windows opened this way are not saved for the next start, unless you drop a tab from another window onto one: it is an ordinary window from then on. A window whose page reloads (a renderer crash) comes back with a plain shell, as other windows do, never running the command again.

The shell is the one you ran `termpaper` from (its parent process, when that is a shell), else `$SHELL`, else Termpaper's default. On macOS put the binary on your `PATH` with a symlink (`ln -s /Applications/Termpaper.app/Contents/MacOS/termpaper /usr/local/bin/termpaper`); a wrapper script should `exec` it, or its parent is the script's `sh`. Inside Termpaper every pane has `TERMPAPER_WINDOW` (its window), so the new window opens a step down and right of it; elsewhere it copies the frontmost window where the OS tells (Windows, macOS, X11) and opens at the default size otherwise. `TERMPAPER_SPAWN_NO_START=1` makes it fail rather than start Termpaper.

The request goes over a local channel only you can use: a Unix socket in a folder of your own (mode 0700, the socket 0600, `$XDG_RUNTIME_DIR/termpaper` or the macOS user temporary folder, each checked to be yours and closed to others, else `/tmp/termpaper-<uid>`, else a fresh folder of an unguessable name), or a named pipe, named for your user's SID, that lets in your user and SYSTEM only and no remote client. Each side checks the other is your user, and on Windows also that it runs at medium integrity or above, outside an AppContainer and without a restricted token, and that it is Termpaper (the caller checks the app is this Termpaper's program, the app that a caller is a `termpaper.exe`), so a sandboxed program of yours that made the pipe first gets nothing (`termpaper` says another program holds the channel); another user who takes the name or folder first can still keep it from working. On Linux and macOS the check is the user only: a sandbox or container that runs as your user and can see the socket's folder (one given `/tmp`, or your `$XDG_RUNTIME_DIR`) can ask Termpaper to run commands outside it, so Termpaper prefers `$XDG_RUNTIME_DIR`, which such sandboxes usually do not share. An elevated `termpaper` on Windows says it cannot ask the (unelevated) app and exits 125; an elevated Termpaper takes no requests. `TERMPAPER_RUNTIME_DIR` names the socket's folder outright (a private one of yours). Nothing listens on the network, so no other user and no web page can reach it. An elevated Termpaper on Windows takes no requests. Opening Termpaper while it runs (`termpaper`, `termpaper --shell <shell>`, the Start menu, a launcher) goes over the same channel: the running app opens a new window or tab (Settings' spawn behaviour), focused, and the new launch exits at once, with no D-Bus on Linux. Of two launches at once, one becomes the app and the other hands itself to it. On Windows a plain launch goes over a second pipe, named for your SID and your logon session, so a launch in another session of yours (Remote Desktop) gets an app of its own there; `termpaper -w`/`-W` use the per-user pipe from any session (OpenSSH's, a scheduled task's) and open their window on the desktop of the app that holds it. An elevated Termpaper on Windows, which listens on no channel, is an app of its own and hears no later launch. A run with `--profile` (every self-test) has a channel of its own, and a pane of it carries `TERMPAPER_PROFILE`, so `termpaper -w` there reaches that run, never your own Termpaper.

## Current Directory in Tab Tooltips

Hovering over a tab shows the focused pane's shell, its title in full, and its current directory. Termpaper only knows the directory if the shell reports it, with OSC 7 (`file://host/path`) or OSC 9;9 (`path`), which Termpaper reads as each prompt is printed.

Command Prompt, PowerShell and bash (`cmd.exe`, `powershell.exe`, `pwsh.exe`, `bash.exe`, for both Git Bash and WSL bash) need no setup. Termpaper starts them with a prompt that sends OSC 9;9: for cmd it prefixes `PROMPT` (keeping any `PROMPT` you have set), for PowerShell it runs `-NoExit -EncodedCommand` with a wrapper around whatever prompt your profile defines, and for bash it sets `PROMPT_COMMAND` (ahead of any you have; `WSLENV` carries it into WSL) to print the directory as a Windows path. On Linux and macOS, bash and zsh need no setup either: Termpaper adds OSC 7 to their prompts (bash through `PROMPT_COMMAND`, zsh through a `precmd` hook in the startup files it gives zsh, which read yours).

Other shells (fish, zsh on Windows, bash started outside Termpaper's launch) need a line like these in their startup file.

bash outside Termpaper's launch (`~/.bashrc`):

```bash
PROMPT_COMMAND='printf "\e]7;file://%s%s\a" "$HOSTNAME" "$PWD"'"${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
```

zsh on Windows (MSYS2, `~/.zshrc`):

```zsh
autoload -Uz add-zsh-hook
_termpaper_osc7() { print -n "\e]7;file://${HOST}${PWD}\a" }
add-zsh-hook precmd _termpaper_osc7
```

## Protocol

Programs talk to Termpaper with OSC 1338 messages on stdout; replies come back on stdin, framed by SOH … BEL so they survive ConPTY. The full specification is [reference/designs/termpaper-rfc.md](reference/designs/termpaper-rfc.md).

In short:

- A program opens a **scope**: `sc;k=<key>` for output only, or `sc;k=<key>;h` for a handshake, which returns a short id and keeps a heartbeat.
- **Line feed content** (`c`) shows an HTML page in a band of rows; with a handshake, the page and the program exchange `x` messages.
- **Canvas address mode** (`cv`, `td`, `d`, `dr`): a program defines canvases (hidden HTML pages drawing into a pixel canvas) and textures cut from them, then prints ordinary text with a draw pen set; each printed cell shows its piece of the texture, live, and keeps it as the text scrolls or reflows.
- **Blobs and input** (`bl`): a program sends files and bytes to its canvas pages, cached by hash so a rebuild resends only what the terminal lacks; pointer, wheel and keyboard input on interactive cells (`td … in`) reach the page as its own events.
- **Lifetimes** (`l=f|r` on `c` and `cv`): when its program ends or is suspended, each page freezes to a still or disappears; a disappearing page's blank rows are deleted at the next prompt where the shell allows it (WSL and SSH panes, macOS, Linux). An output-only program's pages end at the next prompt.
- If anything gets out of step (the program was suspended, a message was lost, consent was granted later), the heartbeat reply says so, and the program **rebuilds** its display from its own state.

## Python Client API

```python
from termpaper import Termpaper

tp = Termpaper()
tp.content(0, "<button onclick=\"termpaper.send('hi')\">Hi</button>", rows=3)

@tp.on("hi")
def hi(data):
    print("the page said hi")

tp.run()
```

| Member | Does |
|---|---|
| `Termpaper(interactive=True)` | Opens a scope. `interactive=False` opens an output-only scope: no handshake, no replies, no heartbeat |
| `available` | True once the terminal has answered the handshake (always true for output-only) |
| `consent` | The pane's consent as last reported: `'y'` (allowed), `'p'` (the user hasn't chosen; content is held back) or `'n'` (denied). Read-only |
| `wait_for_consent(timeout=None)` | Blocks while consent is `'p'`. Returns `'y'` once the scope has been reopened under it (replayed, `on_rebuild` functions run), `'n'` if denied, or the current value after `timeout` seconds. If the scope could not be reopened (the terminal stopped answering), `available` turns False and it returns `'p'` |
| `content(i, html, rows=10, lifetime="f", *, focus="first", accepts=Input.ALL, input_filter=None, signal_keys=True)` | Shows content item `i` at the cursor and prints `rows` line feeds. When it ends (the program exits or is suspended, or `i` is shown again), `lifetime="f"` freezes it to a still and `"r"` removes it. `focus`, `accepts`, `input_filter` and `signal_keys`: its input (below) |
| `input_filter(fn)` | The input filter for pages made from now on that name none (usable as a decorator). A page with a filter sends every event offered to it here first (RFC 7.4): `fn(ev)` runs on the reader thread and returns `Route.PAGE` (the default), `Route.CONSOLE` (a key typed to `on_input`, the wheel scrolls the pane) or `Route.DROP` |
| `Input` | The kinds a page accepts: `Input.KEY`, `MOVE`, `BUTTON`, `WHEEL`, combined with `\|`; `Input.ALL` (the default) and `Input.NONE` |
| `InputEvent` | An event a filter gets: `kind` (`key`, `move`, `button`, `wheel`), `type`, `key`, `code`, `typed`, `x`, `y`, `button`, `buttons`, `texture`, `dx`, `dy`, `mode` and the modifiers. In the filter, `ev.on_claimed(cb)` hears the page's answer on the reader thread, and `ev.take()` keeps it for `ev.claimed(timeout)` (from another thread) or `await asyncio.wrap_future(ev.future)`; a taken key is typed only by `ev.as_typed()`. An event not taken is the library's: a key the page leaves, or routed to the console, reaches `on_input` as typed, in order |
| `send(i, name, data=None)` | Sends an event to item `i`'s page |
| `on(name, callback=None, *, item=None)` | Listens for events from pages (usable as a decorator). `closed` fires when the terminal ends an item |
| `on_rebuild(fn)` | Registers a drawing function, called now and after every rebuild. Content, canvases and textures are replayed by the client; don't call `content()` from it. Draw runs (`pen`, `glyphs`, `draw_rect`) are not replayed: a program binds its cells again from here, in the same place |
| `resuming` | True while `on_rebuild` functions run after Ctrl+Z and `fg`: the old pages are gone, so draw at the cursor |
| `metadata(*flags)` | Asks for sizes and consent (`wh`, `ww`, `r`, `c`, `cw`, `ch`, `dpr`, `cs`); None if the terminal doesn't answer |
| `subscribe(callback, *flags)` / `unsubscribe(handle)` | The same values now and whenever they change |
| `canvas(v, html, w=None, h=None, lifetime="f", *, focus="first", accepts=Input.ALL, input_filter=None, signal_keys=True)` | Defines canvas `v`: a hidden page drawing into a `w` by `h` pixel canvas; when it ends, `"f"` freezes it to its last frame and `"r"` removes it, erasing its cells. Its input, over its interactive cells, as `content`'s |
| `texture(t, v=None, *, x, y, w, h, rows, cols, ...)` | Defines or updates texture `t`, cut from canvas `v`; keys left out keep their values |
| `release_canvas(v)` / `release_texture(t)` | Frees a canvas or texture id |
| `pen(t, offset=None)` / `glyphs(t, first, count=None)` / `pen_end()` / `drawing(t, offset=None)` | Starts a draw run so printed characters show pieces of texture `t` (`glyphs`: code point `first + k` draws texture `t + k`); `pen_end` ends it, and `with tp.drawing(t):` does both |
| `draw_rect(t, offset=None)` | Prints the texture's rows by columns of spaces at the cursor, bound to texture `t` |
| `blob(v, name, source, mime=None)` | Sends a file (path) or bytes to canvas `v`'s page under `name`. A file is hashed when first sent (and again if it changed), and its data sent only when the terminal lacks it; rebuilds send references. `name` is 1-64 of `0-9 A-Z a-z . _ -` (else `ValueError`). `on('blob-error', cb, canvas=True)` hears a blob given up |
| `send(..., canvas=True)` / `on(..., canvas=True)` | Talks to a canvas page instead of a content item |
| `on_input(fn)` | Calls `fn` with each character the terminal sends outside Termpaper messages (keys, or mouse reports the program turned on); `None` stops. While set, stdin is read in raw mode even without a scope, so a plain text fallback still gets keys; without a scope, `None` gives the terminal back, so `input()` works again. It runs on the reader thread: keep it quick and non-blocking |
| `on_foreign(fn)` | Calls `fn` with the body of each Termpaper message from the terminal that is not for this client: another scope's replies and page events, or a reply to a query it did not make. A program running others in a terminal of its own (as `examples/glamify.py` does) hands them on, framed again as `SOH 1338; <body> BEL`, so the programs it runs talk to the terminal too. Without it they are dropped. It runs on the reader thread |
| `terminal_modes(on, off)` | Turns terminal modes on (for example mouse reporting, `"\x1b[?1000h\x1b[?1006h"`) for as long as the program runs: writes `on` now and `off` at `close()`. On POSIX it also writes `off` when the job is stopped (Ctrl+Z) and `on` again when it resumes, so the shell never gets the modes. (Ctrl+Z also ends the scope, for every program on POSIX; `fg` reopens it and rebuilds.) Call it from the main thread |
| `run()` / `stop()` | Block until `stop()` or Ctrl+C |
| `close()` | Ends the scope and restores the terminal (also run at exit; on POSIX, SIGTERM, SIGHUP and SIGQUIT give the terminal back too, then run the program's own handler or end it) |
| `status()` | The scope key, short id, and hash-check progress, for diagnostics |
| `Termpaper.decode_drop(data)` | The name and bytes of a dropped file |

**Ctrl+C, Ctrl+Z and Ctrl+\\ (RFC 7.4).** A first-focus page that accepts keys is offered them like any key, unless its program leaves them to the system (`sk=0`): then they are typed, and the tty or console makes them signals as in any terminal. While such a page is up, its client turns the system's handling of them off (POSIX: the tty's ISIG; Windows: the console's processed input) and raises one that no page keeps itself, so it still interrupts, stops or quits the program; the modes come back when no such page is left, at close and at exit. In Python this is the default (`signal_keys=True`): its reader thread reads keys all the time, so Ctrl+C still interrupts a busy program. In C (`clients/c/termpaper.h`) it is off by default and asked for with `.signal_keys = 1` in a page's options: the C client has no thread and reads keys only in `termpaper_poll` (`termpaper_run`), so a program that computes, blocks or sleeps would not see Ctrl+C until it next polls. By default a C program's Ctrl+C is its tty's, as in any terminal, and is never offered to its pages.

### Page Runtime

Every page gets a `termpaper` global:

```javascript
// Send an event to the program
termpaper.send("result", { answer: 42 });

// Receive events from the program
termpaper.on("update", function(data) {
    document.body.textContent = data.value;
});
termpaper.off("update", handler);

// Input (RFC 7.4). A page has first focus by default: with no click, it is offered the keys typed while it is the
// pane's key page, and the pointer and wheel over it. A handler returns true to claim the event; anything
// else leaves it to the terminal (a key is typed to the program, the wheel scrolls). Each returns a remover.
termpaper.onKey(function(k) {          // { key, code, alt, ctrl, shift, meta, repeat }
    if (k.key !== "ArrowUp") return false;
    moveUp();
    return true;
});
termpaper.onPointer(function(p) {      // { type: "down"|"up"|"move"|..., x, y, button, buttons, ... }
    return !!document.elementFromPoint(p.x, p.y).closest("button");   // claimed: its onclick still runs
});
termpaper.onWheel(function(w) { return false; });   // { x, y, dx, dy, mode, ... }
termpaper.focusMode;                   // "first" or "modal", as the program made the page
termpaper.accepts;                     // { key, move, button, wheel }

// Modal focus (a page made with focus="modal", or one with no pointer handler, once clicked): Escape gives the
// keyboard back unless the page keeps it (trapEscape is the old name)
termpaper.releaseOnEscape(false);
```

Canvas pages also get `termpaper.canvas` (a Promise of the page's `OffscreenCanvas`), `termpaper.invalidate()`, `termpaper.blob(name)` and `termpaper.on('blob', …)` for blobs, and `termpaper.drawHTML(html, options)`. Input on interactive cells arrives as `PointerEvent`s and `WheelEvent`s on `window`, at canvas pixels. Pages are silent until you allow them: a page refused sound shows a 🔊 icon, and clicking it lets that page play. A muted window (new windows start muted by default) shows no icons; unmute it (**Mute Window Audio** in the pane menu) to see and click them. See RFC appendix B.3.

When line feed content ends, its page is replaced by a still, rendered by the page itself or captured from the screen (Settings → Frozen Content Capture). See RFC appendix B.3.

Termpaper itself sends the program two events: `loaded` when the page has loaded, and `drop` with `{name, size, type, data}` when a file is dropped on it. See RFC appendix B.3.

## Running Tests

`powershell -File scripts/ci.ps1` runs every check below but the self-tests, as a CI run would, and fails if any fails; `-Wsl` adds the Linux build's clippy and tests, pytest and the C checks in WSL (`scripts/ci-wsl.sh`, given the frontend built on Windows: WSL has no Node). Neither opens a window.

`-Mac` runs the same on a Mac over SSH (`scripts/ci-mac.sh`), in a clone kept for CI alone, made on the first run (`~/termpaper-ci` by default): never point it at a checkout you work in. It tests the commit at HEAD, not your working tree: it force-pushes that commit to the clone's `ci` branch, then checks it out there by force (detached), overwriting tracked files; untracked ones (node_modules, the cargo target) are kept between runs, and `npm ci` reinstalls node_modules. pytest runs from a virtual environment of its own under `/tmp`. Settings, as parameters or environment variables:

| Parameter | Environment variable | |
|---|---|---|
| `-MacHost` | `TERMPAPER_MAC_HOST` | The Mac, as ssh takes it (`user@host`). Required |
| `-MacKey` | `TERMPAPER_MAC_KEY` | The SSH key (by default ssh's own choice) |
| `-MacDir` | `TERMPAPER_MAC_DIR` | The CI clone, relative to the Mac's home folder (`termpaper-ci`) |

The Mac needs Node, Rust with clippy and rustfmt, Python 3 and Xcode's command line tools. A Mac release must be built with the macOS 26 SDK (Xcode 26): macOS 26 gives its own larger window controls only to an app built with its SDK, and an older SDK's build has the smaller ones. Termpaper's log says at start which SDK it was built with (`macOS SDK: built with ...`). Each step there has a time limit (`TERMPAPER_CI_STEP_LIMIT`, 900 s), past which the step and everything it started are killed.

| Suite | Command |
|---|---|
| TypeScript (Vitest, jsdom; fails on console output a test does not expect) | `npm test` |
| Type check | `npx tsc --noEmit -p .` and `npx tsc --noEmit -p tsconfig.build.json` |
| Lint (ESLint's promise rules; knip's unused exports, and from `src/main.ts` alone the exports only tests use, which say so with `@internal`) | `npm run lint` |
| Python lint | `python -m ruff check .` |
| Rust format and lint | `cargo fmt --manifest-path src-tauri/Cargo.toml --check`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` |
| Python client | `cd clients/python && python -m pytest` |
| C client | `clients/c/tests/build.bat` (Windows) or `clients/c/tests/build.sh` |
| C examples (build, then parity with the Python ones) | `examples/c/build.bat` or `examples/c/build.sh` |
| Rust | `cargo test --manifest-path src-tauri/Cargo.toml` |
| Vendored xterm (build and type check) | `npm run build:xterm` |
| GPU self-test (after `npx tauri build --no-bundle`) | `powershell -File scripts/self-test.ps1 -Suite canvas -Exe src-tauri/target/release/termpaper.exe` |
| App self-test (the same build) | `powershell -File scripts/self-test.ps1 -Suite app -Exe src-tauri/target/release/termpaper.exe` |
| UI screenshots (the same build) | `powershell -File scripts/self-test.ps1 -Suite app -Exe src-tauri/target/release/termpaper.exe -Scenes uiSnapshots -Snapshots tmp/ui-snapshots` |
| System window frame (Windows; the same build) | `powershell -File scripts/self-test.ps1 -Suite app -Exe src-tauri/target/release/termpaper.exe -Scenes windowFrame,uiSnapshots,noBrowserSurface -Snapshots tmp/ui-snapshots -WindowFrame system` |
| Dev harness (Rust) | `cargo test --manifest-path harness/Cargo.toml --workspace` (after `npm run build:harness-ui`) |
| Dev harness, end to end (Windows; unfocused, a scripted user) | `powershell -File scripts/harness/self-test.ps1` |
| Load and soak test (a day; every platform) | `powershell -File scripts/soak.ps1`, `bash scripts/soak.sh` (reference/designs/soak-test.md) |
| A release build has none of the dev harness | `node scripts/check-no-harness.mjs --exe src-tauri/target/release/termpaper.exe --dist dist` |

Termpaper's windows have the system's frame by default (Settings > Window frame). `scripts/self-test.ps1` writes the frame into its scratch profile: Termpaper's own unless given `-WindowFrame system`, so the suites and their baselines stay on Termpaper's frame, and the System frame has runs of its own (the row above).

A self-test (`termpaper.exe --self-test <suite> --report report.json`) exits 0 when every scene passed, 1 when a scene failed or the suite is unknown, and 2 when the report file can't be written. `scripts/self-test.ps1` runs one under a watch of the foreground window (every 100 ms, before, during and after the run; it stops the run if one of its windows ever becomes the foreground window, exit 3) and reports processes the run left and files of your own Termpaper profile that changed meanwhile (there should be none).

A self-test never takes the focus and never touches your settings or saved sessions. Its windows open without activation; its input (keys, text, clicks, drags, file drops) is trusted input sent through WebView2's DevTools protocol, inside the renderer, never through the OS; and it keeps everything in a scratch profile: `--profile <dir>` (the script makes a new one), or a new folder under the temp folder. The commands that send that input exist only in a `--self-test` run, and pages cannot reach them (`src-tauri/src/self_test.rs`). The foreground window is checked after every scene too.

The `canvas` suite runs its scenes in one window, each named in the report; a scene that takes longer than 15 seconds is recorded as failed, so a hung scene cannot stall the run. The sound scenes mute the test window, so the run is silent. The `app` suite runs the app as launched, with real windows and real shells (cmd.exe, Python, the C examples, WSL where installed), and checks what the live checklists used to ask of a person: typing, pastes, output under load, splits pulled from a pane's edge, many tabs, minimizing, a renderer crash, closing and restoring windows, tearing tabs off and dropping them on other windows, consent, clicks into pages and file drops (`src/app-test/`). It needs Python with the client on `PYTHONPATH` (the script sets it) and the C examples built (`examples\c\build.bat`). Its `uiSnapshots` scene is opt-in: given a folder (`-Snapshots`), it screenshots the app's own surfaces (tabs, splits, menus, dialogs, the Settings panel, a content item and a canvas page) and compares each, pixel for pixel, and the computed styles of every element, with the folder's `baseline\`. A missing baseline fails it; `-UpdateSnapshots` takes the missing ones. Baselines are the machine's own (its fonts, scale and Windows build), so take them before a change that must not change the look, on the same machine, then run it again after; `current\` and `diff\` show what differs. It runs first in the suite, so alone or with the others it starts alike. Set `CARGO_TARGET_DIR` to build into a separate directory (and run the `termpaper.exe` from there) when a running Termpaper locks `src-tauri/target/release`.

The TypeScript, Python and C suites all load the shared vectors in `fixtures/1338/` (see `fixtures/README.md`), so the three implementations must agree on hashes, keys, the wire format, multipart assembly and scope exchanges.

### E2E

E2E tests in `e2e/terminal.spec.ts` require a built Tauri binary and `tauri-driver` on PATH:

```bash
npx tauri build
# then run with a WebDriver-compatible runner
```

## Dev harness

A hand check runs through the dev harness: a window of its own with the check list, beside a Termpaper it starts and drives. It is a development tool only. Its side in Termpaper compiles only into a development build: the `dev-harness` cargo feature (`src-tauri/src/dev_harness.rs`) and the frontend built in Vite's `dev-harness` mode (`src/dev-harness/`, behind `__DEV_HARNESS__`). No release script enables either; `scripts/build-release.*` and `scripts/ci.ps1` check that a release build has none of it (`scripts/check-no-harness.mjs`).

| Platform | Build | Start, for the user at that desktop |
|---|---|---|
| Windows | `powershell -File scripts/harness/build.ps1` | `powershell -File scripts/harness/run.ps1 [-Check smoke]` |
| WSL (WSLg) | `scripts/harness/build.ps1` on Windows first (WSL has no Node), then `wsl bash scripts/harness/build.sh` | `wsl bash scripts/harness/run.sh --no-build [--check smoke]` |
| Linux, macOS | `bash scripts/harness/build.sh` | `bash scripts/harness/run.sh --no-build [--check smoke]` |
| perfbox, the Mac, from Windows | `scripts/harness/remote.ps1 -Target perfbox -Action push` (or `-Target mac`), then `-Action build` | `-Action start`; `-Action collect` copies the results back |

The harness listens on 127.0.0.1, on a free port, with a random token, and starts Termpaper from a scratch profile (`--profile`: never your settings, sessions or running Termpaper) with the address and token in its environment. Termpaper reads them once at start and takes them out of its environment, so nothing it starts inherits them. A harness started by an agent (`CLAUDECODE` or `AI_AGENT` set) starts Termpaper without what the agent's shell added (`harness/src-tauri/src/agent_env.rs`): the session's markers (`CLAUDECODE`, `AI_AGENT`, the session's `CLAUDE_CODE_*` families, its messaging token among them; the user's own Claude Code configuration, such as `CLAUDE_CODE_USE_BEDROCK`, stays), and what its tool shells set for their own commands, which would change what a program in a pane does: `NO_COLOR` (Claude Code's PowerShell tool; every program honouring it, Claude Code among them, then draws without colour), `GIT_EDITOR`, `GIT_TERMINAL_PROMPT`, `GCM_INTERACTIVE`, `GIT_ASKPASS`, `PSExecutionPolicyPreference`, `PYTHONIOENCODING`, `COREPACK_ENABLE_AUTO_PIN` and `NoDefaultCurrentDirectoryInExePath` (the PowerShell tool sets these, the Bash tool `GIT_EDITOR` and the last two). On Windows one the user's own Environment in the registry has with the same value stays. The log's start line names those removed (`agentVariablesRemoved`), and `{{agentVariables}}` gives them to a check list: the smoke check shows a pane has none of them. It connects back over a WebSocket only when it was given an explicit `--profile` that is neither one of your own Termpaper folders nor holds one; otherwise it says so once in its log and runs as a plain dev build. Neither end sends the token: Termpaper's upgrade request carries a nonce, the harness's response proves it holds the token (an HMAC-SHA256 of the nonce, keyed with it), and Termpaper's first message proves the same for the harness's own nonce. Either end drops the other without its proof, so a listener that is not the harness learns nothing and is asked nothing. JSON-RPC 2.0 goes both ways (`harness/protocol`). Loopback needs no privileges anywhere, and Windows asks nothing of a bind to 127.0.0.1. The harness's window opens in the lower right of the primary screen, Termpaper's to its left (on Wayland the compositor places them).

A check list is `harness/checks/<name>.json`, its steps in order, the manual ones last. The harness runs every automatic step (`auto`) by itself, in order, from the start: its commands and their automatic checks (`expect`, a regular expression the result must match; a result's JSON has its keys in alphabetical order) give its verdict, pass when every check passes and fail otherwise, with what failed. Its line ticks; a click opens its outcome; what it says to look at (`verify`) is for whoever reads the captures afterwards. The window shows the progress, then each manual step as the run reaches it, with a hand: the user does it and answers. A manual step's only commands are `require` ones, which skip it where it does not apply. At the end the window lists any automatic failures, each with Retry, and offers Finish. Either may ask for a choice or a text (`answer`), captures the windows it names once it is done (`shots`: `main`, `all`, or labels; `before` too for an auto step), and logs every pane's text or the windows' state (`record`). A step or a command may be kept to some platforms (`platforms`: `windows`, `linux`, `macos`, `wsl`). A command with `"require": true` says what the step needs here (a program, by `app.which`): when it fails, the step stops and skips itself, "not here", never failing. A manual step ends with Pass, Fail or Skip and a note. `{{run}}` (the run's stamp), `{{platform}}`, `{{os}}`, `{{agentVariables}}` and `{{newestWindow}}` are filled into commands. `{{newestWindow}}` has a value only once a window other than the main one has opened in the run: a command naming it before then fails, sending nothing. `window.close` never closes Termpaper's last window unless the command says `"last": true`. A failed automatic step may be run again (Retry); summary.md shows every run.

Termpaper answers `app.info` (with `positions`: whether a window's place can be set and read back, not on Wayland; and `kwin`: whether KWin places the windows and reads their places and the pointer's, KDE on Wayland), `app.which` (whether a program is here), `window.list`, `window.capture` (the window's contents, by its web view's own snapshot: no screen capture, and the system's frame is not in it), `window.move` and `window.near` (a window moved and sized; one found near a place and size), `window.maximizeQuietly` (Windows: a window maximized as the system lays one out, or restored, never activated), `window.captionPresses` (what a press on each of DWM's caption buttons reaches: the window and its hit test as the system finds them, and DWM's own answer there; with `selectors`, at the middle of those elements, Termpaper's own buttons), `window.captionClick` (a press and a release on one of DWM's caption buttons, posted as the system delivers them, never activating the window: the command it gave, carried out or with `dry` only recorded), `window.showQuietly` (a minimized window shown again as it was, never activated) and `window.captionPaint` (a hover and a press that slides off, posted to the buttons: whether the window's thread stays free and no old-style button face is painted into the buttons' rect on the screen, or that another window covers them), `window.close`, `dialog.answer` (the next file dialog's file, given to the code without the dialog: a path, or a copy of a window set's file outside the sets' folder), `log.read`, `app.quit`, and through each window's page `ui.state`, `ui.query` (each element's text, and a control's `disabled`, `checked` and `value`), `ui.waitFor`, `ui.click` (with `atPoint`, on whatever is topmost at the element's middle, as a pointer's click lands; with `dry` as well, only whether it would land there), `ui.scrollTo` (an element scrolled to the middle of its view, for a shot), `ui.dblclick`, `ui.key` (a key such as Escape or Enter, at an element or where the keyboard is), `ui.type` (a field's text), `ui.set` (a box, a list's choice, a field, through the control itself), `pane.text`, `pane.send`, `pane.run`, `pane.waitFor`, `pane.edgeHandles` (a pane's top and right edge handles shown by the page's own mouse moves: where each is drawn against the pane's bar and scroll bar, and its opacity beyond it, over it and past it), `pane.backgroundFill` (whether the background image is what is drawn along the pane's bottom), `pane.miniSplitDrag` (the mini split dragged by its top edge: its tallest, off, the 1-row strip under the mouse while off, dragged open again), `titlebar.metrics` (the frame, the gear's gap to the strip's end, Termpaper's window buttons' icon centres), `pane.glyph` (a pane's activity glyph on its bar and its tab: code point and colour), `pane.commandHistory` (the commands a pane keeps for Previous Commands), `pane.headerText` and `ui.textOffset` (where a pane bar's title, or any text, has its capitals' ink against its box: centred or how far off), `pane.split` and `pane.close` (a pane split in its own shell or the one named, or closed, as the menu and Shift+Alt+Delete do), `pane.key` (a key pressed in a pane's terminal, as xterm hears one, `meta` for Cmd), `pane.pointer` (a click, as the user's own press, a move or a wheel turn over one of a pane's pages, content or canvas), `pane.wheel` (wheel turns over a pane's text, `deltas` `intervalMs` apart, with Ctrl or not: its font size after them) and `pane.input` (a pane's input to its pages: scrolled back or not, what has the keyboard, each content item's key-page outline and shield, RFC 7.4; its keyboard modes, its font size and zoom, whether its program asked for bracketed paste, whether text is selected and whether the question before a multi-line paste shows), `pane.rightClick` (a right click in a pane, with Shift or not, on its text or with `on: "bar"` on its bar, as the page hears one: what the terminal sent its program, the right button's reports in it, whether the pane menu showed, at the pointer, with its items, and whether the engine's was kept off), `pane.gear` (a pane's gear pressed: where it sits in the bar, and the Pane Settings it opens, slid in along the pane's right side under its bar or not), `pane.menuItem` (an item of a pane's menu chosen, the menu opened by a Shift+right click, Copy and Paste through a clipboard of the check's own, or with `"clipboard": "system"` the system's, known text put there first and its text put back after, or with `"clipboard": "outside"` the system's as another program left it: whether the paste reached the pane, and how often the engine's clipboard API was called; a check that uses the system's clipboard puts back only its text, so an image or files copied before the run, or a copy made during it, are lost) and `pane.menuMuted` (whether the menu's Mute Window Audio is ticked), `pane.select` (a pane's text all selected, or none), `pane.drag` (a left drag over a pane's text, with Shift or Alt (Option) or neither: the selection left, and the mouse reports its program got), `ui.select` (a text field's text selected), `ui.hover` (the mouse onto an element, or with `leave` off it), `app.checkClipboard` (a clipboard of the check's own in place of the system's, for the copy and paste keys and OSC 52: the text it holds, what was copied to it and to the primary selection, and `off` for the system's again; with `pagesPressKeys`, a program's page's copy and paste requests are taken as the user's own key presses, which a check cannot make), `app.editSelectAll` (the Mac's Edit menu's Select All, as the app tells the window), `app.menu` (the Mac's menu bar as made: each menu's items, their text, whether on or ticked, and their keys), `app.menuChoose` (one of its items, by id, chosen as a click on it), `ui.appMenu` (the Mac's menu bar against the window's own bar: its + and [+] lists, its tabs and the one selected, its window sets and gear, `same` and each difference), `ui.systemFullScreen` (the window taken for in macOS's full screen, or out of it, as the page learns it from the window: an automatic run cannot enter the real one without taking the focus), `pane.colours` (each kind of colour, from the 16 ANSI colours to true colour and the colours a program set with OSC 4, 10 and 11, its pixel read back from the pane's renderer against the colour overrides; with `write`, the sample lines written first), `pane.colourState` (every pane's theme against them, hidden tabs and mini split strips too), `pane.record` (what a program writes to a pane from `start` on, summed up: its SGR, OSC and other sequences, its queries and the terminal's replies, with when, and its shell's prompt marks, OSC 133, in the order sent) and `pane.cells` (the screen's cells as runs of the same attributes: foreground and background as stored, inverse, bold, dim), `ui.askPermission` (notifications or the location asked of the engine as a page would, and what came of it), `pane.link` (text on a pane's screen pressed as the user would, with Ctrl, Cmd on the Mac, unless `modifier` is false, and with `drag` moved that many cells before the release: whether xterm took it for a link, whether a rectangle selection was left, the engine's own alert, confirm, prompt and window.open calls meanwhile, recorded and never shown, and Termpaper's link question if it showed) and `app.links` (the links the app was asked to open, which a dev-harness run takes instead of opening; `clear` forgets them, `real` lets them through to the system, for a hand step), `app.permissions` (the permission requests the app refused) and `app.clipboardAccess` (whether macOS would ask before Termpaper reads another app's pasteboard), `background.state` (the window's background webpage: its frame and how it sits, what its page reported, and what the check's trap server heard; each pane see-through to the background or not, `seeThrough`, and the terminals drawn again since it last changed, `redrawn`), `background.points` and `background.render` (points over the panes where the page must be what is drawn, read back from the window's snapshot; with `pane`, that pane's own page), `background.screen` (the background in screen space: whether it is, where its picture is against the desktop's box and the window's place, and how far it moved since the last reading; with `pane`, that pane's own image instead), `background.drag` and `background.trace` (a window moved in steps as a drag moves it, never activated, and each frame its page drew read against where the window was when it showed: how far the picture trails it, and how much it stutters, with the window's place read in each frame or only as last heard), `background.truth` (the picture's place on the desktop against where the system, not Termpaper, has the window's page) and `background.match` (two windows' snapshots read at the same desktop points where they overlap), `background.stats` (a background page's frames over a while against its frame rate cap, its canvases' contexts, the sound frames it was handed and what it says of itself; with `hidden`, the window taken for minimised first; with `changes`, fields read at the sample's start and end; with `remember` and `sameAs`, an answer kept by name and a later one's fields compared with it, within `near`) `background.sound` (the system sound's capture and the windows that want it; with `synthetic`, a made-up sound in its place) and `background.compare` (`background.stats` asked of two windows, and fields of the answers, such as the page's seed and its pixels' hash, compared; with `near`, a field's tolerance: a list of numbers each within it of the other window's; with `apart`, `{"by": d, "count": n}`: at least n of a list's numbers differ from the other window's by more than d), `ui.design` (the title bar's buttons and the tabs as laid out: their gap from the bar's edge, corner, fonts and lines, which fade, the selected tab's hidden title and its pane bar's colour, and Settings' pane bar rows), `tab.hover` (View tab on hover through the page's mouse moves: at once, laid over the selected tab's view, back off the strip, and with the strip scrolled under a still mouse, the time from its last scroll to the view's change; with `wheel`, the strip scrolled by wheels over it as the page hears them, `x` deltaX alone or `shiftY` deltaY with Shift; with `look`, the hovered panes' renderer and font as the view shows and 300 ms later), `settings.search` (what Settings' search shows for a phrase, and whether its dividers lie between what it found), `settings.toc` (Settings' table of contents, or with `panel: "pane"` the open Pane Settings', used through the page's events: each section's entry pressed, its heading at the scroll view's top and the entry marked, nothing else scrolled; Down and Enter from the keyboard; the names, and the panel's and the column's widths), `tab.drag` (a tab dragged by the page's mouse events to the strip's right end and held there: whether the strip scrolled under it, where it went, and whether the moved tab shows whole after the drop), `tab.dropOnWindow` (a tab dragged by the page's mouse events off its window and let go over another window's strip, `before` one of its tabs: where the windows' places are known, at that spot's screen point; on Wayland, where they are not, with the pointer GDK reads after a drop stood in for over that spot: the target's tabs before and after, which one is the dropped one, and any window opened instead), `tab.tearOff` (a tab dragged by the page's mouse events off its window and let go over no window, so a window of its own opens for it: that window and the grab point; with `place`, its place against where the pointer put it, under KWin the pointer KWin reads), `windowSet.place` (where a window is in its window set's file against where it is now, read again until they match or a wait ends), `tab.keySelect` (tabs chosen with Alt+Left or Alt+Right in tab focus mode, and whether the selected tab is then whole in the strip and the strip's edges marked where tabs are out of view), `pane.settingsClose` (Pane Settings closed by Escape, their × or a press outside: whether they slid out, how long they took, and their transition against the Settings panel's), `ui.fieldMenu` (a Termpaper text field's own menu used as the user does, through the page's events: its Cut, Copy, Paste or Select All, or Esc, and whether Settings or Pane Settings stayed open; with `selection`, the field's selection before the right click, and with `engineSelects` all its text selected between press and menu as WebKit selects a word there: whether the menu left it as it was), `pane.cursor` (a pane's cursor options, the style its WebGL renderer draws without the focus and with it, the faint bar's opacity, and with `blink` the blink's times as its timer shows and hides the cursor; with `live`, the cursor as a person sees it, nothing of xterm's set or started again: drawn focused or not, its blink's timer running or paused, its times, and the timers' last events), `ui.focusStandIn` (a stand-in for the window's focus where no window has it, as an `--auto-only` run's: document.hasFocus true and the window's focus event a click on it gives, or with `on: false` its blur), `ui.keyWalk` (Settings opened by its bound key, every section opened: whether Tab alone reaches each enabled control, the keyboard's ring on each, and Esc backing out), `keys.capture` (Settings > Keyboard used as the user does: an action's Change, a key pressed, the clash question read and answered, the bindings saved), `keys.press` (a chord pressed at the page, outside a pane: the action it is and whether it was taken), `pane.pageContent` (Allow Page Content in a pane: its content items, whether its consent bar shows, its strip's notice and its consent), `tab.new` (with the new tab's index), `tab.close`, `tab.select`, `window.new`, `app.shells` (the shells a tab or window may start), `settings.get` and `settings.set`; a pane may be named by what it shows (`match`, a regular expression) instead of its tab's index. It tells the harness each log line and each window ready or gone. A command's params and expects may hold `{{run}}`, `{{platform}}`, `{{os}}`, `{{checks}}` (the check list's folder, whose `assets/` holds the files a check uses) and `{{newestWindow}}`. The harness's own are `harness.restart` (Termpaper quits as a user would, or with `update` as for an update, its windows saved to come back, and starts again with the same profile), `harness.rememberWindows` and `harness.windowsAsRemembered` (the windows' places read back, then each found near one of them again, whoever moved them), `harness.wait`, `harness.waitReady`, `harness.shot`, and `harness.clipboardSet`, `harness.clipboardGet` and `harness.clipboardRestore` (the system clipboard set and read by the harness, a program apart from Termpaper: PowerShell's Set-Clipboard, pbcopy, or its own GTK clipboard; the first set keeps the clipboard's text, which the restore puts back, and the harness's finish again however the run ended). The clipboard is the owner's: these, and `harness.systemClipboard` (a step's requirement), work only for a check list that says `"systemClipboard": true`, and only under `--auto-only`; elsewhere a step that requires them is not run. On Linux the harness owns the text it puts back: it is handed to the desktop's clipboard manager (GTK's store) where there is one, and otherwise goes when the harness quits. WSLg shares one clipboard with Windows, so a WSL run and a Windows run of a list that uses the clipboard must not overlap. A step with `"required"` (saying why) must run and pass on every platform: it may not be kept to some platforms or the release tests, nor be made not here by a `require` command (the check list is refused), and should it end not here it fails. A step marked `"release": true` is for the release tests: it is skipped ("release tests only") unless the harness is started with `--release` (`run.ps1 -Release`, `run.sh --release`). restore.json's file dialog step (`dialog-glance`) is one, until the release tests. Started with `--auto-only` (`run.ps1 -AutoOnly`, `run.sh --auto-only`, `remote.ps1 -Action start -AutoOnly`), the harness runs the automatic steps alone: each manual step is recorded as "manual: not run (--auto-only)", neither passed nor failed and counted apart in the summary, neither window takes the focus, and after the last automatic step the harness finishes by itself, as Finish would. Started with `--manual <id,id,...>` (`run.ps1 -Manual a,b`, `run.sh --manual a,b`, `remote.ps1 -Action start -Manual a,b`), the harness asks only the manual steps named, to recheck a fix: every automatic step runs as usual, and each other manual step is recorded as "not rechecked", its own verdict, neither failed nor unanswered and counted apart in the summary, whose header names the filter ("Manual: cursor-look only"). An id that is not one of the check's manual steps is refused at the start, with the list of them, as is `--manual` with `--auto-only` or `--soak`; `--release` works with it as without. `--list-manual` (`run.ps1 -Check <name> -ListManual`, `run.sh --check <name> --list-manual`) prints a check's manual steps, `id: title` a line, and opens no window. `--features` prints what the harness's build has, a feature a line, and opens no window; the start scripts (`run.ps1`, `run.sh`, `remote.ps1 -Action start`) ask it first, hidden, and refuse a build without `no-window-helpers` (one from before f9e5b23, whose helpers opened visible terminal windows on Windows), with `-NoBuild` too. The summary's header lists the build's features.

Keys and the mouse through the system's input path, below the page, with no window taking the desktop's focus (src-tauri/src/os_input.rs): `os.key` (a key, a KeyboardEvent name such as `a`, `=`, `Enter`, `F10`, `ContextMenu`, `NumpadAdd`, with `ctrl`, `shift`, `alt`, `meta`; its modifiers' own presses and releases round it), `os.type` (text, a key a character) and `os.mouse` (a `click`, `double`, `down`, `up`, `move`, `drag` to `to` or `wheel` of `button` 0, 1 or 2, with the modifiers, at `selector` (the `index`th shown match, with `text`), `onText` (a regular expression on a pane's screen), `onPage` (a pane's `content` or `canvas` page, `index`) or `x`, `y`, at `at` (fractions of the box)). What the engine does with a real key, its accelerators and zoom, the text a key types, its menus, is reached through them where the page's own events (`pane.key`, `ui.key`) never reach it. On Windows the messages are posted to WebView2's Chrome_RenderWidgetHostHWND with the modifiers in the keyboard state its thread reads (shared with Termpaper's window thread); on Linux GDK events go through GTK's own dispatch (gtk_main_do_event) at the web view, on X11 and Wayland alike, since no Wayland client may send input to another and X11's XTest moves the user's own pointer and focus; on macOS NSEvents go to the window as AppKit routes the system's (a Cmd key to the window's key equivalents, then the main menu's), no app activated, and the wheel is not there. The `os-input` check shows the path reaches the page on each platform. Also `window.minimizeQuietly` (a window minimized as the system does, never activating another; `window.showQuietly` shows it again on Windows), `pane.input`'s `pageZoomed` (whether the engine zoomed the page, which the font size keys must never do), `app.which`'s `orHome` (also found at that path under the home folder, where an installer that leaves PATH alone put it), `app.redirectionGuard` (Windows: whether Termpaper and each pane's shell have Redirection Guard on, which keeps a shell from following a user's junction; src-tauri/src/redirection_guard.rs), and the harness's `harness.cpu` (Termpaper's CPU over `sampleMs` as a percentage of a core: on Windows its job's processes, on Linux its process group's; not on macOS, where the web view's processes are launchd's). harness/MANUAL-AUDIT.md lists every manual step and why it is still one.

A check list's run starts Termpaper with its memory recycle off (`TERMPAPER_RECYCLE_MB=0`, `src-tauri/src/recycle.rs`) unless the list sets the variable in its `env`, as `recycle.json` and `recycle-busy.json` do: the run's windows count as idle, so a recycle could reload the page a step's command waits on. Should one happen all the same, Termpaper's log line for it fails the commands still waiting at once, "the window's page reloaded (recycle)", instead of their waiting out the timeout. Soak runs keep the recycle, as part of what they test.

The regression schedule (`harness/src-tauri/src/regression.rs`) keeps a run to what needs testing. Each check list names the source paths it covers (`watches`, globs from the repository's root; a step may name its own in their place) and the shared paths it depends on (`dependsOn`: `xterm`, `backgrounds-kit`, `keys`, `settings`, `pages`, `background-core`, `webview`, and the broad `app-shell`, `pane-core` and `rust-core`; `harness` is every list's). A step is stable on a platform once it has passed there in a row, over distinct commits, with no failure there for 14 days: an automatic step 5 times over 3 commits, a manual one twice over 2, as a person answers a manual step far less often. A stable step runs at least every 7 days per platform, and in every `--release` run. It is active, every run, while it is new or not yet stable, when it failed on any platform since its last pass, when a path it watches or a shared path its list depends on changed since the commit of its last pass (from git: commits since, and uncommitted changes), or when its check-list entry changed; a broad shared group (and the harness) makes the automatic steps active, not the manual ones. A list's first (start-up) step, and any marked `"always": true`, always runs. A run takes the active and due steps: in a list that runs every automatic step runs (the later steps rest on the earlier), and a stable manual step that is not due is not asked ("regression: not due", counted apart in the summary, which lists what the schedule said of each step); a list with nothing to run is not started. `--all` (`run.ps1 -All`, `run.sh --all`, `remote.ps1 -All`) runs every step; `--manual` still names the manual steps asked; a scripted user's run (`--fake-user`, the self-test) runs every step. `--plan` (`run.ps1 -Plan`, `run.sh --plan`, with `-Check all` / `--check all` for every list) prints the plan, each step active with its reasons, due, or "regression: next due <date>", and starts nothing; the start scripts print it before each run. The history is every run in this checkout's harness-results, the main checkout's and its worktrees' (and on perfbox and the Mac, the other harness clones'), read once into `harness-results/regression-index.json`; a run's commit is in its log and its summary, and for a run from before that, git's reflog gives it (perfbox's and the Mac's arrive with `remote.ps1 -Action collect`, in `harness-results/<platform>/reflogs/`). `--regression-report <file>` with `--check harness/checks` writes the report: per list and platform, the stable steps with their streaks, the active ones and why, and the history replayed (which manual answers the schedule would have asked).

Finish writes the results, quits Termpaper and closes the harness. It first says what is still pending: a restart, a step running or an answer being taken holds it back, and steps not answered are named, finishing at a second press. A run's results are in `harness-results/<platform>/<check>/<stamp>/`: `log.jsonl` (every step, command and result, automatic check, answer, capture, and Termpaper's log lines and windows, each timed), `shots/`, `summary.md` (written again after each answer), Termpaper's `termpaper.log` (copied at the end), what it wrote to its standard output and errors (`termpaper-output.txt`: GTK's and the system's messages, a crash's last words), and on Windows `harness.png`, the harness's own window at the end. The profile the harness made under the temp folder is then removed (`--keep-profile` keeps it; one given with `--profile` is always kept). Termpaper runs with everything it starts in a group of its own, a Windows job object that ends with the harness, or a process group on Linux and macOS. The harness only ever stops that group, through its own handles, after asking Termpaper to quit; and a Termpaper whose harness goes away quits by itself. `scripts/harness/build.sh` builds into the repository's `target-harness` (under WSL, `~/termpaper-harness-target`), so on perfbox and the Mac everything stays in `~/termpaper-harness`.

The load and soak test runs through the harness too (`--soak harness/soak/soak.json`; `scripts/soak.ps1`, `scripts/soak.sh`, `remote.ps1 -Action start -Soak`): Termpaper with three unfocused windows looping as fast as they can for a day (the main window the self test's kinds of action, the second building tabs and splits and tearing them down, the third one tab never cleared), the system and every Termpaper process sampled every 5 minutes, and `report.md` written after an hour, every hour and at the end, failing (exit 1) on a crash, a hang or a pathological trend. reference/designs/soak-test.md says how to run it and how to read its report.

`scripts/harness/self-test.ps1` proves the loop on Windows without the focus: both windows unfocused (activation refused, as in a self-test), a scripted user (`harness/checks/<name>.fake.json`) answering the manual steps with the same buttons while the automatic ones run by themselves, and ending with Finish, under the self-test's foreground watch. It then checks the results folder, that the harness closed itself, that nothing of the run is left running, and that the profile is gone.

## Security Model

- Content frames use `sandbox="allow-scripts"` (no forms, popups, navigation, or same-origin access)
- CSP restricts frames to inline scripts/styles and `data:` images/fonts; all network access is blocked
- Content is shown only inside a scope, and only with consent: Settings' *Allow Page Content* (Always by default; Ask First asks once each time a program runs; Ignore shows none)
- Content takes the keyboard only when you click it (or move to it with Alt+Up), never when it loads, so a page cannot pose as a prompt and catch what you were typing
- The terminal writes to a program's stdin only to reply, or to a live handshake scope, so stray output can't make it type into the shell
- The freeze-to-snapshot mechanism ensures terminated processes cannot continue running JS in the background
