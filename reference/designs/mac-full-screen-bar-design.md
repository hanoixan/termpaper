# The bar in macOS's full screen: in the title bar's window, with native menus

Status: approved and built (`src-tauri/src/full_screen_bar.rs`, native menus in `popup_menu.rs`). Spike source: `mac-full-screen-bar-spike.swift` beside this
file (variants A to I; E, G and I are the ones this design builds on).

## Intent

In macOS's full screen with Settings' *Hide menu bar when maximized* on, the user rests the mouse at the
screen's top: macOS's menu bar and the window's title bar come down, and Termpaper's bar (tabs, +, [+],
window sets, gear) slides in under them. Today, as soon as the mouse moves below the title bar onto
Termpaper's bar, macOS takes its menu bar and title bar up again, leaving Termpaper's bar alone.

What the user asked for: **the title bar stays around with the same rules as the tab bar**, and **the bars
stay down while the mouse is on the bars or any part of an open dropdown**. They chose to get there by
putting the bar into macOS's own title bar window, as Chromium does, over the "go up together" fallback
and over undocumented macOS calls.

## What the spikes established (the Mac test machine, macOS 26)

1. macOS keeps its menu bar and full screen title bar down while the pointer is over the full screen
   toolbar window (`NSToolbarFullScreenWindow`, 68 pt at the top). A view put there as an
   `NSTitlebarAccessoryViewController` (layout `.bottom`) is part of that window: with the pointer on it
   the menu bar stayed down for the whole test (variant A, 172 samples).
2. The accessory can be a transparent view that hit-tests and forwards the mouse to the page's web view,
   while the page draws the bar where the accessory is (variant E). The toolbar window's own background
   views must be hidden so the page shows through. With this, hover, clicks and highlights in the bar
   worked; it was the user's closest variant before the dropdown problem.
3. macOS's reveal zone is fixed: the bars start up once the pointer is about 135 pt from the screen's top,
   however big the toolbar window or anything in it grows (variant G: the accessory grown to 263 pt, and a
   child window over the list, both retracted at 131 to 151 pt).
4. Dropping `autoHideMenuBar` from `NSApp.presentationOptions` in full screen is turned by AppKit into
   `hideMenuBar`: the bars go up at once (variant H). There is no public way to pin them.
5. While a native `NSMenu` is open (`popUp(positioning:at:in:)`), macOS keeps the menu bar, the title bar
   and the accessory down wherever the pointer is; they go up once the menu closes with the pointer outside
   the zone (variant I). The user confirmed this "looks correct".

## Goals

- In macOS's full screen with the bar hiding: the menu bar, the title bar and Termpaper's bar come down
  together, stay down together while the pointer is on any of them or in a menu opened from the bar, and
  go up together.
- The bar's dropdowns work there: the shell dropdown (+ and [+]).
- Everything outside macOS's full screen is unchanged: Windows, Linux, the Mac's windowed and zoomed
  windows, and full screen with the setting off.

## Non-goals

- The Mac's zoom that fills the screen with the menu bar set to hide itself: there is no toolbar window
  there. It keeps today's behavior, or the "go up together" fallback (branch
  `worktree-agent-a9b13ff2889e2d637`, commit b9773545) if the user asks for it separately.
- Restyling Termpaper's page menus anywhere else.
- Undocumented macOS API (SkyLight, private AppKit selectors).

## Anti-goals

- Any visible sign of the browser: no WebKit menu, no web view chrome (reference/designs/no-browser-surface.md).
  A native macOS menu is the system's, as the menu bar is, not the browser's.
- A gray or blurred band from the toolbar window's own backgrounds over the page.
- Taking the focus in automatic tests; the real-mouse checks stay opt-in hand steps.

## The design

### 1. The catcher accessory (Rust, macOS only)

**When.** Rust already hears when the bar hides: the page's `invoke('window_bar_hidden', { hidden })`
(lib.rs `window_bar_hidden` → frame.rs `set_bar_hidden`). Tauri has no will-enter/did-exit full screen
events and tao owns the window delegate, so add `NSWindowDidEnterFullScreenNotification` and
`NSWindowWillExitFullScreenNotification` observers through `NSNotificationCenter` (objc2). The accessory is
attached while *both* hold (bar hidden, window in macOS's full screen) and detached as soon as either
stops; either can change at any time (the user can turn the setting off in full screen). State is kept per
window, keyed by its label, as menu_bar.rs does; every window (window sets, torn-off tabs) gets its own.

**What.** Attach an
`NSTitlebarAccessoryViewController` (`.bottom`, `automaticallyAdjustsSize = false`,
`fullScreenMinHeight = 0`) whose view is a transparent `NSView` as high as the bar (36 pt today; take the
page's bar height in points). It:

- accepts the mouse (`hitTest` returns itself; `acceptsFirstMouse` true) and forwards every mouse event
  (down, up, dragged, moved, entered/exited as moved, right and other buttons, scroll through a CGEvent
  copy) to the window's WKWebView, rebuilt with `NSEvent.mouseEvent` at the same screen point converted to
  the main window (spike `forward`, about line 314);
- carries a tracking area (`.mouseMoved`, `.mouseEnteredAndExited`, `.activeAlways`, `.inVisibleRect`).
- forwards drags: after a mouse down in the catcher AppKit keeps sending it the drags and the up, even
  outside it, and they go on to the web view, so tab-drag.ts (mousedown, then document mousemove/mouseup)
  keeps working, including dragging a tab out of the window. A hand step checks it.
- sets the cursor the page asks for (`cursorUpdate` from the web view's current cursor), so the pointer
  over tabs and buttons looks as it does outside full screen.

The toolbar window's height is the title bar plus the accessory (spike: 30 pt menu bar, toolbar window
68 pt = title bar 32 + accessory 36, its bottom the accessory's bottom), so there is no band of the toolbar
window below the catcher over the panes.

When attached, hide the toolbar window's background views (NSTitlebarBackgroundView,
_NSTitlebarDecorationView, the scroll pocket's backdrop and visual effect views) and set the window
`isOpaque = false` with a clear background; repeat after each resize, as AppKit re-shows them (spike
`applyClear`). The window buttons (close, minimize, zoom) stay macOS's own.

While attached, the window itself is also set as the spike's was: `titlebarAppearsTransparent = YES`,
`titleVisibility = hidden`, `titlebarSeparatorStyle = none` (its earlier values put back at the detach).
Without that, a system-frame window (no full-size content view, its title shown) has AppKit paint the
title bar's material across the toolbar window over the transparent accessory, covering the page's bar
even with every background view hidden. The window's content view is also made full size
(`NSWindowStyleMaskFullSizeContentView`, put back at the detach): without it, while the title bar is down the
window server draws the toolbar window opaque (the window background's gray) over the title bar and the
accessory, though the window is clear and none of its views draws (found by the dev harness's
`window.barCover`, src-tauri/src/bar_cover.rs, full-screen.json `mac-bar-cover`). The page fills the title strip above the bar (the window buttons'
row, now transparent) with the bar's own background (`#titlebar::before` under `tp-bar-accessory`).

Detach on `windowWillExitFullScreen` or when the bar stops hiding.

### 2. The page draws its bar where the accessory is

While the accessory is attached, menu_bar.rs's watcher is not run for that window, and a timer in the
accessory (an `NSTimer` added in `NSRunLoopCommonModes`, so it keeps running while a native menu tracks;
every display frame while the toolbar window moves, then only on change) sends the same `window-menu-bar`
reading the page already understands: `down` = the accessory has visible height, `top` = the accessory's
top against the page's top, in points, with the page's `height`. So there is one source per window at a
time, and full-screen.ts, `menuBarInPage`, `tp-bar-under-menu`, `--tp-bar-under`, `menuDown`,
`hideUnlessHeld` and the harness's `ui.systemMenuBar` keep their meaning: "down" now means "the title bar
area holding the bar is down". The page's bar is drawn at `top`, exactly over the catcher. menu_bar.rs
keeps serving the zoom case and full screen without the accessory.

With the accessory, the page's bar tracks it exactly (hand check follow-up): at each reading's `top`, which
is negative while the accessory slides above the page's top (`menuBarInPage` keeps the sign; outside the
accessory a negative top is 0), with no CSS slide of its own (`tp-bar-accessory` turns the transition off)
and never kept at the deepest top seen. It shows while the reading is down and hides at once when it is up,
as the bars go up together: no HIDE_MS hold for the mouse, whose `:hover` and mouseenter/mouseleave the
forwarded events can leave stale. The keyboard in the bar keeps it at the accessory while down; once up with
the keys still in it, the bar stays at the page's top as it does outside full screen. Without the accessory
(the zoom with the menu bar hiding itself; Windows and Linux) the rules above are unchanged.

The page's own rules about when the bar shows (REVEAL_MS at the top edge, the keyboard in the bar) are
unchanged; in full screen the system's reveal drives it, as today.

### 3. Native menus for the bar's dropdowns, in macOS's full screen only

A new async command `popup_menu { items, x, y }` returns the chosen item's id, or `null` when the menu
closed without a choice. It builds an `NSMenu` directly through objc2 (not `tauri::menu`/muda: muda's
popup has no close signal, and its item events go through the app menu's `on_menu_event` routing in
edit_menu.rs `chosen`, where they would mix with the app menu's `tp.` ids). It runs on the main thread
(`run_on_main_thread`) and calls `popUpMenuPositioningItem:atLocation:inView:` on the web view, as spike
variant I did: that call returns once the menu closes, and an item's action (a target object recording its
id) has fired by then, so the result is exact; it is sent back to the command through a channel. `x`, `y`
are the button's bottom left in CSS px, converted to points with the page's zoom the way `menuBarInPage`
converts the other way. Item model: `{ id, label, enabled, checked?, separator?, header?, submenu? }`.

While the menu is open the main thread runs the menu's tracking loop: the accessory's timer keeps running
(common modes), and menu_bar.rs is not running for that window (section 2), so nothing waits on the main
thread.

The items are built in the page from the same sources the app menu uses (app-menu.ts's shells, templates,
presets, sets), and choosing an id calls the same handler as the HTML item.

The page uses it instead of its HTML dropdown only when the bar is in the accessory (section 1); otherwise
the HTML dropdowns are unchanged.

- **Shell dropdown (+ and [+])**: the shells; a "Templates" section; for [+] a "Presets" section (headers
  are disabled items). Deleting a template or preset (the × in the HTML list) becomes a "Delete" submenu at
  the end listing them *(builder's call, see below)*.
- **Not affected**: the window set manager keeps its panel (the user's decision: a panel does not need
  the bars to stay down, unlike a dropdown; once it is open the bars go up by macOS's rules and the panel
  stays). Likewise the gear opens the Settings panel, not a menu; a tab's right-click opens nothing (the
  browser's menu is suppressed, context-menu.ts); a tab's hover preview is not a menu.
- **Keyboard**: Enter on + or [+] in tab focus mode opens the native menu; the system's menu keyboard
  (arrows, Enter, Escape, type-to-select) replaces `.dropdown-item-focused` there. Focus returns to the
  button after the menu closes.

`full-screen.ts`'s `BAR_POPUPS` rule (a popup of the bar keeps it shown) gains the native menu: the bar
stays shown while the popup is open, and after it closes the usual HIDE_MS rule applies.

### 4. Tests

- Unit (TypeScript): the item models built for each dropdown; choosing an id runs the same handler as the
  HTML item; the page's bar placement from a reading with `accessory`.
- Rust: the catcher's event conversion (pure point maths) and the item model to `tauri::menu` mapping.
- Dev harness: under `dev-harness`, `popup_menu` records the items and returns at once; a bridge call
  `ui.popupMenu()` reads them and `ui.choosePopup(id)` answers, so full-screen.json can check the native
  menu's contents and actions without a real menu (no focus taken). `ui.systemMenuBar` gains `accessory`.
- Under `dev-harness`, a reading of the toolbar window's background views (any visible
  background/effect view behind the catcher is a failure) catches the gray band on a macOS release whose
  view names change, since the clearing finds those views by class name (spike `applyClear`).
- Hand steps on the Mac (full-screen check, opt-in): the bars come down, stay while the pointer is on the
  tab bar and in each native menu, go up together; no gray band; hover, clicks, the pointer's shape and
  dragging a tab (within the bar and out of the window) work in the tab bar.

## Constraints

- macOS 26 SDK (the Mac test machine). Rust objc2 as the project already uses; no new crates.
- Work on a branch, merged into `rfc-consolidation`.
- Windows and Linux builds and clippy, with and without `dev-harness`, unchanged and green.

## Left to the builder

- Where the accessory code lives (a new `full_screen_bar.rs` beside menu_bar.rs is the obvious place).
- How the rect report is timed during the slide (display link or a short timer), as long as the page's bar
  does not visibly lag the title bar.
- Wording of menu items, matching edit_menu.rs's names where they overlap (New Tab With and so on).

## Decided by the user

- The window set manager keeps its panel in macOS's full screen: anything that opens a panel does not need
  the bars to stay down; only dropdowns do.

## Calls made in this document (the designer's, to check)

- Native menus only in macOS's full screen with the bar hiding, not elsewhere on the Mac.
- Deleting templates and presets through a "Delete" submenu in the native menu.
- The zoom case stays as it is in this project.
- Native menus through objc2 `NSMenu` rather than Tauri's menu API (exact chosen/closed result, no mixing
  with the app menu's events).
- The accessory's reading reuses the `window-menu-bar` event, so the page's full screen code keeps its
  meaning; menu_bar.rs stands down for a window while its accessory is attached.
- Tooltips (`title`) and VoiceOver on the bar in this mode are not promised; forwarded events give hover,
  clicks, drags and the cursor.
