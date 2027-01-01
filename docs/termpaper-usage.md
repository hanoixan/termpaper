# Termpaper Usage Guide

Termpaper is a GPU-accelerated terminal emulator built with Tauri and xterm.js. It supports tabbed sessions, split panes, inline content from programs, background images, and window transparency.

---

## Window Controls

In Termpaper's own frame (Settings > **Window frame** > **Termpaper**), the title bar provides standard window controls on the right side; the default frame is the system's (see [The system's frame](#the-systems-frame)):

| Button | Action |
|--------|--------|
| **Window sets** (three windows) | Open the [window set manager](#window-sets) |
| **Gear** | Open or close the [settings panel](#settings-panel) |
| **--** | Minimize window |
| **[ ]** | Toggle maximize / restore |
| **X** | Close window |

The window sets button and the gear sit one window button's width from the window controls. The empty space between the tabs and the window sets button, and the gap between the gear and the window controls, are drag regions for moving the window.

In Termpaper's frame, on Linux the outer 5 px of the window (10 px at 200% scale) is its resize border: a press there resizes the window, even over the title bar's tabs and buttons, and a double click there does not maximize it. A maximized window has no such border.

The title bar takes the system's own title bar color until you set **Window chrome color** in Settings. The window's corners are rounded as the system's own windows are: by Windows 11 itself (Windows 10's are square), by macOS's window radius, and on Linux by the desktop's (KDE Plasma's Breeze, 5 px; GNOME's, 15 px, or 12 px before GNOME 48) where a compositor shows the window's transparent corners; elsewhere they are square. A full-screen window's corners are square. On Windows and Linux a maximized window's are too, and on Linux a tiled one's (snapped to half the screen); on macOS a maximized window keeps its rounded corners, as macOS's own zoomed windows do. On macOS the window has the system's shadow, which follows its rounded corners.

### The system's frame

By default (**Window frame** set to **System** in Settings), every window has the system's own frame and window buttons, and Termpaper draws no minimize, maximize and close buttons of its own. Settings saved before System became the default, which have no Window frame in them, get the system's frame at their next start; set **Window frame** to **Termpaper** for Termpaper's own title bar, from the next start:

- **Windows:** the system's minimize, maximize and close buttons are in the tab row, right of the gear. Hovering maximize shows Snap Layouts. The empty space in the row is the window's title bar: drag it to move or snap the window, double-click it to maximize, right-click it for the system's window menu. The row is painted as Windows paints any window's title bar (the accent's color where *Show accent color on title bars and window borders* is on), the same whether the window has the focus or not, or with Mica under it with **Mica backdrop** on (Windows 11 22H2 and later). The window's corners are Windows' own. A strip above the tabs resizes the window from its top edge.
- **macOS:** macOS's own title bar and traffic lights, at their usual size and place, with the tab row below it. The green button's full screen, Option-click zoom and tiling menu, and a double-click on the title bar, are macOS's. A first click on a window in the background also acts.
- **Linux:** the desktop's own title bar (KDE Plasma's window decoration, GNOME's or GTK's), with the tab row below it. The window manager's border, outside the window's content, resizes it.

The tab row then has the system's title bar color, and **Window chrome color** is grayed out.

### Full screen mode

With Settings' **Hide menu bar when maximized** on (it is off by default), a maximized window hides its bar (its tabs, **+** and **[+]**, window sets, the gear and the window buttons), and its panes have the room: only the pane bars are at the top. On the Mac, macOS's full screen and a zoom that fills the screen hide it too. Rest the mouse at the window's top edge for an eighth of a second and the bar slides in over the panes, whose size stays as it is; it slides out again once the mouse has been off it for a second (while a list of its own shows, such as **+**'s shells, it stays). The keyboard in the bar shows it too: **Alt+Up** from the top pane to the tabs, or Tab to one of the bar's controls; it shows at once and stays while the keyboard is there, and slides out as soon as the keyboard is back in a pane (**Escape**, **Enter** on a tab, a click in a pane). In the system's frame on Windows, the system's window buttons are off while the bar hides, and the bar that slides in has Termpaper's own minimize, restore and close buttons. On macOS and Linux the system's title bar above it, when the window has one, stays as the system has it (macOS's full screen hides its own). On the Mac, where the very top of the screen is often macOS's own, its menu bar coming down over the window (in full screen, or in a zoom that fills the screen with the menu bar set to hide itself) slides the bar in at once, directly under it and the full screen's title bar; it stays while the mouse is in it, and slides out a second after the menu bar has gone up and the mouse is out of it. In macOS's full screen the bar sits in the window's title bar area itself: it comes down with the menu bar and the title bar, all three stay down while the mouse is on any of them or in a menu opened from the bar, and they go up together; there **+** and **[+]** open their lists as macOS menus.

---

## Tabs

### Creating Tabs

Click the **+** button next to the tab bar to open a dropdown of available shells. Click a shell name to open a new tab running that shell. The shells listed come from [shells files](#shells-files): Termpaper's own for the platform, and yours.

### Switching Tabs

Click any tab in the tab bar to switch to it.

With **View tab on hover** on (Settings, on by default), the mouse on a tab shows that tab's panes at once, in place of the selected tab's; moved off the tab bar, or onto the selected tab, it shows the selected tab's again. Nothing else changes: the selected tab stays selected and keeps the keyboard; a key pressed (not a modifier alone) shows its panes again, so what you type is seen. The hovered tab's panes show once they have drawn (two frames, a tenth of a second at most), so they never show half laid out; they are drawn without WebGL at first, on WebGL's own grid of cells, so no letter moves when it takes over (a pane drawn without WebGL, like one with it, draws no ligatures), and with it only once the mouse has stayed 150 ms and only where contexts are free, so the selected tab's panes keep theirs. Until then a hovered tab's canvas pages show their fallback text: for its first 150 ms, or for the whole hover when the selected tab holds every context. A tab last shown before the window was resized is fitted to the window as it is viewed, so its programs see the new size. Click the tab to keep it. Scrolling a long tab bar with **Shift**+wheel shows the tab that comes under the mouse once the bar has been still for 80 ms, so a fast scroll does not show every tab it passes.

### Closing Tabs

Click the **X** button on a tab to close it. The close button shows on the selected tab, and on another tab while the mouse is over it, in place of its activity glyph. Closing the last tab closes the window.

### Reordering Tabs

Drag a tab within the tab bar to reorder it. A blue placeholder line shows where the tab will be inserted.

### Tearing Off Tabs

Drag a tab away from the tab bar to tear it off into a new window. If you drop it onto another Termpaper window's tab bar, it merges into that window instead.

### Tab Titles

Each tab shows its shell's icon at its left, as big as its close button, then its title and its bell. The shell's name is in the tab's tooltip (and is what a screen reader says for the icon); the icon follows the shell of the tab's focused pane. A tab you have not selected shows its activity glyph at its right, where its close button would be and as big; the selected tab shows its close button there and no glyph. While the mouse is over a tab you have not selected, its close button shows in the glyph's place, so any tab can be closed: a click where the glyph was closes that tab (a choice made for this change; say if the glyph should stay instead). The close button, the glyph and the shell's icon are the tab's own height within its padding, 16 px at most: 15 px with the default 9 pt title, 16 px from 10 pt, 5 px with no title. A tab is 8 px tall at the least, as with no title. With **Show tab activity** off there is no glyph or bell: a tab you have not selected shows nothing there until the mouse is over it. The selected tab shows its icon and title as every tab does. Every tab has an outline round its top and sides, following its corners and open along its bottom: the selected tab's is the focused pane's dotted line (the same width, style and color), the others' 1 px solid in the selected tab's background color. Tabs have both upper corners rounded (6 px), and sit 2 px from the title bar's top (the first 2 px from its left).

Tab titles are set automatically from the shell via OSC escape sequences (OSC 0, 1, 2). A title too long for its tab is cut in the middle to the tab's width: its start and its end show, with an ellipsis (…) between. The sizes are Settings': **Tab title size** (9 pt; 0 shows no titles) and **Tab width** (128 px, 16 to 256 px; tabs used to take their text's width, 80 to 180 px); **Tab margin** (4 px, 1 to 8 px) is the room above the tabs and left of the first, and **Tab corner round** (6 px, 0 to 16 px) rounds their upper corners. Every tab is that width, however many there are: when they do not fit, the tab bar scrolls (**Shift**+wheel over it), and fades out at an edge where tabs are scrolled out of view. The selected tab is always brought into view, whole and clear of the fades: when it is clicked, chosen from the keyboard, made, restored, or brought back from another window. A tab dragged along the bar scrolls it when held near either end, faster nearer the end, so it can be put anywhere; after the drop the moved tab shows whole. The tabs are as tall as their title's line, and the tab strip and the title bar grow and shrink with them, the tabs still Tab margin below the strip's top and running into the pane bar; on Windows in the system's frame and on the Mac the strip is never lower than the system's own buttons or title bar.

### Current Directory in Tab Tooltips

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

---

## Split Panes

Panes can be split horizontally (stacked top/bottom) or vertically (side-by-side left/right).

### Creating Splits

- **Pane menu**: Shift+right-click a pane and choose **New H Split** or **New V Split**.
- **Keyboard chord**: See [Split Pane Chords](#split-pane-chords) below.
- **Mouse, from a pane's edge**: Hold the mouse still within 8 px inside any edge of a pane (not on a divider) for half a second, and a translucent handle fades in along that edge. On the right, the 8 px are measured from the inner edge of the pane's scroll bar, which keeps the mouse as always. Press the handle and pull into the pane, and let go: the shell list a split from the menu shows asks which shell the new pane runs (the pane's own is chosen at first; **Escape** there makes nothing), then a new pane opens on that side, like a drawer, as big as the pull, and the pane keeps the rest. A left or right edge makes panes side by side; the top or bottom edge stacks them, so pulling up from a pane's bottom edge, just above a divider, adds another divider above it. The new pane runs the shell chosen, in the pane's current folder. Press **Escape** during the pull, or let go before the new pane reaches 5% of its split, to cancel; switching away from the window cancels it too. Moving the mouse away hides the handle.
  - The handle is only a pull once the mouse has moved 4 px into the pane. A click on it, or a press that moves another way first (a text selection), goes to the terminal as if the handle were not there, and so does a press with **Shift**, **Ctrl** or **Alt** or another button; a program reading the mouse still gets its clicks, and its moves over the handle; a link under the handle opens at a click. Such a press reaches the terminal when it is released or has moved, so pressing and holding on the handle is not a held press for the program. Another button during a pull cancels it. With **Shift** held no handle shows at all.
  - No handle shows over the pane's own controls (a content item's buttons, the consent bar, a dialog), over a program's page (line feed content, or an interactive canvas page's cells), or on an edge of a pane too small to split again; it goes when the window loses the focus or the pane is hidden.

### Resizing Panes

- **Mouse**: Drag the divider between panes.
- **Keyboard**: See [Split Pane Resize](#split-pane-resize) below.

If a pane is dragged below 5% of the container size, it collapses automatically.

Panes can't be resized while **Maximize Focused Pane** is on (see below): the dividers don't move.

### Maximize Focused Pane

**Settings > This Window > Maximize Focused Pane** (off by default) gives the focused pane all the room the window's other panes can spare: each of them shrinks to 4 rows and 6 columns (each by its own font). In a window too small for that, the other panes keep their 4 rows and 6 columns and the focused pane gets what is left. Focus another pane and it takes the room. The setting is this window's own: it is saved with the window, comes back with it at the next start, after a restart, and in its window set or preset, and a new window starts with it off.

- The panes keep the sizes you gave them: turn the setting off and every pane is as you sized it again. A pane split or closed while it is on is laid out as it would be with it off, and those sizes come back when you turn it off.
- A pane's program sees the pane's size only while the pane has the focus. A pane that loses it keeps its program's screen as it was, so programs don't redraw as the focus moves; a small pane shows the bottom rows and leftmost columns of that screen, the top and the right cut off. Where a pane is larger than its screen, the screen grows to fill it, but never shrinks. Turn the setting off, and every program gets its pane's size again.

### Removing Panes

- **Pane menu**: Shift+right-click a pane and choose **Remove Pane**.
- **Keyboard**: See [Split Pane Management](#split-pane-management) below.

Removing the last pane in a tab closes the tab.

### Focus Indicator

The focused pane shows a dotted border outline. Clicking or navigating to a pane focuses it.

### Pane Bar

Each pane has a bar along its top showing its title (the title its shell set, else its current folder, else the shell name), and with **Show Time Last Modified** (Settings, off by default) the time its pane last changed. The focused pane's bar is in the selected tab's color, the other panes' in a tab's. At the bar's right end, after the time, a gear opens the pane's [Pane Settings](#pane-settings), sliding in from the pane's right, and closes them pressed again. Its text size is set in Settings (**Pane bar text size**, 5-24 pt, 9 pt by default), and its height follows the text: the text is 0.68 of the bar's height, as when the height was the setting, so 9 pt (12px) makes an 18px bar, 5 pt a 10px one and 24 pt a 47px one. A bar under 14px (text under 7 pt) has no gear (it would be too small to hit): Pane Settings… is in the pane menu too. The old **Pane bar height** setting is gone; a height saved with it is not carried over, and the bar starts at 9 pt. **Show pane bar only on hover** overlays it on the top of the pane while the mouse is over it, so the terminal keeps its full height.

### Mini Split

While a pane is scrolled back, by the mouse wheel or by moving the cursor up in [selection cursor mode](#selection-cursor-mode), a strip under a blue line at the bottom of the pane shows the bottom of the terminal, live, with the command line in view. It has the pane's keyboard: what you type goes to the shell there, and the scrolled view stays where it is, as it does when new output arrives. A click or drag in the scrolled view selects text there, and Ctrl+C (or the system's copy) copies it; typing still goes to the strip. **Shift+PageUp** and **Shift+PageDown** page the scrolled view. A full-screen program started there (top, vim, less) runs at the whole pane's size: the strip shows the bottom rows of its screen and keeps the keyboard, and the scrolled view above stays as it was until the program ends. Until then that view takes no mouse (no selection, no clicks to the program), and the wheel and Shift+PageUp/PageDown do not move it. The strip closes when the view is back at the bottom (wheeling or paging down, or leaving selection mode), and the pane has its keyboard again. Wheeling over the strip scrolls the pane behind it. Its height is set in Settings (**Mini split rows**, 2-20, or Off).

### Pane Settings

Press the gear at the right end of a pane's bar (or choose **Pane Settings…** from the pane menu) to open its settings: they slide in along the pane's right side, under its bar, as the settings panel does from the window's, over the pane's text, which does not move, and their **×**, **Escape**, or a press outside them closes them: they slide back out to the right, as the settings panel does. They set the pane's shell, the folder it starts in, and a command typed into the shell once it starts. A shell chosen from the **Shell** list replaces the running one at once, after a warning that the programs running in the pane end and its history is cleared: the new shell starts in the pane's starting folder (else the folder it was last in; one that does not exist for that shell gives the default) and runs the initial command. Choosing the pane's own shell offers to restart it, keeping its history. The starting folder and initial command otherwise apply the next time the pane starts (when the session is restored, or when it opens from a preset). A pane with a starting folder starts there every time (a restored session, a preset, a shell switched or restarted); one without starts in the folder it was last in. A starting folder may be a Windows folder for any shell, or, for bash (WSL's or Git Bash), a path of its own (`/home/me/code`, `/c/work`, `~/code`, where `~` is bash's home); for the other shells `~` is your home folder. The pane bar's height is in Settings, for every pane.

Its **Background** section gives the pane a background of its own, with the same choices as Settings' background (see [Webpage backgrounds](#webpage-backgrounds) and [Screen space backgrounds](#screen-space-backgrounds)): **Background type** (Image, Webpage, or None: the background color alone), **Background image** (**...** picks one, **×** gives back the window's), **Background webpage** (**Browse...** beside it, as in Settings, opens the file dialog in the folder of the [backgrounds installed with Termpaper](#the-backgrounds-installed-with-termpaper) and puts the page picked in as its `file://` URL, for this pane alone; the image and the webpage each have the arrows to the previous and next file in its folder, as in Settings), **Background has network access**, **Background opacity** (a double click gives back the window's) and **Screen space**. Each says **Use the window's** until you set it, and follows Settings while it does; a change applies at once. A pane's own webpage is drawn behind that pane alone, and an image of its own covers that pane (in screen space, the desktop, each pane showing its part), with the background color over either as its opacity says; its mini split's strip shows the same. A pane's own background is kept with the pane: in the last state, after an update, in a window set, a preset or a template, and in a tab torn off into another window.

---

## Pane Menu

Shift+right-click anywhere in a terminal pane to open the pane menu at the pointer. The keyboard's menu key, or **Shift+F10** on Windows and Linux, opens it in the middle of the pane with the keyboard in it (neither key is sent to the program): Up, Down, Home and End move along its items, Enter or Space chooses one, and Escape closes it. A plain right click belongs to the terminal: a program that reads the mouse (Claude Code, vim with `mouse=a`) gets it, and otherwise it does nothing. Shift+right click is never sent to the program, even if Shift is let go before the button; and a right click begun without Shift stays the program's, press and release, even if Shift is pressed before the button is let go. On macOS Ctrl+click is the right button, as elsewhere on the Mac: a program reading the mouse, or a page over its cells, gets it as a right click (a Ctrl+drag as a right drag), and Ctrl+Shift+click opens the pane menu. The Mac has no menu key, and Shift+F10 stays the program's there: the pane menu is Ctrl+Shift+click's. With Settings' **Shift+right-click goes to the program** on, a Shift+right click on a pane's text is the program's instead (a program that reads the mouse gets a right click with Shift), and only a Shift+right click on the pane's bar, or the menu key, opens the pane menu.

| Item | Action |
|------|--------|
| **Copy** | Copy the current selection (rectangle or linear) to clipboard |
| **Paste** | Paste from clipboard into the terminal |
| **Select All** | Select all terminal content |
| **Previous Commands** | With Settings' **Remember previous commands** on: a dropdown of this pane's last commands (see [Previous Commands](#previous-commands)) |
| *(separator)* | |
| **New H Split** | Split pane horizontally (top/bottom) |
| **New V Split** | Split pane vertically (left/right) |
| **Remove Pane** | Close this pane (hidden if it is the only pane) |
| **Restart Pane** | End whatever runs in this pane, without asking, and start its shell again as restarting Termpaper would: same place and size, shell, Pane Settings and background, in the folder it was in, its history above the new prompt, its last command typed (not run) and its Previous Commands kept |
| *(separator)* | |
| **Mute Window Audio** | Mute or unmute sound from every pane of this window (a checkbox) |
| *(separator)* | |
| **Pane Settings…** | Shell (switched at once), starting folder and initial command for this pane (see [Pane Settings](#pane-settings)) |
| **Save Tab as Template…** | Save this pane's tab under a name (see [Tab Templates](#tab-templates)) |
| **Save Window as Preset…** | Save this window's tabs and panes under a name (see [Presets](#presets)) |

The menu closes when you click an item, click elsewhere, press Escape, or right-click again.

### Previous Commands

With Settings' **Remember previous commands** on (it is off by default), each pane keeps the last 16 different commands typed at its shell's prompt, the newest first; a command typed again moves to the top. The pane menu's **Previous Commands** opens a dropdown of them under it (click it, or Enter with the keyboard in the menu; Down moves into it). Choosing one types it at the prompt as a paste, never with Enter: press Enter to run it, or edit it first.

A command is what the shell marks as one: the text from the end of its prompt to where the command starts to run, as the shell's prompt marks (OSC 133's B and C) tell it. Termpaper's own prompt hook gives the marks (A where the prompt starts, B where it ends, C as a command starts, D with its status when it ends) to bash (on Linux, macOS, in WSL and Git Bash; the Mac's own bash 3.2, which has no `PS0`, gets C from a `DEBUG` trap, so not where you set a `DEBUG` trap of your own), zsh (Linux and macOS) and PowerShell (with PSReadLine, as it always has in a terminal), whatever prompt they show; it adds them around your own prompt, after your own hooks, and never twice: a prompt that marks itself (fish 4; Starship, oh-my-posh, or VS Code's or Windows Terminal's integration) keeps its own. A prompt your own hook rebuilds after Termpaper's at every prompt (in your `.bashrc`, `PROMPT_COMMAND` set afresh rather than added to) loses them. cmd.exe has no hook for them, so it keeps no commands; nor does a shell Termpaper does not start (one over ssh) unless it marks its own prompts. Nothing a program reads (a REPL's line, a password) is ever one, nor a command over more than one line. They are saved with the pane, in its session file and its window set, and come back with it (a restart, a window set, after an update, a torn-off pane); a preset or a template keeps none. Turned off, nothing more is kept, the dropdown goes, and each pane's are forgotten at once (and gone from its saved file at its next save); a pane restored while it is off brings none back. Turned on, every pane starts from none: only commands run from then on are kept, never ones from before it was on.

---

## Copy and Paste

| | Windows and Linux | macOS |
|---|---|---|
| Copy | **Ctrl+Shift+C**, **Ctrl+Insert**; **Ctrl+C** when text is selected (it clears the selection), otherwise Ctrl+C goes to the program as an interrupt | **Cmd+C** |
| Paste | **Ctrl+Shift+V**; **Ctrl+V** on Windows (on Linux Ctrl+V goes to the program, `^V`) | **Cmd+V**, **Ctrl+Shift+V** |
| Select all | the pane menu's Select All | **Cmd+A** |

These are the defaults of Copy and Paste in [Settings > Keyboard](#settings--keyboard), where each is a list of keys you can add to or remove from (Shift+Insert, for one, can be added to Paste). Pasting with Ctrl+V on Windows takes it from programs that use it themselves, such as vim's and Neovim's visual block (`^V`): there use vim's Ctrl+Q, or remove Ctrl+V from Paste's keys. Copy's Ctrl+C copies only while text is selected, whether it is a default or you added it. A selection of blank cells alone copies nothing: Ctrl+C lets it go and goes to the program. On macOS Ctrl+C and Ctrl+V always go to the program, whether or not text is selected; Copy, Paste and Select All are also in the menu bar's Edit menu. None of these keys reaches the program, whatever keyboard mode it asked for (win32-input-mode, the kitty protocol, modifyOtherKeys), but a page that takes keys is offered them first ([Content from programs](#content-from-programs)): Termpaper copies or pastes only when the page leaves the key. The same keys copy and paste in Termpaper's own text fields (Settings, Pane Settings, the dialogs; there Shift+Insert pastes too, as in a native field), and in a program's page that has the keyboard (a field it shows): there the page asks Termpaper to copy its selection or to paste into its field, which Termpaper does only while its window and frame have the keyboard, and only for your own press of that key in that window (as the engine reports the keyboard's keys: WebView2's accelerator keys on Windows, GTK's key events on Linux; a page's script cannot make one), one press for one request, so a page can never read the clipboard on its own. On Windows a page's field takes Shift+Insert and Ctrl+Insert from the engine itself. On the Mac a page's field takes Cmd+C and Cmd+V from the Edit menu, and Edit > Select All selects all of the page's field. In selection cursor mode the copy keys copy and the paste keys do nothing.

A paste is typed into the program as typed text, without its control characters (all but tab and line breaks, ESC among them, so a paste cannot end bracketed paste early or send escape sequences of its own), through the pane's input (a large one shows its progress, and Esc stops it). When the program asks for bracketed paste (DECSET 2004, as bash, zsh, PowerShell's line editor and most editors do), the paste is wrapped so the program knows it is one, and a multi-line paste waits at the prompt. Without it, each line of a multi-line paste would run as it arrives, so Termpaper asks first (**Paste Multiple Lines**: Paste or Cancel, Cancel having the keyboard); Settings' **Warn before a multi-line paste** turns the question off.

A program may set the clipboard with OSC 52 (`ESC ] 52 ; c ; <base64> BEL`, as tmux, Neovim and programs over SSH do), up to 1 MiB of text. Settings' **Programs may set the clipboard** (on by default) turns it off: then such a set is refused, and the log says so once. Reading the clipboard through OSC 52 is always refused: the program gets no answer, so one that waits for it (Neovim's OSC 52 paste) waits until its own timeout. On Linux an OSC 52 for the primary selection (`p`) sets it; elsewhere it sets the clipboard.

**Shift+drag** selects text even while the program reads the mouse (vim with `mouse=a`, htop, Claude Code); on macOS **Option+drag** does too.

On Linux, text you select in a pane becomes the primary selection, and a middle click pastes the primary selection into the pane, as in other Linux terminals. While the program in the pane takes mouse clicks (vim with `mouse=a`, for example), the middle click goes to the program: hold Shift to paste. Windows and macOS have no primary selection, and a middle click pastes nothing there.

---

## Rectangle Selection

Hold **Ctrl** (on macOS **Option+Cmd**, since Ctrl+click is the right button there) and drag with the mouse to select a rectangular region of text (column selection). This selects a block of characters independent of line wrapping.

When a rectangle selection is active, **Ctrl+C** copies the rectangle content rather than sending an interrupt signal.

---

## Keys with modifiers

A terminal's plain keys say nothing of most modifiers: Ctrl+Enter and Shift+Enter are a carriage return, as Enter is. A program that wants to tell them apart asks the terminal, and Termpaper answers as Windows Terminal and kitty do:

- **Every platform:** a program can turn on the kitty keyboard protocol (`CSI > flags u`; Termpaper answers its query, `CSI ? u`, and has all five of its flags) or xterm's modifyOtherKeys (`CSI > 4 ; 2 m`; its query, `CSI ? 4 m`, is answered too). Shift+Enter then comes as `CSI 13;2u` (or `CSI 27;2;13~`), Alt+Enter as `CSI 13;3u` (or `CSI 27;3;13~`). Text typed without Ctrl or Alt comes as text, as before. What a program turned on goes when the shell has the keyboard again (at its prompt, where the shell marks it or, in PowerShell, reports its folder, or when the shell is back in the foreground), so a program that crashed with it on does not leave Ctrl+C an escape code; `reset` turns it off too. One consequence: a program suspended with Ctrl+Z loses what it turned on when the shell takes the foreground, so after `fg` it gets plain keys (Shift+Enter as Enter again) until it asks again, which most programs do when they redraw or are restarted.
- **Windows:** the pseudo console (ConPTY) asks for win32-input-mode when a pane starts, and every key press and release goes to it with its modifiers, so a console program reading its key events sees Ctrl+Enter as Ctrl+Enter (with a line feed for its character). Keys typed through an input method, and dead keys, go as the text they make. A program that reads its input as text (VT input: Claude Code, Node programs) gets from ConPTY only what a key's text says, Shift+Enter as a carriage return; one that turned on the kitty protocol or modifyOtherKeys (ConPTY passes the request and Termpaper's answer through) gets its keys in that form instead, as on Linux and macOS, and Windows Terminal 1.25 does the same.

One key is Termpaper's own default binding, in every mode and with none: **Ctrl+Enter is sent as Ctrl+J**, a line feed (LF), which Claude Code takes for a new line, as it does Shift+Enter and Alt+Enter. Without it, the kitty protocol would send Ctrl+Enter as `CSI 13;5u`, which Claude Code takes for "send now". On Windows the key goes as Ctrl+Enter's own key event, whose character is the line feed: a program reading text gets LF, and a console program reading key events (PowerShell's PSReadLine) still sees Ctrl+Enter. With Ctrl and Shift, or Ctrl and Alt, Enter is encoded as the program asked.

A program can also ask which terminal it is in: XTVERSION (`CSI > q`) is answered `Termpaper` and its version. The device attributes (`CSI c`, `CSI > c`) are answered as xterm.js answers them.

### Shift+Enter in Claude Code

Claude Code turns on the kitty keyboard protocol when Termpaper answers its query at start, so in Termpaper Shift+Enter starts a new line in its prompt, on Windows as on Linux and macOS. Alt+Enter (Option+Enter on macOS) and Ctrl+Enter (which Termpaper sends as Ctrl+J) do too, and so do Ctrl+J and `\` then Enter, in any terminal.

Claude Code does not say so. What it shows about Shift+Enter (the hint under the prompt, `/terminal-setup`) comes from a list of terminals it knows by name (Ghostty, kitty, iTerm2, WezTerm, Warp, Windows Terminal), not from what the terminal answers, so in Termpaper its hint reads "backslash (\) then enter for newline" and `/terminal-setup` says "Terminal setup can't run from Termpaper". Both are wrong about the key: Shift+Enter works. Termpaper does not pass itself off as one of those terminals to change that: it sets `TERM_PROGRAM=Termpaper`, and nothing that belongs to another terminal. `/terminal-setup` has nothing to set up for Termpaper.

If Shift+Enter sends the prompt instead (a Claude Code before 2.1.269, which did not turn the protocol on from the terminal's answer; or something between Termpaper and Claude Code that drops it, such as tmux without `extended-keys`), use Alt+Enter, Ctrl+J or `\` then Enter: each reaches Claude Code as a new line whatever the terminal says of its keys.

Termpaper's own keys stay its own whatever the program asked: the pane and tab shortcuts, the [copy and paste keys](#copy-and-paste) (Ctrl+C with a selection copies; Ctrl+Shift+C and Ctrl+Insert copy; Ctrl+Shift+V and, where it pastes, Ctrl+V paste: the defaults of Settings > Keyboard's Copy and Paste), Shift+PageUp and Shift+PageDown, the menu key and (on Windows and Linux) Shift+F10, which open the pane menu, the [font size keys](#font-size) (Ctrl+=, Ctrl+- and Ctrl+0), and on macOS the Cmd keys. A page that takes keys is offered them first, as always ([Content from programs](#content-from-programs)).

---

## Content from programs

Programs can show HTML content inline using the Termpaper protocol (OSC 1533; see `spec/termpaper-rfc.md`). Content appears inline between terminal output, by default in rows the program reserved.

**Where content lies.** A program places its content in a rectangle of rows and columns: rows counted from the line it started on, or from the last line the program has printed (so it can follow the output, as a status bar at the bottom of what the program prints, or grow with it), and columns from either side of the pane; a side can also be left to the page's own size (a small badge at the end of a line). Content lies under the text by default: the text, the selection and the cursor show over it, and cells with a color of their own draw that color over it unless the program asked for that color to be see-through. Content can also lie over the text. A page as tall as a long output draws only the part on the screen. When a program ends, a page it leaves as a still keeps only what was on the screen then. Pages under the text take the mouse as pages over it do; hold **Shift** to select the text under one.

Programs can also draw pictures into the text itself (canvas address mode): characters they print show pieces of an image, a video or a custom font, and keep them as the text scrolls. A background image no longer switches Termpaper away from its GPU renderer.

**Interactive pictures.** Some program pictures take the mouse and keyboard. Most need no click (first focus, the default): a picture is offered the mouse and the wheel over it, and what you type while it is the picture under the mouse (or, with the mouse elsewhere, the newest one on screen that wants keys). It keeps only what it uses; every other key goes to the program as typed, and the wheel scrolls the pane where the picture does not use it. A faint dotted outline shows which picture is offered your keys. Others work as pictures always did (modal focus): click one to use it, and press **Escape** to give the keyboard back to the shell (a picture may keep Escape for itself, as an editor does: then **Alt+Down**, or a click outside it). Clicking a first-focus picture with nothing to use the click on gives it the keyboard the same way. Hold **Shift** and drag to select the text under a picture instead. Pictures shown by output alone (a file shown with `cat`) are always modal: they never see what you type without a click.

**Sound.** Pages from programs are silent until you allow them, one by one: a page that tries to play sound shows a 🔊 icon at its right edge; click the icon to let that page play. **Mute Window Audio** in the pane menu silences the whole window, and new windows start muted while **Mute at window start** is on in Settings (the default). A muted window shows no 🔊 icons: unmute it to see them and allow a page.

**When a program ends.** Nothing a program showed stays live once it ends or is suspended (Ctrl+Z), in shells that send prompt marks; otherwise an output-only program's pages stay live until it redraws or exits formally. Each picture or page either freezes into a still image where it was, or disappears, as the program chose. A program that only prints (no handshake) is taken to be done at the shell's next prompt. In WSL and SSH panes (and, by design, on macOS and Linux, where Termpaper has not yet been run), the blank rows a disappearing page leaves are deleted at the next prompt, so the prompt moves up; in PowerShell, cmd and Git Bash panes they stay, since deleting them would put the shell's line editor out of step. A WSL pane is one whose shell is `wsl.exe`, or **Bash** when that is Windows' own `bash.exe` (in System32, which starts WSL); an SSH pane is one whose shell is `ssh.exe`. Running `wsl` or `ssh` from inside PowerShell, cmd or Git Bash counts as that shell. After Ctrl+Z and `fg`, a program draws again below the new prompt.

**Prompt marks.** A drawing program interrupted mid-run (Ctrl+C, say) can leave its draw run open, so the next prompt would be drawn as part of its picture. Termpaper ends any run at the shell's next prompt mark: OSC 133;A, OSC 7 or OSC 9;9. Prompt marks also end the pages of programs that only print, and delete the rows disappearing pages left. It adds OSC 9;9 to the prompt of cmd, PowerShell and bash (Git Bash and WSL bash) itself; for bash it sets `PROMPT_COMMAND`, ahead of any you have, and passes it into WSL through `WSLENV`. On Linux and macOS it adds OSC 7 to the prompts of bash and zsh. It also adds the OSC 133 marks (A, B, C, D) to bash, zsh and PowerShell, unless their prompt marks itself ([Previous Commands](#previous-commands)); cmd gets only OSC 9;9. Other shells (fish, zsh on Windows, MSYS2 shells other than bash and so on) need to send a prompt mark themselves, for example in bash outside Termpaper:

```bash
PROMPT_COMMAND='printf "\033]133;A\007"'"${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
```

### Content Controls

Hover over content to reveal controls in the top-right corner:

| Button | Action |
|--------|--------|
| **Chevron** | Toggle maximize/collapse (expand the content to fill the entire pane, or restore) |
| **X** | Close the content (the program is told; it is not killed) |

---

## Settings Panel

Click the **gear** at the right of the title bar, left of the window buttons, to open the settings panel. It slides in from the right side; its settings scroll under its header. It takes the keyboard while it is open. Its **×**, **Escape** (which goes no further: never to the shell), or a press of any mouse button outside it, a program's page included, closes it: the press goes on to what it lands on; after **×** or **Escape**, or a press that takes no keyboard, the keyboard goes back to what had it (a page that had it does not get it back: its pane's terminal does). A double click on a slider gives it its default.

The search field right of the **Settings** title shows only the settings whose label has a word of what you type in it: a part of a word (**backg** finds the background's), the word in another form (**colors**, **blinking**), or another word for it (**panel** for pane, **color** or **foreground** for color, **picture** for image, **bar** for split, **transparency** for opacity, **caret** for cursor, and more). A section (**Color override**) opens to show what it finds there, all of it where its own name is found. Where what is found lies in different sections, a line divides them. Settings opens with the field selected: start typing to search. **Escape** while typing leaves the phrase and selects the field again; **Escape** then clears it; closing the panel clears it too.

**About Termpaper**, the last section, gives Termpaper's version, its copyright and its license (MIT OR Apache-2.0), and shows the license files it ships at a press of each one's button: the MIT License, the Apache License 2.0, the third-party notices (the code vendored into Termpaper and the programs shipped beside it) and the third-party licenses (every Rust crate and npm package built in, with its license, made at each release build). On macOS, **About Termpaper** in the app menu and in the **Help** menu opens Settings there. The files are also installed with Termpaper, in its `licenses` folder (the Flatpak's also in `share/licenses/io.github.hanoixan.Termpaper`).

From the keyboard, Settings and Pane Settings keep a *selection* (a blue ring on the control) apart from *typing* (a caret in a text field). **Up** and **Down** move the selection along the settings and along the table of contents at the left; **Left** goes from a setting to its section in the table of contents, **Right** from there into the section (a slider keeps Left and Right, which move it); **Tab** and **Shift+Tab** move it too. A text field the selection reaches takes no text until **Enter** or a typed character (which goes in) starts typing; **Enter** or **Escape** then ends it, the field selected again. **Space** or **Enter** ticks a box, and opens a list. **Escape** on a selected control closes the panel. A right click in it, or in any of the settings' or Pane Settings' fields, shows Termpaper's Cut, Copy, Paste and Select All, which work on the field and leave the panel open; **Escape** closes that menu alone.

Settings has two parts. **This Window**, first, has the settings that are this window's own, saved with the window and not in `settings.json`: **Maximize Focused Pane** (see [Maximize Focused Pane](#maximize-focused-pane)). **Global**, the rest, has the settings every window shares.

### Available Settings

| Setting | Type | Range | Default |
|---------|------|-------|---------|
| Mute at window start | Checkbox | On / Off | On |
| Show launch window at start | Checkbox | On / Off | On |
| Default shell | Drop-down | Default, or any shell listed | Default (the first listed) |
| Shells file | Text | A path, `~/...`, or blank | Blank (`shells.json` in the config folder) |
| Allow Page Content | Drop-down | Ask First / Always / Ignore | Ask First |
| Theme | Drop-down | System / Light / Dark | System |
| Window opacity | Slider | 10% -- 100% | 100% |
| Window frame | Drop-down | Termpaper / System | System |
| Mica backdrop | Checkbox (Windows 11, System frame) | On / Off | Off |
| Hide menu bar when maximized | Checkbox | On / Off | Off |
| Window chrome color | Color picker | Any color | The system's |
| Default text color | Color picker | Any color | #ffffff (Light: Catppuccin Latte's) |
| Background color | Color picker | Any color | #1e1e2e (Light: Catppuccin Latte's) |
| Background type | Drop-down | Image / Webpage | Image |
| Background image | File picker | Image file (png, jpg, gif, webp, bmp) | None |
| Background webpage | Text field and Browse... (Webpage) | A full path, `~/...`, `file://` or `http(s)://` | None |
| Background has network access | Checkbox (Webpage) | On / Off | Off |
| Animate without a GPU | Checkbox (Webpage) | On / Off | Off |
| Backgrounds may react to sound | Checkbox (Webpage) | On / Off | Off |
| Page settings: Quality, and the page's own | Section (Webpage), per page address | Quality 0% -- 100%; the page's | Quality 60%; the page's |
| Screen space | Checkbox | On / Off | Off |
| Background opacity | Slider | 0% -- 100% | 100% |
| Color override: Temperature | Slider | -1.0 -- +1.0 | 0 |
| Color override: Saturation | Slider | -100% -- 100% | 0% |
| Color override: Brightness | Slider | 0% -- 100% | 50% |
| Color override: Contrast | Slider | -100% -- 100% | 0% |
| Show tab activity | Checkbox | On / Off | On |
| View tab on hover | Checkbox | On / Off | On |
| Tab title size | Slider | Off, 1 pt -- 24 pt | 9 pt |
| Tab width | Slider | 16px -- 256px | 128px |
| Tab margin | Slider | 1 px -- 8 px | 4 px |
| Tab corner round | Slider | 0 px -- 16 px | 6 px |
| Focus outline style | Dropdown | Dotted / Dashed / Solid | Solid |
| Focus outline color | Dropdown | Tab font color / Custom color | Custom color |
| Focus outline custom color | Color picker | Any color | #FF7659 |
| Pane bar text size | Slider | 5 pt -- 24 pt | 9 pt |
| Show Time Last Modified | Checkbox | On / Off | Off |
| Show pane bar only on hover | Checkbox | On / Off | Off |
| Mini split rows | Slider | Off, 2 -- 20 | 6 |
| Focused Cursor | Drop-down | Block / Vertical Line / Blinking Vertical Line / Horizontal Line / Blinking Horizontal Line | Horizontal Line |
| Unfocused Cursor | Drop-down | Invisible / Block outline / Faint Vertical Line / Vertical Line / Faint Horizontal Line / Horizontal Line | Faint Horizontal Line |
| Hide scroll bar | Checkbox | On / Off | The system's |
| Scroll bar width | Slider | 2px -- 16px | 12px |
| Scrollback | Drop-down | 1,000 / 5,000 / 10,000 / 50,000 / 100,000 / 1,000,000 lines / Unlimited | Unlimited |
| Remember previous commands | Checkbox | On / Off | Off |
| Keyboard | Section | Each of Termpaper's actions: its keys, Change, Unbind, Default; Reset all keys | The default keys (see Keyboard Shortcuts) |
| Frozen Content Capture | Dropdown | Page render / Screen capture | Page render |

- **Mute at window start**: each new window starts with its sound muted; use **Mute Window Audio** in the pane menu to unmute it.
- **Show launch window at start** is the [launch window](#the-launch-window)'s **Show this window at start**: off, Termpaper starts with one window in the **Default shell**. A `settings.json` saved with the old **Restore windows and panes on start** off starts with it off.
- **Restart Termpaper**, at the bottom of Startup, starts Termpaper again at once, as an update's restart does but with no update: every window comes back where it was, with its tabs, panes and scrollback, and every shell keeps running, the programs in it too. Settings that apply only at the next start (**Window frame**, the Experimental features) link to it. If the shells could not be kept (on Windows, when the process that holds them through the restart cannot start), Termpaper does not restart: it says why under the button and goes on as it was.
- **Default shell** is the shell a new window or tab starts in when none is chosen: the launch window's Escape, a start with the launch window off, a second launch, and a pane saved with the default shell. **Default** is the first shell listed, Termpaper's own default. A shell set here that is no longer installed stays listed; a pane that cannot start it says so, and Enter there starts Termpaper's own default. A pane saved with the default shell (a restored window, a preset, a template) starts in the Default shell set now, not the one that was the default when it was saved.
- **Shells file** is your own [shells file](#shells-files), which adds shells to Termpaper's or changes them: blank for `shells.json` in the config folder, or a full path (a shared one too), `~/...`, or a path relative to the config folder. Under it, the file read (or "None yet"), and any problems with the shells files.
- **Allow Page Content**: whether programs' page content (content items, canvas pages, line feed pages) shows in a pane. **Ask First** (the default): a program asks when it first sends page content, with **Allow** or **Deny** on a bar at the top of the pane, under its pane bar (the pane's rows make way for it), once each time it runs; its later content in that run shows (or not) as you answered, and the next run asks again. Until you answer, the program's output waits unshown, text included. A program that only prints (an output-only scope) cannot hear the answer, so it sends its content anyway: **Allow** shows it; **Deny** shows its text alone, and the rows its pictures were to fill are deleted at the next prompt where that is safe (as **When a program ends** describes). **Always**: every program's content shows without asking, including content in output you did not write (a file shown with `cat`, a remote server over SSH), which then runs scripts in sandboxed pages. **Ignore**: content never shows and nothing asks; the program's text still shows, and the pane says "Page content ignored (Settings > Allow Page Content)" once each time a program runs, in the same place and style as Ask First's bar: at the top of the pane, under its pane bar, taking its own room (the pane's rows make way) so it covers none of the shell's text, until its **×** dismisses it. It replaced the *Always allow content from programs* checkbox: a `settings.json` that still has `alwaysAllowContent` has it dropped, and takes Ask First.
- **Theme** draws Termpaper light or dark, at once, with no restart: Settings, dialogs, menus, the dividers and the panes. **Light** and **Dark** are as named; **System** (the default) follows the system's own mode as it changes: Windows' app mode (Personalization, Colors), macOS's appearance, on Linux the desktop's color scheme (the desktop portal's, else GTK's dark preference). Light is Catppuccin Latte, Dark Catppuccin Mocha; every text on its background reads at WCAG's 4.5:1 in both. Under Light or Dark the window's frame and menus take that mode too, and the title bar takes the system's color for it (Windows and macOS have one; on a Linux desktop in the other mode, the theme's own bar color); **Window chrome color**, once set, is used in both. The panes' colors follow the mode: left at their defaults, **Default text color** and **Background color** are Catppuccin Latte's in Light (with its ANSI colors) and today's in Dark; once you set either, your colors are used in both modes. In `settings.json`, `colorScheme` can give the panes a scheme for each mode, `{ "light": { "background": "#ffffff", "foreground": "#000000" }, "dark": { ... } }` (each may add `ansi` colors by name: `red`, `brightBlue` and so on), or one scheme for both. Pages that follow the system's light or dark mode (`prefers-color-scheme`) in content from programs follow Termpaper's.
- **Window opacity** controls the overall window transparency (see through to the desktop). It is offered where the window can be made see-through: Windows, macOS, and Linux with a compositor (every Wayland desktop, and X11 with a compositing manager). On an X11 desktop without one, Settings leaves it out.
- **Window frame** is the system's frame and window buttons (the default; see [The system's frame](#the-systems-frame)), or Termpaper's own title bar. It applies at the next start: windows already open keep theirs, and so do new ones until every Termpaper window has closed and Termpaper is opened again, or **Restart Termpaper** (Startup) has restarted it. Until then, Settings says so under it, with a link to Restart Termpaper.
- **Mica backdrop** (Windows 11 22H2 and later, in the system's frame) puts Mica under the tab row instead of the title bar color.
- **Window chrome color** colors the title bar row: the tabs and the buttons beside them, and the pane bars as the tabs (the focused pane's bar in the selected tab's color, the others' in a tab's; dividers and this panel keep Termpaper's colors). Until you set it, it is the system's own title bar color: on Windows, the accent color when *Show accent color on title bars and window borders* is on (Personalization, Colors), else the dark or light mode's for apps, and under a contrast theme its title bar colors; on macOS, the window background of dark or light mode; on Linux, the title bar of KDE Plasma's color scheme, elsewhere the GTK theme's. It follows a change of these as you make it. A window in the background takes the system's color for an inactive title bar where it has its own (Windows' *AccentColorInactive* with the accent on title bars, KDE's color scheme's inactive Header color); a color you set is the same in both. In a window in the background the text and icons are dimmed too, the set color's included, as the systems dim an inactive title bar's: the active tab's title still at 4.5:1, the icons and the other tabs' titles at 3:1. The tabs, their hover and the active tab are shades of it, and the text and icons on it are dark or light so they read on it (at least WCAG's 4.5:1 contrast). **System** beside it goes back to the system's color. In the system's frame it is grayed out: the row has the system's color.
- **Background type** is what is behind the terminal text: an **Image** (**Background image**) or a **Webpage** (**Background webpage**; see [Webpage backgrounds](#webpage-backgrounds), and for **Backgrounds may react to sound**, [Backgrounds that react to sound](#backgrounds-that-react-to-sound)). The **Background opacity** slider controls how visible either is; it is disabled when none is set. **Screen space** spans either across the whole desktop (see [Screen space backgrounds](#screen-space-backgrounds)).
  - Two arrows at the right of the image's label, and of the webpage's, go to the **Previous file** and the **Next file** of that kind in the current file's own folder: for an image the types Background image takes, for a webpage `.html` and `.htm`. The folder alone counts, not the folders in it; hidden and system files are left out, and so is a folder's guide, `README.html` or `README.htm` (the installed backgrounds folder has one), though **Browse...** still offers it. The order is by name, as a file manager sorts it: upper and lower case alike, numbers by their value (`2` before `10`), and names that differ only in case by the exact name, so it is the same on every platform. Past the last file the next is the first, and before the first the previous is the last. The folder is read again at each press, so a file added since is found; if the current file has gone, the arrows go on from where it would be. A webpage's next file becomes its `file://` address, without the old file's query (its own [Page settings](#page-settings-quality-and-a-pages-own) apply); an image's, its path. Only a local file has a folder: for an `http(s)` address, or one with no folder, the arrows are off, and their tooltip says why. In Pane Settings the arrows go from the pane's own file, or from the window's while it has none, and the file they reach becomes the pane's own. Tab reaches them, and Enter or Space presses them.
- **Color override** (closed at first: click it to open it) changes every color the terminals draw: the default text and background colors, the 16 ANSI colors, the 256-color palette, true color (24-bit) text and backgrounds, the cursor and the selection, and the colors a program sets for itself (OSC 4, 10, 11, 12), which it takes as they are set and changes as it does the others. It applies in every window at once. Pictures a program shows (canvas textures, content pages) are drawn as the program sent them. A program's own background color (OSC 11) fills its cells, but the pane's padding keeps the background color from Settings. Changing Background color or Default text color in Settings puts back the colors a program set for itself. **Temperature** shifts their hue. **Saturation** above 0 boosts their saturation toward its maximum, and below 0 takes it away, to gray at -100%. **Brightness** is normal at 50%: below, it darkens them toward black (black at 0%); above, it boosts their brightness toward its maximum (at 100%). A brightness saved before 50% was normal keeps its look (the old 0-100% becomes 50-100%). **Contrast** above 0 spreads each color's channels away from the middle gray, and below 0 gathers them toward it (all of it at -100%, where all text and its background are the same gray).
- **Show Time Last Modified** shows, on each pane's bar, when the pane last changed. It is off for everyone, a `settings.json` from before it included: the bar's time was on by default under its old name, **Pane shows change time**, which is not carried over. Turn it on to keep the time.
- **Focused Cursor** is the terminal's cursor in the pane with the keyboard: a **Block**, a **Vertical Line**, a **Blinking Vertical Line** (shown 500 ms, hidden 500 ms), a **Horizontal Line** under the character (the default) or a **Blinking Horizontal Line**. **Unfocused Cursor** is the cursor in every other pane, and in every pane while the window is in the background: **Invisible**, a **Block outline**, a **Faint Vertical Line** (the line at a low opacity), a **Vertical Line**, a **Faint Horizontal Line** (the default) or a **Horizontal Line**, none of which blinks. Both apply from the start, to every pane: new, restored, torn off, and a mini split's strip. A pane has the keyboard only while its window is the active one: with another window active (or the settings panel open), every pane shows the Unfocused Cursor.
- **Scrollback** is how many lines each pane keeps above its screen. Up to 10,000 of them stay in memory; the older ones go to a file per pane on disk (`spill/<pane id>.jsonl` in the data folder), so an unlimited scrollback does not grow memory. Scrolling up past the lines in memory reads them back seamlessly, up to 20,000 more at a time; they go again a moment after you return to the bottom. Find (Ctrl+Shift+F) searches the whole file, and says how far up a match lies when it is beyond those 20,000. A change applies to every open pane at once. Clearing the scrollback (the shell's `clear`, which sends ESC[3J, or a reset) also clears the pane's file; restarting a pane without its history, or closing it, deletes it. The file is kept with the window's saved session, so a restored pane has its older lines back; the session's own scrollback file holds only the lines that were in memory. A count written by hand in `settings.json` (`"scrollbackLines": "25000"`) is kept and shown in the list.
- **Hide scroll bar** and **Scroll bar width** set each pane's scroll bar. It rests as a 2px line at the pane's right edge, and widens to its full width while the mouse is over it; half a second after the mouse leaves, it narrows again. Drag it, or click beside it to scroll a page. With **Hide scroll bar** on, it shows only while the mouse is over it, and while the pane scrolls (and for half a second after). Until you set it, Hide scroll bar follows the system: on Windows, *Always show scroll bars* (Accessibility, Visual effects) turns hiding off; on macOS, *Show scroll bars* in Appearance turns it on unless it is *Always*; on Linux, it is off under KDE Plasma (whose scroll bars always show), and elsewhere follows GTK's overlay scrolling. The width is 12px by default on every platform, as modern platforms' scroll bars are (Windows 11's are 12px; GNOME's, KDE's and macOS' draw an 8px thumb in about as much); its slider says "(default)" until you set it. **System** beside Hide scroll bar goes back to the system's setting, and a double click on the width's slider goes back to 12px. Where the pane meets the window's edge, the scroll bar keeps clear of the border that resizes the window, and its thumb is never drawn closer than 4px to the edge; where no border takes the press (a maximized window, and macOS), the scroll bar still reaches the edge, so the mouse thrown there lands on it. It widens over a quarter of a second and narrows over another, also with **Animation effects** off in Windows (or reduced motion on macOS and Linux).
- **Frozen Content Capture**: how a program's page becomes a still when the program ends. **Page render** asks the page to draw itself, which never blinks; **Screen capture** copies it from the screen, which shows everything exactly but hides the terminal for a moment. Each falls back to the other.

Settings are saved automatically and persist across sessions.

### Webpage backgrounds

With **Background type** set to **Webpage**, each window shows the page behind all its panes, as an image is shown: the panes' color over it as **Background opacity** leaves it, and the background color under it, so a page's transparent parts never show the desktop. The page never has the mouse or the keyboard: clicks, the wheel and keys go to the panes. It cannot open windows or dialogs, navigate the window, download, or show a menu, and it pauses (its animations and media) while the window is hidden or minimized. A network page with network access on pauses only as far as the engine does by itself.

The address is committed with Enter or by leaving the field. It is a full path, a `~/` path, a `file://` URL or an `http(s)://` one; a relative path is refused. A local page's `file://` URL keeps its query (`?lat=51.5`), which the page reads. **Browse...** beside the address opens the system's file dialog in the folder of the [backgrounds installed with Termpaper](#the-backgrounds-installed-with-termpaper); the page picked, there or anywhere, becomes its `file://` URL in the field. When the page cannot be shown, Settings says why under the address, with **Load again**.

**What a local page can read.** A local page is served from its own folder and the folders under it, and nothing else: no path leaves the folder (`..`, a drive, a link or junction out of it), and no file or folder whose name starts with a dot (`.ssh`, `.git`, `.env`) is served. A page right in a drive's root, the home folder, Desktop, Documents or Downloads is refused: it would read everything there. Give a page a folder of its own.

**Background has network access.** On, the page loads as a page does: a local page may use the network, and an `http(s)` page loads from its site (and the site its address redirects to). Even so it has no origin of its own, so it keeps no cookies or storage of its site's, its requests to its own site are cross-origin, and it shows no frames from other sites; on macOS and Linux it has no WebRTC (Termpaper turns WebRTC off in every window there).

Off (the default), only the page's own document loads, an HTML page (`.html`, `.htm`): its file, or for an `http(s)` address its document alone, fetched once by Termpaper (16 MB at most; a redirect from the network to this machine or the local network is refused). Everything else must come from the page's own folder, `data:` or `blob:`; a local page runs fully offline. What holds, as the background-page check (`harness/checks/background-page.json`, `vectors-off`) tries each way out against a trap that must hear nothing:

| Way out | Windows (WebView2) | Linux (WebKitGTK) | macOS (WKWebView) |
|---|---|---|---|
| fetch, XHR, WebSocket, EventSource, beacons, WebTransport | Refused (the page's policy, on every response it is served) | Refused | Refused |
| Images, CSS (`@import`, `url()`, fonts), scripts, modules, audio, video, objects | Refused | Refused | Refused |
| prefetch and preload links | Refused | Refused | Refused |
| Forms, `window.open` | Refused (the sandbox) | Refused | Refused |
| Frames (of its folder, blank and srcdoc ones, the network's) and workers (its folder's, blob ones) | No frame from an address; a blank or srcdoc frame inherits the page's policy. Frames in its markup and made by its usual methods are refused as well; workers run under the page's policy | Same | Same |
| WebRTC (STUN and TURN servers) | Taken out of the page, and out of every frame of it, before its scripts run | Off in the engine | Off in the engine |
| preconnect, dns-prefetch, prerender links (the page's own, and a frame's it makes by any means: document.write in pieces, the editor, a parser and a Range) | Refused: the page's policy, which those frames inherit, covers them (the check's trap hears no connection, and hears one from the same frames with network access on). Besides, they are taken out of the page's markup and out of reach of its scripts; DNS prefetching off (`X-DNS-Prefetch-Control`) | Same, and DNS prefetching off in the engine | Same, and DNS prefetching off in the engine |
| The page sending itself to the network (`location`) | Refused, but WebView2 opens a connection to the host first (no request is sent): **the host name it names reaches the network** (a DNS lookup and a TCP connection) | Refused, no connection | Refused, no connection |

A file of the page's folder over 32 MB is served only in ranges (as video and audio ask for it): asked for whole, it is refused.

DNS lookups themselves are not seen by the check (they go to the system's resolver): DNS prefetching is turned off as the table says, and the check's ways out name an address, not a host.

**On macOS and Linux the page shares its window.** WebKit runs a page's frames on the window's own thread: a page that is busy slows the window's terminals, a page that hangs hangs its window, and its memory counts toward the window's recycle threshold. If Termpaper had to be ended while a page was open, the next start does not open that page again until you choose **Load again** in Settings. On Windows the page runs in a process of its own.

#### The backgrounds installed with Termpaper

Termpaper installs twenty backgrounds of its own in a `backgrounds` folder beside it (Windows: the install folder; macOS: `Termpaper.app/Contents/Resources/backgrounds`; Linux: `/usr/lib/Termpaper/backgrounds`, and within the AppImage and the Flatpak alike), which **Browse...** opens. Each is one page drawn on the GPU (WebGL2): it draws at most 30 frames a second (fewer for the slow ones), into a render target its [Quality](#page-settings-quality-and-a-pages-own) scales against the window's own device pixels, with one WebGL context; in [screen space](#screen-space-backgrounds) each window draws only its own part of the desktop-sized picture; and it draws nothing while the window is hidden or minimized. Without WebGL2, or should the GPU lose its context, it shows a still picture instead. So it does where WebGL is drawn in software (a computer with no GPU, or a remote or virtual machine: SwiftShader, llvmpipe, WARP), where a page would take a large share of the CPU, unless **Animate without a GPU** is on. Terminal text needs no GPU: panes draw with WebGL where there is any, software or not, and otherwise without it. Every one reacts to the [system's sound](#backgrounds-that-react-to-sound) when allowed (below, what each does), and moves by itself otherwise. To write a page of your own, start with [Writing a background page](backgrounds.md): a starter page, Termpaper's runtime, the rules, the kit's API, reacting to sound, testing, and keeping a page cheap. It is installed with the pages as `README.html` in their folder.

| Page | What it shows | Its settings (besides Quality and Sound strength) | Frames a second |
|---|---|---|---|
| `sky-through-the-screen.html` | The sky where it really is now, seen through the screen as through a window: a scattered atmosphere by day and at twilight, the sun, the moon with its phase, the planets, the bright stars, a field of faint ones and the Milky Way by night, the eye adapting to each (see below) | Latitude, longitude, facing, field of view, view height, sun and moon size (1 to 8 times), star count, constellation lines | 10 |
| `murmuration.html` | Starlings at dusk: flocks whose shapes deform and turn as they ride their paths over the reeds | Birds, flocks (1 to 3), dusk sky, wind | 30 |
| `night-city-flight.html` | A drive at roof height through a city at night that turns down street after street: towers of glass, brick, steps and balconies over lit shopfronts with signs and awnings; raised pavements with curbs, street lamps on poles, trees, bus stops, benches, bins and hydrants; wet streets with lane lines, crossings and manholes shining with every light and mirroring the shops; cars of several models and colors (saloons, hatchbacks, SUVs, vans), parked along the curbs or braking and pulling away at the signals hung over their lanes; lights blurred into discs by the lens | Speed, building density, height, light palette, fog, depth of field | 30 |
| `fractal-flight.html` | A ray-marched flight through the halls of a Mandelbox or a Menger sponge, or round a kaleidoscopic IFS | Speed, fractal, palette, detail | 15 |
| `gyroid.html` | A glassy isosurface turning from a gyroid to a Schwarz P surface to a torus knot | Shape (or the cycle), morph speed, glass color, refraction | 30 |
| `plant.html` | One plant in a pot on a table against a dark studio backdrop, lit by the real sun as it stands now by the local clock at New York City's latitude (the camera looking north), by night by the moon where it really is (a steady moonlight, not by its phase), and shaded by the physics of light: leaves and petals scattering light within them and letting it through, their veins in relief, each species' finish waxy, matte or velvet; with Depth of field on, the plant sharp and the backdrop and far table soft. The camera starts close on the pot and pulls back smoothly as the plant grows, keeping all of it (a vine's reach too) in frame. The plant grows by its own clock, the Growth rate times real time from when the page opened (in screen space, every window's from the first window's), each life starting when the last ends; it is always shown as it would be now: a time-lapse at a fast rate. A life takes a day or two at 60 times, 1.6 to 2.9 hours at 1000 times, and 35 to 100 seconds at 100 000 times. Changing the rate keeps the same plant, going on from where it is. The window's species is drawn from the gene space by its seed (no stored kinds): its habit, its leaves' veins and margins (pinnate, palmate, parallel, pinnately or palmately compound; entire, crenate, serrate or lobed), how they sit (alternate, opposite, decussate, paired then alternate, or forking in two), its wood (a woody shrub to a pliable vine that grows over the pot's rim and along the table), its flowers (single, racemes, spikes, umbels, composite heads with their florets in a golden-angle spiral, dense clusters; their petals' number, shape, spiral or whorled, a lip or alternate forms, how they open, their colors along them), its fruit (berries, aggregates, pods, drupes, pomes, capsules or achenes; their size, ripe color, clustering and fruit set, an unfertilized flower withering and dropping), and growth hormone's activity over its life and each structure's sensitivity to it. Tulips, sunflowers, cannabis, roses, ferns and mistletoe (free-standing in the pot) are all among what it can draw. Its Mutation strategy: Genome Variation (each life brings mutations that last a few lives, overlapping, up to 16 at once), Growth Variation (the same genome every life, only its growth varied, by the life's start), or Species Variation (each life's genome drawn whole from the seed and the life's start time). A life is planned from its start (in a worker, the pot shown until it is): its leaves gather the energy that pays for its shoots, it flowers once it can afford to, each flower a bud first, its sepals rolling back and its petals unfurling out of it, each flower's petals opening within a cone that a neighbor's presses; then its leaves yellow and fall, its petals drop, its fruits swell and ripen and its stems brown; what falls rests on whatever is beneath it (the soil, the pot's rim or the table) until the next life. Its stems bend smoothly along their length and are as thick as the load beyond them; leaves and petals unfurl from the way they lie in the bud, their normals worked out from their surface as they do; no part ever passes through another, the pot or the table. Nothing pops in. With Phototropism on, through each of its own days it leans toward where the sun is | Growth rate (1 to 100 000 times on a logarithmic slider with stops at 1, 10, 60, 300, 1000, 10 000 and 100 000; 60), Mutation strategy (Genome Variation), Phototropism (on), Depth of field (on) | 30 |
| `aquarium.html` | An aquarium seen close through its front glass, shaded by the physics of light: fine-grained sand, rocks and plants under the caustics the lights make through the rippled surface, the surface seen from below (the lamps through its window, a mirror of the tank beyond), light shafts and the water's own color; bubbles rising at their real speed, swelling, zigzagging and wobbling; freshwater tropical fish of the kinds the seed chose (twelve originals after common aquarium fish, deep-bodied, torpedo-shaped or slender), each with its own colors and marks, scales that glint, a lateral line, gill covers, wet eyes and fins of thin membrane on rays that the light shines through, swimming by a wave down its body to its tail, bent and banking into its turns, its fins moving (the tail flexing, the dorsal and anal fins rippling, the pectorals sculling); fed every 3 to 6 minutes on a seeded schedule, flakes tumbling down from the surface | Fish, kinds of fish, tank scale (1 to 8 times: the tank larger round fish of the same size and speed, so they take longer to cross it), light, plants, bubbles, light rays, depth of field (on: the fish sharp, the near sand and the back of the tank soft, out-of-focus lights soft discs) | 30 |
| `firefly-meadow.html` | Night grass under a moon, and tens of thousands of fireflies, each lit for a moment and then dark in a loop of its own | Fireflies, firefly sync, lit and dark durations, grass height, moon, color | 30 |
| `aurora-field.html` | Aurora curtains of rising motes over mountains and snow | Particles, colors, curtains (1 to 3), stars | 30 |
| `topologica.html` | A flight over a dark land of rolling ground and mesas drawn as a topographic map in glowing vector lines colored by their height, the focus racking from the near land to the far | Speed, contour spacing, terrain roughness, mesas, palette (spectral, thermal, ocean, one color), depth of field | 30 |
| `swarm-surface.html` | A swarm streaming over a slowly melting isosurface | Swarm size, surface shapes, color, morph speed | 30 |
| `phosphor-tunnel.html` | A wireframe tunnel on a phosphor tube, with scanlines, glow and afterglow | Phosphor color, speed, tunnel shape, persistence, scanlines | 30 |
| `oscilloscope.html` | A vector scope's pattern drawn by the sound's spectrum, drifting by itself without it | Pattern (X-Y figure, waveform, circular waveform, rose, spiral, spectrum bars, harmonograph, Lissajous knot), phosphor color, persistence, grid | 30 |
| `brick-breaker.html` | A paddle-and-bricks game that plays itself, in pixel art | Palette, brick rows, speed, CRT effect | 30 |
| `vector-shooter.html` | A space shooter that plays itself on a vector display: a dart against crystal prisms that turn the first shot aside, pod pairs joined by a deadly sweeping tether, and gate rings open to fire only through their turning gap | Phosphor color, enemy density, speed | 30 |
| `storm-behind-the-trees.html` | Rain blurred by its fall, clouds lit from inside by branching lightning, and trees on skeletons of bones bending to a gusting wind | Rain intensity, lightning frequency, wind, cloud darkness, trees | 30 |
| `paper-flight.html` | Colored paper planes and folded cranes gliding in formation over a coast and mountains, in the dithered full-color pixel art of a screen saver of around 1990, at a jerky frame rate, the sky following the hour | Object kinds, count, frame rate (5 to 12), palette (256 or 16 colors) | 12 |
| `ant-farm.html` | A glass formicarium on a desk, seen side on through its glass: a thin slab of soil (garden loam, desert sand, red clay, layered sand or black earth) dug into tunnels and chambers, the queen among her eggs, larvae and pupae (in cocoons or naked, by the species), workers resting in the chambers and along the tunnels, tending the brood, digging at the tunnels' ends and carrying soil up to the mound round the entrance, foragers going over the surface to the keeper's food (seeds, honey water, a piece of an insect, apple) and back, the dead laid in the midden. The colony grows by its own clock, the Colony growth rate times real time: one of five species (by the seed), founded by one queen, its first small workers after about eight weeks, then hundreds; its nest dug wider as it grows; when its queen dies it dwindles, and a new colony is founded. Its history is planned from the seed and the colony's age, and each ant walks its way along that plan at an ant's pace, legs in a tripod gait, antennae feeling about | Colony growth rate (1 to 100 000 times on a logarithmic slider; 60; a change goes on from where the colony is), soil, glass tint (clear, green, blue, red film, smoked) | 30 |
| `civilization.html` | One place by a river (and for some, by the sea) seen from the air, the camera drifting slowly round it, with depth of field, from the end of the ice age (11000 BCE) to the far future (2400), then another place: hunters' hide tents among mammoths and snow, huts as the forest returns, a village of longhouses among its fields and cattle, a walled town of mud brick round its ziggurat, a classical city of tiled roofs round its temple, a medieval town of timber-framed houses whose cathedral rises over decades, the castle, domes and townhouses, factories, chimneys, railways and terraces, towers, highways and suburbs, then green towers and craft in the air. The sea rises after the ice; fires and wars clear districts that are built again; the city shrinks after its classical height. Everything at a date is worked out from the seed, the loop and the date; vehicles, people, boats and herds are a snapshot of the era's kinds moving along the roads and the river. Lit by the sun of the real clock (or a chosen time of day); by night, windows and lamps by era | Time scale (a day to ten years a second on a logarithmic slider; a year a second; a change goes on from the date it has reached), time of day (the real clock, midday, golden hour, night), era (the whole timeline, or held at one), camera distance, depth of field, haze, seasons (snow and autumn, at slow time scales) | 30 |
| `gradient.html` | A gradient of up to four colors, of many kinds: linear, reflected, radial, elliptical, conic, spiral, diamond, square, waves, four corners, four color points, or a warped mesh; blended in a perceptual color space (OKLab) and dithered, so it never bands. Still by default; Drift speed lets its angle, center and color points wander slowly. Unset, its kind, colors and angle are the window's own (from its seed) | Kind, colors (2 to 4) and colors 1 to 4, the middle colors' places, angle, center, scale, beyond its ends (hold, repeat, mirror), drift speed | 30 |

Three earlier pages were removed: the fractal forest, the growing garden and the kelp reef (Topologica, Plant and Aquarium are new in their places). What was saved for their addresses in the installed folder is dropped as the settings are read, and a window or pane whose background is still one of them shows the page's not-found notice until another is chosen.

The vintage ones (the phosphor tunnel, the oscilloscope, the two games and the paper flight) are original designs in their eras' styles. A page's settings are in [Page settings](#page-settings-quality-and-a-pages-own); each also takes them as a query on its address (by the ids in its `termpaper-params` block), as in `file:///C:/Program%20Files/Termpaper/backgrounds/gyroid.html?speed=0.5&shape=gyroid`. Every page also takes `fps` (a lower frame rate than its own), `scale` (0.1 to 1: fewer pixels) and `t` (a fixed time, an ISO date or milliseconds: every page then draws that moment), and parameters for testing (made-up sound, a probe, pixel hashes), listed in [Writing a background page](backgrounds.md). Copy one to a folder of your own to change it.

**The sky through the screen** is drawn for now, from where you are and the way the screen faces: `lat` and `lon` (degrees, north and east positive) and `deg` (the compass direction you look through the screen: 0 north, 90 east, 180 south). Without them it guesses the place from the system's time zone (its main city, else the zone's offset from UTC) and faces south. `alt` is the view's middle above the horizon (22 degrees), `fov` the view's height (55 degrees), `bodies` how many times their size the sun and the moon are drawn (4, so the moon's phase shows), `stars` how many of the bright stars, `lines` the constellations' lines, and `t` a fixed time (an ISO date, or milliseconds). The sun, the moon (with its parallax and phase) and the planets come from low-precision formulas, the planets' from JPL's Keplerian elements, good to a fraction of a degree; the stars are the 144 brightest, precessed to the date, with the air's refraction near the horizon. From London facing south-west, for example: `sky-through-the-screen.html?lat=51.5&lon=-0.13&deg=225`.

#### Page settings: quality, and a page's own

Under the webpage's address, **Page settings** (closed at first) has the page's **Quality** and the settings the page declares, each kept for that address, so each background remembers its own. A double click on a slider, or **Default** beside a setting, takes the saved value away. In Pane Settings, a pane's own webpage has the same, the pane's over the window's: what the pane does not set is the window's for that address.

- **Quality** is the render target's scale against the window's own device pixels: 100% draws one to one with the screen, 50% (the default) half each way, 0% at a twentieth. It also picks the page's tier of work (four of them: under 30%, to 55%, to 80%, above): its ray-march steps, how finely its scenery is drawn (never which things are in it, or where), its depth-of-field and bokeh samples, its shadows' detail and its multisampling. A page drawn on a fixed grid of its own (the brick breaker, the paper flight) keeps its grid. A page is told of a change as it runs, without loading again. Its target follows the window's shape, but is remade only once a resize has ended (300 ms without one): during a drag the last one is stretched. Quality cuts no work: a costly page whose target holds more pixels than it draws within one display frame (the sky, the night city, Topologica, the fractal flight, the plant, the aquarium, the ant farm and civilization each say how many) is drawn progressively, a band of rows at a time round up to sixteen frames, into a picture it keeps and shows whole each frame, so the display keeps its rate and a full-quality picture completes over a few frames (its passes over the whole scene cut to the same band). A new layout draws whole at once.
- **A page's own settings** are those it declares in its HTML (its `termpaper-params` block), which Termpaper reads without running it, when the address is set. A saved value comes before the address's query parameter of the same name, which comes before the page's default. A setting the page marks `live` is told to it as it runs; any other is read as the page starts, so a change loads the page again. The sky's place (`lat`, `lon`), facing (`deg`), view height (`alt`) and field of view (`fov`) are its settings. How a page declares them is in [Writing a background page](backgrounds.md).
- **The seed** is the window's: a hash of its label, the same for that window each time. In [screen space](#screen-space-backgrounds) every window's is 413, so every window draws its part of the same picture. A pane's own page mixes the pane's id into its window's, unless the pane is in screen space. Each installed page takes everything it scatters or chooses from the seed (its layout, paths, kinds, routes and the starting points of its motions), so two windows at the same moment with the same settings show clearly different pictures: the sky, with no Facing set, looks its own way toward the equator.

**A background's frame is a function of its inputs alone**: its seed, the exact local time, its settings, its quality, its size, and what Termpaper heard of the sound in the last 10 seconds (its onsets, its beat, its gates). So two windows with the same seed at the same time draw the same picture, and a page shows the same scene at the same moment however long it has run. The rules a page keeps for this, and the kit the installed pages share (`scripts/backgrounds/kit.js`), are in [Writing a background page](backgrounds.md).

#### Backgrounds that react to sound

**Backgrounds may react to sound** (Settings, under the background webpage; off by default) lets a background page that asks for it react to what this computer plays: music, a video, a game. Termpaper itself listens, never the page: it works out, 30 times a second, the loudness of four ranges, the onsets in each, the beat, a few slow measures and a coarse spectrum for drawing, and hands the page those numbers alone. **No sound itself ever reaches the page, nothing is recorded or kept, and nothing leaves the computer.**

- **When it listens.** Only while the setting is on, a window's background page has asked for sound, and that window shows. With the setting off nothing is captured at all. The capture stops as soon as no window wants it: the page changes to one that does not listen, or the window is minimized, hidden or closed.
- **What it listens to.** What the system plays through its default output, never the microphone: on Windows the default playback device (WASAPI loopback); on Linux the default output's monitor, through PulseAudio or PipeWire (`libpulse-simple`, which most desktops have; without it nothing is captured, and the page moves by itself); on macOS the system's audio through ScreenCaptureKit (macOS 13 or later), which needs the **Screen & System Audio Recording** permission: Termpaper asks for it (the system's prompt) the first time a page listens with the setting on. Only the sound is taken there: the screen's picture is 2 x 2 pixels once a second, thrown away. Refused, the page hears silence and moves by itself, and macOS does not ask again: allow Termpaper in System Settings, Privacy & Security, then turn the setting off and on (macOS may want Termpaper reopened first).
- **Without it** the pages that react to sound move by themselves, as they do while nothing plays.
- **Loud or quiet, the same range.** Before the spectrum is made the sound is leveled: a slow automatic gain turns loud music down and quiet music up toward one loudness (a loud passage within a moment, a quiet one over a few seconds), so a page reacts about as much to a quiet song as to a loud, modern master. The gain raises a sound by at most 24 dB, so silence stays silent and a faint hiss is not raised to music. The loudness level a page is given is measured after it: about 0.4 for music at its usual loudness, higher in a passage louder than what came before.
- **Steady and in proportion.** The installed pages steady what they hear before it moves them: the spectrum's bands and the level follow the sound, rising within a few hundredths of a second and dying away over a few tenths, so a frame's chance swing does not shake the picture; the oscilloscope's trace measures the spectrum against its loudest band of the last few seconds, so its figure keeps its size, loud or quiet. An onset's strength is its rise against its own range's recent spread: the strongest hits of what is playing are near full strength and the rest in proportion. Onsets that come close together add up only so far: a run of beats pushes a page on at most half again as far as one full-strength beat. The beat keeps time through a short break, and fades when none is heard. A gate opens gradually over a range of loudness, not all at once at one level.
- **The same in every window.** Termpaper listens once, for all its windows: each frame is stamped by one clock and the same frame goes to every window and every pane whose page listens. A window or a page that starts listening while the sound is already being heard is first handed the last 21 seconds of it, so every page holds the same record of what was heard, with the same onsets and the same beat at the same moments; in screen space the windows' parts move together. Only when listening itself starts (the first page to listen, or after none did) does every page start from nothing: Termpaper's first onsets come once its look-back has filled, under a second, the gates (sound kept up) a second or two after that, and the beat once a few seconds of it have been heard.
- **Sound strength** (each page's own setting, in Page settings) sets how much a page answers. At full strength it answers every hit; lower, it answers fewer, only the strongest (at half, hits of at least 0.35 of full strength; at 0.1, only the very strongest), and each more faintly, as are its beat pulses and gates. At 0 the page does not listen.
- **A page of your own** asks for sound with `termpaperSound.listen((frame) => ...)`, which Termpaper's runtime gives every page it serves; each frame holds the four ranges' loudness, the onsets, the beat, slow measures and the coarse spectrum. The frame, and how to react to it well, are in [Writing a background page](backgrounds.md).

**What each installed page does with sound.** An *onset* is a hit Termpaper found in one of the four ranges, bass, mid, midHigh or high ([the rules](backgrounds.md#the-rules)); each shows within a frame and is gone within 10 seconds. Every onset also *pushes* the page's motion on along its own path, which then eases back. While Termpaper is sure of a *beat*, most pages add a small pulse on each beat, which keeps time through a short break. A *gate* opens on sound kept up for a second or two: one range's loudness, the whole loudness, or the *intensity* (loud, dense music over several seconds: a build). Sound strength scales them all, in equal steps as the eye sees them: each 0.1 of it is the same ratio (3 dB, 30 dB from 1 down to 0.05), so 0.5 is clearly fainter than 1, not nearly the same; at 0 the page does not listen.

| Page | Onsets | Pushes | Kept up |
|---|---|---|---|
| Sky | High: a shooting star; midHigh: a short, faint one; every onset lights the next star group | The star group whose turn it is (one a beat, round the four) glints on the beat | Highs, or the intensity: a meteor shower |
| Murmuration | Bass: a shock wave through the flock; mid: a smaller, quicker one; midHigh or high: a small group peels off and rejoins (a high one's higher and further out) | The flocks along their paths, slowly; the flocks swell a little on each beat | Bass: each flock splits in two, the halves weaving round each other, and merges again as it ends (no bird comes or goes). The intensity spreads the flocks wider |
| Night city | A run of windows lights up on a building ahead, the range picking the floors (bass the lowest quarter, high the top); a strong bass one sweeps a searchlight | The drive along the route, slowly; the street lamps swell on each beat | Highs, or the intensity: a formation of lit drones, its rings turning in step with a steady beat |
| Fractal flight | Bass: the folds breathe; mid: a short twist; midHigh or high: a glint runs along the edges | The flight along its route, slowly; the folds breathe softly on each beat | Loudness, or the intensity: a brighter, warmer palette |
| Gyroid | A ripple from a point of the onset's own: bass from below, slow and long, then mid, midHigh, and high from the top, quick and short | The morph, rocking back, nudged on each beat; the spin sways on each beat, wider with the intensity | Bass: the torus knot |
| Plant | While its growth rate is 250 times or more: bass spurs its leaves on, mid opens its buds further, midHigh and high hurry its oldest petals off (each a passing envelope) | The plant sways, rocking back (bass hardest, high lightest; the room's own air barely stirs it); it rocks gently on each beat | The intensity lets it swing a little wider |
| Aquarium | Bass: the large fish bob up and down; mid: the medium and small fish weave from side to side; high: a burst of bubbles from the airstone; midHigh: a short fizz of fine ones | Each fish is in one of four groups; on each beat of the bar the group whose beat it is surges forward, quickening and easing within the beat, and drifts back over the next three | — |
| Firefly meadow | The fireflies' sync becomes setting + (1 − setting) × the onset's envelope by its strength, so they flash together (bass and mid most, midHigh less, high a little); outside an envelope it is the Firefly sync setting. High and midHigh make a tenth of them twinkle | The fireflies along the air, slowly; each beat flashes a quarter of them together | — |
| Aurora | A bright fold runs along a curtain: bass the front one, mid the second, midHigh and high the third (the higher ranges' folds quicker) | The curtains ripple, rocking back (bass hardest), and sway a little on each beat; the sky's glow breathes on each beat | Highs: a second, violet curtain. The intensity brightens the glow |
| Topologica | A bright pulse sweeps along one contour, its height picked by the range (bass lowest) | The flight, slowly; with a steady beat, each bar (four beats) sends a soft pulse along a contour of its own | Loudness, or the intensity: a second, finer layer of contours |
| Swarm surface | A bulge rises where the seed and the onset put it, its height by the range (bass low and slow, high near the top and quick), and the swarm breaks round it | The swarm along its paths, slowly, with a small step on each beat (longer with the intensity) | Bass: a second swarm on a shell outside the first |
| Phosphor tunnel | A bright ring goes away down the tunnel (bass a full-width, slow one; mid a full, quicker one; midHigh narrower; high a faint inner one, fast); a strong bass one tears the picture | The travel, slowly, and further with the intensity; with a sure beat, every fourth beat sends a ring of its own | Highs: a second wireframe layer inside the first |
| Oscilloscope | The persistence flashes longer (mid the most); midHigh and high make the beam hotter for a moment; a bass one swells the figure | (its trace is the sound's spectrum itself: the one exception to the rule that loudness alone brightens nothing); the beam brightens a touch on each beat | The intensity lengthens the afterglow |
| Brick breaker | The bricks in the range's quarter of the columns flash (bass the left, high the right); a strong bass one drops a power-up that widens the paddle | The game on, slowly; the walls glow on each beat, and the backdrop's checks hop on each beat, as far as the beat is sure | Highs, or the intensity: a multi-ball spell |
| Vector shooter | Bass: an explosion; mid: a crystal warps in; midHigh: a zap of sparks; high: a ring warps in (bass toward the left, high the right) | The game on, slowly; the score glows on each beat | Bass, or the intensity: a big wave sweeps across, its crystals bobbing on the beat |
| Storm | Strong bass: lightning; midHigh: sheet lightning inside the clouds; high: gusts of rain; every onset knocks the trees (bass and mid hardest), which swing and settle. Without sound the lightning keeps its own seeded rhythm; with sound that thins to a quarter and the onsets take over | The wind and clouds, slowly; a lighter sweep of rain on each beat | Loudness, or the intensity: the heavy storm |
| Paper flight | On the newest formation: bass lifts it on a swell of air; mid makes one crane flap hard, or one plane bank and right itself; midHigh and high a quicker, smaller flutter of one | The formations on, slowly (still jerky); with a steady beat the lead flaps or banks on the first beat of each bar | Highs, or the intensity: a second formation |
| Ant farm | — | — | Loudness, or the intensity: a swarm of workers comes out of the entrance over the surface, stepping in time with a steady beat, and goes back in as it ends |
| Civilization | A district lights up, its windows and lamps, and a surge of traffic runs through it: bass in the old core (the most traffic), mid the inner town, midHigh the middle ring, high a quick flicker at the edge | The camera's drift round the city, slowly | Loudness, or the intensity: festival lanterns along the main streets, swelling on each beat, and fireworks over the city (bonfires before the age of gunpowder) |
| Gradient | A soft wave runs through the stops: bass from the start (broad), mid a third along, midHigh two thirds along, high from the end (narrow) | The drift pushed on, and a soft swell on each beat | Loudness and the intensity: the drift pushed on |

On the pages with stars (the sky, the meadow, the aurora, the city, the brick breaker, the vector shooter, the paper flight), every onset, of any range, lights the next of the four star groups as well; without sound their stars hold steady.

The sound itself never changes a game's play: what it adds is drawn over it.

### Screen space backgrounds

With **Screen space** on, the background image or webpage is one picture the size of the whole desktop (the box around every monitor), and each window shows its own part of it, like a window onto a picture behind the screen: two windows side by side show one unbroken picture, and a window dragged moves over a picture that stays where it is. The picture is scaled to cover the desktop as it would be scaled to cover a window, so it always fills it. An image is drawn with its edge carried on past it (its last row and column stretched outward, a quarter of its size each way), so a window partly off the desktop shows the picture's edge there rather than the background color, as does a strip a moving window uncovers before its picture catches up; a webpage shows the background color there. It follows each move, resize and change of monitors (a monitor added, removed or rearranged is seen within two seconds). Each frame Termpaper draws places the picture for where the window is as that frame is drawn, with nothing guessed ahead: on Windows the window's place is read in the frame itself, as the system moves it; on macOS it is the window server's latest, about every 8 ms in a drag; on KDE Plasma KWin's latest report. **Dragging a window shows the picture stuttering, or trailing the window slightly.** The system moves the window on the screen before Termpaper's page can draw again, so for a moment each step of a drag shows the picture where the window was, and the next frame puts it back. Once the window stops, the picture is exact; a snap, a maximize or a jump is drawn where it lands, never carried past it. A native fix, drawing the picture with the window as the system moves it, is planned. Screen space is off by default. Off, each window shows the whole picture in its own space, as before. A wallpaper used as the image, with a lowered **Window opacity**, lines up with the desktop's own where the desktop spreads one picture the same way: Windows' *Span* across monitors, or one monitor with *Fill*. macOS gives each display its own wallpaper, and most Linux desktops scale it per monitor, so there it lines up on one monitor at most.

- **Monitors of different scales.** On Windows the picture is laid out in the desktop's pixels, as Windows lays the monitors out side by side, so it runs on unbroken from a 150% monitor to a 100% one. On macOS it is laid out in points, as macOS lays out its displays. A webpage is laid out alike in every window (at the primary monitor's scale on Windows) and scaled to each window's monitor, so its text and lines meet across monitors too. Its text and drawings are sharp on every monitor; its images, videos and canvases are scaled as pictures, so on a monitor of another scale than the primary one they are a little soft.
- **A webpage in screen space** is laid out at the whole desktop's size in each window that shows it, which only draws the part under its panes. Termpaper tells the page which part that is (a `part` message to it: `{ termpaperBackground: 'part', part: { x, y, w, h } }` in the page's CSS px, or `null` for all of it), and the installed pages draw only that part, at one to one by their quality, with a margin of 24 px for what bleeds over its edge; the shared seed 413 and the time make the parts line up across windows. A page of your own that sizes a canvas or a video to its viewport has one the desktop's size in every window: on a large desktop with several windows, prefer a light page, or draw only the part. A page is laid out at most 8192 px a side and 16 million px in all; a larger desktop lays it out at a larger unit, scaled up alike in every window. Its pausing and its network access are as for any background page.
- **Wayland.** Wayland tells no app where its windows are. On KDE Plasma, Termpaper asks KWin to report each window's place as it changes (a small KWin script per window, `termpaper-watch-<process>-<window>`, over the session bus). It is unloaded when Screen space goes off, the window closes or Termpaper quits; it unloads itself when its window goes however Termpaper ended; and a Termpaper that starts unloads any an ended one left (they are listed in the session's runtime folder, `termpaper-kwin-watches`). Should KWin not report a window's place, Settings says so under Screen space, and that window's background stays in the window. Elsewhere on Wayland, Screen space is grayed out in Settings, with why, and the background stays in each window. Under WSLg Termpaper runs as an X11 client, where Screen space works.

---

## Sessions, Presets, Templates and Config Files

### The Launch Window

When Termpaper starts, its first window shows the launch window (unless **Show launch window at start** is off; never for `--shell`, a `termpaper -w` / `-W` window, or a second launch while Termpaper runs):

- **New Window**, then a button for each shell, by name: the window opens with one pane in that shell. **Escape** is the **Default shell**'s button. **Restore Last State** has the keyboard when there is a last state (so Enter restores it), else the Default shell's button; **Tab** moves between the buttons.
- **Window Sets**: your [window sets](#window-sets), the one loaded most recently first, in columns of up to eight read down, then across. Click one to load it. **Load...** after them opens the system's file dialog in the window sets' folder, to load a set's file; a set's file picked from another folder is shown first: how many windows and panes it opens, then, once each, the programs it starts (one that is not an installed shell is marked), the commands it runs, the commands it types at a prompt, and its folders, every one shown plain (no hidden or reordering characters) and cut if long. Only **Yes** copies it into the folder (as `<name> 2` if its name is taken) and loads it. A file that is not a window set says so under the sets.
- **Restore Last State** brings back every window the last run left, window set windows included (grayed out when there are none): their positions and sizes, tabs, splits and split sizes, each pane's shell, folder and settings, its history, and its last command.
- **Show this window at start**: the setting of the same name.

Each pane comes back in its starting folder (Pane Settings) if it has one, else in the folder it last reported, runs its initial command if it has one, and shows its saved history (the scrollback lines it kept in memory, up to 10,000, with colors; the older lines it kept on disk come back as you scroll up) above a dim **── restored ──** line. The last command sent from its prompt is then typed at the new prompt, without Enter: press Enter to run it again, or Ctrl+C to drop it. A pane with an initial command types it only at the prompt after the initial command has run: once the shell has marked the initial command's start and end and then its next prompt (OSC 133: Termpaper's own prompt hook gives bash, zsh and PowerShell the marks, a shell integration may too); without those marks (cmd.exe) it is not typed. The last command is the one the pane's shell last added to its history, as it reports it at its next prompt (bash, zsh and PowerShell do, through Termpaper's prompt hook; cmd.exe has none, so a cmd.exe pane has no last command): never what a program it runs reads (vim, less, a REPL, a password prompt), and never a line typed with a leading space where the shell keeps those out of its history (bash's `HISTCONTROL=ignorespace`, zsh always, PowerShell always). No saved command is ever sent with a control or Unicode format character: a command from a file is typed as plain text, and only an initial command is run with Enter. A window whose page reloads (after a crash of its renderer) comes back as it was saved. On KDE Plasma under Wayland, where no app may place its own windows, a restored window asks KWin to put it where it was saved (through KWin's scripting, over the session bus; its title holds a token for that moment). Elsewhere on Wayland a restored window goes where the compositor puts it. Under WSLg, Termpaper runs as an X11 client so that its windows can be placed (unless you set `GDK_BACKEND`). Running programs can't survive a restart, so only their output comes back; content from programs is not restored.

No saved window is deleted before you choose something in the launch window. The last state is the last run's windows: closing a window keeps it (closing its last tab discards it); the windows open when Termpaper quit come back, or, after a crash, the ones still open. Windows the last run closed while it ran on are discarded at the next start, and so are the windows of earlier runs: a start that opens a new window or a set instead of the last state makes those windows the last state for the next one.

When Termpaper quits, each pane's shell ends, and the programs running in it go as they do when a pane closes; a program started from a pane that has a window of its own (an editor, a browser) runs on. On Windows, if Termpaper crashes or is ended (Task Manager, `taskkill`), every pane's shell and console host end with it, and so does every program started in a pane, one with a window of its own included: nothing is left running without a window. (A restart that keeps the shells, an update's, is neither: the shells run on in the new Termpaper.)

### After an Update

An update that closes Termpaper brings every window back at once, with no launch window: Settings > Updates' **Install and restart** (every platform), the Windows installers run over a running Termpaper (the per-user installer and the MSI), and **Restart** after a `.deb` or `.rpm` upgrade or a newer app dragged into Applications. Before it closes, each window saves itself as it is: its position and size, tabs, splits and split sizes, tab titles, each pane's shell, folder and settings, its history and its last command. A window in a set comes back as it was, still in its set, even with the set's **Auto-update** off (the set's file stays as it was saved), and so does a free window, a `termpaper -w` window included. Only the start right after the update does this: the next one shows the launch window as usual.

### Window Sets

A window set is a group of windows saved together under a name, loaded together later. The **window sets** button (three windows, left of the gear) opens the window set manager: your sets in a list that scrolls, the one this window is in selected. **New**, **Update** and **Auto-update** are above it.

- **New** lists the windows open now, each with a box (all checked), with a box above them all to check all or none, and a name: a new one each time (a word for a window and a number, `casement 3`), which you can change (letters, digits, spaces, `-` and `_`). **Create** saves the windows checked as a new set; each knows it is in the set from then on. **Cancel** (or Escape) goes back.
- **Update** saves the selected set's windows open now to its file: their positions and sizes, tabs, splits, each pane's shell, folder and settings, its history and its last command. A window of the set closed since keeps what was saved of it.
- **Auto-update** (on for a new set) saves every change to a window of the set as it happens, within a few seconds. Off, only **Update** does.
- Click a set to select it; double-click it (or press Enter) to load it: the set's windows open now come to the front, and the others (closed since, or never opened this run) open as they were saved. A set loaded twice opens no window twice; a window of it you closed comes back at the next load.
- A set's **X**, shown while the mouse is over it (or press Delete), asks first, then deletes the set. Its windows open now stay open, as free windows.

A window that is not in a set saves its whole layout to the last state as it changes. A window in a set saves only its history and last commands there: its last state is its set's layout, as saved at the last **Update**, or as it changed with **Auto-update** on. If its set is gone, it comes back as it was, a free window.

A window set's file holds its windows' history (what their panes showed) and last commands: think before you pass one on. Set files and session files are read carefully: keys this version does not know are ignored, values of the wrong type or size are not used, and commands and titles lose any control or format character. A file that cannot be read at all (damaged, or of a later version) is never deleted: a session file is set aside as `<name>.json.unreadable`, a set's file stays where it is, and its windows stay in the set.

### Presets

**Save Window as Preset…** in a pane's menu (Shift+right click) asks for a name (letters, digits, spaces, `-` and `_`) and saves the window's tabs, splits, shells, starting folders, initial commands and size. Saving under an existing name asks you to press Enter again to replace it. Presets are listed under the shells in the **[+]** (new window) dropdown; choosing one opens a new window built from it, and the **×** beside it deletes it.

### Tab Templates

**Save Tab as Template…** in a pane's menu (Shift+right click) saves the tab that pane is in (its splits, split sizes, shells, starting folders, initial commands and which pane has focus) under a name, with the same naming rules as presets. Templates are listed under the shells in both dropdowns: from **+** a template adds a new tab to this window, and from **[+]** it opens a new window holding that tab. The **×** beside a template deletes it.

### Pane Ids

Every pane has a stable id, kept across restarts and when its tab moves to another window. Its shell sees it as the environment variable `TERMPAPER_PANE_ID`, so a program can tell it is running in the same pane as before. It also sees `TERMPAPER_WINDOW` (the window it was made in, which `termpaper -w` opens its window next to), and what Termpaper says of its terminal: `COLORTERM=truecolor`, `TERM_PROGRAM=Termpaper` and, off Windows, `TERM=xterm-256color`. It never inherits another terminal's own variables (`TMUX`, `KITTY_*`, `WT_SESSION` and the like) from whatever started Termpaper. `termpaper -w` / `-W`, which open a window running a command from any shell, are described in [command-line.md](command-line.md).

### Config Files

Everything is kept in the app data folder (`%APPDATA%\com.termpaper.app` on Windows):

| File | Holds |
|------|-------|
| `settings.json` | The Settings panel's values |
| `presets/<name>.json` | One saved preset |
| `templates/<name>.json` | One saved tab template |
| `session/<window id>.json` | A window's layout from the last session |
| `session/<window id>.scrollback.json` | That window's pane history (the lines each pane kept in memory) |
| `spill/<pane id>.jsonl` | A pane's older scrollback, past the lines kept in memory (deleted when the pane closes) |
| `window-sets/<name>.json` | One window set: its windows' layouts, history and last commands |
| `shells.json` | Your own shells ([shells files](#shells-files)), unless Settings' **Shells file** names another |

The files are written with sorted keys and fixed indentation, so the same state always gives the same text and they diff and merge cleanly. `settings.json`, presets, templates and window sets can be edited by hand: open windows pick up a saved change within a second. A `settings.json` that doesn't parse is ignored until it does.

### Shells files

The shells Termpaper offers (in **+** and **[+]**, the launch window, a split's shell list, Pane Settings' **Shell** and Settings' **Default shell**) come from two files:

- **Termpaper's own**, installed with it for the platform (its resources' `shells/shells.json`). On Windows: PowerShell 7 (`pwsh.exe`), Windows PowerShell, Command Prompt and Bash (Windows' own `bash.exe`, which starts WSL, or Git Bash's, whichever is first on PATH); on Linux and macOS: Bash, Zsh and Fish. Each is offered only when it is installed.
- **Yours**: `shells.json` in the config folder, or the file Settings' **Shells file** names: a full path (a shared folder's, so a team can keep one file in one place), `~/...`, or a path relative to the config folder. To share your shells, copy the file, or point everyone's **Shells file** at it.

Your file adds shells and changes or hides Termpaper's, by id. It is JSON, like `settings.json` (no comments; a `"//"` key can hold a note):

```json
{
  "shells": [
    { "id": "wsl-ubuntu", "name": "Ubuntu", "command": "wsl.exe", "args": ["-d", "Ubuntu"], "platforms": ["windows"] },
    { "id": "git-bash", "name": "Git Bash", "command": "C:\\Program Files\\Git\\bin\\bash.exe", "args": ["-l"] },
    { "id": "nu", "name": "Nushell", "command": "nu", "cwd": "~/code", "env": { "NU_THEME": "dark" } },
    { "id": "cmd", "hidden": true },
    { "id": "pwsh", "args": ["-NoLogo"], "order": -1 }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `id` | Required: letters, digits, `.`, `_` and `-`. An id Termpaper's file has changes that shell (only the fields you give); a new one adds a shell. |
| `name` | Its name in the lists (the id if left out). |
| `command` | The program: a name looked for on PATH, or a path (`~/` is your home folder). |
| `args` | Its arguments, a list of text. |
| `cwd` | The folder a new pane in it starts in (a restored pane, or a split, keeps its own). |
| `env` | Variables set for it. |
| `platforms` | `windows`, `linux`, `macos`: offered only on these, so one file serves every computer. |
| `onlyIfFound` | Offered only when its command is found (true unless set to false). |
| `fullPath` | Offered by the full path its command is found at on PATH. |
| `hidden` | Not offered: `{ "id": "cmd", "hidden": true }` hides Command Prompt. |
| `order` | Shells are listed by it (0 if left out), in the files' order among equals: `-1` puts one first. The first is the **Default** shell. |
| `icon` | Its icon: an `.svg` or `.png` file (256 KB at most), its path relative to the shells file that names it (`icons/ubuntu.svg` beside your `shells.json`), or a full one. Shown in the shell's tabs, before its name in **+** and **[+]**, the launch window, a split's and Pane Settings' shell list, and beside Settings' **Default shell**. A shell without one, or whose icon cannot be used, shows one Termpaper makes from its name (see below). |

**Icons made from a shell's name.** Termpaper ships no icon files: the first time a shell is listed with no icon of its own, Termpaper makes one and saves it in the config folder's `shell-icons` folder, named for the shell (`shell-icons/windows-powershell.svg`). Its own shells and some common others get their own glyph and colors: a prompt for PowerShell (dark blue) and Windows PowerShell (lighter blue), `C:\` for Command Prompt, `$` for Bash, `%` for Zsh, a fish for Fish, a branch for Git Bash, and marks of their own for Ubuntu, Debian, WSL, Nushell, Elvish, xonsh, SSH, Python and Node. Any other shell gets its name's first letter on a color, with a border, both picked from its name, so the same name always looks the same. The file is used as it is from then on, so you can edit it; delete it and it is made again. An `icon` in a shells file always wins.

**Recipe shells.** A shells file may also have `recipeShells`, beside `shells`: each name a [recipe](#recipes-experimental)'s code block may give, and the programs it stands for (`"pwsh": ["pwsh", "powershell"]`). Yours replace Termpaper's by name; see [Recipes](#recipes-experimental).

A change to the file applies at once: the lists show it within a second. An icon that is missing, too big, or not an `.svg` or `.png` is one of the file's problems, and the shell shows the icon made from its name instead. A file that cannot be read adds nothing (Termpaper's shells are offered as they are), and a shell in it that cannot be taken is left out: **+** and **[+]** then say "Shells file has problems (see Settings)" under the shells, Settings lists the problems under **Shells file**, and the log has them. Panes, window sets and Settings keep a shell as its program (`cmd.exe`), or, for one with arguments, a folder or variables, its program and id (`wsl.exe#wsl-ubuntu`); such a pane whose shell has gone from the file starts its program alone.

---

## Keyboard Shortcuts

Everything in Termpaper can be done from the keyboard. **Tab** and **Shift+Tab** move through Settings, Pane Settings, the launch window, Window Sets and every dialog; the arrows move in lists, menus and sliders; **Enter** or **Space** chooses; **Escape** backs out of a menu, a question, Pane Settings, Settings or a dialog. The keys that open Settings, Pane Settings and Window Sets only open them; **Escape** alone closes them. Wherever the keyboard is, a blue ring shows it.

The keys below are the defaults. Each of Termpaper's own keys can be changed in **Settings > Keyboard** (below).

### Global

These shortcuts work wherever the keyboard is: a pane, a page in it, the tab strip, Settings.

| Shortcut | Action |
|----------|--------|
| `Ctrl+,` (Mac: `Cmd+,`) | Open Settings (open already: its search takes the keyboard) |
| `Ctrl+Shift+,` (Mac: `Cmd+Shift+,`) | Open the focused pane's Pane Settings (open already: they take the keyboard) |
| `Ctrl+Shift+O` (Mac: `Cmd+Shift+O`) | Open Window Sets |
| `Escape` | Close Settings, Pane Settings or Window Sets (after a field's menu, a key question or the search's text, which it closes or clears first) |
| `Ctrl+Shift+T` (Mac: `Cmd+T`) | New tab in the default shell |
| `Ctrl+Shift+W` (Mac: `Cmd+W`) | Close the tab |
| `Ctrl+Tab`, `Ctrl+Shift+Tab` | Next tab, previous tab |
| `Ctrl+Shift+N` (Mac: `Cmd+N`) | New window in the default shell |
| `Alt+F11` | Toggle maximize / restore |

### Settings > Experimental

Between **Updates** and **About Termpaper**, **Experimental** lists features still being built, each with a checkbox, all off at first: **Command blocks**, **Recipes**, **Hints**, **SSH hosts** and **Themes**. A change takes effect when Termpaper next starts. They are saved in settings.json under `experimental`. A feature that is off is absent: none of its menu items, keys or settings show.

#### Command blocks (experimental)

With **Command blocks** on, each command the shell marks (its prompt marks, OSC 133: Termpaper's own prompt hook in bash, zsh and PowerShell, or the shell's own integration) is a block. A mark on the edges of the first cell of the command's row shows how it ended: green when it succeeded, red when it failed, gray when the shell did not say. It is drawn on the cell's edges, never over the character, so it shows at 0 px terminal padding too: a dotted corner (the cell's top and left edges) while the output shows, a solid bracket (its top, left and bottom edges) while it is folded. Hovering the mark shows the command, its folder, how long it took and its exit status. Clicking it folds the command's output to its command line, or unfolds it; right-clicking it opens the pane menu for that block. Only the output that has scrolled up off the screen folds, so the screen never moves under a program: a command whose output is all still on screen says so in the pane's strip instead. A fold comes undone when the pane's width changes or its scrollback is cleared. Folded rows stay in the buffer: copying and saving still have them. The pane menu offers **Copy Command Output**, **Copy Command** and **Fold Command Output** for the block under the click (else the latest). **Ctrl+Shift+↑** and **Ctrl+Shift+↓** (**Cmd+↑** and **Cmd+↓** on the Mac) jump to the previous and next block; copying and folding by key can be bound in Settings > Keyboard. A pane's blocks are saved with its history and come back with it. cmd.exe, and a shell over ssh without Termpaper's hook, have none.

#### Recipes (experimental)

With **Recipes** on, the pane menu has **Recipes**: saved commands and workflows, each a markdown file in the `recipes` folder of Termpaper's data folder (beside `settings.json`). The menu lists only the recipes that have steps for the pane's shell. The first time recipes are listed, a few starting recipes for your platform are written into the folder (git, ssh keys, ports in use, disk use, processes); delete or change them as you like, they are not written again.

A recipe is ordinary markdown, so it reads as documentation outside Termpaper too:

- its first `#` heading is its title, and the text before its first step its description;
- each fenced code block is a step, run in the order written. The fence names the shells it is for, a comma-separated list after the backticks: ` ```sh `, ` ```pwsh,cmd `. A pane uses only the steps for its own shell;
- `{{name}}` in a step is a value the recipe asks for, and `{{name:default}}` one with a default. The form asks only for the values of the steps it shows.

For example, `recipes/Deploy.md`:

````markdown
# Deploy a branch

Switches to a branch and deploys it.

```sh
git switch {{branch}}
make deploy ENV={{env:staging}}
```

```pwsh,cmd
git switch {{branch}}
.\deploy.ps1 -Env {{env:staging}}
```
````

In a bash, zsh or ssh pane, Deploy asks for `branch` and `env` and runs the `sh` step; in PowerShell or Command Prompt, the `pwsh,cmd` one. A code block with no name after its backticks is no step, nor one whose names stand for no shell you run (` ```text `).

**Which shells a name stands for.** `sh`, `pwsh` and `cmd` are recipe shells: names for a list of programs, set in the shells files as `recipeShells` (see [Shells files](#shells-files)). Termpaper's own file sets:

| Name | Programs |
|------|----------|
| `sh` | `sh`, `bash`, `zsh`, `dash`, `ksh`, `mksh`, `ash`, `fish`, `wsl`, `ssh` |
| `pwsh` | `pwsh`, `powershell` |
| `cmd` | `cmd` |

A program is its file's name, without the folder or `.exe`: `C:\Program Files\Git\bin\bash.exe` is `bash`. Define your own recipe shells, or change these, in your `shells.json`; yours replace Termpaper's of the same name. A name that is no recipe shell stands for the program of that name, so ` ```nu ` is for Nushell panes alone:

```json
{
  "recipeShells": {
    "sh": ["bash", "zsh", "wsl"],
    "posix": ["bash", "zsh", "dash", "ssh"],
    "nushell": ["nu"]
  },
  "shells": []
}
```

Here `sh` steps no longer run in fish or ssh panes, ` ```posix ` steps run in bash, zsh, dash and ssh panes, and ` ```nushell ` ones in Nushell.

**Running one.** Choosing a recipe shows its form over the pane: a field for each value, and the steps as they will be typed. **Run** types each line at the prompt with Enter and waits for it to end before the next, stopping at the first that fails (only where the shell marks its prompts; elsewhere Run is off). **Type** puts the first line at the prompt without Enter. A recipe never runs by itself: not at a start, from a link, or from a program. With Command blocks on too, a block's menu has **Save as Recipe…**, which saves its command as a step for the pane's recipe shell (` ```sh ` in bash), where you can write `{{name}}` for a value to ask each time.

### Settings > Keyboard

Settings' **Keyboard** section has **Key bindings**, closed at first (click it, or press Enter on it, to open it; a search opens it to show what it finds). It lists each of Termpaper's own actions with its list of keys, none, one or more: opening Settings, Pane Settings and Window Sets, the pane menu, the font size keys, copy and paste, selecting with the keyboard, tabs and windows, maximizing, splitting, closing, moving between and growing panes. Each is shown as

```
<action> [↺] [+]
   [−] <key>
   ...
```

- **+** takes the next key you press (with its modifiers) and adds it to the action's keys; **Escape** leaves them as they were.
- **−** removes that key. An action with no keys left shows None.
- **↺** puts the action's default keys back, once you confirm. **Reset all keys** puts every action back, once you confirm.
- A key another of Termpaper's actions already has is a clash: Settings names that action and offers to remove it there and add it here; a key does one thing, so either it moves or nothing changes.
- A key programs commonly use (Ctrl+D, Ctrl+R, Ctrl+W, Tab, the arrows, a key that types a character, a function key, ...) asks first, saying what programs do with it: once kept, no program in a pane gets that key.

The defaults are each platform's: Paste's are Ctrl+V and Ctrl+Shift+V on Windows, Ctrl+Shift+V on Linux, and Cmd+V and Ctrl+Shift+V on macOS. The lists you change are saved in `settings.json` as `keyBindingLists` (only the actions whose keys differ from the defaults; an empty list for one with no keys). Keys changed in a Termpaper from before the lists (saved as `keyBindings`), and its **Ctrl+V pastes** setting, are not read: those keys are back at the defaults. While an action keeps its defaults, they work as they always have (the number pad's + makes the font bigger, Shift+Alt with two opposite arrows splits); once changed, only the keys in its list do. A page in a pane with the keyboard leaves Termpaper's keys to it, except copy, paste, the font size keys and selecting, which a page keeps for its own fields.

---

### Terminal Focused

Standard terminal input is active. The following shortcuts are intercepted before reaching the shell.

#### Hints (experimental)

With **Hints** on in Settings > Experimental (it applies at the next start), **Ctrl+Shift+Space** (Shift+Cmd+Space on the Mac; change it in Settings > Keyboard) labels what the pane shows with one or two letters: URLs, email addresses, paths (absolute, from `~`, or relative to the pane's folder; a drive is one letter standing alone, `C:\x` or `C:/x`, so `Fux:/mnt` is no drive), `file:line[:col]`, git hashes and IP addresses. Type a label to act on its match:

- a URL or an email opens as a Ctrl+click on it would, asked about or refused the same way;
- a path opens as a file link, except an image or a short text file (Markdown included), which shows in a panel over the pane (Escape or a click closes it);
- `file:line` opens in your editor when `hintsEditorUrl` in settings.json names one (for example `vscode://file/{file}:{line}:{col}`), otherwise as its path;
- a hash or an IP address is copied.

Hold Shift with the label to copy any match instead. Escape, or a key that is no label, leaves without acting. Add patterns of your own in settings.json as `hintPatterns`, each `{ "pattern": "<regular expression>", "action": "open" | "copy" | "editor" | "preview" }`; they are matched before the built-in ones.

#### SSH hosts (experimental)

With **SSH hosts** on in Settings > Experimental (it applies at the next start), the hosts your `~/.ssh/config` names on its `Host` lines (patterns with `*`, `?` or `!` left out; `Include` is not followed) are listed as shells under an **SSH** heading, in the launch window and the shell pickers. Each starts `ssh <host>` in the pane; it is offered only where `ssh` is on your PATH. Hide one, or change it, in your shells file by its id, `ssh-<host>`.

- **Prompt marks over ssh.** A host's first pane asks whether to show command blocks and prompt marks there. Yes sends Termpaper's bash prompt hook as the remote command at login (`exec bash -l` with it in `PROMPT_COMMAND`); nothing is written on the host. The answer is kept in your shells file as `sshMarks` and applies from the next connection; change it in Pane Settings (Prompt marks over ssh). It needs bash on the host.
- **A tmux session per pane.** Pane Settings' tmux session per pane (`sshTmux` in the shells file) starts the host in `tmux new -A -s termpaper-<pane id>`, so a reconnect attaches the same session again.
- **Reconnect.** When ssh exits with 255 (the connection failed or dropped), the pane offers **Reconnect**, which starts the same host again in the same pane.

#### Themes (experimental)

With **Themes** on in Settings > Experimental (it applies at the next start), Settings has a **Themes** section between Window and Startup:

- **Save look as theme** saves the look settings by name as `themes/<name>.json` in the config folder: the color scheme and its overrides, font and size, terminal padding, cursors, window opacity and chrome color, background, and the tab look.
- **Themes** lists them; **Apply** sets a theme's look in your settings and leaves every other setting as it is; **Delete** removes its file.

In a pane's menu, **Pane Theme** draws that pane with a theme (its colors, font, cursor and padding), and **Window Theme** sets one for every pane in the window and the panes opened in it after. Window's Settings goes back to the window's own look. A pane's theme is saved with it in sessions and window sets.

#### Find

**Ctrl+Shift+F** (Mac: **Cmd+F**) opens a find bar over the pane's top right, holding the selection if one line is selected. It finds text in the whole scrollback, the lines on disk included, newest first: **Enter** or **↑** goes to the next older match, **Shift+Enter** or **↓** to the next newer one, and the match is selected and scrolled to. **Aa** matches case. A match more than 20,000 lines above the lines in memory is counted, and the bar says how far up it is. **Escape** closes it and gives the pane its keyboard back.

#### Scrolling

| Shortcut | Action |
|----------|--------|
| `Shift+PageUp`, `Shift+PageDown` | Scroll the pane a page up or down |
| `Shift+Home` | Scroll to the top of the scrollback, the lines on disk included (as far as the 20,000 lines above those in memory that scrolling reaches) |
| `Shift+End` | Scroll to the bottom |

Shift+Home and Shift+End can be changed in Settings > Keyboard. On a full-screen program's screen (vim, less), which has no scrollback, they are the program's.

#### Clipboard

| Shortcut | Action |
|----------|--------|
| `Ctrl+Shift+C`, `Ctrl+Insert` | Copy the selection (macOS: `Cmd+C`) |
| `Ctrl+C` | Copy the selection if text is selected (it clears it); otherwise sends interrupt to shell. On macOS always the shell's |
| `Ctrl+Shift+V` | Paste (macOS: `Cmd+V` and `Ctrl+Shift+V`) |
| `Ctrl+V` | Paste on Windows; sent to the shell on Linux and macOS (Settings > Keyboard: Paste's keys) |
| `Cmd+A` | macOS: select all of the pane |

#### Enter Selection Cursor Mode

| Shortcut | Action |
|----------|--------|
| `` Alt+` `` | Enter selection cursor mode (see [Selection Cursor Mode](#selection-cursor-mode)) |

#### Split Pane Navigation

Navigate focus between panes using **Alt + Arrow Keys**.

| Shortcut | Action |
|----------|--------|
| `Alt+Left` | Focus pane to the left |
| `Alt+Right` | Focus pane to the right |
| `Alt+Up` | Focus pane above, or focus the bottom-most iframe in the current pane |
| `Alt+Down` | Focus pane below |

If there is no neighbor pane in the given direction, `Alt+Up` enters [Tab Focus Mode](#tab-focus-mode).

#### Split Pane Resize

Resize the focused pane using **Alt + Shift + Arrow Keys**. Each press adjusts the divider by 5%.

| Shortcut | Action |
|----------|--------|
| `Alt+Shift+Left` | Grow pane to the left |
| `Alt+Shift+Right` | Grow pane to the right |
| `Alt+Shift+Up` | Grow pane upward |
| `Alt+Shift+Down` | Grow pane downward |

#### Split Pane Chords

Hold two opposing arrow keys simultaneously with **Alt + Shift** to create a split.

| Chord | Action |
|-------|--------|
| `Alt+Shift+Left` + `Alt+Shift+Right` | Split vertically (side-by-side) |
| `Alt+Shift+Up` + `Alt+Shift+Down` | Split horizontally (top/bottom) |

#### Split Pane Management

| Shortcut | Action |
|----------|--------|
| `Alt+Shift+Delete` | Remove the focused pane (closes the tab if it is the last pane) |
| Menu key, or `Shift+F10` (Windows and Linux) | Open the [pane menu](#pane-menu) of the focused pane, with the keyboard in it |

#### Font Size

Each pane has its own zoom, in points from the **Font size** in Settings. The keys act on the focused pane; Ctrl+wheel zooms the pane under the pointer. A pane torn off into another window keeps its zoom, and its mini split follows it. On macOS the keys take Cmd instead of Ctrl, as Mac terminals do, so the Ctrl keys stay the program's (Ctrl+wheel stays Ctrl's).

| Shortcut | Action |
|----------|--------|
| `Ctrl+=` or `Ctrl++` (Shift or not, the number pad's `+` too); `Cmd+=` on macOS | Font a point bigger |
| `Ctrl+-` (the number pad's `-` too); `Cmd+-` on macOS | Font a point smaller |
| `Ctrl+0`; `Cmd+0` on macOS | Back to the Settings font size |
| `Ctrl+wheel` | Font a point bigger (up) or smaller (down), a point a notch |

Ctrl+wheel goes by how far the wheel turns, not by how many events it sends: a wheel with smooth or high-resolution scrolling, or a touchpad, sends a notch as many small turns, and they still make one point. It takes at most a point every 50 ms, so a spinning wheel's or a touchpad's momentum does not run on. With Settings' **Detailed log** on, each Ctrl+wheel gesture is written to `termpaper.log` (`Ctrl+wheel gesture: ...`, its turns' deltaY and times). The font size is kept between 6 and 48 points. The keys are never sent to the program, whatever keyboard mode it asked for; a picture that takes keys is offered them first and may keep them. With no keyboard mode a terminal sends nothing for Ctrl+=, Ctrl+- or Ctrl+0, so nothing is lost, and Ctrl+_ (Shift+-) stays the program's. Under a mode that reports them (win32-input-mode for console programs on Windows, kitty or modifyOtherKeys elsewhere) programs no longer get them: emacs's `C--` and `C-0`, Neovim's `<C-->`, `<C-=>` and `<C-0>` mappings. On French AZERTY `-` is on the 6 key, whose Ctrl+6 types Ctrl+^ (vim's alternate file): it stays the program's, and the number pad's `-` makes the font smaller there. On macOS none of this applies: the keys are Cmd's.

---

### Selection Cursor Mode

Enter this mode with `` Alt+` `` while a terminal is focused. A yellow cursor box appears that can be moved independently of the shell cursor. All keys in this mode work **without** the Alt modifier.

#### Navigation

| Shortcut | Action |
|----------|--------|
| `Arrow Keys` | Move cursor by one cell |
| `PageUp` / `PageDown` | Move cursor by one page |
| `Home` | Jump to start of line |
| `End` | Jump to end of line |
| `Ctrl+Home` | Jump to start of scrollback |
| `Ctrl+End` | Jump to end of scrollback |

#### Selection

| Shortcut | Action |
|----------|--------|
| `Shift+Arrow Keys` | Linear text selection from cursor |
| `Ctrl+Shift+Arrow Keys` | Rectangle (column) selection from cursor |

#### Actions

| Shortcut | Action |
|----------|--------|
| `Ctrl+C` | Copy selected text to clipboard |
| `Escape` | Exit selection cursor mode |

---

### Tab Focus Mode

This mode is entered when `Alt+Up` is pressed from the top-most pane (edge navigation). The tab bar receives keyboard focus, shown by an outline on the focused tab (and on **+** or **[+]** when the arrows reach them): by default a solid line in the logo's lighter orange, #FF7659. Settings > Tabs' **Focus outline style** (Dotted, Dashed or Solid) and **Focus outline color** (the tab font color, or a custom color picked below it) change it in every window at once. The plain arrows work in it as Alt's do, and `Escape` leaves it as `Alt+Down` does.

#### Tab Navigation

| Shortcut | Action |
|----------|--------|
| `Alt+Left` | Switch to previous tab |
| `Alt+Right` | Switch to next tab (or focus the **+** button from the last tab) |
| `Alt+Down` | Exit tab focus mode, return focus to terminal |

#### New Tab Button Focused

When the **+** button has focus (dotted outline on the button):

| Shortcut | Action |
|----------|--------|
| `Alt+Left` | Return focus to last tab |
| `Enter` | Open the shell dropdown |

#### Dropdown Open

When the new-tab dropdown is open, arrow keys work **without** Alt:

| Shortcut | Action |
|----------|--------|
| `Up` / `Down` | Navigate dropdown items |
| `Enter` | Create tab with selected shell |
| `Escape` | Close dropdown |

---

### Iframe Focused

When an iframe has the keyboard (a picture with modal focus, clicked or reached with Alt+Up), navigation keys are forwarded to the parent window. A first-focus picture never has the keyboard: these keys are always the terminal's own while you type over it.

| Shortcut | Action |
|----------|--------|
| `Alt+Up` | Focus iframe above, or navigate to pane above |
| `Alt+Down` | Focus iframe below, or focus the terminal |
| `Alt+Left` | Navigate to pane on the left |
| `Alt+Right` | Navigate to pane on the right |
| `Alt+Shift+Arrow Keys` | Resize the containing pane |
| `Alt+F11` | Toggle maximize / restore (forwarded to window) |
