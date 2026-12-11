# Default terminal

The owner's request: Termpaper can be the default terminal app on Windows, macOS and Linux, and can run a
command silently, creating no window.

## Command line

| Line | What it does |
|---|---|
| `termpaper --silent -- COMMAND [ARGS...]` (or `--silent -e ...`) | Runs the command with no window at all: no webview, no Termpaper start, no console window. Its stdin, stdout and stderr pass through, and Termpaper exits with its exit code (`silent.rs`). |
| `termpaper -e COMMAND [ARGS...]`, `termpaper -- COMMAND [ARGS...]` | Opens a new Termpaper window running the command, and returns at once: `-W`'s path (`spawn::client`), starting Termpaper if it is not running. What terminal launchers expect (xdg-terminal-exec, x-terminal-emulator). |
| `-T TITLE`, `--title=TITLE` | With `-e`: the tab's title (x-terminal-emulator's `-T`, xdg-terminal-exec's `X-TerminalArgTitle`). |
| `--working-directory=DIR` | With `-e`: the folder the command runs in, relative to the caller's; one that is not a folder is said in the pane, which runs in the caller's (`X-TerminalArgDir`). |
| `--hold` | With `-e`: the pane stays when the command ends, with its exit notice, even on status 0 (`X-TerminalArgHold`). |

Everything after the first `-w`, `-W`, `-e` or `--` is the command, word for word (`cli.rs parse_line`).

`--silent`:
- The command runs directly, without a shell. For shell syntax, run the shell: `sh -c '...'`, `cmd /d /c ...`.
- Exit status: the command's code. A command killed by a signal (Unix) gives 128 + the signal. A command that
  cannot be found gives 127; one that cannot be started gives 126. A `--silent` with no command (or with
  `-w`/`-W`) gives 2 and a usage line.
- Ctrl+C goes to the command, as with `system()`. Termpaper ignores it and waits for the exit code.
- Windows: termpaper.exe is a GUI-subsystem program, so it has no console of its own. If its caller has a
  console, Termpaper attaches to it and the command shares it, so output goes to the caller's console and no
  new console opens. If the caller has none (Task Scheduler, a shortcut, a launcher), the command starts with
  `CREATE_NO_WINDOW`. Standard handles the caller redirected (pipes, files) are kept either way.
- Windows caveat: an *interactive* cmd.exe prompt does not wait for a GUI-subsystem program. Typed at that
  prompt, the command's output comes after the next prompt and `%ERRORLEVEL%` is not set. These callers do
  wait and get the code: scripts that capture the output (PowerShell `$x = & termpaper ...`,
  `| Out-String`), `Start-Process -Wait -PassThru`, `start /wait termpaper ...`, Task Scheduler, and
  any program that calls `CreateProcess` and waits. A console-subsystem companion (`termpaper-cli.exe`)
  would fix this, but it would open a console window when started with no console, so it is not shipped.

## Windows

**How Windows picks the "Default terminal application".** The setting is in Settings > Privacy &
security > For developers > Terminal. When a console program starts with no console, the inbox conhost
reads `HKCU\Console\%%Startup`:

- `DelegationConsole` is the COM class of the console host that conhost hands the program to, through
  `IConsoleHandoff` `{E686C757-...}`.
- `DelegationTerminal` is the COM class of the terminal that host hands the pseudo console to, through
  `ITerminalHandoff3` `{6F23DA90-...}`. In `EstablishPtyHandoff` the terminal creates the input and output
  pipes, and receives the signal pipe, the reference handle, the server and client processes, and the
  startup info.
- Both values zero means "Let Windows decide". Both `{B23D10C0-...}` means "Windows Console Host".

`win_handoff.rs` holds these values as tested pure functions:

- the `%%Startup` pair that makes Termpaper the default: the bundled OpenConsole as the console host, and
  Termpaper's new terminal class `{2FCC7C7A-49F2-4140-BAF5-A760C5F88812}`;
- the restore pair: the values from before, else "Let Windows decide";
- the per-user class registration, `HKCU\Software\Classes\CLSID\{...}\LocalServer32 = "termpaper.exe" -Embedding`.

A test checks that the bundled `OpenConsole.exe` (from the ConPTY NuGet package) holds Windows Terminal's
Release console class `{2EACA947-...}` and calls `ITerminalHandoff3`. That OpenConsole can therefore be the
delegated console host as it is, without a fork.

**How Termpaper does it.** Off unless the user turns it on, from Settings > Startup > Default terminal or
`termpaper --default-terminal on|off|status` (`default_terminal.rs`, one switch for every platform). No
feature flag: the switch is the opt-in.

- **Windows Terminal is required** (for now). Its packaged OpenConsole serves the console class the
  delegation names (`{2EACA947-...}`, Windows Terminal's own). Without it the switch is disabled, with the
  reason. Building an OpenConsole with a class of Termpaper's own, so Windows Terminal is not needed, is
  left for later.
- **The proxy/stub is Termpaper's own.** `ITerminalHandoff3` passes handles, so it needs MIDL's
  proxy/stub; Termpaper, the interface's server, needs its stub. Windows Terminal's `OpenConsoleProxy.dll`
  is registered only in its package, and an unpackaged program may not load a DLL from the package's
  folder (checked: `LoadLibrary` gives `ERROR_ACCESS_DENIED`, and the handoff's QueryInterface then
  `E_NOINTERFACE`). A proxy/stub registered in the process (`CoRegisterPSClsid` with
  `CoRegisterClassObject`) is not taken either (`REGDB_E_CLASSNOTREG`). So `src-tauri/handoff/` keeps
  MIDL's output for Windows Terminal's IDL (MIT), and `build.rs` links it as `termpaper-handoff.dll`,
  shipped beside termpaper.exe (static CRT; its class `{C129A863-...}`). Turning the switch on registers it
  for the user (`HKCU\Software\Classes\Interface\{IID}\ProxyStubClsid32` and the class's
  `InprocServer32`), and the copy that serves the handoff registers it again at each start, at its own DLL.
- **Turning it on** (`win_default_terminal.rs`) keeps the delegation found before in
  `HKCU\Software\Termpaper\DefaultTerminal`, registers Termpaper's class (`LocalServer32` = this
  `termpaper.exe -Embedding`) and the proxy/stub, and writes the delegation. **Off** puts the kept delegation
  back (else "Let Windows decide"), if it is still Termpaper's, and removes every key Termpaper wrote. The
  uninstaller runs `--default-terminal off`, except for an upgrade's uninstall (`/UPDATE`).
- **One copy serves it.** Only the copy of Termpaper the class names serves the handoff. Termpaper runs
  one app per user, so if another copy is running (a development build beside the installed one), the
  copy COM starts with `-Embedding` finds it and exits, and the program opens in a plain console window.
- **The server** (`win_handoff_server.rs`): `ITerminalHandoff3` declared from the IDL, a class factory
  registered with `CoRegisterClassObject` (`REGCLS_MULTIPLEUSE`) in the multithreaded apartment of a
  thread of its own. The copy of Termpaper whose path the class names registers it at start (any run but
  a self-test's), so a running Termpaper takes the handoff itself, and COM starts one with `-Embedding`
  when none runs: that run opens no window of its own (`--spawn-server`'s start), only the handed ones.
- **The handoff**: Termpaper makes the input and output pipes and hands the host their other ends,
  duplicates the signal pipe, the reference, the host and the program's process, and builds a pseudo
  console from them as a restart adopts one (`conpty::Console::adopt`): resizes go to the signal pipe.
  The window opens as `-W`'s does (`spawn::app::open_handed`), titled with the program's title, else its
  file name. Its pane is that console: closing it ends the program.
- **Settings' own list** shows only MSIX packages that declare the handoff, so Windows Settings shows an
  unnamed entry while Termpaper is the default. Packaging as MSIX is left for the release work.
- **Tests**: the values and the package choice are pure and tested; the harness's `default-terminal`
  check turns the switch on, starts cmd in a console of its own (`app.startConsole`), finds its output in
  the window Termpaper opened for it, and turns the switch off. It changes the user's default terminal for
  its few seconds, so it runs only with `--allow-focus`.

## macOS

`src-tauri/macos/Info.plist` is merged into the bundle (`tauri.macos.conf.json`, `bundle.macOS.infoPlist`).
It declares:

- **Documents**, role Shell, rank Alternate: `com.apple.terminal.shell-script` (`.command` and `.tool`,
  imported from Terminal.app's type), `public.shell-script` and `public.unix-executable`.
- **URL schemes**: `x-man-page` and `ssh`. Terminal.app also takes `telnet`, which is left out.

`open_with.rs` handles `RunEvent::Opened`. Each URL opens a window through `spawn::app::open_command`, as a
`-W` request does, in the home folder:

| Opened | Runs |
|---|---|
| A script | Its path when executable, else `/bin/sh path` |
| `x-man-page://[section/]page` | `man [section] page` |
| `ssh://[user@]host[:port]` | `ssh [-p port] -- [user@]host` |

Words that are not plain, or that start with `-`, are refused. A URL like `ssh://-oProxyCommand=...` cannot
become an option.

**To make Termpaper the default:** Settings > Startup > Default terminal, or `termpaper --default-terminal
on` (`mac_default_terminal.rs`). It makes Termpaper the Launch Services handler of the three script types
(Shell role) and both URL schemes, keeping the handlers found before in
`~/Library/Application Support/<identifier>/default-terminal.json`; off puts them back (one that was
Termpaper's already goes to Terminal). Only an app bundle can be a handler, so a bare development build shows
the switch disabled, with the reason. By hand instead: Finder's Get Info on a `.command` file, Open with:
Termpaper, Change All; and `duti -s com.termpaper.app ssh` (and `x-man-page`).

**A launch for an open opens only its window**, as Terminal.app does. macOS delivers the open
(`RunEvent::Opened`) after setup, so on macOS the main window is decided 300 ms after setup
(`lib.rs`, `launch_opens`): if an open came first, the launch was for it, and no main window (nor the session
restore offer) opens; the Dock's reopen later opens it (`becomes_ordinary`). Checked on the Mac with a debug
`Termpaper.app`: `open -a Termpaper.app script.command` opened the script's window alone, and a plain launch
the main window.

**Tests:** the URL handling is unit tested everywhere and runs on the Mac in the harness's `open-with` check
(through `app.opened`, the same handler); Finder's Open With is a hand step there (`by-hand-finder`). The
switch's handler lists are tested against Info.plist, and its restore rule everywhere.

## Linux

The desktop entries are the packages' (`src-tauri/linux/termpaper.desktop` for deb and rpm), the Flatpak's, and the one
a build run in place writes (`desktop_entry.rs`). All say `Categories=...;TerminalEmulator;` and
`X-TerminalArgExec=-e`, plus `X-ExecArg=-e`, the key's earlier name. So xdg-terminal-exec, and launchers
that start a desktop entry with `Terminal=true` through it, run `termpaper -e COMMAND [ARGS...]`. Tests check
the generated entry and the template.

They also declare `X-TerminalArgTitle=--title=`, `X-TerminalArgDir=--working-directory=` and
`X-TerminalArgHold=--hold`, which xdg-terminal-exec passes before `-e` when its caller asks: the tab is
titled so, the command runs in that folder, and the pane stays when it ends (`spawn::client::launcher_options`,
`process-exit.ts` `holdOnExit`). `X-TerminalArgAppId` is not declared: one running Termpaper has one app id
and cannot take a launcher's.

**To make Termpaper the default:**
- xdg-terminal-exec: Settings > Startup > Default terminal, or `termpaper --default-terminal on`
  (`linux_default_terminal.rs`), puts Termpaper's entry first in the list xdg-terminal-exec reads: the first
  that exists of each current desktop's own `~/.config/<desktop>-xdg-terminals.list` and the shared
  `~/.config/xdg-terminals.list`, which it makes when there is none. Off takes Termpaper's entry out of every
  list, and removes a list it leaves empty. The entry is `termpaper.desktop`, the Flatpak's its app id's (the
  host's `~/.config`, which the Flatpak's `--filesystem=host` reaches).
- Debian and Ubuntu: the .deb registers `/usr/bin/termpaper` as an `x-terminal-emulator` alternative, at
  priority 30 (`src-tauri/linux/deb/postinst`; `prerm` removes it on remove). Desktop terminals register at 40, so
  automatic mode keeps them; choose Termpaper with `sudo update-alternatives --config x-terminal-emulator`.
  Without the .deb, register it by hand:
  `sudo update-alternatives --install /usr/bin/x-terminal-emulator x-terminal-emulator /path/to/termpaper 30`.
  The switch does not change it: that is the system's, and needs root.
- GNOME's own "open in terminal" setting, and KDE's (`TerminalApplication` in kdeglobals), are the
  desktops' own settings. Set them to `termpaper`.
- The rpm and the AppImage register nothing more: Fedora has no `x-terminal-emulator`, and an AppImage installs
  nothing system-wide. Both are reached through xdg-terminal-exec and the switch.
