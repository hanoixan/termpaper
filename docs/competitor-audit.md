# Competitor audit: Warp, Alacritty, WezTerm

What three well-liked terminals do that Termpaper does not, which of those are worth taking, and the turn Termpaper gives each. Each pick ends in a design, and each design is queued in `NEXT.md` as its own section, to be built later. Written December 2026 from each project's documentation (sources at the end).

## What each is known for

**Warp** is built around the command, not the screen. Each command and its output is a **block** you can select, copy, share and search; **Workflows** are named, parameterized commands kept in **Warp Drive**, shared with a team; **Notebooks** are markdown documents whose command blocks run in the terminal; an AI agent and a command palette sit over all of it.

**Alacritty** is the minimal fast one: GPU drawing, no tabs or splits of its own, one **TOML** config file (YAML before 0.13) reloaded live; a **vi mode** for moving through the scrollback by keyboard; **hints**, regular expressions that find URLs, paths or anything else on screen and hand them to a program by key or click.

**WezTerm** is the programmable one: a **Lua** config with events and actions; **multiplexing domains** (local, unix socket, SSH, TLS) whose windows and tabs outlive the GUI and the network; **SSH domains** read from `~/.ssh/config`; **Quick Select**, keyboard hints over patterns; a launcher and command palette.

## Termpaper against them

| Feature | Warp | Alacritty | WezTerm | Termpaper today |
|---|---|---|---|---|
| Tabs, splits, tear-off | yes | no | yes | yes, with mini splits, pane bars, window sets |
| Session restore | partial | no | via mux | yes: layout, history, last command, window sets |
| Command blocks | yes | no | semantic zones | prompt marks (OSC 133) known per command; no block UI |
| Saved / parameterized commands | Workflows, Notebooks | no | via Lua | last 16 commands per pane (Previous Commands) |
| Keyboard hints over output | no | hints | Quick Select | links by mouse; Selection Cursor Mode by keyboard |
| SSH management | Warpify (its shell features over ssh) | no | SSH and mux domains | an ssh command in a pane, nothing more |
| Human-edited config | settings file | TOML, live | Lua, live | `settings.json`, presets, templates: hand-editable, live |
| Themes saved by name | yes | imports | many built in | color scheme, font and background are separate settings |
| Rich content in the terminal | AI blocks | no | images (iTerm, kitty, sixel) | OSC 1533 pages, canvas pictures, webpage backgrounds |

Termpaper already leads on what a program can show (OSC 1533) and on keeping a desk of windows (window sets, restore). It trails on the command as an object: Warp's blocks and workflows, Alacritty's and WezTerm's hints, and WezTerm's managed SSH.

## The picks, ranked

Ranked by what a user gains per unit of work, and by how much each builds on what Termpaper already has.

### 1. Command blocks

**Taken from:** Warp's blocks; WezTerm's semantic zones.

**The turn:** Termpaper already knows where every command starts and ends (OSC 133 A to D, from its own prompt hook in bash, zsh and PowerShell) and its exit status, and already folds rows for pages. A block is then nearly free, and it can do what Warp's cannot: a block is the unit that **folds**, that **survives a restart** (it is saved with the pane's history), and that can be **lifted out as a page**, its output shown in its own pane or window, still live while the command runs.

**Design:**
- A thin gutter mark at each command's first row, colored by its exit status (none while it runs); hover shows the command, its duration and its folder (OSC 7).
- Keyboard: jump to the previous or next block (in the existing Selection Cursor Mode keys and as bindings in Settings > Keyboard); select a block's output, copy it, copy the command.
- Fold a finished block to its command line (the collapse machinery already deletes rows for pages; a fold hides rather than deletes, and keeps the rows in the scrollback for search and copy).
- Saved with the pane's history: the marks' rows go into `session/<id>.scrollback.json` beside the text, so a restored pane keeps its blocks.
- Only where the shell marks its prompts (as Previous Commands); cmd.exe and an unmarked ssh shell get none.
- Risks: alternate-screen programs (vim, less) are one block, their output not kept; marks lost when a prompt is rebuilt by the user's own hook (as today for Previous Commands).
- Tests: vitest on the mark parsing and fold arithmetic with recorded OSC 133 streams; a harness step that runs three commands and checks the gutter, a fold and a restore.

### 2. Saved commands and workflows (recipes)

**Taken from:** Warp's Workflows and Notebooks, Warp Drive.

**The turn:** a recipe is a **file**, not an account: plain text in the app data folder (or a project's own folder, see the `--config-dir` section), diffable and committable, shared by passing the file. A recipe runs **as a page in the pane** (OSC 1533): its parameters as a small form inline, each step a block (pick 1) that shows its status as it runs, so a workflow reads as a living checklist rather than a pasted script. Termpaper's existing history feeds it: any block's command can be saved as a recipe with its arguments turned into parameters.

**Design:**
- Format: `recipes/<name>.md`: a markdown file whose fenced `sh`, `pwsh` or `cmd` blocks are the steps and whose `{{name}}` or `{{name:default}}` are the parameters, readable and runnable as documentation outside Termpaper too.
- The pane menu's **Recipes** (beside Previous Commands) lists them, filtered as you type; choosing one shows its form inline; **Run** types each step at the prompt and waits for its D mark before the next, stopping at a failure; **Type** pastes the first step without Enter, as Previous Commands does.
- Save from a block: **Save as Recipe…** on a block's mark.
- A starting library, installed like the shells file and copied into the user's folder on first use: tasks for git, ssh keys, ports in use, disk use, processes, per platform; the user's own files override it by name.
- Never runs a step the user did not choose: no recipe runs at start, from a link, or from a program.
- Tests: the parser (steps, parameters, shells) in vitest; the runner against a fake pane that answers prompt marks; a harness step running a two-step recipe whose first step fails.

### 3. Hints: keyboard selection of what is on screen

**Taken from:** Alacritty's hints; WezTerm's Quick Select.

**The turn:** a hint does not only copy or open: it **previews**. A path to an image shows it in a page over the pane, a `file:line` opens in the editor the user set, a commit hash or a URL shows its page. Patterns are shared with links (Termpaper already finds and opens links), so one list of patterns drives both the mouse and the keys.

**Design:**
- A key (Ctrl+Shift+Space, settable) labels every match in the visible rows with one or two letters, as both do; typing a label acts on it; Shift with the label copies instead.
- Patterns: URLs, paths (absolute, `~`, relative to the pane's folder from OSC 7), `file:line[:col]`, git hashes, IPs, emails; the user's own in Settings, each with an action (copy, open, open in editor, preview).
- Preview: an image, a markdown file or a short text file shown in a page over the pane, dismissed with Escape.
- Tests: pattern matching and labeling in vitest over recorded screens; a harness step that labels a screen and opens one.

### 4. Managed SSH hosts

**Taken from:** WezTerm's SSH domains and `enumerate_ssh_hosts`; Warp's Warpify.

**The turn:** an SSH host is **just another shell** in Termpaper's lists (the shells files already describe what each shell is and how to start it), so it appears wherever a shell does: **+**, **[+]**, splits, presets, templates, window sets. A host's pane gets what a local shell gets: prompt marks (by sending Termpaper's prompt hook on login, after asking once per host), Previous Commands, blocks, its folder in the tab, and a **reconnect** that keeps the pane, its history and its place when the connection drops.

**Design:**
- Hosts read from `~/.ssh/config` (its `Host` entries without wildcards) and listed as shells under an **SSH** heading; the user's shells file can add or hide them.
- A pane's shell is then `ssh <host>`; when it ends with a network error (exit 255), the pane shows a **Reconnect** bar instead of closing, and reconnects in place.
- Prompt marks over ssh: offered per host, by sending the same hook Termpaper gives local bash and zsh at login (never written to the remote's files).
- Persistence past a drop (WezTerm's mux, tmux) is not attempted here: where `tmux` is on the host, the host's entry can start `tmux new -A -s termpaper-<pane id>` so the session survives, the user's choice per host.
- Tests: the ssh config parser in Rust unit tests; the reconnect flow against a local sshd in the Linux CI job.

### 5. Themes saved by name, and a human config file

**Taken from:** Alacritty's TOML and WezTerm's Lua configs; theme files in all three.

**What Termpaper already has:** `settings.json` is hand-editable and reloads live in every window within a second, written with sorted keys so it diffs cleanly. A move to YAML would change the format but not what a user can do, so it is not recommended on its own.

**The turn:** a **theme** is a saved bundle of the settings that make a look (color scheme, font, cursor, background and its settings, tab look, opacity), kept as `themes/<name>.json` like presets, switched per window or per pane from the pane menu, and shared by passing the file. Together with the queued `--config-dir` section, a project's folder can carry its own themes, recipes and settings.

**Design:**
- **Save Look as Theme…** and a **Themes** list in Settings > Appearance; a theme applies over the current settings and changes nothing else.
- Per window and per pane (as Pane Settings already does for some settings), saved in the session and window sets.
- If a human format is still wanted: TOML (Alacritty's choice, with comments) read beside `settings.json`, the JSON staying the written truth; decide when the `--config-dir` work is planned, as the two touch the same loading code.
- Tests: theme apply and save round trips in vitest; settings-order and search tests for the new rows.

### Considered and left

- **A vi mode for the scrollback** (Alacritty): Termpaper's Selection Cursor Mode already moves and selects by keyboard; vi motions could be added to it later as key bindings, not a new mode.
- **A multiplexer that outlives the app** (WezTerm's unix domain): Termpaper's restore and window sets cover the everyday case, and an update already brings every window back; keeping the shells themselves alive across a quit is a large change to the PTY ownership with little to show for it.
- **An AI agent in the terminal** (Warp): Termpaper's pages already let any agent (Claude Code among them) show what it likes in the pane; building one in is out of scope.
- **Lua or another scripting language for config** (WezTerm): a big surface to support and to keep safe; recipes and themes cover most of what users script.

## Sources

- Warp: [Blocks](https://docs.warp.dev/terminal/blocks.md), [Workflows](https://docs.warp.dev/knowledge-and-collaboration/warp-drive/workflows), [Notebooks](https://docs.warp.dev/knowledge-and-collaboration/warp-drive/notebooks), [Warp Drive](https://docs.warp.dev/knowledge-and-collaboration/warp-drive), [all features](https://www.warp.dev/all-features)
- Alacritty: [alacritty(5), the config manual](https://man.archlinux.org/man/alacritty.5), [Arch wiki](https://wiki.archlinux.org/title/Alacritty)
- WezTerm: [multiplexing](https://wezterm.org/multiplexing.html), [SshDomain](https://wezterm.org/config/lua/SshDomain.html), [ssh_domains](https://wezterm.org/config/lua/config/ssh_domains.html), [enumerate_ssh_hosts](https://wezterm.org/config/lua/wezterm/enumerate_ssh_hosts.html)
