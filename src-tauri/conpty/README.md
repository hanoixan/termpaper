# Vendored ConPTY

Termpaper ships Microsoft's out-of-band ConPTY next to `termpaper.exe`
instead of using the one built into Windows. The inbox ConPTY (conhost)
repaints its whole viewport after every resize, which overwrites lines that
xterm.js has reflowed, and it can deliver an OSC sequence ahead of the text
printed before it. The newer ConPTY passes output through without either
problem.

Termpaper's own ConPTY layer (`src-tauri/src/conpty.rs`) copies both files
from beside the exe into the user's data folder
(`%LOCALAPPDATA%\<identifier>\conpty\<hash of the files>`) and loads
`conpty.dll` from there by its full path, in preference to the kernel32
functions: a console host that outlives the app (a restart that keeps the
shells) then holds the copy, never the install folder an update replaces.
`conpty.dll` starts `OpenConsole.exe` from its own folder; if that file is
missing it falls back to the inbox conhost without an error. The layer reads
ConPTY's internal `PseudoConsole` handles and writes its resize message to the
signal pipe itself, so a new version must pass
`conpty::tests::the_shipped_conpty_resizes_through_its_signal_pipe`. The app logs
which host each pane gets (`src-tauri/src/conpty_host.rs`) to `termpaper.log`
in `%LOCALAPPDATA%\com.termpaper.app\logs`.

`tauri.windows.conf.json` lists both files in `bundle.resources`, mapped to
the root of the resource folder. On Windows that folder is the exe's folder:
tauri-build copies them next to the exe in `target/<profile>/` on every
build, and the installers put them in the install folder.

| | |
|---|---|
| Package | `Microsoft.Windows.Console.ConPTY` |
| Version | `1.25.260930003` |
| Source | https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY/1.25.260930003 (download: https://www.nuget.org/api/v2/package/Microsoft.Windows.Console.ConPTY/1.25.260930003) |
| Project | https://github.com/microsoft/terminal |
| Licence | MIT (`LICENSE` in this folder) |
| Signed | Authenticode, CN=Microsoft Corporation (both files) |

| File | Path in package | SHA-256 |
|---|---|---|
| `x64/conpty.dll` | `runtimes/win-x64/native/conpty.dll` | feeef341d891643c62d30b6b07800bc70f0bc148f44cb8c3bee84aa557ae805a |
| `x64/OpenConsole.exe` | `build/native/runtimes/x64/OpenConsole.exe` | 3d66b23d0a71bb8eed2b77edc8b9df9bf54ce6c8fb74c863a30e760997f80586 |

`tests/conpty-vendor.test.ts` checks the files against these hashes.

To update: download the new package, take the same two files, check their
Authenticode signatures (`Get-AuthenticodeSignature`), and update the version
and hashes above. Only x64 is vendored; an arm64 build would need the
package's arm64 files.
