# Manual steps: audit

Status: a record of the audit at 12b2fd7. The check lists have moved on since: they now hold 52 manual steps, and command-history's `own-shell` is gone. Every other step named below still exists, except those the table says were removed or replaced.

Every step with `"kind": "manual"` in `harness/checks/*.json` as of 12b2fd7 (60), sorted into three classes:

- **a**: automatable with the methods the harness already had.
- **b**: automatable once the harness could do more: keys and the mouse through the system's input path
  (`os.key`, `os.type`, `os.mouse`: src-tauri/src/os_input.rs), a window minimized for real
  (`window.minimizeQuietly`), Termpaper's CPU (`harness.cpu`), a page's box for the mouse (`onText`, `onPage`),
  whether the engine zoomed the page (`pane.input`'s `pageZoomed`), Claude Code found where its installer put it
  (`app.which`'s `orHome`).
- **c**: truly manual: a person must judge how something looks or feels, or it needs an OS permission prompt, a
  system dialog or setting that takes the desktop, or a real external app the harness cannot drive.

Where a step was split, its checkable part became an automatic step and what is left asks only the look or feel
question. Steps another branch owns are left as they were.

Before: 60 manual steps. After: 45, of which 10 are owned by other branches (unchanged) and 35 are this audit's
class c (most of them now one- or two-sentence look or feel questions, seven of them what is left of a split
step). 21 automatic steps replace or split off from manual ones, and a new check, `os-input` (5 steps), shows the
system input path reaches the page on each platform.

## System input: what reaches the page, and where

All of it unfocused: no window took the desktop's focus in any of these runs (`--auto-only`).

| Platform | Path | What was seen to reach the page |
|---|---|---|
| Windows 11 (WebView2) | `PostMessage` of WM_KEYDOWN/WM_SYSKEYDOWN/WM_KEYUP and the mouse messages to WebView2's `Chrome_RenderWidgetHostHWND`; the modifiers set with `SetKeyboardState` on Termpaper's window thread, whose input queue the browser's thread shares (a cross-process child window's) | Typed text (the browser's own TranslateMessage makes the characters), Ctrl/Shift/Alt with a key (ConPTY's win32-input-mode records show them), the engine's accelerators (Ctrl+= does not zoom the page), Shift+F10 and the menu key, left and right clicks and Shift+right clicks, drags that select, the wheel with Ctrl, clicks on a program's pages. |
| WSL (WSLg) and native Linux (KDE Plasma, Wayland) | GDK key, button, motion and scroll events through `gtk_main_do_event` at the web view (as tests/webkitgtk_keys.rs does) | The same as Windows: os-input, font-keys, pane-gear, focus pass on both. Nothing goes through the display server: no Wayland client may send input to another (KWin allows none), and X11's XTest would move the user's own pointer and keyboard focus. So what the compositor itself does with a key is not covered, only GTK and WebKitGTK down. |
| macOS (the Mac test machine, WKWebView) | NSEvents made in the app and given to the window (`sendEvent:`); a key with Cmd first to the window's key equivalents, then the main menu's, as NSApplication routes one | Typed text, Shift/Option with Enter (Ctrl+Enter as Ctrl+J), Cmd+= through the menu's key equivalent (the font grows, the page does not zoom), Cmd+C/V/A, Ctrl+click as a right click and Ctrl+Shift+click for the menu, Option+Cmd+drag, clicks on a program's pages. Not the wheel (an NSEvent cannot be made for it; CGEvent's would go through the window server). A real click on a button gives it no keyboard in WebKit, so keyboard's `rebind-real` presses Change by the page there. `CGEventPostToPid` was not used: an app that is not active has no key window to take the event. |

## Found by the new steps

- Windows, Shift+Insert through the system (copy-paste `real-keys`): now and then the pane or Pane Settings' field
  did not get the check's clipboard text (four runs of five got it in the pane, one of three in the field). The
  step now puts the same text on the system clipboard too, as it does for Ctrl+V (which PSReadLine may paste
  itself), so it passes whichever pastes; whether the engine's own Shift+Insert paste races Termpaper's is open.
- Windows, pane-gear: after the check's synthetic right clicks (the `reader` and `prompt` steps' page events), a
  Shift+right click through the system was given to the program as well as opening the menu; in a new tab (a pane
  only system input had touched) it was right. The step runs in a new tab; the state the synthetic events leave is
  the likely cause (they send no pointerdown), not something a person can do.
- Claude Code asks whether to trust a folder it has not seen: under WSL (/mnt/d/...) and on the Mac (the harness
  clone) the checks folder is not trusted, so the Claude Code steps fail there by design, answering nothing.
  Trusting `harness/checks` in those clones once (by hand) lets them run; on Windows the repository is trusted.
- Windows, os-input under heavy load (a WSL cargo build beside it): twice the first keys after Termpaper's start
  reached nothing; three runs after, with the machine quiet, passed. os.key now picks the largest shown web view
  window and says how many it saw (`views`: always 1 so far).
- Under kitty flags 11, a paste key's own modifiers reach the program as their presses and releases (57441,
  57442): as a keyboard sends them, so the multi-line step allows them.

- Windows, full screen mode (full-screen `screen-top`): a maximized window's page starts above the screen in the
  system frame (its client keeps the top border hanging off the monitor), so the screen's top row was 8 px down
  the page and the 2 px top edge never under a real mouse: the bar never slid in. The page now has the overhang
  (`--tp-frame-hang`, frame.rs `hang`) and the edge reaches past it.
- Windows, os.mouse: a press makes the browser give its web view the keyboard focus, and the system activated the
  window, taking the desktop's foreground where nothing held it (seen with GetForegroundWindow while a run went).
  os.mouse now keeps its window from being activated meanwhile (WS_EX_NOACTIVATE) and says whether it has the
  foreground (`foreground`); the page then hears blurs at each press, which `ui.focusStandIn` holds off where a step
  needs the window's focus (tab-rejoin `os-drag`).
- Tab tear-off (tab-rejoin `os-drag`): with the strip scrolled, a torn-off tab's window was placed off by the
  scroll, the tab beside the pointer (src/tab-drag.ts anchor).

## The steps

| Step | Check | Class | Why | What replaced it |
|---|---|---|---|---|
| by-hand-settings | background-page | b, split | The missing page's reason, Load again, an address typed with Enter, and the rows trading places are all in the page | Auto `settings-page` (the address committed with a real Enter, `os.key`); manual look question kept |
| by-hand-paused | background-page | b | Pause is a frame count and a CPU reading | Auto `paused` (Windows): `window.minimizeQuietly`, `background.stats` draws nothing, `harness.cpu` under 5%, shown again draws |
| by-hand-website | background-page | b | The frame showing and clicks and typing reaching the pane are checkable | Auto `website`: `background.state`, no error in Settings, a real click and typing run echo (needs the internet) |
| by-hand-blend | background-page | c | How opacity, window opacity and Mica look over the page | Shortened to one question |
| by-hand-mini-split | background-page | c | The screen itself, not a capture (KDE's compositor) | Shortened to one question |
| the-look | bg-arrows | b, split | Tooltips, the keyboard (a real click, Tab, Enter, Space) are checkable | Auto `keys-and-added`; manual look question kept |
| real-folder | bg-arrows | a | The folder order is already automatic; a picture added is `harness.files` | Merged into auto `keys-and-added`; step removed |
| look | colors | c | Whether real Claude Code's colors look like they follow (the `redraw` steps check a program that draws as Claude Code does) | Shortened to one question |
| the-look | command-history | owned | Branch history-off | Unchanged |
| own-shell | command-history | owned | Branch history-off | Unchanged |
| real-keys | copy-paste | b | The keys through the engine | Auto `real-keys` (Windows, Linux): a real drag selects; Ctrl+Shift+C/V, Ctrl+C with a selection, Ctrl+Insert, Shift+Insert, Ctrl+V (Windows) through `os.key`; Pane Settings' field |
| real-keys-mac | copy-paste | b, split | Cmd keys are AppKit's key equivalents, reachable in the app | Auto `real-keys-mac`; manual `real-keys-mac-alert` (c: macOS's Allow Paste alert is a system prompt) |
| multi-line | copy-paste | b | The paste key through the engine, the question and its keyboard are checkable | Auto `multi-line` |
| mouse-selection | copy-paste | b | Drags and right clicks through the engine, the reader's reports | Auto `mouse-selection` |
| primary | copy-paste | c | Needs another program's primary selection; under Wayland (WSLg, KDE) only a client with the focus may set or read it | Unchanged |
| by-hand | focus | b | The same as the automatic steps, through the system's input path | Auto `by-hand`: keys, clicks, the wheel (off the Mac) and Ctrl+C through `os.key`, `os.mouse` (`onPage`) |
| real-keys | font-keys | b | Ctrl+= is an engine accelerator; its zoom shows in the device pixel ratio | Auto `real-keys`: `os.key`, Ctrl+wheel through `os.mouse`, `pageZoomed` false |
| real-keys-mac | font-keys | b | Cmd+= and the next key's release through AppKit | Auto `real-keys-mac` |
| real-mouse | full-screen | b, split (Windows) | The screen's top row and the bar's controls through the system's input path; a resting pointer cannot be posted (WebView2's TrackMouseEvent leaves at once while the real pointer is elsewhere) | Auto `screen-top` (Windows): the top row is the web view's and `#titlebar-reveal`'s (os.mouse `onMonitor`, `route`, `hits`), +, a tab, the gear and minimize used through `os.mouse`; manual kept on Linux and macOS |
| mac-full-screen | full-screen | owned | Branch mac-menubar | Unchanged |
| by-hand-look | gpu-backgrounds | c | How twenty pages look and move | Shortened |
| by-hand-sound | gpu-backgrounds | owned | Branch sound-compress | Unchanged |
| by-hand-mac-permission | gpu-backgrounds | owned | Branch sound-compress | Unchanged |
| by-hand-browse | gpu-backgrounds | c | The system's own file dialog takes the desktop's focus (the `browse` step checks where it opens) | Shortened |
| by-hand-cost | gpu-backgrounds | b, split | CPU is a number | Auto `cost`: `harness.cpu` per costly page under 60% of a core, minimized under 5% (Windows); manual `by-hand-cost` asks only whether typing feels quick |
| keyboard-settings-look | keyboard | owned | Branch settings-keynav | Unchanged |
| keyboard-rebind-look | keyboard | b, split | Change, the clash questions, a key taken and used, Reset all, search | Auto `rebind-real` (keys through `os.key`); manual look question kept |
| keyboard-everywhere | keyboard | owned | Branch settings-keynav | Unchanged |
| claude | keys | b | Claude Code runs in the pane; keys through `os.key`; its screen read | Auto `claude` (skipped where Claude Code is not installed) |
| win-layouts | keys | c | AltGr and dead keys need the system's keyboard layout switched, which by default is the whole desktop's (it would change the owner's typing) | Unchanged |
| by-hand | links | c | A real browser opening the link | Shortened |
| by-hand-buttons | maximize-buttons | c | Hover and press looks, Snap Layouts (system UI), display scale and monitors (system settings); the `clicks` steps check the commands | Shortened |
| page-content-look | page-content | a, split | The list's choices and the search are checkable | Auto `settings-row`; manual look question kept |
| real-right-click | pane-gear | b | A right click through the engine, the reader's reports, the menu | Auto `real-right-click` (also Shift+F10 and the menu key through `os.key`) |
| mac-ctrl-click | pane-gear | b | Ctrl+click and Ctrl+Shift+click through AppKit; Option+Cmd+drag | Auto `real-right-click` (Mac commands) and `mac-ctrl-click` |
| look | pane-gear | c | The gear's drawing and the slide | Shortened (its keyboard half is in `real-right-click`) |
| the-look | pane-overrides | c | How the panes' backgrounds look | Shortened |
| torn-off | pane-overrides | owned | Branch tab-rejoin | Unchanged |
| real-drag | tab-rejoin | b (Windows) | A drag's press, moves and release posted to the web view, carried out of one window (the browser's thread has the mouse captured once the button is down, `captured`) | Auto `os-drag` (Windows): onto the other window's strip and onto the desktop (`window.under`); manual kept on Linux and macOS |
| by-hand | paste | b, split | The menus through a real right click, the system clipboard through the harness | Auto `real-menus`; manual `by-hand` kept for the Mac's Allow Paste alert in an installed app (c) |
| dialog-glance | restore | c | The system's file dialog (release tests) | Unchanged |
| wayland-move | restore | c | Wayland without KWin: only the compositor places windows; a person moves them | Unchanged |
| wayland-verdict | restore | c | Where the person put them | Unchanged |
| look-windows-title-bar | restore | c | Compared with other apps' title bars on the screen | Unchanged |
| look-mac-traffic-lights | restore | c | Compared with other apps' | Unchanged |
| look-linux-title-bar | restore | c | Compared with other apps' | Unchanged |
| by-hand-side-by-side | screen-space | c | The screen itself across two windows | Shortened |
| by-hand-drag | screen-space | c | Smoothness while dragging (the `drag-lag` step measures the trail) | Shortened |
| by-hand-minimize | screen-space | b | Minimize, restore, maximize as the system does them; the pictures compared; Settings' row | Auto `minimize` (Windows) |
| claude-newline | shift-enter | b | As keys.json `claude` | Auto `claude-newline` |
| claude-hint | shift-enter | b | Its shortcuts read from the screen | Auto `claude-hint` (records what it says; /terminal-setup is not run: in a terminal it knows it rewrites that terminal's settings, the owner's) |
| look | smoke | c | The window's look | Shortened |
| harness | smoke | c | The harness itself, as felt | Unchanged |
| tabs-look | ui-design | c | The tabs' look (`tabs`, `tab-sizes` measure them) | Shortened |
| hover-feel | ui-design | c | Flicker with the real mouse | Shortened |
| pane-settings-look | ui-design | c | The slide's look (`pane-settings` times it) | Shortened |
| search-feel | ui-design | c | The field's look; its menu through a real right click is now paste's `real-menus` | Shortened |
| settings-toc-look | ui-design | owned | Branch settings-keynav | Unchanged |
| cursor-look | ui-design | c | How the cursors look (`cursors` reads them) | Shortened |
| the-look | update-restore | c | Captures compared by eye | Unchanged |
| real-update | update-restore | c | A real installer, package manager or app update | Unchanged |
