# Native window look: a design (research and spikes, 2026-10-31)

The owner's request: a setting that makes every Termpaper window use the
host's real window manager for its title bar (its own minimize, maximize and close), its frame color and
thickness and its chrome, with Termpaper's tab strip placed where it belongs in the title bar area. Not
emulated: an emulated look drifts with OS updates and settings.

Status: built since (the System window frame, `src-tauri/src/frame.rs`; decisions 12 and later record what changed after). The research below is as of 2026-10-31: its line numbers, and the "Today" section, describe the code of then. The decisions at the end come first.

Pinned versions (src-tauri/Cargo.lock): tauri 2.10.2, tauri-runtime-wry 2.10.0, tauri-utils 2.8.2, tao 0.34.5,
wry 0.54.2, webview2-com(-sys) 0.38.2 (WebView2 SDK 1.0.3650.58, per its CHANGELOG.md:14), windows 0.61.3,
webkit2gtk 2.0.2, gtk 0.18.2, objc2-app-kit 0.3.2. WebView2 runtime on this machine: 156.0.4314.50.
Crate paths below are relative to `~/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/`.

## Today

- Every window is undecorated, transparent and shadowless: `src-tauri/tauri.conf.json` (`decorations: false`,
  `transparent: true`, `shadow: false`), and `open_window` in `src-tauri/src/lib.rs:1012-1018`. Windows gets
  DWM's rounded corners by hand (`apply_rounded_corners`, lib.rs:676-693).
- Termpaper draws the whole title bar: `index.html:13-43` (`#titlebar`: tabs, new tab and new window, a
  `data-tauri-drag-region` spacer, settings, and `#titlebar-controls` with its own three buttons), styled by
  `src/styles/titlebar.css` (36 px high, line 9; the content is `calc(100vh - 36px)`, line 210).
- A double-click on a drag region maximizes through Termpaper's own command, never Tauri's
  (`src/drag-region.ts`, `src/main.ts:172-180`); on macOS that command sets the frame by hand
  (`window_set_maximized`, lib.rs:89-101, and `mac_zoom`, lib.rs:106-168), because tao's `is_zoomed` briefly
  changes a borderless window's style mask (tao `platform_impl/macos/window.rs:977-996`), which took the
  keyboard and ended hover and slider drags.
- The undecorated window's resize band lies inside the client area, and the panes' scroll bar stays out of it
  (`src-tauri/src/scrollbar.rs:1-16`): on Windows tauri-runtime-wry's resize child window, on Linux a 5 px
  inset times the GTK scale.

## The shape of the setting

One setting, **Window frame: Termpaper | System**, in Settings (a system-wide setting, as the request says).
Off (Termpaper) is today's look, unchanged. On (System) gives each platform the following.

| | Real (drawn by the OS or window manager) | Termpaper still draws | Tab strip |
|---|---|---|---|
| Windows 11 | frame, shadow, rounded corners, accent border, caption buttons (min, max with Snap Layouts, close), their hover and press, optional Mica backdrop under the strip, system menu | tabs, new tab and window buttons, settings button | in the title bar row, left of DWM's buttons |
| macOS | traffic lights (with the green button's full screen and tiling menu), frame, shadow, corner radius, full-screen title bar reveal | tabs, buttons, the strip's background | in the title bar row, right of the traffic lights |
| Linux, KDE | the whole title bar and frame (KWin's decoration, Breeze or the user's theme), its buttons, layout and menu | tabs and buttons | directly below the title bar |
| Linux, GNOME | the GTK title bar (Adwaita or the user's theme), its buttons in the user's button-layout order, CSD shadow and corners (Wayland); Mutter's frame (X11) | tabs and buttons | directly below the title bar |

In System mode Termpaper hides `#titlebar-controls` everywhere (and its 36 px row keeps only what it holds).

## Windows

### What was checked

1. **Undecorated windows keep `WS_CAPTION`.** tao makes a window undecorated only through `WM_NCCALCSIZE`
   (returns 0: the client is the whole window, `platform_impl/windows/event_loop.rs:2152-2203`); its style
   still has `WS_CAPTION | WS_SYSMENU` (`window_state.rs:244`). With `decorations(true)`, tao leaves
   `WM_NCCALCSIZE` and `WM_NCHITTEST` to Windows (event_loop.rs:2156, 2211-2248).
2. **tao's "undecorated with shadow" is the Windows Terminal recipe without buttons.** It keeps the side and
   bottom frame as non-client area and removes the caption, with a 1 px top inset on Windows 11
   (`util.rs:444-466`, derived from Zed's GPUI) and only a top resize band inside the client
   (event_loop.rs:2226-2235; tauri-runtime-wry `undecorated_resizing.rs:413-470`, `only_top`). DWM draws no
   caption buttons for it, because nothing extends the frame and `DwmDefWindowProc` is never called.
3. **WebView2's own non-client support does not give the OS's buttons.**
   - wry already turns on `IsNonClientRegionSupportEnabled` (wry `src/webview2/mod.rs:593-595`), so CSS
     `app-region: drag` works today. In the spike, WebView2's own `Chrome_WidgetWin_0` window answered
     `HTCAPTION` (2) over an `app-region: drag` element. That covers dragging, the system menu on a
     right-click and a maximize on a double-click
     ([ICoreWebView2Settings9](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2settings9)).
   - The `COREWEBVIEW2_NON_CLIENT_REGION_KIND` values MINIMIZE (8), MAXIMIZE (9) and CLOSE (20)
     (webview2-com-sys `src/bindings.rs:492-504`) come only from `ICoreWebView2CompositionController4`
     (bindings.rs:7015-7095), which is visual hosting. wry uses windowed hosting
     (`CreateCoreWebView2Controller*`, mod.rs:375-408), so these values never reach Termpaper. The docs tie
     only CAPTION to a CSS value
     ([CompositionController4](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2compositioncontroller4)).
   - WebView2's **Window Controls Overlay** (`CoreWebView2WindowControlsOverlay`) has WebView2 itself draw its
     minimize, maximize and close buttons, Edge-styled. That is emulation by another party, and it is still
     prerelease-only (every listed package is `-prerelease`, through 1.0.4312;
     [docs](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2windowcontrolsoverlay)).
     It is not in the pinned SDK's bindings. Rejected.
4. **How others do it.** Windows Terminal and Chrome remove the caption with `WM_NCCALCSIZE` and draw their
   *own* caption buttons (Terminal's XAML `MinMaxCloseControl`), returning `HTMAXBUTTON` from `WM_NCHITTEST`
   for Snap Layouts
   ([Snap Layouts for custom title bars](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/ui/apply-snap-layout-menu)).
   That is emulation, which the request rules out. The one recipe where DWM draws the buttons itself is
   Microsoft's [Custom Window Frame Using DWM](https://learn.microsoft.com/en-us/windows/win32/dwm/customframe):
   extend the frame into the client area with `DwmExtendFrameIntoClientArea`, paint that area black (alpha 0),
   and let `DwmDefWindowProc` hit-test the buttons.

### Spike (run here, Windows 11 23H2 build 22631, 100 % scale)

The spike is a throwaway tao 0.34.5 + wry 0.54.2 binary (the pinned versions) in `tmp/spike/native-look/`
(git-ignored, not committed). Its runner is `tmp/spike/run-spike.ps1`, and its screenshots and JSON reports
are in `tmp/spike/shots/`. Each window opened unactivated (`SW_SHOWNOACTIVATE`, `with_focused(false)` on the
window *and* the webview, and a thread CBT hook refusing `HCBT_ACTIVATE`, as the self-test does) in the lower
right of the work area, under a 100 ms foreground watch. The spike took a screen capture of its own frame,
probed hit testing without moving the pointer (`WindowFromPoint`, then `WM_NCHITTEST` sent to the window found
and to the top-level window), and exited after 6 s.

The `dwm` mode works as follows:

- The window is `decorations(true)` with a subclass, and `WM_NCCALCSIZE` keeps DefWindowProc's side and bottom
  frame but restores the top edge, so there is no caption. When maximized, the top moves down by
  `SM_CYFRAME + SM_CXPADDEDBORDER`.
- `DwmExtendFrameIntoClientArea` extends the frame by the strip's height (36 px).
- `DwmDefWindowProc` runs first in the window procedure. Then a top resize band, then `HTCAPTION` for the
  strip's height.
- `WM_ERASEBKGND` and `WM_PAINT` paint black.
- Dark mode is set with `DWMWA_USE_IMMERSIVE_DARK_MODE` and Mica with `DWMWA_SYSTEMBACKDROP_TYPE = DWMSBT_MAINWINDOW`.
- The webview is transparent (`with_transparent`, background alpha 0, and a tao `with_transparent` window, as
  Termpaper has).
- A **window region on wry's `WRY_WEBVIEW` child** leaves out the rectangle from `DWMWA_CAPTION_BUTTON_BOUNDS`.
  The page pads its strip by that width (a CSS variable).

Results:

| Mode | Screenshot (described) | Hit tests across the caption row |
|---|---|---|
| `standard` (decorations on, nothing else) | `shots/standard.png`: the system's dark title bar with icon, title and buttons; the page's tab strip (PowerShell, cmd, +) directly below it, then the content | the system's own: `HTMINBUTTON` 8, `HTMAXBUTTON` 9, `HTCLOSE` 20 |
| `dwm` (region cut) | `shots/dwm.png`: DWM's own Windows 11 caption buttons (minimize, maximize, close glyphs) top right, in the frame material; the page's tabs at the left of the same row; rounded corners, shadow and border all DWM's | 622-668 px **8**, 669-714 **9**, 715-761 **20**, all on the top-level window (46 px each, as DWM lays them out); left of them the webview (`Chrome_RenderWidgetHostHWND` 1 on a tab, `Chrome_WidgetWin_0` 2 on the `app-region: drag` spacer) |
| `dwm-noregion` (webview over the buttons, page transparent there) | the buttons are visible through the transparent page | every point over the buttons hits the webview (`Chrome_RenderWidgetHostHWND`, `HTCLIENT` 1): the buttons are dead, so the region cut is needed |
| `dwm-noregion`, no webview | `shots/dwm-noregion-nowebview.png`: the bare frame with DWM's buttons | as `dwm` |
| `dwm` + Termpaper's window opacity (`WS_EX_LAYERED`, alpha 200) | `shots/dwm-layered.png`: still DWM's buttons; the whole window, frame material included, translucent over the desktop (no Mica) | as `dwm` |

All runs: foreground alerts 0, refused activations 0, `foregroundIsOurs: false`.

The spike's first run did not keep this. That run went without the hook and without the watch, and wry's
default `focused: true` made it call `controller.MoveFocus` (wry `src/webview2/mod.rs:543-544`), which brought
the spike's window to the foreground for about 6 s. With the CBT hook in place, that same `MoveFocus` is
refused and the webview's creation fails with `E_INVALIDARG`. Termpaper passes `.focused(focus)` to the
builder (lib.rs:1020), so it is not affected, but a native-frame implementation must keep that.

### Design (System mode)

- Build the window with `decorations(true)`, `shadow(true)` and `transparent(true)` (transparency for the
  black-is-glass strip and window opacity). Install one `SetWindowSubclass` on the top-level HWND, as
  `apply_rounded_corners` does now. It handles:
  - `DwmDefWindowProc` first;
  - `WM_NCCALCSIZE`: drop the caption, keep the frame, inset by the frame when maximized;
  - `WM_NCHITTEST`: the top band is `HTTOP`; the strip's empty parts are `HTCAPTION` (only where the
    parent is hit, see below);
  - black `WM_ERASEBKGND`/`WM_PAINT`;
  - `DwmExtendFrameIntoClientArea(top = strip height in physical px)` again on every DPI change.
- **Window region on the webview host (`WRY_WEBVIEW`)**: its whole client less the caption buttons' rectangle,
  and less the top resize band (about 8 px at 100 %), so the parent hit-tests both. Recompute it on
  `WM_SIZE`, `WM_DPICHANGED`, maximize and restore (Termpaper has no full screen on Windows). wry resizes that child with the parent,
  and the region must follow.
- **The page**: in System mode, `#titlebar-controls` is hidden, and the strip's right padding is the buttons'
  width from `DWMWA_CAPTION_BUTTON_BOUNDS` (a command answers it in CSS px). The strip's background is
  transparent, so DWM's frame material shows behind the tabs and around the buttons: one surface, all DWM's.
  The active tab and the panes keep Termpaper's theme.
- **Drag**: keep `data-tauri-drag-region` (tao's `drag_window`, which is a real `WM_NCLBUTTONDOWN HTCAPTION`:
  Aero Snap to an edge, a shake, and moves all work), or use CSS `app-region: drag` on the spacer, which makes
  WebView2 answer `HTCAPTION` itself and gives the system menu on a right-click and the system's double-click
  for free. See decision 4.
- **Colors**: dark or light frame follows the system theme (`DWMWA_USE_IMMERSIVE_DARK_MODE`, tao already
  sets it from the theme, `dark_mode.rs:160-190`). Windows' "Show accent color on title bars" and the active
  or inactive state are DWM's. Mica (`DWMWA_SYSTEMBACKDROP_TYPE`, build 22621+) is optional. The alternative,
  `DWMWA_CAPTION_COLOR` set to Termpaper's theme, is still drawn by DWM, but the color is then Termpaper's
  choice. See decision 3.
- **Resize**: the side and bottom borders are real non-client area, outside the visible frame on Windows 11,
  so no band inside the client except the top band in the tab strip. The panes' scroll bar band is 0
  (`scrollbar.rs` `Metrics.inset`). tauri-runtime-wry attaches its resize child window only to undecorated
  windows (`lib.rs:5063-5067`), so none is made.

### What Windows cannot do (here)

- DWM's buttons cannot sit *over* web content and take the mouse there: a child window covering them wins the
  hit test (`dwm-noregion`). So the buttons own a rectangle no web content can use, as in every app that uses
  them.
- WebView2's MINIMIZE, MAXIMIZE and CLOSE region kinds need visual (composition) hosting. Moving wry to
  composition hosting is a fork of wry's Windows backend: out of scope.
- The frame strip's height: DWM draws the buttons at its own size (30 px high, 46 px wide each at 100 %). The
  strip can be taller than that (36 px works: the buttons sit at the top, as in Explorer), but not shorter.

### Not seen yet on Windows (hand checks on this machine, by the user, with the real pointer)

- The Snap Layouts flyout on hovering maximize, and the buttons' hover and press colors (the spike only proved
  `HTMAXBUTTON` reaches the window through `DwmDefWindowProc`).
- The active-window state: the spike windows were never active, so the shots show inactive colors.
- Maximized: the top inset and that the buttons stay on screen.
- 150 % and 200 % scale, a monitor change, and "Show accent color on title bars".
- Windows 10 (not available here). DWM draws Windows 10 buttons, but Windows 10 draws a full native title bar
  if the top inset is not 0 (tao's comment, util.rs:446-451). The 1 px top border there is Termpaper's to draw,
  as Windows Terminal does.

## macOS

No window was opened on the Mac test machine. Everything here comes from the source and the docs. The spike to run later
is listed below.

### What is real

- `titleBarStyle: Overlay` maps to `titlebarAppearsTransparent = YES` and `NSWindowStyleMaskFullSizeContentView`
  (tauri-runtime-wry `lib.rs:1152-1166`; tao `platform_impl/macos/window.rs:241-266`). The window is a normal
  titled, resizable NSWindow (window.rs:221-226). AppKit draws the frame, the shadow, the corner radius and
  the traffic lights, and the webview fills the window under them.
- `hiddenTitle` sets `NSWindowTitleHidden` (window.rs:268-270). `trafficLightPosition` moves the three buttons
  and stretches their container (tao `view.rs:1154-1180`). tao reapplies it on every `drawRect`
  (view.rs:348-350), so it survives resizes and full screen. It "requires titleBarStyle: Overlay and
  decorations: true" (tauri-utils `config.rs:1786-1790`). The builder sets it (`WebviewWindowBuilder::traffic_light_position`,
  tauri `webview/webview_window.rs:840`). Tauri 2.10.2 has no public setter after creation (the runtime has one,
  tauri-runtime-wry lib.rs:2390), which is fine for a fixed 36 px strip.
- The green button: a click enters full screen, Option-click zooms (AppKit's own `zoom:`), and its hover menu
  tiles the window (macOS 15+). All are AppKit's.
- Full screen: AppKit hides the title bar and slides it down over the content on hover at the top (the
  full-size content view).

### What Termpaper still draws

The tab strip, starting right of the lights: a left padding of the lights' width plus their x, about 78 px at
the default size, measured by the spike. In full screen the padding goes to 0, because the lights are in the
revealed bar. A full-screen change arrives as a resize, and tao's `is_fullscreen` reads the style mask, with
no zoom involved. The strip's background is Termpaper's. The title bar area is transparent, so what shows
there is the page.

### Maximize, double-click and the zoom rule

- With Overlay the window is `Titled | Resizable`, so tao's `is_zoomed` would not swap the style mask
  (`needs_temp_mask` is false, window.rs:981-986). The bug behind the frame-based maximize was the borderless
  case. Keep `mac_zoom` anyway: one path for both modes, and the rule stands (never tao's zoom).
- The title bar area is web content (Tauri's caveat: "you need to define a custom drag region", tauri-utils
  `lib.rs:171-177`), so AppKit never sees a double-click there. Termpaper's own handler (`main.ts:172-180`)
  runs instead. To behave natively it should honor the user's System Settings choice, "Double-click a
  window's title bar to": `NSUserDefaults` `AppleActionOnDoubleClick` (Maximize = zoom, Minimize, None; "Fill"
  on recent macOS). Zoom stays frame-based (`mac_zoom`), Minimize is `miniaturize:`, and None does nothing.
  This is reading a real setting, not imitating a look.
- An Option-click on the green button runs AppKit's `zoom:` to the "standard frame". Termpaper's
  `window_is_maximized` compares the frame against the screen's visible frame (lib.rs:141-145), so it keeps
  giving the right answer.
- Tauri's caveat: "you can't drag the window when it's not in focus"
  ([tauri#4316](https://github.com/tauri-apps/tauri/issues/4316)). `accept_first_mouse(true)` on the webview
  (tauri `webview/webview_window.rs:903`, wry `wkwebview/mod.rs:304`) is the known fix. Termpaper does not
  set it today, and it changes a first click on a pane too (decision 5).

### What macOS cannot do

- No native toolbar items: the tabs are web content, not `NSWindowTab`s or `NSToolbar` items.
- The traffic lights' vertical place is AppKit's within their container. `trafficLightPosition` sets the
  container height to "button height + y". Centering them in 36 px means measuring per macOS version, because
  Tahoe (26) changed their size and the corner radius. A real alternative is an empty `NSToolbar` with
  `toolbarStyle = .unifiedCompact`: AppKit then lays out a taller title bar itself, with the lights centered.
  objc2-app-kit has it, tao does not. See decision 6.
- Window opacity and transparency: a titled window with `transparent: true` and the private API (as today,
  `macOSPrivateApi`) keeps working. The frame's shadow follows the alpha shape, so the spike should check that
  the shadow is still drawn with opacity below 100 %.

### Spike to run on the Mac test machine (by the user, or with permission to open windows)

A copy of `tmp/spike/native-look` with a macOS mode: tao + wry, `with_titlebar_transparent(true)`,
`with_fullsize_content_view(true)`, `with_title_hidden(true)`, `with_traffic_light_inset(x, y)` for
y = 8, 10, 12, 14 (the platform builder methods tauri-runtime-wry calls), and a page with a 36 px strip and
a `data-tauri-drag-region` spacer. It should show:

1. A screenshot (`screencapture -l <windowid>`) of each y: are the lights centered on a 36 px strip, on the
   macOS release the Mac test machine runs?
2. The lights' frames (`standardWindowButton(...).frame` in window coordinates) and the strip's needed left
   padding.
3. Full screen in and out: are the lights still placed, and does the strip need its padding back?
4. Green button: click (full screen), Option-click (zoom: does `mac_zoom::is_maximized` then read true?), and
   the hover tiling menu.
5. A double-click on the spacer with each `AppleActionOnDoubleClick` value.
6. A first click on the spacer of an inactive window, with `accept_first_mouse` on and off.
7. Keyboard after each of the above: keys still reach the page (the old zoom bug's symptom).
8. The `.unifiedCompact` toolbar variant: the title bar height and the lights' place, for comparison.
9. Window opacity at 70 %: is the frame's shadow still there?

The window can be opened without activation (`orderFrontRegardless` with the app not activated), but it still
appears on the user's desktop, so this needs the user's permission.

## Linux

No window was opened on the Linux test machine. Everything here comes from the source and the docs. The spike to run later
is listed below.

### What is real

- With `decorations(true)`, tao calls `gtk_window_set_decorated(TRUE)` (tao `platform_impl/linux/window.rs:189`)
  and sets no titlebar widget. The webview sits in tao's `gtk::Box` (window.rs:162-163, wry
  `webkitgtk/mod.rs:598`). GTK then decides:
  - **X11, any desktop**: the window manager draws the decoration (KWin's on KDE, Mutter's on GNOME).
  - **KDE Wayland**: GTK 3 asks KWin for server-side decorations through KDE's `org_kde_kwin_server_decoration`
    protocol (GTK 3 never adopted `xdg-decoration`; KWin keeps both for that reason:
    [KWin commit](https://commits.kde.org/kwin/ac45977e9e641b97c10ccacbc3004657e61e9866),
    [GTK commit](https://git.tsundoku.ne.jp/callisto-debian/gtk3/commit/f2adaba237519642b88ccb42b47a95cf539a2a12)).
    KWin draws the title bar: Breeze or the user's decoration theme, button order, colors, and the menu.
  - **GNOME Wayland**: Mutter draws no decorations, so GTK draws client-side ones: GTK's default title bar
    (the theme's header bar style, buttons in `org.gnome.desktop.wm.preferences button-layout` order), with
    GTK's shadow and rounded top corners. This is GNOME's own native look, drawn by the toolkit as on every
    GTK app.
- With decorations on, tauri-runtime-wry's Linux resize handler does nothing (`undecorated_resizing.rs:547`,
  587 check `!window.is_decorated()`). The resize border is the window manager's (SSD) or GTK's shadow margin
  (CSD), outside the webview. The scroll bar band is 0, and `hold_band_presses` has nothing to hold.

### Can the tab strip go *in* the title bar?

- GtkHeaderBar can hold any widget, a WebKitWebView included (`gtk_window_set_titlebar`). But the tab strip is
  part of Termpaper's one page (tabs, drag-and-drop between tabs and panes, menus, settings). A second webview
  in the header bar would split that UI across two pages and two web processes, with every tab interaction
  turned into IPC. Rejected.
- A custom titlebar widget also forces client-side decorations everywhere, KDE included: KWin's real
  decoration would be replaced by GTK's. That is the opposite of the request on KDE.
- A GtkOverlay with GTK's own window buttons over the webview (GNOME-only) is possible in theory, but it mixes
  GTK widgets over the WebKit view, and only on one desktop. Not proposed.
- **So on Linux: the native title bar, with Termpaper's tab strip directly below it.** The strip loses its
  window buttons and keeps everything else. This is how GTK and Qt apps without a header bar look.

### What Linux cannot do

- Tabs in KWin's title bar (KWin decorations have no client content).
- One look across desktops: KDE and GNOME differ, which is the point.
- Window opacity: with SSD the decoration's opacity is the compositor's (it follows `_NET_WM_WINDOW_OPACITY` on
  X11, and nothing on Wayland). With CSD GTK paints the title bar inside the window, so Termpaper's opacity
  (`window_opacity::set`) makes the title bar translucent too. The spike shows which.

### Spike to run on the Linux test machine (KDE), and on a GNOME session if one is available

A copy of the spike with a Linux mode: tao + wry, `with_decorations(true)`, `with_transparent(true)` (as
Termpaper), and a page with the 36 px strip and no buttons. It should show:

1. Screenshots (`spectacle -b -a -n -o` on KDE; `gnome-screenshot -w` or a portal on GNOME) on KDE X11, KDE
   Wayland, GNOME Wayland, GNOME X11: who draws the title bar (KWin's Breeze, GTK's CSD, or Mutter's).
2. `GDK_BACKEND`, `XDG_SESSION_TYPE`, and whether the window has a `_GTK_FRAME_EXTENTS` property (CSD) or KWin
   reports a decoration (`xprop`/`kdotool` on X11).
3. Resize from every edge: the band is the WM's or GTK's, never the webview's.
4. Maximize and restore from the title bar's double-click and buttons: `window_is_maximized` follows.
5. Window opacity at 70 %: does the title bar follow, on each session?
6. A transparent RGBA window with CSD: the GTK shadow is drawn and the corners are clean.
7. Keyboard focus after each of the above.

It opens its window unactivated where the WM allows it (`gtk_window_set_focus_on_map(FALSE)`), but it still
appears on the user's desktop, so this needs the user's permission.

## Switching the setting

- Switching means **new windows only, or a restart**. Live switching would have to tear down and rebuild each
  window's frame:
  - Windows: unsubclass, `set_decorations`, `SWP_FRAMECHANGED`, region removal;
  - macOS: `set_title_bar_style`, `set_decorations`;
  - Linux: `set_decorated`, with GTK's CSD and SSD negotiation.
  Each window has its own state (maximized, full screen, `mac_zoom`'s saved frame), and the decorations
  calls are exactly what took the keyboard on macOS before. Windows could reopen in place as session restore
  does, with the same tabs and panes, through `spawn::app`. See decision 2.
- The setting is read when a window opens (`open_window` and `open_main_window` in lib.rs) and passed to the
  frontend in `get_launch_args`, so `index.html`'s strip lays out for the mode before the first paint.

## Risks to the test suite

- **No focus.**
  - Native frames do not change activation. But the spike showed that wry's webview `MoveFocus` takes the
    foreground if `focused` is not false on the *webview*, and that, under the CBT hook, the refused activation
    then fails the webview's creation (`E_INVALIDARG`). Any new window path must pass `.focused(false)` in
    self-test runs, as `open_window` does.
  - A decorated window shown with `SW_SHOW` (rather than `SW_SHOWNOACTIVATE`) activates. tao shows with
    `focused` in mind, but a new `ShowWindow` or `set_decorations` call must be checked under
    `scripts/self-test.ps1`'s watch.
- **Snapshots** (`src/app-test/scenes/snapshots.ts`) use CDP `Page.captureScreenshot`: page pixels only, never
  the OS frame.
  - In System mode the strip differs: no `#titlebar-controls`, a transparent background, and padding for the
    OS buttons.
  - Line 386 hovers `#btn-close`, which is hidden in System mode.
  - Keep the suite in Termpaper mode (the default). Add a small System-mode set later per platform, if wanted:
    page-only baselines, since the frame cannot be captured by CDP.
- **Drag regions.**
  - `surface.ts:57-60` right-clicks the spacer ("empty chrome") and expects no menu. With CSS `app-region: drag`
    (decision 4) Windows would show the system menu there.
  - `drag-region.ts` and `main.ts`'s double-click capture stay. On macOS they should route by
    `AppleActionOnDoubleClick`.
  - A new scene can assert, on Windows, `WM_NCHITTEST` at the caption buttons' centers (the spike's probe,
    which needs no pointer): 8, 9 and 20 on the top-level window.
- **Edge split** (`edge-split.ts`): the handles are placed from the scroll bar's inner edge, which comes from
  `scrollbar.rs`'s inset.
  - In System mode the inset is 0 on every platform, because the resize border is outside the client. Only
    Windows has a top band, in the strip, away from panes.
  - The scene needs the inset to come from the mode, not just the platform, or it will look for a band that is
    not there.
- **Scroll bar resize band** (`scroll-bar.ts:57-59`, `scrollbar.rs`): `Metrics.inset` must be 0 in System mode,
  and `hold_band_presses` (Linux) must not run, because there is no band and presses at the edge belong to
  the page.
- **Window placement in tests**: the self-test places windows by outer position and size
  (`selftest_place`). Decorated windows have a different outer and inner relationship (Windows 11 has 7 px
  invisible borders: the spike's window rect was 776 px wide, its visible frame 762). Placement in the lower
  right must use the outer size.
- **Window opacity** (Windows): it works with the DWM frame (shot `dwm-layered.png`), but the frame material
  turns translucent too. The settings scene's opacity step should be run in both modes once.

## Estimates

| Platform | Work | Estimate |
|---|---|---|
| Windows | subclass (`WM_NCCALCSIZE`, `WM_NCHITTEST`, `DwmDefWindowProc`, black paint), extended frame, webview region tracking (size, DPI, maximize), strip layout command, Mica/color option, opacity check, a hit-test scene, hand checks at 100/150/200 % and maximized | 2-3 days |
| macOS | builder flags per window (Overlay, hidden title, traffic light position or a compact toolbar), strip padding and full-screen change, `AppleActionOnDoubleClick`, `accept_first_mouse` decision, the Mac spike first | 1.5 days, plus the spike (2 h) |
| Linux | `decorations(true)` per window, strip without buttons, inset 0 and no band holding, opacity behavior, the Linux spike (KDE X11 and Wayland), GNOME if a session exists | 1 day, plus the spike (2 h) |
| Shared | the setting (Settings UI, config, launch args), new-window or restart behavior, tests in both modes, docs | 1 day |

Total: about 6-7 days, after the macOS and Linux spikes confirm the assumptions.

## Decisions for the user

1. **Windows: how the caption buttons are drawn.**
   - Options:
     - (a) DWM's own buttons in an extended frame, with a webview region cut, as the spike shows: real buttons,
       Snap Layouts through `DwmDefWindowProc`, the tab strip in the same row.
     - (b) The standard title bar with the tab strip below it: simplest, fully real, one row taller.
     - (c) WebView2's Window Controls Overlay: Edge-drawn, prerelease-only.
   - Recommendation: **(a)**, with (b) as the fallback if the hand checks (Snap Layouts flyout, maximized,
     150 %) fail.
2. **When the setting takes effect.**
   - Options:
     - (a) New windows only.
     - (b) On restart.
     - (c) Live, reopening each window in place with its session.
   - Recommendation: **(c) if cheap through the session restore path, else (a)**. Never re-decorating a live
     window in place, because that is the macOS keyboard bug's path.
3. **Windows: the frame's color.**
   - Options:
     - (a) The system's: dark or light by theme, accent if the user turned it on.
     - (b) Mica behind the strip (Windows 11 22H2+).
     - (c) `DWMWA_CAPTION_COLOR` set to Termpaper's theme: still DWM-drawn, but Termpaper's color.
   - Recommendation: **(a), with Mica as an option** (Mica is the system's own material). Not (c), which brings
     the drift the request wants to avoid.
4. **Windows: dragging the strip.**
   - Options:
     - (a) Keep `data-tauri-drag-region` (Termpaper's double-click path, no system menu).
     - (b) CSS `app-region: drag` in System mode: WebView2 answers `HTCAPTION`, so the system menu shows on a
       right-click and the system's own double-click applies.
   - Recommendation: **(b) in System mode** (more of the real behavior), with the surface scene's "no menu on
     empty chrome" check made mode-aware.
5. **macOS: a first click on an inactive window.**
   - Options:
     - (a) `accept_first_mouse(true)`: the strip drags from an inactive window, and a first click also reaches
       panes.
     - (b) Leave it off: the first click only activates, and dragging an inactive window fails (tauri#4316).
   - Recommendation: **(a) in System mode only**, if the Mac spike shows panes behave.
6. **macOS: placing the traffic lights.**
   - Options:
     - (a) `trafficLightPosition` tuned per macOS version.
     - (b) An empty `NSToolbar` with `.unifiedCompact`, so AppKit sizes the title bar and centers the lights
       itself.
   - Recommendation: **(b) if the spike shows its height fits the 36 px strip** (it is AppKit's own layout,
     so it follows OS updates). Else (a).
7. **Linux: the tab strip's place.**
   - Options:
     - (a) Directly below the native title bar (KWin's or GTK's).
     - (b) In a GTK header bar via a second webview: rejected above.
   - Recommendation: **(a)**.
8. **The default.**
   - Options:
     - (a) Termpaper (today's look) by default, System opt-in.
     - (b) System by default.
   - Recommendation: **(a)** for this release. The test suite and snapshots stay on today's look, and System
     gets its own checks.

## Decided (2026-10-31, by the user)

1. **Windows buttons:** DWM's own, with the tab strip in the same row (the spike's design). The standard title bar with the strip below is the fallback only if the hand checks fail (Snap Layouts flyout, maximized, 150 % and 200 %).
2. **When the setting applies:** at the next start. Settings says so beside the switch, and no open window is re-decorated in place.
3. **Windows frame color:** the system's (dark or light by theme, accent if the user turned it on), with Mica as an option.
4. **The strip's empty space on Windows (System mode):** a real caption (`app-region: drag`), so the system menu shows on a right-click and the system's own double-click and snapping apply. The surface scene's "no menu on empty chrome" check becomes mode-aware.
5. **macOS first click:** it acts as well as activating (`accept_first_mouse(true)`) in System mode, if the Mac spike shows panes behave.
6. **macOS traffic lights:** AppKit lays them out (an empty `.unifiedCompact` toolbar) if its height fits the 36 px strip; otherwise `trafficLightPosition`.
7. **Linux:** the tab strip goes directly below the native title bar (KWin's or GTK's).
8. **The default:** today's look (Termpaper), with System opt-in. Changed later by the user (2026-11-07, after the hand check of look-nov5): **System is the default** on every platform; Termpaper's frame is the opt-in, and settings with no `windowFrame` get the system's frame at their next start. The test suite stays on Termpaper's frame (scripts/self-test.ps1 writes it), with the System frame's own runs. Today's look moves closer to the platform with two additions:
   - **Window chrome color:** a setting whose default is the platform's own chrome color (Windows' title bar color for the theme and accent, macOS's window background, the GTK or KDE header color), read from the platform, not hard-coded. The user can set their own.
   - **Rounded corners:** the window's corners are rounded to the platform's own corner radius (Windows 11's DWM rounding, macOS's window radius, the desktop's on Linux where it has one), and square where the platform's are square (Windows 10, a maximized window).

9. **macOS strip height in System mode (2026-11-07, by the user):** 38 pt, the height of AppKit's title bar
   with the compact toolbar (decision 6's toolbar, which does not fit 36 pt; `trafficLightPosition` does
   nothing under the web view). The strip follows AppKit's height as measured from the window.
10. **macOS first click (2026-11-07, by the user):** it acts as well as activating (`accept_first_mouse(true)`)
    in System mode. The user's hand check on the Mac confirms the panes behave.
11. **macOS title bar (2026-11-08, after the user's smoke run):** the empty toolbar is `.unified`, not
    `.unifiedCompact` (decisions 6 and 9). With the compact style the traffic lights looked smaller than real
    windows' and out of place (the buttons' frames are 14 x 16 pt in every style). AppKit's layouts on the Mac test machine (macOS 26.2), measured on windows never shown:

    | Layout | Title bar | Lights (left, top) |
    |---|---|---|
    | No toolbar (also `.expanded`'s lights) | 28 pt | 7, 6 |
    | `.unified` (Finder, Safari) | 52 pt | 19, 18 |
    | `.unifiedCompact` | 38 pt | 12, 11 |

    - Options: no toolbar (AppKit's default place in a 28 pt bar), `.unified`.
    - Why: `.unified` is what Finder and Safari show, the lights at their standard size and place. A 28 pt
      strip cannot hold a tab's two lines, and in a taller strip the default lights sit at its top.
    - The strip follows the title bar's height as before: 52 pt. Never tao's zoom.

12. **The title bar's color on Windows (2026-11-08, hand check 2, then by the user).** After hand check 2 the
    caption was given the theme's color (4349ede), then Mica, then Mica Alt, to make the bar change on
    focus as the user saw other windows do. The user then found it was Windows Terminal they had compared
    with, which draws its own; a normal Windows title bar does not change color on focus. Those changes
    are undone: DWM paints the caption and the extended frame as it does for any window (no caption color,
    no backdrop set), and Mica stays an option, off by default (decision 3).
    - Measured with a probe window in dark mode that never takes the focus: DWM's normal caption reads
      #202020 inactive and active, the extended frame #181818 inactive and active. No black when active
      (the first finding is no longer seen on this machine).
13. **Standard title bars on macOS; Windows back to the tabs in the title row (2026-11-08, by the user).**
    - macOS: a standard titled window, macOS's own title bar at its normal height with the real traffic
      lights, and the strip directly below it, as on Linux. No full-size content view, no toolbar of
      Termpaper's, no hidden title, no `trafficLightPosition`, no room on the strip for the lights.
      Replaces items 6, 9 and 11. Maximize stays frame-based, never tao's zoom. The title bar's double
      click is macOS's own, so `title_bar_action` went; a double click on the strip maximizes.
      `accept_first_mouse` stays (decision / options / why): kept / dropped with the overlay / decision 10
      was the user's for the panes and has nothing to do with the title bar's style. The shown window's
      title bar and lights are logged two seconds after it shows (`frame.rs` `mac`).
    - Windows: the user first chose the standard title bar with the strip below (7d7028e), then reversed it:
      the tabs are in the title row again with DWM's own caption buttons (item 1, as built), with nothing
      done to change the color on focus (decision 12).
14. **The look in each frame (2026-11-08, by the user).**
    - Termpaper's frame: rounded corners at the platform's radius, and the platform's general chrome color
      as the Window chrome color's default.
    - System frame: the host's own frame. The corners are whatever the OS gives the window (no corner
      preference forced on Windows); the strip takes the system's color, and Window chrome color is
      grayed out there.

15. **macOS: the plain titled window, its page below the title bar (2026-11-09, by the user).** The System frame
    window stays a plain titled one, like Terminal's and TextEdit's (28 pt title bar, no toolbar). The user's
    run logged "full-size content true": Tauri's default title bar style (`Visible`) sets
    NSWindowStyleMaskFullSizeContentView, which lays the page under the title bar. `frame.rs` clears it for
    the System frame before the window shows, keeping what has the keyboard; Termpaper's frame is unchanged.
    The title bar line in the log says which it is, two seconds after the window shows.

16. **Hand check 3 (2026-11-09, by the user).**
    - Windows: the title row is one constant color, the theme's normal title bar color, active or not:
      the strip is painted opaque in it and DWM's caption (behind its buttons) is given the same
      (`DWMWA_CAPTION_COLOR`), since an active window's extended frame showed black in dark mode. With
      Mica on, Mica shows instead. The tabs start at the window's top, their middle at DWM's buttons'
      middle (the strip as tall as twice that); the top resize band lies over them.
    - macOS: the traffic lights were small because Termpaper is built with the macOS 14.4 SDK; macOS 26
      gives its larger controls only to apps built with its own SDK (TextEdit's is 26.2). No code fix:
      a Mac release must be built with the macOS 26 SDK (README), and the log says the SDK at start.

17. **Hand check 4 (2026-11-09, by the user).**
    - Windows: the web view is no longer cut away under the top resize band, which hid the tabs' top 8 px.
      The page draws there, and its own band over the tabs (`#titlebar-resize-top`) starts the system's
      resize from the top (WM_NCLBUTTONDOWN with HTTOP, HTTOPLEFT at its left corner). Over DWM's buttons
      the band is still the window's own.
    - macOS and Linux, the system's frame: no gap right of the gear (4 px from the strip's end); on Windows
      the gap stays, one window button wide, beside DWM's buttons.
    - Termpaper's frame: window buttons 40 px wide, the three 18 px narrower. Termpaper's frame on Linux had
      no spacing of its own to match (every platform used Windows' 46 px).
    - macOS's small traffic lights are accepted for v1.0 (the 14.4 SDK, decision 16).

18. **The activity glyph from the screen (2026-11-09, the user's design; `src/activity-glyph.ts`).** It
    replaces the XOR of output bytes on pane bars and tabs, on every platform. The user's words and answers
    are in `tmp-reports/activity-glyph.md`. A 2 x 4 braille grid, each dot a rectangle of the screen's
    text, lit when `sum > 0 ? ((sum + X + Y + flipflop) & 1) : 0`, the sum being of its non-whitespace
    character codes (the user's change and correction during the work): a dot with no characters is off,
    so an empty screen shows U+2800. The rulings for the gaps, as built:
    - **W** is the column count / 2, truncated: the two dot columns split the screen, and an odd last
      column is in neither. **Hd4** is the row count / 4, truncated.
    - **Rows:** row 0 is the bottom row of the viewport as shown, on the active buffer (the alternate
      screen while a full-screen program runs), counting upward. With n the row counter: Y = 0 is rows 0
      to n, Y = 1 rows n + 1 to n + Hd4, Y = 2 and Y = 3 the next Hd4 each, inclusive (the user,
      2026-11-10: the bottom dots always stand for the bottom lines). The grid's top row is at most
      4 * Hd4 - 1, so it stays on the screen: the earlier ruling that read the scrollback lines above the
      screen (the first rule's rectangles [Y * Hd4 + n, (Y + 1) * Hd4 + n) passed the top) is gone. The
      rows above the grid's top are in no rectangle.
    - **row_counter:** per pane, plus one for each line the buffer scrolls up (xterm's onScroll when the
      base moves down, or when neither the base nor the view moves: a full scrollback, or the alternate
      screen), taken modulo Hd4. A user's scroll of the view and a clear or reset count nothing. A resize
      of the pane's terminal sets the counter to 0 (the user, 2026-11-10); the flipflop and its wraps stay
      as they are, and the resize doesn't turn it over. One case is
      missed: with the scrollback full and the view scrolled back, xterm moves the view up a line for a new
      line, which reads as a user's scroll.
    - **flipflop:** per pane, starting at 0, and turned over each time the row counter wraps from Hd4 - 1
      to 0. With Hd4 = 0 the glyph is U+2800.
    - **Tick:** a pane computes again a quarter second after output reaches its screen (onWriteParsed),
      then each quarter second while output goes on; nothing while it is idle. Hidden panes and background
      tabs compute too.
    - **Fade:** the opacity, from 1 to 0.55 over 30 s, restarting on output. The color is the meaning.
    - **Colors:** on the pane bar, the terminal's default foreground, its yellow and its red (the theme
      with the color overrides). Yellow is any non-whitespace character in the grid's area in palette 3
      or 11, red in 1 or 9. Red wins. 256-color and true-color cells don't count, and only foregrounds do.
    - **Non-whitespace** is not empty and not Unicode White_Space. A wide character counts once, in its
      first cell. The character code is the cell's first code point: xterm's getCode for a single code
      point; the cell's text when the code is a surrogate, a combining mark, a variation selector or a ZWJ
      (what xterm keeps combined), so no string is made for an ordinary cell.
    - **Small panes:** Hd4 or W of 0 gives U+2800.
    - **Bits:** (0,3)=dot 1, (0,2)=dot 2, (0,1)=dot 3, (1,3)=dot 4, (1,2)=dot 5, (1,1)=dot 6, (0,0)=dot 7,
      (1,0)=dot 8.
    - **The tab** shows the glyph of the pane that last got output. A ruling changed in the code: on a tab
      the colors are the title bar's own, not the terminal's. "Text" is the tab's text color, and yellow
      and red are ANSI's moved until they read at 3:1 on a tab and on the active tab (chrome.ts). The
      terminal's white would vanish on a light title bar (Windows' light theme, GTK's).

19. **Hand check 6 (2026-11-10, by the user).**
    - Termpaper's frame, every platform (the user's ruling, after a first build that left the close
      button 37 px): each window button is 28 px wide, centered on its icon, their edges touching. The
      close icon stays where 46 px buttons had it, 23 px from the window's right, so the close button runs
      9 to 37 px from the edge, maximize 37 to 65, minimize 65 to 93; neighboring icons are 28 px apart
      (18 px closer than 46), as on Linux desktops. The 9 px past the close button is plain title bar
      (`#titlebar-edge`): it drags the window, and the resize border is there where the system gives one.
      The gear sits a 46 px button's width from the group. This corrects 17's 40 px buttons.
    - The pane bar's title on WSL sat 2.5 to 3.5 px high. The fallback for Segoe UI there has an ascent
      and descent of 13 and 8 px at 12 px, and the bar's line-height is 1. The title is now moved by what
      the font's own metrics (measured on a canvas) put its capitals off, and measures within 0.5 px of
      center on WSL and Windows. The tabs' title and shell sat 2 to 2.5 px high in their lines on WSL
      too, and are centered the same way (`text-center.ts`); `ui.textOffset` measures them, and
      restore.json checks the bar's title and the active tab's text within 1 px.
    - Every harness Termpaper had logged the System frame at each start. A capture, though, is the page
      alone, without the system's title bar, so a look shot showed what looks like Termpaper's frame. The
      run now starts by setting the System frame, restarting, and reading the live frame, and each look
      step checks the frame first. Linux has a look step.

20. **The activity glyph, version 2: where the screen changed (2026-11-10, the user's design;
    `src/screen-summary.ts`, `src/activity-glyph.ts`).** This replaces decision 18. The user's words and
    answers are in `tmp-reports/activity-glyph-2.md`.
    - **The summary:** a general function, with no DOM, that sums a screen up as H x W cells, each a
      (color, hash) pair.
      - Cell edges at floor(r * rows / H) and floor(c * cols / W).
      - The hash is 32-bit FNV-1a over each non-whitespace character's code points (a combined
        character's all), with its row and column in the cell. Whitespace alone hashes to 0; a hash that
        comes out 0 otherwise becomes 1.
      - The color is the one of most precedence among the non-whitespace characters' foregrounds and
        backgrounds: red, then yellow, then other. A background behind spaces doesn't count, and a cell
        with no text has none.
      - Red and yellow are judged by hue (red 345 to 15 degrees, yellow 40 to 70; saturation at least 50%,
        lightness 25 to 85%) on the color asked for, before the configuration adjusts it. Palette
        indices go by the standard xterm palette's RGB, and true color as given. The theme, minimum
        contrast, bold-as-bright, dim and inverse are all ignored, and the default colors are other.
      - It reads the live screen: the bottom `rows` lines of the active buffer, whatever the view shows,
        never the scrollback or the mini split.
      - It allocates nothing per character: one reused cell, and a cell's text is read only for a
        combined character.
    - **The glyph:**
      - Every 125 ms, a pane that got output (onWriteParsed: any output counts, even output that changes
        nothing) sums its screen as 4 x 2 cells.
      - A dot for each cell whose hash changed; the first frame's previous sums are all 0, and after a
        resize every cell counts as changed.
      - The pane's flipflop (starting at 0) turns over, and the glyph is the dots crossed with
        (X + Y + flipflop) % 2, in the color of most precedence over the 8 cells:
        red > yellow > other > none.
      - The first quiet frame after a changed one shows that frame's dots alone; after that the glyph
        stays.
      - Dot bits, with Y from the top: left column 0x01, 0x02, 0x04, 0x40; right column 0x08, 0x10,
        0x20, 0x80.
      - None is drawn in the idle color (pane bar `--tp-activity-idle`, tab: the tab's dim text);
        other in the text color (the terminal's foreground, or the tab's text). Red and yellow are the
        terminal's on the pane bar, and on tabs adjusted to 3:1.
      - No fade: the glyph is always at full strength.
      - A tab shows the glyph of the pane that last got output.
    - **The clock:** one 125 ms clock for all panes, running while any pane had output this frame or the
      last. A pane leaves it at its first quiet frame after a changed one, once that frame has shown its
      dots, which is the "two quiet frames" of the ruling. The clock stops when no pane needs it.
    - **A ruling taken in the code:** a resize marks the next frame changed even without output. (Its
      all-changed frame is gone since decision 21's "compare as usual"; the frame stays, compared as
      usual.)
    - Removed with version 1: the row counter, the flipflop at its wraps, the scrollback rows, and the
      30 s fade.

21. **The activity glyph, version 3: one per tab; the pane bar's change time (2026-11-10, the user;
    `src/activity-glyph.ts` `TabGlyph`, `src/screen-summary.ts` `summarizePlaced`, `src/pane-header.ts`).**
    This builds on decision 20. The user's words and answers are in `tmp-reports/activity-glyph-3.md`.
    - **The tab's glyph:** one per tab, over all its panes; the per-pane glyph is gone.
      - One pane alone: its rows and columns are split exactly as decision 20 split them (row edges at
        floor(r * rows / 4), the column edge at floor(cols / 2)), so its glyph is version 2's to the bit
        (the user: "for a single pane, it will look the same as presently does"; a unit test checks it
        for several odd row and column counts).
      - Several panes: one 4 x 2 grid over the bounding box of their terminals' boxes (the text areas,
        `.xterm-screen`, each cell's size from that box over its columns and rows), split evenly by
        pixels. Each character counts once, in the cell that holds its center. Pane bars, dividers,
        scroll bars and padding inside the box hold no characters.
      - The hash takes each character's pane id (its FNV-1a) and its row and column in that pane. The
        color rules are decision 20's.
      - A change is bytes received by any of the tab's panes (`onLeafActivity`), a resize of any pane's
        terminal (the window, a divider, the focused pane enlarged, a new tab's first fit, a hidden tab
        fitted when shown), or a pane made or closed. Each starts a frame, and the frame compares the
        cells' hashes like any other, against the grid kept from before: only cells whose text moved (a
        reflow) light. The user's reversal (hand check 7, "compare as usual") of their earlier answer
        that every cell counts as changed after a resize: that made the quiet frame after it show all 8
        dots, kept until the next output, on a screen of little text. The `glyph:` log line hand check 7
        had (each frame that showed 7 or 8 dots) is gone: on a full screen repainted unchanged it wrote
        8 times a second (the final review's I1).
      - A hidden tab is laid out as it was last shown. One never shown is laid out by its tree's sizes
        (the shown sizes where the focused pane is enlarged) over the window's size.
      - One 125 ms clock serves all tabs.
    - **The dot rule (the user's, 2026-11-10), replacing decision 20's dots crossed with a checkerboard:**
      a cell whose hash is 0 (whitespace alone) has no dot; a cell whose text did not change since the
      last frame has a dot; a cell whose text changed has a dot only where this frame's checkerboard is
      set ((X + Y + flipflop) % 2 is 1, the flipflop turning at each frame with output). A quiet frame
      needs no case of its own: nothing changed, so every cell with text has its dot, every empty cell
      none, and the glyph stays so until the next output. Decision 20's "last changed frame's dots alone"
      step is gone. The current sums are kept per cell, so a quiet frame knows which cells have text. A
      screen of little text no longer shows all 8 dots unless all 8 cells hold text.
    - **The pane bar:** "Pane shows change time" (now Show Time Last Modified, `paneShowsTimeModified`, off by default) shows, where the
      glyph was, the local time the pane last received bytes, or its start before any.
      - The format is `3:07pm` when less than 24 hours old, else `2026-11-10 3:07pm`.
      - It is in the bar's text color and font, and centered like the title.
      - It is redrawn when it changes, and by a minute timer so a time takes the date form at 24 hours.
      - It is saved with the pane (`changedAt` in the layout), so a restored pane shows its saved time.
    - **Corrected (the coordinator, on the user's words):** a first build cut the grid by pixels over the
      split view's whole box, which put the pane bar and padding in the grid, so a single pane's rows were
      split unlike version 2's. The grid now covers the terminals' bounding box, and a single pane is cut
      by its rows and columns.
    - **The pane's start before any bytes:** a pane restored or recreated without a saved time takes the
      time it was made. A pane restarted in place starts its time again.
    - Background tabs and hidden panes are computed too, from the boxes above.

22. **A window set loaded from another folder: no history (2026-11-10, the final review's M4).** Load...
    takes in a set from outside the sets' folder only after its confirmation, which lists what it starts,
    runs and types. Its panes' history is not taken in: a pane's history is written into its terminal
    through the full parser, so a file's could set window titles, report folders (OSC 7, 9;9), make links
    (OSC 8) or draw a fake prompt with cursor moves. Keeping only its text and colors was the other way:
    the saved history keeps its blank cells and wrapped rows by cursor moves and erases (the serialize
    addon's), so a filter that kept text and SGR alone would misdraw it. The confirmation says so: "The
    panes' history in it is not taken in." A set of the folder's own is loaded with its history, as before.

## Spike results (2026-11-06)

The spike is a throwaway tao 0.34.5 + wry 0.54.2 binary, pinned by src-tauri's Cargo.lock (worktree `tmp/spike/look-spike/`, git-ignored). It opened one window at a time, 720x440, with the 36 px strip. Its reports are `tmp/spike/results/mac-report.jsonl` and `linux-report.jsonl`. No screenshot came back from either machine:

- The Mac test machine: `screencapture -l` says "could not create image from window", because an ssh session has no Screen Recording.
- The Linux test machine: KWin's CaptureScreen gave no reply to a process started over ssh.

So everything below comes from the windows' own measurements. What they cannot show is a hand check.

### The Mac test machine (macOS 26.2)

The app was an Accessory app that never activated, and the window was unfocused.

| Variant | Title bar height | Traffic lights (left, top; 14 x 16 each, 20 apart) | Their center |
|---|---|---|---|
| Overlay, nothing else | 28 pt | 7, 6 | 14 |
| `trafficLightPosition` x=12, y = 8, 10, 12, 14 | 28 pt | 7, 6 (unchanged) | 14 |
| Empty `NSToolbar`, `.unifiedCompact` | **38 pt** | **12, 11** | **19** |

- **`trafficLightPosition` did nothing.** tao applies it only in its own view's `drawRect` (view.rs:342-350). That view never draws while wry's WKWebView covers it, so the position is never set.
- **The compact toolbar works.** AppKit makes the title bar 38 pt and centers the lights in it, with nothing set by hand. The lights end at 66 pt, and their left margin is 12. So a strip needs 78 pt on its left.
- **`zoom:`:**
  - AppKit's own (the green button's Option-click) filled the visible frame (`fillsVisibleFrame` true), then gave the frame back.
  - The lights and their container followed it.
  - The style mask was untouched.
- **The keyboard:** `firstResponder` stayed `WryWebView` through `zoom:`, its undo and 70 % alpha. `isKeyWindow` stayed false throughout, so the window never took the focus.
- **First click:** with wry's `accept_first_mouse(true)`, the web view's `acceptsFirstMouse:` is YES.
- **`AppleActionOnDoubleClick`** is `Maximize` on the Mac test machine.
- **Full screen was not entered.** `toggleFullScreen:` on an Accessory app's window that was never activated did nothing (the full-screen bit stayed 0). Full screen is a hand check.
- **The shadow at 70 % alpha** could not be seen without a screenshot. It is a hand check.

### The Linux test machine (KDE Plasma 6.4.5, KWin 6.4.5, a Wayland session; GTK 3.24.50)

| Client | Who drew the title bar | Measured |
|---|---|---|
| Wayland (`GDK_BACKEND=wayland`) | **GTK, client-side** (style class `csd`; the window is 772 x 492 for a 720 x 440 page, which is GTK's shadow margins) | unfocused; maximize from the program did not take (`maximized` false after 1.2 s) |
| X11 through Xwayland (`GDK_BACKEND=x11`) | **KWin**, server-side (`_NET_FRAME_EXTENTS` 4, 4, 38, 6; no `_GTK_FRAME_EXTENTS`) | **took the focus** (tao's `accept_focus` false until the first draw does not stop KWin focusing a new X11 window); maximize from the program did not take either |

- **Why GTK drew the Wayland title bar:**
  - It was neither GTK's choice nor KWin's. tao gives every Wayland window a GtkHeaderBar of its own as its titlebar (`WlHeader::setup`, platform_impl/linux/window.rs:97-99 and wayland/header.rs), with a fixed layout, "menu:minimize,maximize,close". A titlebar widget forces client-side decorations.
  - KWin offers both `zxdg_decoration_manager_v1` and `org_kde_kwin_server_decoration_manager` (`wayland-info` on the Linux test machine).
  - GTK 3 asks for server-side decorations through the second one when the window has no titlebar of its own (`gtk_window_should_use_csd`, `gdk_wayland_display_prefers_ssd`).
  - So the CSD seen was tao's header bar, not KDE's look and not GTK's own default.
- **tao's header bar taken off (the second run on the Linux test machine, 2026-11-07, with the user's yes):** on Wayland, the
  window was built hidden and tao's header bar was set to none before the window was realized
  (`taoHeader` true, `realizedBeforeShow` false). GTK then drew no decorations (no `csd` class), and KWin
  decorated the window: Breeze's title bar, server-side. That is "The designs as built", option (a), seen
  working. The run had two faults of the spike's own:
  - **It took the focus.** The window was shown later with `show_all` and relied on
    `gtk_window_set_focus_on_map(FALSE)` and tao's `accept_focus` to stay in the back. Both are X11 hints that
    GDK's Wayland backend never passes to the compositor. On Wayland only the compositor decides, and KWin
    activated the new decorated window. The first run's CSD window happened not to be activated, which was no
    guarantee.
  - **It took a full-screen screenshot.** The `noheader` variant took out the later steps (opacity, maximize),
    but not the screenshot in its first step (`linux::step`'s `initial`, which calls `spectacle -f`). The user
    deleted the image unviewed.
- **X11 and focus:** an X11 test window must also keep focus on map off and `_NET_WM_USER_TIME` at 0 (`gtk_window_set_focus_on_map(FALSE)`). Any further window on that desktop needs the user's approval first.
- **Maximize from the program,** on both clients, did not take within 1.2 s. The spike's window was unfocused, and tao's `set_maximized` goes through its request channel. This is not looked into further here, because Termpaper's maximize is its own command and has worked in Termpaper mode. Maximize in System mode, from KWin's title bar, is a hand check.

## The designs as built (System mode)

### Linux on Wayland: whose title bar

The goal is the platform's own drawing of the title bar, with nothing emulated. On KDE that is KWin's decoration (Breeze, or the user's theme). On GNOME it is GTK's own client-side title bar, which is how GNOME draws every GTK 3 app.

- Options:
  - (a) **Take tao's header bar off before the window is first shown.** The window is built hidden, then `gtk_window_set_titlebar(NULL)` runs while the window is unrealized, then it is shown. GTK then decides as for any GTK 3 app:
    - KDE: server-side, so KWin draws it.
    - GNOME (no server-side decorations): GTK's own CSD title bar, in the user's button layout.
    - It costs the hidden build and a show after it.
  - (b) **Keep tao's header bar.** It is drawn by GTK, but in tao's fixed layout, and on KDE it replaces KWin's decoration. That is a stand-in for the platform's title bar, which the goal rules out.
  - (c) **Run under Xwayland in System mode** (`GDK_BACKEND=x11` from the start). KWin draws the title bar (seen in the spike). But the app then loses native Wayland (fractional scaling, input methods), and the spike's X11 window took the focus.
  - (d) **Patch tao so it never makes the header bar for a decorated window.** The effect is (a)'s, but it is a fork of tao for something a call after build can do.
- **Decided: (a).** The Linux test machine shows it working: KWin decorates the window (see the spike results).
  - If GTK still drew client-side under a compositor, the fallback is what (a) gives anyway: GTK's own default title bar, the toolkit's own drawing, not tao's.
  - A window frame.rs shows later is presented where it takes the focus (a window the user opened), as any app's window is; never in a self-test run, nor when it was opened unfocused. Being shown does not focus it on Wayland, and no Termpaper test opens a window on a Linux desktop.
- On X11, `decorations(true)` gives the window manager's decoration (KWin's, seen in the spike; Mutter's on GNOME).

### macOS

- **Title bar:** a standard titled window (decision 13): macOS's own title bar and traffic lights at their normal height and place, the strip below it.
- **First click:** `accept_first_mouse(true)` (decisions 5 and 10).
- **Maximize** stays frame-based (`mac_zoom`), and tao's zoom is never called.

### Windows

- As designed, with decision 1 (a): DWM's own buttons in the extended frame, and a window region cut out of the web view's host.
- The fallback, the standard title bar with the strip below it, applies only if the hand checks fail.
