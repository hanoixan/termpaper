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
| `icon` | text | The shell's icon: `.svg` or `.png`, at most 256 KB; a path relative to the file that names it, or a full one. See Icons. |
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

`recipeShells`, beside `shells`, names the recipe shells (src/recipes/recipe.ts): each a name a recipe's
code block may give (` ```pwsh,cmd `) and the programs it stands for, each a file's name without its folder
or `.exe`, lower case. The shipped files set `sh`, `pwsh` and `cmd`; the user's file replaces one by name
and adds others (`shell_config.rs` `recipe_shells`, the `recipe_shells` command). A name that is no recipe
shell stands for the program of that name. A value that is not a list of names is a problem, and so is an
item that is not one; both are left out.

## Icons

The owner's follow-up: "Also define local relative paths to icons for each shell type."

- An `icon` is relative to the folder of the shells file that names it (`shell_config::icon_path`): a shipped
  shell's to the installed `shells/` folder, a user's override or new shell's to the user's file. A full path
  is taken as it is. When a user entry changes only other fields, the shipped icon (and its folder) stays.
- No icons are shipped (the owner's: "If a shell is added, and icons for it are not provided, do not show the
  generic icon. Generate an icon file for the shell with an algorithm that is based on the shell name ... For
  the currently provided shell icons, remove them, and generate them on first use (if missing)"). A shell whose
  shells file names no icon, or names one that cannot be used, takes one made from its name (`shell_icon.rs`):
  a 16x16 SVG in the style the shipped ones had (a box in a fill, its border a lighter tint, one glyph). Known
  shells by name, id or program: the shipped icons' own looks, exactly (a prompt in blue for PowerShell, a
  lighter blue for Windows PowerShell, `C:\` for cmd, `$` for bash, `%` for zsh, a fish for fish), and glyphs
  of their own for Git Bash, Ubuntu, Debian, WSL, Nushell, Elvish, xonsh, SSH, Python, Node and Visual Studio's
  developer shells. Any other: its first word's first letter (a `<text>` in the generic sans-serif), a fill
  from a palette of twelve by an FNV-1a hash of its name, and a border (solid, none, double or dashed; round or
  nearly square corners) by the hash too. The glyph is white or near black, whichever reads better: WCAG AA
  (4.5:1) or more on every fill (tested).
- A made icon is a file in the config folder's `shell-icons/`, named for the shell (`windows-powershell.svg`;
  a name with no ASCII letter or digit, its hash): written whole the first time the shells are listed with it
  missing (and again should it be deleted), else used as it is, so a user may change it (shell.rs
  `made_icons`). An `icon` a shells file names always wins.
- The app checks each icon a file names when it lists the shells (`check_icon`: an `.svg` or `.png` file of
  at most 256 KB). A missing or unusable icon is a problem, said as the others are, and the shell takes the
  one made from its name.
- The page never loads a path. `list_shells` reads each checked or made icon and sends it as a `data:` URL
  (`iconUrl`); the page takes only `data:image/svg+xml` or `data:image/png` (`shellIconUrl`). Its stand-in
  (`FALLBACK_SHELL_ICON`, inline in shell-picker.ts) is only for what the app gave no icon: an image that does
  not load, a shell it did not list (a path from `--shell`), an icon that could not be written. The images are
  `<img>`s, so an SVG's scripts never run, and CSP's `img-src` already allows `data:`. The only files read are
  the ones a shells file names and the made ones.
- Shown before the name in the **+**/**[+]** list, the launch window, the shell picker (a split's, Pane
  Settings'), and beside Settings' **Default shell** (a `<select>` cannot hold images: the chosen shell's icon
  is shown before it). Not in native menus (macOS's menu bar and its **+** menus): their items take no images
  without decoding them in Rust for muda, left for later.
- In each tab, left of its title, the close button's size (the owner's: "Instead, show the shell's icon to
  the left of the title"): the tab's shell line, and Settings' Tab shell size, are gone. The icon is the
  tab's focused pane's shell's (else the shell the tab was opened with), found again as the focus or the
  shells files change; the shell's name is the icon's alt text and the tab's tooltip's Shell row.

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
  (collapsing, the tab's icon); create_session starts the shell with that id. Should the id be gone, it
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
