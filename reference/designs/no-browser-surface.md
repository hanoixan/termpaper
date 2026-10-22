# No browser surface

Termpaper is drawn with a web engine (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux), but nothing it shows may give that away. Every menu, key, gesture, prompt and page is Termpaper's own. This applies to the app's windows and to the pages programs show in them.

## The rule

- **Menus.** A right click shows a Termpaper menu or nothing:
  - a pane shows its own menu;
  - a text field (a Settings input, a preset name) shows Termpaper's Cut, Copy, Paste and Select All;
  - a program's page shows only the menu it draws itself;
  - anywhere else (tabs, the tab bar, empty chrome) shows nothing.

  The engine's menu (Back, Reload, Save as, Print, Share, Inspect) never appears. Its Reload would end every shell of the window, and its Share would hand out the app's internal URL.
- **Keys.** None of the engine's own shortcuts reach it:
  - reload (F5, Ctrl+R, Ctrl+Shift+R);
  - find (Ctrl+F, F3);
  - print (Ctrl+P) and save page (Ctrl+S);
  - view source (Ctrl+U), and devtools (F12, Ctrl+Shift+I/J/C) in release builds;
  - zoom (Ctrl with +, - or 0, Ctrl+wheel, pinch);
  - caret browsing (F7);
  - back and forward (Alt+Left/Right, the mouse's back and forward buttons, swipe);
  - new window or tab (Ctrl+N/T);
  - downloads, history and favourites (Ctrl+J/H/D).

  In a pane these keys are the program's: xterm sends them on as terminal keys (Ctrl+R reaches readline, F5 a program, Ctrl+F the shell). Termpaper's own shortcuts are unchanged.
- **Other surfaces.** None of these appear:
  - the link status bubble;
  - autofill and password prompts;
  - spellcheck squiggles, autocorrect and autocapitalisation in the app's text fields;
  - the engine's error and crash pages (after a renderer crash the window reloads, see `crash.rs`);
  - drag images of, or URLs opened by, images, links or text dragged out of the chrome;
  - browser-looking focus rings, scrollbars and text selection in the chrome;
  - "Edge", "WebView2" or "WebKit" in the UI or in errors the UI shows.

  The window's title is the app's.
- **Pages from programs.** Inside a sandboxed page the engine's menu, keys, status bubble, find, zoom and print are off too. A page has the menu and keys it handles itself.

## How

**Windows (WebView2).** `src-tauri/src/engine.rs` sets each webview's settings once, as the webview is made: they are the webview's, and outlive its navigations and reloads. They apply to every frame in the webview, the programs' pages included:

| Setting | Value |
|---|---|
| `AreDefaultContextMenusEnabled` | false |
| `AreBrowserAcceleratorKeysEnabled` | false |
| `IsStatusBarEnabled` | false |
| `IsZoomControlEnabled` | false |
| `IsPinchZoomEnabled` | false |
| `IsSwipeNavigationEnabled` | false |
| `IsGeneralAutofillEnabled` | false |
| `IsPasswordAutosaveEnabled` | false |
| `IsBuiltInErrorPageEnabled` | false |
| `AreDevToolsEnabled` | debug builds only |

**Every platform.** Each part of the app's documents does its share:
- `src/context-menu.ts`, in the app's document:
  - prevents the engine's menu everywhere and draws Termpaper's menu for text fields;
  - prevents the engine's shortcuts everywhere but in the terminal, whose keys xterm sends to the program and whose defaults it prevents itself;
  - stops autoscroll, the history buttons and drags out of the chrome;
  - turns spellcheck, autocorrect and autofill off in text fields;
  - styles out selection, drag images, focus rings and scrollbars.
- The page runtime (`src/protocol/page-runtime.ts`) prevents the engine's menu in every program page.
- Frames are sandboxed without `allow-modals`, so a page cannot open the print dialog or an alert.

## Checks

Unit tests: `tests/context-menu.test.ts`, the page runtime's tests, and `engine.rs`.

The app self-test's `noBrowserSurface` scene checks these on Windows:
- every window's engine settings, read back;
- a right click on a tab, the tab bar, empty chrome, a Settings input, a pane, line feed content and a canvas page shows only Termpaper's menu or none;
- the reload, find and zoom keys do nothing browser-like;
- terminal keys still arrive in the pane.

DevTools input enters inside the renderer, past the engine's own shortcut handling, so the scene cannot show that the engine would have acted on a real key: the settings check covers that. A real keyboard check is in the sub-project D backlog, with what macOS and Linux still need.
