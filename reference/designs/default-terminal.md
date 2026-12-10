# Default terminal

The owner's request: Termpaper can be the default terminal app on Windows, macOS and Linux, and can run a
command silently, creating no window.

## Command line

| Line | What it does |
|---|---|
| `termpaper --silent -- COMMAND [ARGS...]` (or `--silent -e ...`) | Runs the command with no window at all: no webview, no Termpaper start, no console window. Its stdin, stdout and stderr pass through, and Termpaper exits with its exit code (`silent.rs`). |
| `termpaper -e COMMAND [ARGS...]`, `termpaper -- COMMAND [ARGS...]` | Opens a new Termpaper window running the command, and returns at once: `-W`'s path (`spawn::client`), starting Termpaper if it is not running. What terminal launchers expect (xdg-terminal-exec, x-terminal-emulator). |
| `-T TITLE` | Accepted for x-terminal-emulator callers (Debian policy asks for it); not used yet. |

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

**What it would take to be the "Default terminal application".** The setting is in Settings > Privacy &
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

**Nothing writes these values yet.** Written now, they would hand every console program started from
Explorer, Run or a shortcut to a class that nothing serves. Delegation would fail and conhost would fall
back to its own window, at best. What is left, in order:

1. **A COM local server in termpaper.exe.** On start (and when COM starts it with `-Embedding`), call
   `CoRegisterClassObject(TERMPAPER_HANDOFF, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE)` with a class factory
   whose object implements `ITerminalHandoff3`. This needs the windows crate's `implement` feature, and an
   `#[interface]` declaration of `ITerminalHandoff3` and `TERMINAL_STARTUP_INFO` from Windows Terminal's
   `src/host/proxy/ITerminalHandoff.idl`.
2. **A pane backed by the handed-off pipes instead of a spawned ConPTY.** Implement portable-pty's
   `MasterPty` over the pipes: reads, writes, and resize as a `PTY_SIGNAL_RESIZE_WINDOW` message on the
   signal pipe. Implement `Child` over the client process handle. The window then opens through
   `spawn::app`, as `-W` does, with a new kind of pending request that carries the pty in place of a command.
3. **Marshaling.** `ITerminalHandoff3` and `IConsoleHandoff` carry `system_handle` parameters, so they need
   the MIDL proxy/stub (`OpenConsoleProxy.dll`). The ConPTY NuGet package does not ship it. On this machine
   neither IID is in the classic registry (`HKCR\Interface`); Windows Terminal (1.25, installed) registers
   its proxy only in its MSIX manifest. To check: whether COM finds that packaged proxy for an unpackaged
   server. If it does not, Termpaper must ship `OpenConsoleProxy.dll` (MIT, built from microsoft/terminal)
   and register it per user (`HKCU\Software\Classes\Interface\{IID}\ProxyStubClsid32` and its
   `InprocServer32`).
4. **The console class.** The bundled OpenConsole serves Windows Terminal's own class `{2EACA947-...}`. If
   Windows Terminal is installed, the delegation uses Windows Terminal's packaged OpenConsole, which then
   hands off to Termpaper. That works, but only alongside Windows Terminal. If it is not installed,
   Termpaper registers `{2EACA947-...}\LocalServer32` per user to its own `OpenConsole.exe -Embedding`.
   Two terminals then claim one class, and the last to register wins. The clean fix is an OpenConsole built
   with a class of Termpaper's own, which needs a build of microsoft/terminal (a fork, or a build flag).
5. **Settings' list.** Settings' Terminal dropdown lists only packaged apps that declare the
   console/terminal handoff extensions in an MSIX manifest. Without MSIX, Termpaper is chosen by writing
   `%%Startup` itself, through a Settings item or `termpaper --default-terminal on|off`. Settings then shows
   an unnamed entry.
6. **Tests.** Testing the handoff means switching the user's default terminal, so it belongs in an opt-in
   harness step. Every console program started during the step opens in Termpaper.

The pieces that truly need more than this repository: the proxy/stub DLL, if the packaged one is not reachable
(build it from microsoft/terminal), a console class of Termpaper's own (an OpenConsole build), and the
Settings dropdown (MSIX).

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

**To make Termpaper the default:**
- Scripts: in Finder, Get Info on a `.command` file, then Open with: Termpaper, then Change All.
- URL schemes: macOS has no settings page for these. Use `duti -s com.termpaper.app ssh` (and `x-man-page`),
  or `LSSetDefaultHandlerForURLScheme`.

**Not yet:**
- An app started by an open also opens its main window (with the session restore offer), as any start does.
  Terminal.app opens only the script's window.
- The URL handling is unit tested everywhere and runs on the Mac in the harness's `open-with` check (through `app.opened`, the same handler); Finder's Open With is a hand step there (`by-hand-finder`).

## Linux

The desktop entries are the packages' (`src-tauri/linux/termpaper.desktop` for deb and rpm), the Flatpak's, and the one
a build run in place writes (`desktop_entry.rs`). All say `Categories=...;TerminalEmulator;` and
`X-TerminalArgExec=-e`, plus `X-ExecArg=-e`, the key's earlier name. So xdg-terminal-exec, and launchers
that start a desktop entry with `Terminal=true` through it, run `termpaper -e COMMAND [ARGS...]`. Tests check
the generated entry and the template.

The xdg-terminal-exec keys for title, folder, app id and hold are not declared, so xdg-terminal-exec does not
pass them. The command runs in the launcher's folder. Termpaper does not keep a window open after the command
ends (no hold).

**To make Termpaper the default:**
- xdg-terminal-exec: put `termpaper.desktop` first in `~/.config/xdg-terminals.list` (or
  `~/.config/<desktop>-xdg-terminals.list`, for example `gnome-xdg-terminals.list`).
- Debian and Ubuntu: the .deb registers `/usr/bin/termpaper` as an `x-terminal-emulator` alternative, at
  priority 30 (`src-tauri/linux/deb/postinst`; `prerm` removes it on remove). Desktop terminals register at 40, so
  automatic mode keeps them; choose Termpaper with `sudo update-alternatives --config x-terminal-emulator`.
  Without the .deb, register it by hand:
  `sudo update-alternatives --install /usr/bin/x-terminal-emulator x-terminal-emulator /path/to/termpaper 30`.
- GNOME's own "open in terminal" setting, and KDE's (`TerminalApplication` in kdeglobals), are the
  desktops' own settings. Set them to `termpaper`.
- The rpm and the AppImage register no alternative. Fedora has no `x-terminal-emulator`.
