# Shells files

The owner's request: a way for the user to add new shells easily, through a platform-specific config file
that defines the default shells, so it can be shared from a central place. Termpaper ships a default shells
file per platform; the user's own shells file adds to it or overrides it by id. Sharing is copying the file,
or pointing Termpaper at it (Settings' **Shells file**).

## Files

| File | Where | Who writes it |
|---|---|---|
| Shipped | `src-tauri/shells/<platform>.json` in the repository (`windows`, `linux`, `macos`); installed as `shells/shells.json` in the app's resources (tauri.windows/linux/macos.conf.json `bundle.resources`), and built into the program too (`include_str!`) | Termpaper |
| User | `shells.json` in the config folder (beside `settings.json`), or the file Settings' **Shells file** (`shellsFile`) names | The user, a team |

The shipped file is looked for in the resources' `shells` folder, then beside the program (a development
build in a target folder not named `target`). When neither has it, or it cannot be read, the built-in copy
is used: there are always shells to offer.

**Shells file** takes a full path (a network share's too), `~/...`, or a path relative to the config folder.
Blank is the config folder's `shells.json`. It is read by the app from `settings.json` itself
(`shell.rs user_file_in`), so a window, the app's watch and a pane's start all read the same file.

## Format

settings.json's format: JSON, a byte order mark allowed, no comments. Keys Termpaper does not know are
ignored, so a `"//"` key can hold a note.

```json
{
  "shells": [
    { "id": "wsl-ubuntu", "name": "Ubuntu", "command": "wsl.exe", "args": ["-d", "Ubuntu"] },
    { "id": "cmd", "hidden": true },
    { "id": "pwsh", "args": ["-NoLogo"], "order": -1 }
  ]
}
```

| Field | Type | Meaning |
|---|---|---|
| `id` | text, required | 1 to 64 letters, digits, `.`, `_`, `-`. What a user entry overrides by. |
| `name` | text | Shown in the menus, the launch window and Settings. Default: the id. Unique (ignoring case). |
| `command` | text | The program: a bare name looked for on PATH, or a path (`~/` is the home folder). Required once merged. |
| `args` | list of text | Arguments before Termpaper's own (PowerShell's `-NoExit -EncodedCommand`, which must come last). |
| `cwd` | text | The folder a new pane starts in when it has none of its own (a restored or split pane keeps its own). |
| `env` | object of text | Variables set for the shell; Termpaper's pane variables win. |
| `icon` | text | Reserved for the shell's icon (a path relative to its file). Carried to the page; not shown yet. |
| `platforms` | list of `windows`, `linux`, `macos` | Offered only on these; all when left out. One user file can serve every platform. |
| `onlyIfFound` | true/false | Offered only when its command is found (on PATH, or its path exists). Default true. |
| `fullPath` | true/false | Offered and started by the full path its command is found at (the first on PATH). Default false. |
| `hidden` | true/false | Not offered. With only `id`, hides a shipped shell. |
| `order` | number | Shells are sorted by it (0 when left out), the files' order among equals. `-1` puts a shell first. |

The shipped files hold today's lists, so nothing changes without a user file:

- **Windows**: PowerShell (`pwsh.exe`), Windows PowerShell (`powershell.exe`), Command Prompt (`cmd.exe`),
  Bash (`bash.exe` with `fullPath`: System32's is the WSL launcher, others Git Bash, and collapsing tells them
  apart by the path). WSL distributions are reached as today, through Bash; a user adds one by `wsl.exe -d`.
- **Linux, macOS**: Bash (`/bin/bash`), Zsh (`/bin/zsh`), Fish (`/usr/bin/fish`). In the Flatpak a command is
  looked for on the host (flatpak.rs), as before.

## Merge rules

1. The shipped entries, in their order.
2. Each user entry with a shipped id changes only the fields it has (`overlay`); it keeps the shipped
   shell's place. `"hidden": true` hides it.
3. Each user entry with a new id is added after the shipped ones.
4. Hidden entries, entries for another platform, and (with `onlyIfFound`) entries whose command is not
   found are left out. Then the list is sorted by `order`, stably.

## Validation

- A user file that is not JSON, not an object, or has no `shells` list adds nothing: the shipped shells are
  offered as they are.
- An entry that cannot be taken (no id, a bad id, a field of the wrong type, an unknown platform, an empty
  command, an id used before it in the same file) is left out; the rest of the file is kept.
- After merging, an entry with no command, or a name another shell has, is left out.
- Every problem goes to the log once (when the set of problems changes, not at each menu), and is shown: the
  **+** and **[+]** lists say "Shells file has problems (see Settings)" under the shells (the problems in its
  tooltip), and Settings' **Shells file** lists them under the field. A shipped file that cannot be read is
  a problem too, and the built-in copy is used.

The files are read afresh for each list and each pane's start, so an edit applies at once. The app watches
the user file (config.rs `start_watcher`, kind `shells`), and Settings naming another file, and the windows
list their shells again.

## Stored shells

Panes, window sets, presets, templates, the last state and Settings' **Default shell** keep a shell as a
text reference (`ShellInfo.path`, create_session's `shell`). That stays:

- A shell that starts as its program alone (no `args`, `env` or `cwd`; every shipped shell) has its command
  as its reference, exactly as before: `pwsh.exe`, `C:\Windows\System32\bash.exe`, `/bin/zsh`. Every stored
  reference keeps working with no user file.
- Any other shell's reference is `command#id` (`wsl.exe#wsl-ubuntu`). The page takes the command from it
  (collapsing, the tab's shell line); create_session starts the shell with that id. Should the id be gone, it
  starts the command alone (a path that really has a `#` of its own starts whole).
- A plain stored reference finds the shell whose reference it is, else the first shell whose command it is:
  a pane saved with `pwsh.exe` starts PowerShell with the arguments a user file has since given it.
- A window set from elsewhere can only name shells by id: it cannot give a shell arguments of its own.

No reference stored before shells files changes, so nothing is migrated.

## Decisions

- **Field-level overrides** (a user entry changes what it names) over replacing the whole entry: hiding a
  shell or adding an argument is one short line, and a shipped command's later fix still reaches it.
- **`command#id` references only for shells that need them**, over ids everywhere: every stored reference
  and every test and harness check that names a shell by path keeps working, with no migration.
- **Plain JSON**, as settings.json, over JSON with comments: one parser, and the file a team edits is the
  same kind as the one Termpaper writes. `"//"` keys hold notes.
- **One user file for every platform** (`platforms`), over a user file per platform: a team shares one file.
- **The built-in copy** of the shipped file beside the installed one: a damaged or missing install still
  offers today's shells. The installed file is what an administrator can edit for a machine.
